/** The tracker's protocol (ADR 0274): what the apps and their server share, from `@agenteschat/analytics`. */

/**
 * The calls, by their short paths: a view of a page or a screen (`e`), an event (`ce`), the signed-in person (`i`),
 * how long a view lasted (`b`) and a visit coming back after a while (`h`); on the web, what the page's clicks say
 * (`r/init` once a page load, then `r/signals`, ADR 0295). A page capture for the heatmaps (`r/snapshot`) goes apart,
 * as a file (`TrackerCapture`).
 */
export const TRACKER_CALLS = ["e", "ce", "i", "b", "h", "r/init", "r/signals"] as const;
export type TrackerCall = (typeof TRACKER_CALLS)[number];

/** Every event the apps send, by name: one list, so a collector's dashboards and funnels can be set up from it. */
export const ANALYTICS_EVENTS = [
  "onboarding_started",
  "onboarding_area_picked",
  "onboarding_agent_created",
  "onboarding_app_connect",
  "onboarding_agent_done",
  "onboarding_checkout_opened",
  "onboarding_plan_skipped",
  "onboarding_ai_connected",
  "onboarding_ai_skipped",
  "onboarding_finished",
  "member_onboarding_started",
  "member_onboarding_finished",
  "welcome_tour_started",
  "welcome_tour_done",
] as const;
export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];

/**
 * Views a flow says itself, one per step, where its steps share one route (the web app's onboardings): a funnel reads
 * them in order. Every other view is its route's template.
 */
export const ANALYTICS_STEPS = [
  "/onboarding/purpose",
  "/onboarding/name",
  "/onboarding/area",
  "/onboarding/agent",
  "/onboarding/plan",
  "/onboarding/ai",
  "/onboarding/jev",
  "/onboarding/celebrate",
  "/member-onboarding/area",
  "/member-onboarding/agent",
  "/member-onboarding/ai",
] as const;
export type AnalyticsStep = (typeof ANALYTICS_STEPS)[number];

/** An event's properties: ids, counts and choices, never words someone typed. */
export type AnalyticsProps = Record<string, string | number | boolean>;

/** What the server takes, at most. */
export const TRACKER_LIMITS = {
  /** A call's body. */
  bodyBytes: 16 * 1024,
  /** A view's template, and an event's. */
  path: 200,
  /** A view's title (fixed per screen). */
  title: 200,
  referrer: 500,
  hostname: 253,
  /** An event's properties. */
  props: 20,
  propKey: 64,
  propText: 200,
  /** A phone's system, the app's version, its model. */
  device: 100,
  /** A view's duration, in seconds. */
  durationMax: 3600,
} as const;

/** Visitor, session and view ids: what the trackers make (UUIDs) and what the collector hands back. */
export const TRACKER_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * A view's path: a route's template (`/org/$orgId/c/$channelId`, `/c/[channelId]`) or a flow's step, never an address
 * with its ids.
 */
export const TRACKER_PATH = /^\/[A-Za-z0-9/_$[\].:-]{0,199}$/;

/** The UTM fields a view carries apart (the collector reads them as the visit's campaign). */
export interface UtmParams {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
}

export const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

/** The phone app's fields on a view (and its platform on an event). */
export interface DeviceFields {
  platform?: "ios" | "android";
  osVersion?: string;
  appVersion?: string;
  deviceModel?: string;
}

/** A view of a page (web) or a screen (phone): `e`. */
export interface ViewBody extends DeviceFields {
  visitorId: string;
  sessionId: string;
  pageViewId: string;
  path: string;
  hostname?: string;
  /** Fixed per screen (its template): a page's own title can hold what someone wrote, a channel's name. */
  title: string;
  /** Where the visit came from, outside this site: its origin and path only. */
  referrer: string;
  /** The address's `utm_*` part only (`?utm_source=…`), else empty. */
  queryString: string;
  screenWidth: number;
  screenHeight: number;
  utmParams?: UtmParams;
}

