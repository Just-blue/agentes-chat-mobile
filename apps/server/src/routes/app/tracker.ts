import { isIP } from "node:net";
import type { ProductAnalyticsSender } from "@agenteschat/adapters";
import {
  ANALYTICS_EVENTS,
  CLICK_LIMITS,
  catalogWords,
  cleanReferrer,
  isClickLabel,
  PAGE_URL,
  type SignalsBody,
  scrubCapture,
  TRACKER_ID,
  TRACKER_LIMITS,
  TRACKER_PATH,
  type TrackerCall,
  UTM_KEYS,
  utmQuery,
} from "@agenteschat/analytics";
import { eq, schema } from "@agenteschat/db";
import { STRINGS } from "@agenteschat/i18n";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sessionUser } from "../../auth";
import { requestIp, requestLimitIp } from "../../http/client-ip";
import { asksFirst } from "../../http/consent-region";
import { apiError, errorResponse } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, MULTIPART_SLACK_BYTES } from "./context";

const tags = ["Account"];

/** Tracker calls from one address in a minute: a few tabs and a phone at work, never a loop. */
const CALLS_PER_IP = { limit: 240, windowMs: 60_000 };
/** Page captures from one address in a minute, each read through (ADR 0295): a page load sends one when asked. */
const CAPTURES_PER_IP = { limit: 10, windowMs: 60_000 };
/** The app's user agent, passed on at most this long. */
const USER_AGENT_MAX = 500;

const Id = z.string().regex(TRACKER_ID);
const Path = z
  .string()
  .regex(TRACKER_PATH)
  .openapi({ description: "A route's template (`/org/$orgId/c/$channelId`) or a flow's step, never an address." });
const Title = z
  .union([z.literal(""), z.string().regex(TRACKER_PATH)])
  .openapi({ description: "Fixed per screen: its template, never a page's own title." });
const Host = z.string().regex(/^[A-Za-z0-9.-]{1,253}$/);
const Short = (max: number) => z.string().max(max);
const Pixels = z.int().min(0).max(100_000);
const Platform = z.enum(["ios", "android"]).optional();
const Utm = z.object(Object.fromEntries(UTM_KEYS.map((key) => [key, Short(200).optional()])));
const Props = z
  .record(
    z.string().max(TRACKER_LIMITS.propKey),
    z.union([z.string().max(TRACKER_LIMITS.propText), z.number(), z.boolean()]),
  )
  .refine((props) => Object.keys(props).length <= TRACKER_LIMITS.props, "Too many properties");

const View = z
  .object({
    visitorId: Id,
    sessionId: Id,
    pageViewId: Id,
    path: Path,
    hostname: Host.optional(),
    title: Title,
    referrer: Short(TRACKER_LIMITS.referrer),
    queryString: Short(1000),
    screenWidth: Pixels,
    screenHeight: Pixels,
    utmParams: Utm.optional(),
    platform: Platform,
    osVersion: Short(TRACKER_LIMITS.device).optional(),
    appVersion: Short(TRACKER_LIMITS.device).optional(),
    deviceModel: Short(TRACKER_LIMITS.device).optional(),
  })
  .openapi("TrackerView");
const Event = z
  .object({
    visitorId: Id,
    sessionId: Id,
    eventName: z.enum(ANALYTICS_EVENTS),
    properties: Props.optional(),
    path: Path,
    hostname: Host.optional(),
    title: Title,
    queryString: Short(1000).optional(),
    platform: Platform,
  })
  .openapi("TrackerEvent");
const Identify = z.object({ visitorId: Id }).openapi("TrackerIdentify");
const Duration = z
  .object({
    pageViewId: Id,
    duration: z.int().min(1).max(TRACKER_LIMITS.durationMax),
    scrollDepth: z.int().min(0).max(100).optional(),
    clickCount: z.int().min(0).max(100_000).optional(),
  })
  .openapi("TrackerDuration");
const Heartbeat = z.object({ visitorId: Id, sessionId: Id }).openapi("TrackerHeartbeat");
const IdentifyAnswer = z
  .object({
    visitorId: Id.optional().openapi({ description: "The visitor the collector keeps for this person, when another." }),
    resetSession: z
      .boolean()
      .optional()
      .openapi({ description: "The visit was someone else's: the app starts a session of its own." }),
  })
  .openapi("TrackerIdentifyAnswer");

/**
 * Clicks and heatmaps (ADR 0295): a page is its route's template on the app's origin, a click names an element by a
 * short selector and, at most, the app's own label for it.
 */
