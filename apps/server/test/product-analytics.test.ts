import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { enableProductEvents } from "@agenteschat/engine";
import { browser, createTestServer, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => {
  enableProductEvents(false);
  return t.close();
});

type AuthConfig = { analytics: { cookiePrefix: string; cookieDomain: string | null; asks: boolean } | null };
type Me = { user: { id: string; email: string; productAnalytics: boolean; productAnalyticsAsk: boolean } };

const COLLECTOR = {
  ANALYTICS_API_URL: "https://collector.example/v1/analytics",
  ANALYTICS_API_KEY: "collector-secret",
};

/** Where nobody has to ask first, as Cloudflare says it. */
const BR = { "cf-ipcountry": "BR" };
const DE = { "cf-ipcountry": "DE" };

/** A collector that keeps each call and answers `i` with `identify`. */
function collector(identify: unknown = { visitorId: "visitor-kept-0001", resetSession: false }) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return url.endsWith("/t/i")
      ? Response.json(identify)
      : new Response(null, { status: 202, headers: { "content-type": "text/plain" } });
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

/** Lets the calls forwarded without waiting reach the collector. */
const forwarded = () => new Promise((resolve) => setTimeout(resolve, 5));

const VIEW = {
  visitorId: "visitor-0001-aaaa",
  sessionId: "session-0001-aaaa",
  pageViewId: "view-0001-aaaa",
  path: "/org/$orgId/c/$channelId",
  hostname: "localhost",
  title: "/org/$orgId/c/$channelId",
  referrer: "https://news.example.net/post?token=abc",
  queryString: "?utm_source=ads&invite=secret",
  screenWidth: 1440,
  screenHeight: 900,
};

test("auth-config says whether the server collects and the cookies' names, never where nor its key", async () => {
  t = await createTestServer();
  expect(((await (await browser(t)("/api/app/auth-config")).json()) as AuthConfig).analytics).toBeNull();
  await t.close();

  t = await createTestServer({ env: { ...COLLECTOR, ANALYTICS_COOKIE_DOMAIN: ".example.com" } });
  const text = await (await browser(t)("/api/app/auth-config")).text();
  expect((JSON.parse(text) as AuthConfig).analytics).toEqual({
    cookiePrefix: "pa_",
    cookieDomain: ".example.com",
    asks: true,
  });
  expect(text).not.toContain("collector");
});

test("analytics is on for a new account until the person turns it off, on every device", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const bia = browser(t);
  await signUp(bia, "bia@example.com");
  expect(((await (await bia("/api/app/me", { headers: BR })).json()) as Me).user.productAnalytics).toBe(true);

  expect((await bia("/api/app/me/product-analytics", { method: "PUT", json: { on: false } })).status).toBe(204);
  const phone = browser(t);
  await phone("/api/auth/sign-in/email", { json: { email: "bia@example.com", password: "correct horse battery" } });
  expect(((await (await phone("/api/app/me")).json()) as Me).user.productAnalytics).toBe(false);

  expect((await phone("/api/app/me/product-analytics", { method: "PUT", json: { on: true } })).status).toBe(204);
  expect(((await (await bia("/api/app/me", { headers: BR })).json()) as Me).user.productAnalytics).toBe(true);
  expect((await bia("/api/app/me/product-analytics", { method: "PUT", json: { on: "no" } })).status).toBe(400);
  expect((await browser(t)("/api/app/me/product-analytics", { method: "PUT", json: { on: false } })).status).toBe(401);
});

test("a view goes on to the collector at once, with the visitor's address and agent, its query and referrer cut", async () => {
  const c = collector();
  t = await createTestServer({ env: COLLECTOR, analyticsFetch: c.fetchFn });
  const res = await browser(t)("/api/app/t/e", {
    json: VIEW,
    headers: { ...BR, "user-agent": "Browser/1", "x-forwarded-for": "203.0.113.7" },
  });
  expect(res.status).toBe(202);
  await forwarded();
  expect(c.calls).toEqual([
    {
      url: "https://collector.example/v1/analytics/t/e",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer collector-secret",
        "x-visitor-ip": "203.0.113.7",
        "x-visitor-user-agent": "Browser/1",
      },
      body: { ...VIEW, referrer: "https://news.example.net/post", queryString: "?utm_source=ads" },
    },
  ]);
});

