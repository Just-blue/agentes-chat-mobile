/**
 * Clicks and heatmaps on the web (ADR 0295), beside the tracker's views and run by the web tracker (`../web`): once a
 * page load it asks the server what its collector takes (`r/init`), then sends each page's clicks, the pages shown,
 * friction (rage and dead clicks, the back button, forms left) and, with the heatmaps on, where clicks landed, how far
 * pages were read and, when the collector asks, one capture of the page (`r/snapshot`, `./capture`). Everything goes
 * to the app's own server, never anywhere else.
 */
import { CLICK_LIMITS, type SignalsStartAnswer, type TrackerCapture, type TrackerSend } from "../protocol";
import { captureFile, captureOnce, gzip, whenIdle } from "./capture";
import { pageHeight, SignalCollector } from "./collector";
import { backoff, failureOutcome, SignalQueue } from "./queue";

export interface ClickTrackerOptions {
  send: TrackerSend;
  capture: TrackerCapture;
  /** The visitor and the session, the tracker's own. */
  ids(): { sid: string; vid: string };
  /** Whether a text is the app's own words (its catalog of strings): only those leave the page. */
  known(text: string): boolean;
  /** A path on this site: its route's template, or null. */
  template(pathname: string): string | null;
  /** This site's origin: a page is its template on it. */
  origin: string;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

export interface ClickTracker {
  /** A page on screen: its route's template, as the tracker's view says it. */
  view(path: string): void;
  /** The tab is hidden: how far the page was read, and what waits, go now. */
  hidden(): void;
  /** The page is going. */
  pageHide(): void;
  stop(): void;
}

/** `r/init` tried this many times when the server couldn't answer. */
const INIT_ATTEMPTS = 3;

const viewportWidth = () => Math.round(innerWidth);

export function createClickTracker(o: ClickTrackerOptions): ClickTracker {
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = o.clearTimer ?? ((timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  let page: string | null = null;
  let started = false;
  let stopped = false;
  let heatmaps = false;
  let snapping = false;
  const snapped = new Set<string>();

  const queue = new SignalQueue({ send: (body) => o.send("r/signals", body), ids: o.ids, setTimer, clearTimer });
  const collector = new SignalCollector({
    now,
    page: () => page,
    known: o.known,
    template: o.template,
    signal: (s) => queue.add(s),
    click: (c) => queue.addClick(c),
    scroll: (s) => queue.addScroll(s),
  });
  queue.onSnapshot = (want) => void capture(want);

  function shutdown() {
    stopped = true;
    collector.stop();
    queue.disable();
  }

  async function init(attempt: number): Promise<void> {
    if (stopped || !page) return;
    let answer: unknown;
    try {
      answer = await o.send("r/init", { ...o.ids(), url: page });
    } catch (error) {
      if (stopped) return;
      if (failureOutcome(error) === "retry" && attempt < INIT_ATTEMPTS) {
        setTimer(() => void init(attempt + 1), backoff(attempt));
        return;
      }
      shutdown();
      return;
    }
    if (stopped) return;
    const said = (answer ?? {}) as Partial<SignalsStartAnswer>;
    const signals = said.signals === true;
    const clicks = signals && said.clicks === true;
    heatmaps = clicks && said.heatmaps === true;
    queue.release(signals, clicks, heatmaps);
    if (!signals) shutdown();
  }

  /**
   * The collector asked for a capture of `want`: taken once a page load, only while the person is still on it, at an
   * idle moment. One that fails isn't tried again here (the collector asks another visit).
   */
  async function capture(want: string): Promise<void> {
    const here = () => !stopped && page === want;
    if (!heatmaps || snapping || snapped.has(want) || !here()) return;
    snapping = true;
    snapped.add(want);
    try {
      await whenIdle();
      if (!here()) return;
      const events = await captureOnce(here);
      if (!events) return;
      const vw = viewportWidth();
      const vh = Math.round(innerHeight);
      const height = Math.max(pageHeight(), vh);
      const scrubbed = captureFile(want, events, now(), vw, height, o.known);
      if (!scrubbed) return;
      const json = JSON.stringify(scrubbed);
      if (json.length > CLICK_LIMITS.captureRawBytes) return;
      const file = await gzip(json);
      if (!file || file.size > CLICK_LIMITS.captureBytes) return;
      await o.capture({ ...o.ids(), url: want, vw, vh, height }, file);
    } catch {
      // A capture is a nicety: none this time.
    } finally {
      snapping = false;
    }
  }

  return {
    view(path) {
      if (stopped) return;
      const url = `${o.origin}${path}`;
      if (url === page || url.length > CLICK_LIMITS.url) return;
      const left = page;
      page = url;
      if (!started) {
        started = true;
        collector.start();
        queue.addView({ ts: now(), url, vw: viewportWidth() });
        void init(1);
        return;
      }
      collector.navigated(url, left);
      queue.addView({ ts: now(), url, vw: viewportWidth() });
    },
    hidden() {
      if (stopped || !started) return;
      collector.reportScroll();
      queue.beacon();
    },
    pageHide() {
      if (stopped || !started) return;
      collector.pageHide();
      queue.beacon();
    },
    stop: shutdown,
  };
}