const PageUrl = z
  .string()
  .max(CLICK_LIMITS.url)
  .regex(PAGE_URL)
  .openapi({ description: "A page: its route's template on the app's origin, never an address with its ids." });
const At = z.int().min(0);
const Selector = z.string().min(1).max(CLICK_LIMITS.selector);
const Label = z.string().max(80).openapi({ description: "The app's own label for the element; dropped unless short." });
const Fraction = z.number().min(0).max(1);
const PagePx = z.int().min(0).max(CLICK_LIMITS.pagePx);
const ViewportPx = z.int().min(1).max(CLICK_LIMITS.viewport);
const SignalsStart = z.object({ sid: Id, vid: Id, url: PageUrl }).openapi("TrackerSignalsStart");
const SignalsStartAnswer = z
  .object({ signals: z.boolean(), clicks: z.boolean(), heatmaps: z.boolean() })
  .openapi("TrackerSignalsStartAnswer", {
    description: "What the collector takes: friction signals, clicks and pages, the heatmaps' positions and captures.",
  });
const Signals = z
  .object({
    sid: Id,
    vid: Id,
    signals: z
      .array(
        z.object({
          type: z.enum(["rage_click", "dead_click", "back_nav", "form_abandon"]),
          ts: At,
          url: PageUrl,
          selector: Selector.optional(),
          text: Label.optional(),
          count: z.int().min(0).max(100_000).optional(),
          detail: z.string().max(CLICK_LIMITS.detail).optional(),
        }),
      )
      .max(CLICK_LIMITS.signalsPerBatch),
    clicks: z
      .array(
        z.object({
          ts: At,
          url: PageUrl,
          selector: Selector,
          text: Label.optional(),
          tag: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
          href: PageUrl.optional(),
          interactive: z.boolean(),
          rx: Fraction.optional(),
          ry: Fraction.optional(),
          nth: z.int().min(0).max(65_535).optional(),
          px: PagePx.optional(),
          py: PagePx.optional(),
          vw: ViewportPx.optional(),
        }),
      )
      .max(CLICK_LIMITS.clicksPerBatch)
      .optional(),
    views: z
      .array(z.object({ ts: At, url: PageUrl, vw: ViewportPx.optional() }))
      .max(CLICK_LIMITS.clicksPerBatch)
      .optional(),
    scrolls: z
      .array(z.object({ ts: At, url: PageUrl, depth: PagePx, height: PagePx, vw: ViewportPx, vh: ViewportPx }))
      .max(CLICK_LIMITS.clicksPerBatch)
      .optional(),
  })
  .openapi("TrackerSignals");
const SignalsAnswer = z
  .object({ snapshot: z.object({ url: PageUrl }).optional() })
  .openapi("TrackerSignalsAnswer", { description: "A page the collector asks a capture of (`POST /t/r/snapshot`)." });
const Digits = z.string().regex(/^\d{1,7}$/);
const Capture = z
  .object({
    sid: Id,
    vid: Id,
    url: PageUrl,
    vw: Digits,
    vh: Digits,
    height: Digits,
    file: z.any().openapi({ type: "string", format: "binary", description: "The capture, gzip." }),
  })
  .openapi("TrackerCapture");

let catalog: Set<string> | null = null;
/**
 * Whether a text is one of the app's own strings, in any of its languages: the only words a click may name or a page
 * capture show (ADR 0295).
 */
const isAppWord = (text: string): boolean => {
  catalog ??= catalogWords(Object.values(STRINGS));
  return catalog.has(text);
};

/**
 * A batch as it goes on: labels that aren't the app's own words or don't read as one, and a back button's page that
 * isn't one, left out.
 */
function cleanSignals(batch: z.infer<typeof Signals>): SignalsBody {
  const label = <T extends { text?: string | undefined }>(item: T): T => {
    if (item.text === undefined || (isClickLabel(item.text) && isAppWord(item.text))) return item;
    const { text: _dropped, ...rest } = item;
    return rest as T;
  };
  return {
    ...batch,
    signals: batch.signals.map((signal) => {
      const kept = label(signal);
      if (kept.type !== "back_nav" || kept.detail === undefined || PAGE_URL.test(kept.detail)) return kept;
      const { detail: _dropped, ...rest } = kept;
      return rest;
    }),
    ...(batch.clicks ? { clicks: batch.clicks.map(label) } : {}),
  };
}

/** A gzip file starts with these two bytes. */
const isGzip = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b;