test("identify: the server says who is signed in, and hands back what the collector keeps", async () => {
  const c = collector({ visitorId: "visitor-kept-0001", resetSession: true, extra: "dropped" });
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", ...COLLECTOR }, analyticsFetch: c.fetchFn });
  const bia = browser(t);
  await signUp(bia, "bia@example.com");
  const me = (await (await bia("/api/app/me")).json()) as Me;
  await t.db.update(schema.users).set({ locale: "pt-BR" }).where(eq(schema.users.id, me.user.id));

  const res = await bia("/api/app/t/i", {
    json: { visitorId: "visitor-0001-aaaa", email: "someone@else.example" },
    headers: BR,
  });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ visitorId: "visitor-kept-0001", resetSession: true });
  expect(c.calls.map((call) => call.body)).toEqual([
    {
      visitorId: "visitor-0001-aaaa",
      userId: me.user.id,
      email: "bia@example.com",
      metadata: { language: "pt-BR" },
    },
  ]);

  // Signed out: nobody to say.
  expect((await browser(t)("/api/app/t/i", { json: { visitorId: "visitor-0001-aaaa" }, headers: BR })).status).toBe(
    204,
  );
  expect(c.calls).toHaveLength(1);
});

test("identify with the collector out of reach: the app goes on as it was", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", ...COLLECTOR } });
  const bia = browser(t);
  await signUp(bia, "bia@example.com");
  const res = await bia("/api/app/t/i", { json: { visitorId: "visitor-0001-aaaa" }, headers: BR });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({});
});

test("a person who turned it off: dropped, nothing forwarded", async () => {
  const c = collector();
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", ...COLLECTOR }, analyticsFetch: c.fetchFn });
  const bia = browser(t);
  await signUp(bia, "bia@example.com");
  await bia("/api/app/me/product-analytics", { method: "PUT", json: { on: false } });
  expect((await bia("/api/app/t/e", { json: VIEW, headers: BR })).status).toBe(204);
  expect((await bia("/api/app/t/i", { json: { visitorId: "visitor-0001-aaaa" }, headers: BR })).status).toBe(204);
  await forwarded();
  expect(c.calls).toEqual([]);
});

test("only the list's events, small properties, and templates for paths and titles", async () => {
  const c = collector();
  t = await createTestServer({ env: COLLECTOR, analyticsFetch: c.fetchFn });
  const b = browser(t);
  const event = {
    visitorId: "visitor-0001-aaaa",
    sessionId: "session-0001-aaaa",
    eventName: "onboarding_area_picked",
    properties: { area: "sales" },
    path: "/onboarding/area",
    title: "/onboarding/area",
  };
  expect((await b("/api/app/t/ce", { json: event, headers: BR })).status).toBe(202);
  expect((await b("/api/app/t/ce", { json: { ...event, eventName: "anything_at_all" } })).status).toBe(400);
  expect((await b("/api/app/t/ce", { json: { ...event, properties: { note: "x".repeat(201) } } })).status).toBe(400);
  expect((await b("/api/app/t/e", { json: { ...VIEW, title: "Sales team · agentes" } })).status).toBe(400);
  expect((await b("/api/app/t/e", { json: { ...VIEW, path: "https://app.example.com/c/1" } })).status).toBe(400);
  expect((await b("/api/app/t/e", { json: { ...VIEW, visitorId: "<x>" } })).status).toBe(400);
  expect((await b("/api/app/t/b", { json: { pageViewId: "view-0001-aaaa", duration: 0 } })).status).toBe(400);
  expect((await b("/api/app/t/b", { json: { pageViewId: "view-0001-aaaa", duration: 42 }, headers: BR })).status).toBe(
    202,
  );
  expect((await b("/api/app/t/h", { json: { visitorId: "visitor-0001-aaaa", sessionId: "s" } })).status).toBe(400);
  await forwarded();
  expect(c.calls.map((call) => call.url.split("/t/")[1])).toEqual(["ce", "b"]);
});

test("with no collector every call is dropped", async () => {
  t = await createTestServer();
  expect((await browser(t)("/api/app/t/e", { json: VIEW })).status).toBe(204);
});