/** An event: `ce`. */
export interface EventBody {
  visitorId: string;
  sessionId: string;
  eventName: AnalyticsEvent;
  properties?: AnalyticsProps;
  /** The view it happened on. */
  path: string;
  hostname?: string;
  title: string;
  queryString?: string;
  platform?: "ios" | "android";
}

/** The signed-in person: `i`. The app says only its visitor; the server adds who is signed in. */
export interface IdentifyBody {
  visitorId: string;
}

/**
 * The collector's answer to `i`: the visitor it keeps for this person (another device's, merged), and whether the
 * visit starts a session of its own (it was someone else's).
 */
export interface IdentifyAnswer {
  visitorId?: string;
  resetSession?: boolean;
}

/** How long a view lasted: `b`. */
export interface DurationBody {
  pageViewId: string;
  /** Seconds, 1 to `TRACKER_LIMITS.durationMax`. */
  duration: number;
  scrollDepth?: number;
  clickCount?: number;
}

/** A visit coming back after a while, its session still on: `h`. */
export interface HeartbeatBody {
  visitorId: string;
  sessionId: string;
}

/**
 * Clicks and heatmaps (ADR 0295): what the web app's pages say about how they are used. A page is its route's template
 * on the app's origin (`https://app.example.com/org/$orgId/c/$channelId`), never an address with its ids.
 */
export type FrictionSignalType = "rage_click" | "dead_click" | "back_nav" | "form_abandon";

/**
 * Friction on a page: three or more fast clicks on one thing (`rage_click`), a click on something that promised an
 * action and did nothing (`dead_click`), the back button (`back_nav`, `detail` the page it led to), a form filled in
 * and left (`form_abandon`, `count` its fields).
 */
export interface FrictionSignal {
  type: FrictionSignalType;
  ts: number;
  url: string;
  selector?: string;
  /** The element's label, only when it is the app's own words (`isClickLabel`). */
  text?: string;
  count?: number;
  detail?: string;
}

/** A click: the element it means, and for the heatmaps where in it, which of its selector's matches, the page's px. */
export interface PageClick {
  ts: number;
  url: string;
  selector: string;
  text?: string;
  tag: string;
  /** A link's page, as a template on the app's origin. */
  href?: string;
  interactive: boolean;
  /** Inside the element, 0 to 1. */
  rx?: number;
  ry?: number;
  /** Which of the elements sharing `selector` it was. */
  nth?: number;
  px?: number;
  py?: number;
  /** The viewport's width. */
  vw?: number;
}

/** A page shown. */
export interface PageShown {
  ts: number;
  url: string;
  vw?: number;
}

/** How far down a page was read, when it was left or hidden. */
export interface PageScroll {
  ts: number;
  url: string;
  depth: number;
  height: number;
  vw: number;
  vh: number;
}

/** Once a page load: `r/init`. */
export interface SignalsStartBody {
  sid: string;
  vid: string;
  url: string;
}

/** What the collector takes: friction signals at all, clicks and pages, and the heatmaps' positions and captures. */
export interface SignalsStartAnswer {
  signals: boolean;
  clicks: boolean;
  heatmaps: boolean;
}

/** A batch: `r/signals`. */
export interface SignalsBody {
  sid: string;
  vid: string;
  signals: FrictionSignal[];
  clicks?: PageClick[];
  views?: PageShown[];
  scrolls?: PageScroll[];
}

/** The collector asks for a capture of a page (`r/snapshot`), at most now and then. */
export interface SignalsAnswer {
  snapshot?: { url: string };
}

/** A page capture's fields beside its file (`r/snapshot`): whose, which page, the viewport and the page's height. */
export interface PageCaptureMeta {
  sid: string;
  vid: string;
  url: string;
  vw: number;
  vh: number;
  height: number;
}