/** A gzip file's text, or null: not gzip, or past `max` bytes unzipped (read no further). */
async function gunzipText(bytes: Uint8Array<ArrayBuffer>, max: number): Promise<string | null> {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      parts.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(parts).toString("utf8");
}

const gzipText = async (text: string): Promise<Uint8Array> =>
  new Uint8Array(
    await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer(),
  );

const responses = {
  202: { description: "Taken: forwarded to the collector" },
  204: { description: "Dropped: this server collects nothing, or the person turned it off or wasn't asked yet" },
  400: errors[400],
  413: errorResponse("Too large"),
  429: errorResponse("Too many calls from this address"),
};

const ABOUT =
  "Product analytics' tracker (ADR 0274, `@agenteschat/analytics`): the apps post each call here, and this server forwards it at once to its collector (`ANALYTICS_API_URL`, at `<url>/t/{call}`) with the visitor's address and user agent. Anyone may send it, signed in or not; for a signed-in person who turned analytics off (`PUT /me/product-analytics`), for anyone who didn't turn it on where the law asks first (the EEA, the UK, Switzerland, or a place this server can't tell), and where this server collects nothing, it is dropped.";

/** The collector's answer to a click call: taken, refused (401/403), dropped (another 4xx), or later. */
type Answered = { ok: unknown } | { refused: true } | { dropped: true } | { later: true };

/** A call `admit` drops with its answer, or the collector it goes to and who is signed in. */
type Admitted =
  | { drop: Response }
  | {
      collector: ProductAnalyticsSender;
      person: { id: string; email: string; language: string | null } | null;
    };