test("a call from another site is refused", async () => {
  const c = collector();
  t = await createTestServer({ env: COLLECTOR, analyticsFetch: c.fetchFn });
  expect((await browser(t, "https://elsewhere.example")("/api/app/t/e", { json: VIEW })).status).toBe(403);
});

test("where the law asks first, nothing goes before a yes, and the choice wins everywhere", async () => {
  const c = collector();
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", ...COLLECTOR }, analyticsFetch: c.fetchFn });
  expect((await browser(t)("/api/app/t/e", { json: VIEW, headers: DE })).status).toBe(204);
  expect((await browser(t)("/api/app/t/e", { json: VIEW })).status).toBe(204);

  const bia = browser(t);
  await signUp(bia, "bia@example.com");
  const me = async (headers: Record<string, string>) => {
    const { user } = (await (await bia("/api/app/me", { headers })).json()) as Me;
    return { on: user.productAnalytics, ask: user.productAnalyticsAsk };
  };
  const view = async (headers: Record<string, string>) => (await bia("/api/app/t/e", { json: VIEW, headers })).status;
  const choose = (on: boolean) => bia("/api/app/me/product-analytics", { method: "PUT", json: { on }, headers: DE });

  expect([await me(DE), await view(DE)]).toEqual([{ on: false, ask: true }, 204]);
  expect([await me(BR), await view(BR)]).toEqual([{ on: true, ask: false }, 202]);
  // No choice was made there: back where the law asks, they are still asked.
  expect([await me(DE), await view(DE)]).toEqual([{ on: false, ask: true }, 204]);
  await choose(true);
  expect([await me(DE), await view(DE)]).toEqual([{ on: true, ask: false }, 202]);
  await choose(false);
  expect([await me(BR), await view(BR)]).toEqual([{ on: false, ask: false }, 204]);
  await forwarded();
  expect(c.calls).toHaveLength(2);
});

test("the account keeps whether it is asked first, from the sign-up on, for events no request is behind", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true", ...COLLECTOR } });
  enableProductEvents();
  const bia = browser(t);
  const ask = async () => (await t.db.select({ ask: schema.users.productAnalyticsAsk }).from(schema.users))[0]?.ask;
  const json = { name: "Bia", email: "bia@example.com", password: "correct horse battery" };
  expect((await bia("/api/auth/sign-up/email", { json, headers: BR })).status).toBe(200);
  expect(await ask()).toBe(false);
  await bia("/api/app/me", { headers: DE });
  expect(await ask()).toBe(true);
});