/** What the server takes of clicks and captures, at most. */
export const CLICK_LIMITS = {
  /** A batch's body. */
  bodyBytes: 64 * 1024,
  signalsPerBatch: 50,
  /** Clicks, pages and scrolls per batch, each. */
  clicksPerBatch: 25,
  /** A page capture's file, gzip. */
  captureBytes: 3 * 1024 * 1024,
  /** The same file unzipped: the server reads every capture through, and takes none larger. */
  captureRawBytes: 12 * 1024 * 1024,
  url: 500,
  selector: 300,
  /** A click's label. */
  label: 40,
  labelWords: 5,
  detail: 200,
  viewport: 10_000,
  pagePx: 1_000_000,
} as const;

/** A page: http(s), the app's host, a template's path, no query or fragment. */
export const PAGE_URL = /^https?:\/\/[A-Za-z0-9.-]{1,253}(:\d{1,5})?\/[A-Za-z0-9/_$[\].:-]{0,199}$/;

/**
 * Whether a label reads as a control's name ("Close", "See plans") and not as data: short, few words, no e-mail,
 * fewer than 4 digits. The app sends only its own words besides (`catalogWords`, ADR 0295); the server checks both
 * again.
 */
export function isClickLabel(text: string): boolean {
  if (!text || text.length > CLICK_LIMITS.label) return false;
  if (text.split(/\s+/).length > CLICK_LIMITS.labelWords) return false;
  if (/\S@\S/.test(text)) return false;
  return (text.match(/\d/g)?.length ?? 0) < 4;
}

/**
 * The app's own words, from its catalogs of strings (one i18n bundle each): every string as the screens show it, but
 * those with a placeholder or markup, never shown as written (what fills them may be anyone's). The only words a click
 * may name or a page capture may show (ADR 0295), for the web app and the server alike.
 */
export function catalogWords(bundles: readonly unknown[], into = new Set<string>()): Set<string> {
  const walk = (node: unknown) => {
    if (typeof node === "string") {
      if (node.includes("{{") || node.includes("<")) return;
      const said = node.replace(/\s+/g, " ").trim();
      if (said) into.add(said);
    } else if (node && typeof node === "object") for (const child of Object.values(node)) walk(child);
  };
  for (const bundle of bundles) walk(bundle);
  return into;
}

export interface TrackerBodies {
  e: ViewBody;
  ce: EventBody;
  i: IdentifyBody;
  b: DurationBody;
  h: HeartbeatBody;
  "r/init": SignalsStartBody;
  "r/signals": SignalsBody;
}

/** Posts one call to the app's server: the answer's JSON (what `i` reads), or null. Rejects when it didn't get there. */
export type TrackerSend = <C extends TrackerCall>(call: C, body: TrackerBodies[C]) => Promise<unknown>;

/** Posts a page capture (`r/snapshot`): its fields and its gzip file. Rejects when it didn't get there. */
export type TrackerCapture = (meta: PageCaptureMeta, file: Blob) => Promise<unknown>;

/** The `utm_*` part of an address's query (`?a=1&utm_source=x` → `?utm_source=x`), else "". */
export function utmQuery(search: string): string {
  const all = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const key of UTM_KEYS) {
    const value = all.get(key);
    if (value) kept.set(key, value);
  }
  const text = kept.toString();
  return text ? `?${text}` : "";
}

/** The UTM fields of an address's query, or null: none. */
export function utmParamsOf(search: string): UtmParams | null {
  const all = new URLSearchParams(search);
  const found: UtmParams = {};
  for (const key of UTM_KEYS) {
    const value = all.get(key);
    if (value) found[key] = value;
  }
  return Object.keys(found).length > 0 ? found : null;
}

/** A referrer's origin and path, without its query or fragment (where tokens ride); "" for none or a bad one. */
export function cleanReferrer(referrer: string): string {
  if (!referrer) return "";
  try {
    const url = new URL(referrer);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return `${url.origin}${url.pathname}`.slice(0, TRACKER_LIMITS.referrer);
  } catch {
    return "";
  }
}

/** A new id: a UUID, from the platform's random source where there is one. */
export function newTrackerId(): string {
  const native = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID;
  if (native) return native.call((globalThis as { crypto?: unknown }).crypto);
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}
