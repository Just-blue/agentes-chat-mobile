/**
 * Clicks and signals on their way (ADR 0295): a batch to the app's server every `SIGNAL_FLUSH_MS` (or once one is
 * full), the rest at once when the page hides (the app's send keeps going as the page closes). A page in a rage loop
 * is no request loop: at most `MAX_PER_PAGE` signals a page load, identical ones within `DEDUPE_MS` folded, and each
 * kind with its own batch size and cap. Clicks, pages and scrolls go only once `r/init` said the collector takes them,
 * positions and widths and scrolls only with its heatmaps on. An answer may ask for a page capture (`onSnapshot`).
 */
import {
  CLICK_LIMITS,
  type FrictionSignal,
  type PageClick,
  type PageScroll,
  type PageShown,
  type SignalsAnswer,
  type SignalsBody,
} from "../protocol";

export const SIGNAL_FLUSH_MS = 5_000;
export const MAX_PER_PAGE = 200;
export const MAX_CLICKS_PER_PAGE = 300;
const MAX_VIEWS_PER_PAGE = 50;
const MAX_QUEUED = 500;
const DEDUPE_MS = 2_000;
const BASE_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 60_000;

/** What an answer means for the queue: `ok` sent, `drop` this batch is no good, `off` no more this page, `retry` later. */
export type Outcome = "ok" | "drop" | "off" | "retry";

/** A status as the queue reads it: 2xx sent, 401/403 off, other 4xx dropped, the rest (5xx, no answer) later. */
export function outcomeOf(status: number): Outcome {
  if (status >= 200 && status < 300) return "ok";
  if (status === 401 || status === 403) return "off";
  if (status >= 400 && status < 500 && status !== 408) return "drop";
  return "retry";
}

/** A send's failure as the queue reads it: the server's status when it answered, else later. */
export function failureOutcome(error: unknown): Outcome {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? outcomeOf(status) : "retry";
}

export const backoff = (failures: number) => Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.max(0, failures - 1));

export interface QueueHome {
  /** Posts a batch (`r/signals`): the answer's JSON, or null; rejects as the app's send does. */
  send(body: SignalsBody): Promise<unknown>;
  ids(): { sid: string; vid: string };
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

/** A click without its heatmap data (heatmaps off). */
function withoutPosition(c: PageClick): PageClick {
  const out = { ...c };
  delete out.rx;
  delete out.ry;
  delete out.nth;
  delete out.px;
  delete out.py;
  delete out.vw;
  return out;
}

export class SignalQueue {
  private queue: FrictionSignal[] = [];
  private clicks: PageClick[] = [];
  private views: PageShown[] = [];
  private scrolls: PageScroll[] = [];
  private timer: unknown = null;
  private sentThisPage = 0;
  private clicksThisPage = 0;
  private viewsThisPage = 0;
  private scrollsThisPage = 0;
  private failures = 0;
  private busy = false;
  private last = new Map<string, number>();
  /** The server said no: nothing more this page load. */
  disabled = false;
  /** `r/init` hasn't answered: collecting, sending nothing. */
  held = true;
  /** Clicks and pages on (`r/init` decides; collected while held, dropped if it says no). */
  private clicksOn = true;
  /** Heatmaps on (`r/init` too): without them, no positions, no widths, no scrolls. */
  private heatmapsOn = true;
  /** The collector asked for a capture of this page. */
  onSnapshot: ((url: string) => void) | null = null;

  constructor(private readonly home: QueueHome) {}

  add(s: FrictionSignal): void {
    if (this.disabled || this.sentThisPage + this.queue.length >= MAX_PER_PAGE) return;
    const key = `${s.type}|${s.url}|${s.selector ?? ""}|${s.detail ?? ""}`;
    const prev = this.last.get(key);
    if (prev !== undefined && s.ts - prev < DEDUPE_MS) return;
    this.last.set(key, s.ts);
    this.queue.push(s);
    if (this.queue.length > MAX_QUEUED) this.queue.shift();
    this.queued(this.queue.length >= CLICK_LIMITS.signalsPerBatch);
  }

  addClick(c: PageClick): void {
    if (this.disabled || !this.clicksOn || this.clicksThisPage + this.clicks.length >= MAX_CLICKS_PER_PAGE) return;
    this.clicks.push(this.heatmapsOn ? c : withoutPosition(c));
    this.queued(this.clicks.length >= CLICK_LIMITS.clicksPerBatch);
  }