/** The tracker's calls (`POST /t/{call}`), forwarded to the collector as they come. */
export function trackerRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  const { db, config } = deps;

  /**
   * Whether a call goes, and who sends it: `drop` where this server collects nothing, for an address over its limit
   * for a signed-in person who turned analytics off, and where the law asks first (`asksFirst`) for anyone who didn't
   * say yes; else the collector and the person, if one is signed in.
   */
  async function admit(c: Context): Promise<Admitted> {
    const collector = deps.adapters.productAnalytics;
    if (!collector) return { drop: c.body(null, 204) };
    const ip = requestLimitIp(c.req.raw.headers, config.TRUSTED_PROXIES);
    const limit = await deps.adapters.rateLimiter.consume(`tracker:${ip}`, CALLS_PER_IP);
    if (!limit.allowed) return { drop: apiError(c, 429, "rate_limited", "Too many calls") };
    const asks = asksFirst(c.req.raw.headers);
    const user = await sessionUser(deps.auth, c.req.raw.headers);
    if (!user) return asks ? { drop: c.body(null, 204) } : { collector, person: null };
    const [row] = await db
      .select({ on: schema.users.productAnalytics, locale: schema.users.locale })
      .from(schema.users)
      .where(eq(schema.users.id, user.id));
    if (!row || !(row.on ?? !asks)) return { drop: c.body(null, 204) };
    return { collector, person: { id: user.id, email: user.email, language: row.locale } };
  }

  const from = (c: Context) => {
    const ip = requestIp(c.req.raw.headers, config.TRUSTED_PROXIES);
    // Only an address: a header that says something else (or none at all) places the visit nowhere.
    return { ip: isIP(ip) ? ip : null, userAgent: c.req.header("user-agent")?.slice(0, USER_AGENT_MAX) ?? null };
  };

  /** Forwards a call without waiting for the collector: the app needs no answer. */
  async function pass(c: Context, call: Exclude<TrackerCall, "i">, payload: unknown): Promise<Response> {
    const admitted = await admit(c);
    if ("drop" in admitted) return admitted.drop;
    admitted.collector.forward(call, payload, from(c)).catch((error: unknown) => {
      deps.log?.debug("product analytics: the collector didn't take a call", { call, error: String(error) });
    });
    return c.body(null, 202);
  }

  /**
   * Waits for the collector's answer to a click call: `ok` with it, `refused` (401/403: no more this page load, as the
   * app reads a 403), `dropped` (another 4xx: this one is no good), `later` (no answer, a 5xx, a 408 or 429).
   */
  async function ask(
    c: Context,
    run: (collector: ProductAnalyticsSender) => Promise<{ status: number; body: unknown }>,
  ): Promise<{ drop: Response } | Answered> {
    const admitted = await admit(c);
    if ("drop" in admitted) return admitted;
    return answered(() => run(admitted.collector));
  }

  /** The collector's answer to a click call, as `ask` says it. */
  async function answered(run: () => Promise<{ status: number; body: unknown }>): Promise<Answered> {
    let answer: { status: number; body: unknown };
    try {
      answer = await run();
    } catch {
      return { later: true };
    }
    if (answer.status >= 200 && answer.status < 300) return { ok: answer.body };
    if (answer.status === 401 || answer.status === 403) return { refused: true };
    if (answer.status >= 400 && answer.status < 500 && answer.status !== 408 && answer.status !== 429) {
      return { dropped: true };
    }
    return { later: true };
  }

  /** The app's answer when the collector didn't take a click call. */
  const notTaken = (c: Context, result: { refused: true } | { dropped: true } | { later: true }) =>
    "refused" in result
      ? apiError(c, 403, "analytics.refused", "The collector takes none of this")
      : "dropped" in result
        ? apiError(c, 422, "analytics.dropped", "The collector refused this")
        : apiError(c, 503, "analytics.unavailable", "The collector couldn't answer");

  const clickResponses = {
    ...responses,
    403: errorResponse("The collector takes none of this (`analytics.refused`)"),
    422: errorResponse("The collector refused this one (`analytics.dropped`)"),
    503: errorResponse("The collector couldn't answer (`analytics.unavailable`): try again later"),
  };

  app.openapi(
    createRoute({
      method: "post",
      path: "/t/r/init",
      tags,
      summary: "Clicks: what the collector takes",
      description: `${ABOUT} Once a page load on the web (ADR 0295): whether the collector takes friction signals, clicks and pages, and the heatmaps' positions and captures. Waits for the collector; anything it doesn't say is false.`,
      request: { body: body(SignalsStart) },
      responses: { 200: json(SignalsStartAnswer, "What the collector takes"), ...clickResponses },
    }),
    async (c): Promise<Response> => {
      const result = await ask(c, (collector) => collector.forward("r/init", c.req.valid("json"), from(c)));
      if ("drop" in result) return result.drop;
      if ("dropped" in result || "refused" in result) {
        return c.json({ signals: false, clicks: false, heatmaps: false }, 200);
      }
      if (!("ok" in result)) return notTaken(c, result);
      const said = (result.ok ?? {}) as Partial<Record<"signals" | "clicks" | "heatmaps", unknown>>;
      const signals = said.signals === true;
      const clicks = signals && said.clicks === true;
      return c.json({ signals, clicks, heatmaps: clicks && said.heatmaps === true }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/t/r/signals",
      tags,
      summary: "Clicks: a batch of a page's clicks and friction",
      description: `${ABOUT} A web page's clicks, the pages shown, how far they were read and friction (rage and dead clicks, the back button, forms left), ADR 0295; a label that doesn't read as one is left out. Waits for the collector, which may ask for a capture of a page.`,
      request: { body: body(Signals) },
      responses: { 200: json(SignalsAnswer, "Taken, and maybe a page to capture"), ...clickResponses },
    }),
    async (c): Promise<Response> => {
      const batch = cleanSignals(c.req.valid("json"));
      const result = await ask(c, (collector) => collector.forward("r/signals", batch, from(c)));
      if ("drop" in result) return result.drop;
      if (!("ok" in result)) return notTaken(c, result);
      const said = SignalsAnswer.safeParse(result.ok ?? {});
      return c.json(said.success && said.data.snapshot ? { snapshot: said.data.snapshot } : {}, 200);
    },
  );

  // Before a byte of the form is read: a body that says it is too large stops here, and none is read past the most a
  // capture takes.
  const captureMax = CLICK_LIMITS.captureBytes + MULTIPART_SLACK_BYTES;
  const tooLarge = (c: Context) => apiError(c, 413, "too_large", "The capture is too large");
  app.use("/t/r/snapshot", async (c, next) => {
    if (c.req.method !== "POST") return next();
    if (Number(c.req.header("content-length") ?? 0) > captureMax) return tooLarge(c);
    return next();
  });
  app.use("/t/r/snapshot", bodyLimit({ maxSize: captureMax, onError: tooLarge }));

  app.openapi(
    createRoute({
      method: "post",
      path: "/t/r/snapshot",
      tags,
      summary: "Clicks: a page capture for the heatmaps",
      description: `${ABOUT} The capture a collector asked for (\`POST /t/r/signals\`'s \`snapshot\`), ADR 0295: the page's layout as the web app serialized it, its private areas empty and every word not the app's own masked, gzip, ${CLICK_LIMITS.captureBytes / 1024 / 1024} MiB at most (${CLICK_LIMITS.captureRawBytes / 1024 / 1024} MiB unzipped). Read through and scrubbed again by the same rules before it goes on, whatever the page sent.`,
      request: { body: { required: true, content: { "multipart/form-data": { schema: Capture } } } },
      responses: { ...clickResponses, 202: { description: "Taken: sent on to the collector" } },
    }),
    async (c): Promise<Response> => {
      const form = c.req.valid("form");
      const file: unknown = form.file;
      if (!(file instanceof File)) return apiError(c, 400, "bad_request", "Send the capture in the field file");
      if (file.size > CLICK_LIMITS.captureBytes) return tooLarge(c);
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!isGzip(bytes)) return apiError(c, 400, "bad_request", "The capture is gzip");
      const admitted = await admit(c);
      if ("drop" in admitted) return admitted.drop;
      const ip = requestLimitIp(c.req.raw.headers, config.TRUSTED_PROXIES);
      const limit = await deps.adapters.rateLimiter.consume(`tracker-capture:${ip}`, CAPTURES_PER_IP);
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many captures");
      // Whatever the page sent, what goes on keeps only what the scrub keeps (ADR 0295).
      const text = await gunzipText(bytes, CLICK_LIMITS.captureRawBytes);
      if (text === null) return apiError(c, 400, "bad_request", "The capture is gzip, and not that large unzipped");
      let sent: unknown;
      try {
        sent = JSON.parse(text);
      } catch {
        sent = null;
      }
      const scrubbed = scrubCapture(sent, isAppWord);
      if (!scrubbed || scrubbed.url !== form.url)
        return apiError(c, 400, "bad_request", "That is no capture of this page");
      const out = await gzipText(JSON.stringify(scrubbed));
      if (out.byteLength > CLICK_LIMITS.captureBytes) return tooLarge(c);
      const fields = { sid: form.sid, vid: form.vid, url: form.url, vw: form.vw, vh: form.vh, height: form.height };
      const result = await answered(() => admitted.collector.capture(fields, out, from(c)));
      if (!("ok" in result)) return notTaken(c, result);
      return c.body(null, 202);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/t/e",
      tags,
      summary: "Tracker: a page or screen view",
      description: `${ABOUT} Its query keeps only its \`utm_*\` part, and its referrer only its origin and path.`,
      request: { body: body(View) },
      responses,
    }),
    async (c) => {
      const view = c.req.valid("json");
      return pass(c, "e", { ...view, referrer: cleanReferrer(view.referrer), queryString: utmQuery(view.queryString) });
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/t/ce",
      tags,
      summary: "Tracker: an event",
      description: `${ABOUT} Events are the closed list of \`@agenteschat/analytics\`, with ids, counts and choices.`,
      request: { body: body(Event) },
      responses,
    }),
    async (c) => {
      const event = c.req.valid("json");
      const queryString = event.queryString === undefined ? {} : { queryString: utmQuery(event.queryString) };
      return pass(c, "ce", { ...event, ...queryString });
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/t/b",
      tags,
      summary: "Tracker: how long a view lasted",
      description: ABOUT,
      request: { body: body(Duration) },
      responses,
    }),
    async (c) => pass(c, "b", c.req.valid("json")),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/t/h",
      tags,
      summary: "Tracker: a visit coming back",
      description: ABOUT,
      request: { body: body(Heartbeat) },
      responses,
    }),
    async (c) => pass(c, "h", c.req.valid("json")),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/t/i",
      tags,
      summary: "Tracker: who is signed in",
      description: `${ABOUT} The app says only its visitor; this server adds who is signed in (account id, e-mail, language) and answers with what the collector said back: the visitor it keeps for this person and whether the visit starts a session of its own. Signed out: dropped.`,
      request: { body: body(Identify) },
      responses: { 200: json(IdentifyAnswer, "The collector's answer, or nothing"), ...responses },
    }),
    async (c): Promise<Response> => {
      const admitted = await admit(c);
      if ("drop" in admitted) return admitted.drop;
      const { collector, person } = admitted;
      if (!person) return c.body(null, 204);
      const payload = {
        visitorId: c.req.valid("json").visitorId,
        userId: person.id,
        email: person.email,
        ...(person.language ? { metadata: { language: person.language } } : {}),
      };
      try {
        const answer = await collector.forward("i", payload, from(c));
        const said = IdentifyAnswer.safeParse(answer.body);
        return c.json(answer.status < 300 && said.success ? said.data : {}, 200);
      } catch {
        // The collector out of reach: the app goes on as it was.
        return c.json({}, 200);
      }
    },
  );

  return app;
}