describe("clicks and heatmaps (ADR 0295)", () => {
  const PAGE = "http://localhost:3000/org/$orgId/c/$channelId";
  const ids = { sid: "session-0001-aaaa", vid: "visitor-0001-aaaa" };

  /** A collector that answers each click call by its path, and keeps what it was sent (a capture's bytes as such). */
  function clickCollector(answers: Record<string, () => Response>) {
    const calls: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      const raw = init.body;
      calls.push({
        url,
        headers: init.headers as Record<string, string>,
        body: raw instanceof Uint8Array ? raw : JSON.parse(String(raw)),
      });
      const path = new URL(url).pathname.split("/t/")[1] ?? "";
      return answers[path]?.() ?? new Response(null, { status: 202 });
    }) as unknown as typeof fetch;
    return { calls, fetchFn };
  }

  test("r/init waits for the collector and says only what it takes, heatmaps under clicks under signals", async () => {
    const c = clickCollector({
      "r/init": () => Response.json({ signals: true, clicks: true, heatmaps: true, config: { secret: "x" } }),
    });
    t = await createTestServer({ env: COLLECTOR, analyticsFetch: c.fetchFn });
    const res = await browser(t)("/api/app/t/r/init", { json: { ...ids, url: PAGE }, headers: BR });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ signals: true, clicks: true, heatmaps: true });
    expect(c.calls[0]?.url).toBe("https://collector.example/v1/analytics/t/r/init");
    expect(c.calls[0]?.body).toEqual({ ...ids, url: PAGE });

    // An address with its ids is no page.
    const withIds = { ...ids, url: "http://localhost:3000/org/8f1c2a/c/1234?x=1" };
    expect((await browser(t)("/api/app/t/r/init", { json: withIds, headers: BR })).status).toBe(400);
  });

  test("r/init: a collector that refuses is all off; one out of reach is a 503 the app tries again", async () => {
    const refusing = clickCollector({ "r/init": () => Response.json({ error: "plan" }, { status: 403 }) });
    t = await createTestServer({ env: COLLECTOR, analyticsFetch: refusing.fetchFn });
    const res = await browser(t)("/api/app/t/r/init", { json: { ...ids, url: PAGE }, headers: BR });
    expect(await res.json()).toEqual({ signals: false, clicks: false, heatmaps: false });
    await t.close();

    const down = clickCollector({ "r/init": () => new Response(null, { status: 500 }) });
    t = await createTestServer({ env: COLLECTOR, analyticsFetch: down.fetchFn });
    expect((await browser(t)("/api/app/t/r/init", { json: { ...ids, url: PAGE }, headers: BR })).status).toBe(503);
  });

  test("r/signals: a label not the app's own or not reading as one is left out; the collector's ask comes back", async () => {
    const c = clickCollector({ "r/signals": () => Response.json({ snapshot: { url: PAGE }, other: 1 }) });
    t = await createTestServer({ env: COLLECTOR, analyticsFetch: c.fetchFn });
    const click = { ts: 1, url: PAGE, selector: "button.composer__send", tag: "button", interactive: true };
    const batch = {
      ...ids,
      signals: [
        { type: "back_nav", ts: 1, url: PAGE, detail: "http://localhost:3000/org/8f1c2a?token=1" },
        { type: "dead_click", ts: 1, url: PAGE, selector: "button.x", text: "Send" },
      ],
      clicks: [
        { ...click, text: "Send", rx: 0.5, ry: 0.25, nth: 0, px: 10, py: 20, vw: 1440 },
        { ...click, text: "Call me at 555-0100 anytime" },
        // Reads as a label, but isn't one of the app's strings: someone's name.
        { ...click, text: "Ana Souza" },
      ],
      views: [{ ts: 1, url: PAGE, vw: 1440 }],
    };
    const res = await browser(t)("/api/app/t/r/signals", { json: batch, headers: BR });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ snapshot: { url: PAGE } });
    expect(c.calls[0]?.body).toEqual({
      ...batch,
      signals: [
        { type: "back_nav", ts: 1, url: PAGE },
        { type: "dead_click", ts: 1, url: PAGE, selector: "button.x", text: "Send" },
      ],
      clicks: [batch.clicks[0], click, click],
    });

    // Errors are not a signal this app sends.
    const error = { ...ids, signals: [{ type: "error", ts: 1, url: PAGE, detail: "TypeError" }] };
    expect((await browser(t)("/api/app/t/r/signals", { json: error, headers: BR })).status).toBe(400);
  });

  test("r/signals: the collector's 401/403 is a 403 (no more this page load), another 4xx a 422 (drop this one)", async () => {
    const off = clickCollector({ "r/signals": () => new Response(null, { status: 401 }) });
    t = await createTestServer({ env: COLLECTOR, analyticsFetch: off.fetchFn });
    expect((await browser(t)("/api/app/t/r/signals", { json: { ...ids, signals: [] }, headers: BR })).status).toBe(403);
    await t.close();
    const bad = clickCollector({ "r/signals": () => new Response(null, { status: 400 }) });
    t = await createTestServer({ env: COLLECTOR, analyticsFetch: bad.fetchFn });
    expect((await browser(t)("/api/app/t/r/signals", { json: { ...ids, signals: [] }, headers: BR })).status).toBe(422);
  });

  test("r/snapshot: a capture is read through and scrubbed again before it goes on; anything else stops here", async () => {
    const c = clickCollector({});
    t = await createTestServer({ env: COLLECTOR, analyticsFetch: c.fetchFn });
    const text = (textContent: string) => ({ type: 3, id: 9, textContent });
    const el = (tagName: string, attributes: Record<string, string>, childNodes: unknown[] = []) => ({
      type: 2,
      id: 8,
      tagName,
      attributes,
      childNodes,
    });
    // A page that got its masks wrong: someone's words left as they were, a message not marked as private.
    const page = el("body", {}, [
      el("button", { "aria-label": "Copy link" }, [text("Send")]),
      el("p", { title: "Ana Souza" }, [text("Ana: the deal closed at 50000")]),
      el("div", { "data-private": "", class: "md" }, [text("secret plan")]),
      el("a", { href: "https://example.com/ana" }, [text("Send")]),
    ]);
    const capture = (url: string, node: unknown = page) =>
      Bun.gzipSync(
        new TextEncoder().encode(
          JSON.stringify({
            v: 1,
            url,
            takenAt: 1,
            width: 1440,
            height: 900,
            events: [
              {
                type: 4,
                timestamp: 1,
                data: { href: "http://localhost:3000/org/8f1c2a/c/91?x=1", width: 1440, height: 900 },
              },
              { type: 2, timestamp: 1, data: { node, initialOffset: { top: 0, left: 0 } } },
              { type: 3, timestamp: 2, data: { source: 0, texts: [{ value: "typed later" }] } },
            ],
          }),
        ),
      );
    const form = (bytes: Uint8Array, fields: Record<string, string> = {}) => {
      const f = new FormData();
      const all = { ...ids, url: PAGE, vw: "1440", vh: "900", height: "900", ...fields };
      for (const [key, value] of Object.entries(all)) f.append(key, value);
      f.append("file", new Blob([bytes]), "capture.json.gz");
      return f;
    };
    const send = (body: FormData) =>
      browser(t)("/api/app/t/r/snapshot", {
        method: "POST",
        body,
        headers: { ...BR, "x-forwarded-for": "203.0.113.7" },
      });

    expect((await send(form(capture(PAGE)))).status).toBe(202);
    expect(c.calls).toHaveLength(1);
    const url = new URL(c.calls[0]?.url ?? "");
    expect(url.pathname).toBe("/v1/analytics/t/r/snapshot");
    expect(Object.fromEntries(url.searchParams)).toEqual({ ...ids, url: PAGE, vw: "1440", vh: "900", height: "900" });
    expect(c.calls[0]?.headers["content-type"]).toBe("application/gzip");
    expect(c.calls[0]?.headers["x-visitor-ip"]).toBe("203.0.113.7");
    const sent = new TextDecoder().decode(Bun.gunzipSync(c.calls[0]?.body as Uint8Array<ArrayBuffer>));
    const file = JSON.parse(sent) as { url: string; events: { type: number; data: Record<string, unknown> }[] };
    expect(file.url).toBe(PAGE);
    expect(file.events.map((e) => e.type)).toEqual([4, 2]);
    expect(file.events[0]?.data.href).toBe(PAGE);
    // The app's own labels stay; nothing of anyone's does, nor the private area's inside, nor the outside link.
    expect(sent).toContain('"textContent":"Send"');
    expect(sent).toContain('"aria-label":"Copy link"');
    for (const gone of ["Ana", "deal", "50000", "secret", "typed later", "example.com", "8f1c2a"]) {
      expect(sent).not.toContain(gone);
    }

    // Not gzip; no capture inside; another page's capture; a page with its ids; past the size unzipped.
    expect((await send(form(new TextEncoder().encode("{}")))).status).toBe(400);
    expect((await send(form(Bun.gzipSync(new TextEncoder().encode('{"v":1,"events":[]}'))))).status).toBe(400);
    expect((await send(form(capture("http://localhost:3000/org/$orgId")))).status).toBe(400);
    expect((await send(form(capture(PAGE), { url: "http://localhost:3000/org/8f1c2a?x=1" }))).status).toBe(400);
    expect((await send(form(capture(PAGE), { vw: "wide" }))).status).toBe(400);
    const huge = Bun.gzipSync(new TextEncoder().encode(" ".repeat(13 * 1024 * 1024)));
    expect((await send(form(huge))).status).toBe(400);
    expect(c.calls).toHaveLength(1);
  });

  test("a person who turned analytics off sends no clicks either", async () => {
    const c = clickCollector({});
    t = await createTestServer({ env: { ALLOW_SIGNUP: "true", ...COLLECTOR }, analyticsFetch: c.fetchFn });
    const bia = browser(t);
    await signUp(bia, "bia@example.com");
    await bia("/api/app/me/product-analytics", { method: "PUT", json: { on: false } });
    expect((await bia("/api/app/t/r/init", { json: { ...ids, url: PAGE }, headers: BR })).status).toBe(204);
    expect((await bia("/api/app/t/r/signals", { json: { ...ids, signals: [] }, headers: BR })).status).toBe(204);
    expect(c.calls).toEqual([]);
  });
});