  /** A page shown; the same one twice in a row counts once. */
  addView(v: PageShown): void {
    if (this.disabled || !this.clicksOn || this.viewsThisPage + this.views.length >= MAX_VIEWS_PER_PAGE) return;
    if (this.views.at(-1)?.url === v.url) return;
    this.views.push(this.heatmapsOn ? v : { ts: v.ts, url: v.url });
    this.queued(this.views.length >= CLICK_LIMITS.clicksPerBatch);
  }

  /** A page's deepest scroll (when it is left or hidden, so mostly in the last send). */
  addScroll(s: PageScroll): void {
    const full = this.scrollsThisPage + this.scrolls.length >= MAX_VIEWS_PER_PAGE;
    if (this.disabled || !this.clicksOn || !this.heatmapsOn || full) return;
    this.scrolls.push(s);
    this.queued(this.scrolls.length >= CLICK_LIMITS.clicksPerBatch);
  }

  private queued(full: boolean): void {
    if (this.held) return;
    if (full) this.schedule(0);
    else if (!this.timer) this.schedule(SIGNAL_FLUSH_MS);
  }

  /**
   * `r/init` answered: send (signals on) or drop everything (off); clicks and pages only with `clicks`, their heatmap
   * data only with `heatmaps` too.
   */
  release(enabled: boolean, clicks = false, heatmaps = false): void {
    this.held = false;
    if (!enabled) {
      this.disable();
      return;
    }
    if (!clicks) {
      this.clicksOn = false;
      this.clicks = [];
      this.views = [];
      this.scrolls = [];
    }
    if (clicks && !heatmaps) {
      this.heatmapsOn = false;
      this.clicks = this.clicks.map(withoutPosition);
      this.views = this.views.map((v) => ({ ts: v.ts, url: v.url }));
      this.scrolls = [];
    }
    if (this.size) this.schedule(0);
  }

  disable(): void {
    this.disabled = true;
    this.queue = [];
    this.clicks = [];
    this.views = [];
    this.scrolls = [];
    if (this.timer) this.home.clearTimer(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    if (this.timer) this.home.clearTimer(this.timer);
    this.timer = this.home.setTimer(() => {
      this.timer = null;
      void this.flush();
    }, ms);
  }

  /** The next send's worth of each kind (kept until it is sent). */
  private batch() {
    const signals = this.queue.slice(0, CLICK_LIMITS.signalsPerBatch);
    const clicks = this.clicks.slice(0, CLICK_LIMITS.clicksPerBatch);
    const views = this.views.slice(0, CLICK_LIMITS.clicksPerBatch);
    const scrolls = this.scrolls.slice(0, CLICK_LIMITS.clicksPerBatch);
    const body: SignalsBody = {
      ...this.home.ids(),
      signals,
      ...(clicks.length ? { clicks } : {}),
      ...(views.length ? { views } : {}),
      ...(scrolls.length ? { scrolls } : {}),
    };
    const sent = () => {
      this.queue.splice(0, signals.length);
      this.clicks.splice(0, clicks.length);
      this.views.splice(0, views.length);
      this.scrolls.splice(0, scrolls.length);
      this.sentThisPage += signals.length;
      this.clicksThisPage += clicks.length;
      this.viewsThisPage += views.length;
      this.scrollsThisPage += scrolls.length;
    };
    return { body, sent };
  }

  async flush(): Promise<void> {
    if (this.busy || this.held || this.disabled) return;
    this.busy = true;
    try {
      while (this.size && !this.disabled) {
        const { body, sent } = this.batch();
        let outcome: Outcome;
        let answer: unknown = null;
        try {
          answer = await this.home.send(body);
          outcome = "ok";
        } catch (error) {
          outcome = failureOutcome(error);
        }
        if (outcome === "ok" || outcome === "drop") {
          sent();
          this.failures = 0;
          const want = (answer as SignalsAnswer | null)?.snapshot?.url;
          if (typeof want === "string" && this.onSnapshot) this.onSnapshot(want);
          continue;
        }
        if (outcome === "off") {
          this.disable();
          return;
        }
        this.failures++;
        this.schedule(backoff(this.failures));
        return;
      }
    } finally {
      this.busy = false;
    }
  }

  /** The page hides: everything left goes now, without waiting for answers (a lost one loses a few signals). */
  beacon(): void {
    if (this.held || this.disabled || this.busy) return;
    while (this.size) {
      const { body, sent } = this.batch();
      void this.home.send(body).catch(() => undefined);
      sent();
    }
  }

  get size(): number {
    return this.queue.length + this.clicks.length + this.views.length + this.scrolls.length;
  }
}
