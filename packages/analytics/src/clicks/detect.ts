/**
 * Friction detectors (ADR 0295), free of the DOM so tests drive them with plain numbers; `./collector` feeds them real
 * clicks and reports what they decide.
 */

export interface ClickPoint {
  x: number;
  y: number;
  ts: number;
  /** The clicked element's identity (one key per DOM node): a burst on one button counts even if the mouse drifts. */
  target: string;
}

/**
 * A rage click: `RAGE_MIN_CLICKS` clicks on the same element (or within `RAGE_RADIUS_PX` of the first) inside
 * `RAGE_WINDOW_MS`; once it is one, the burst goes on while clicks keep coming less than `RAGE_WINDOW_MS` apart. Only
 * clicks on elements that promise something are fed, so selecting text with a triple click is none.
 */
export const RAGE_MIN_CLICKS = 3;
export const RAGE_WINDOW_MS = 1000;
export const RAGE_RADIUS_PX = 30;

export interface RageBurst {
  first: ClickPoint;
  count: number;
  lastTs: number;
  /** The burst's last click, so a burst too slow to be rage slides forward. */
  last: ClickPoint;
}

/**
 * Takes clicks in order. A finished burst (with its final count) comes out of `onClick` of the next unrelated click,
 * of `interrupt()`, or of `flush(now)` once its window passed.
 */
export class RageDetector {
  private burst: RageBurst | null = null;

  onClick(c: ClickPoint): { finished: RageBurst | null } {
    const b = this.burst;
    if (b && c.ts - b.lastTs <= RAGE_WINDOW_MS && near(b.first, c)) {
      if (b.count >= RAGE_MIN_CLICKS || c.ts - b.first.ts <= RAGE_WINDOW_MS) {
        b.count++;
        b.lastTs = c.ts;
        b.last = c;
        return { finished: null };
      }
      // Steady clicking slower than the window: again from the click before (two clicks so far).
      this.burst = { first: b.last, count: 2, lastTs: c.ts, last: c };
      return { finished: null };
    }
    const finished = b && b.count >= RAGE_MIN_CLICKS ? b : null;
    this.burst = { first: c, count: 1, lastTs: c.ts, last: c };
    return { finished };
  }

  /** A click that can't be rage (text, a background, a field) ends the burst. */
  interrupt(): RageBurst | null {
    const b = this.burst;
    this.burst = null;
    return b && b.count >= RAGE_MIN_CLICKS ? b : null;
  }

  /** The burst that ended (quiet for its window) before `now`, when it was rage. */
  flush(now: number): RageBurst | null {
    const b = this.burst;
    if (!b || now - b.lastTs <= RAGE_WINDOW_MS) return null;
    this.burst = null;
    return b.count >= RAGE_MIN_CLICKS ? b : null;
  }

  /** The burst's clicks so far (a rage burst is not also a dead click). */
  currentCount(): number {
    return this.burst?.count ?? 0;
  }
}

function near(a: ClickPoint, b: ClickPoint): boolean {
  if (a.target && a.target === b.target) return true;
  return Math.abs(a.x - b.x) <= RAGE_RADIUS_PX && Math.abs(a.y - b.y) <= RAGE_RADIUS_PX;
}

/** How long after a click something must happen for it not to be dead. */
export const DEAD_CLICK_WAIT_MS = 500;

export interface ClickTargetFacts {
  /** The clicked element's tag, lowercase. */
  tag: string;
  /** The element or one around it is a link, a button, a `[role=button]`… */
  insideInteractive: boolean;
  /** Fields, selects, labels, editable text: a click there focuses, nothing more to expect. */
  isFormField: boolean;
  /** Its cursor is a pointer: the page says it can be clicked. */
  pointerCursor: boolean;
  /** Text is selected after the click (someone selecting, not clicking). */
  hasSelection: boolean;
}

/** A click can only be dead on an element that promised something: interactive, or with a pointer cursor. */
export function isDeadClickCandidate(f: ClickTargetFacts): boolean {
  if (f.isFormField || f.hasSelection) return false;
  if (f.tag === "html" || f.tag === "body") return false;
  return f.insideInteractive || f.pointerCursor;
}

export interface AfterClickReaction {
  /** Changes to the page within the wait. */
  mutations: number;
  urlChanged: boolean;
  scrolled: boolean;
  focusChanged: boolean;
  /** The page is going (a navigation or a download started). */
  unloading: boolean;
}

/** Nothing answered within `DEAD_CLICK_WAIT_MS`: the click was dead. */
export function isDeadClick(r: AfterClickReaction): boolean {
  return r.mutations === 0 && !r.urlChanged && !r.scrolled && !r.focusChanged && !r.unloading;
}

/** More elements than this sharing a selector, with labels that differ, are a list's items (one name per row). */
const LIST_MIN = 3;

/** A list's item: its label is data (one name per row), where one "Edit" per row would be a control. */
export function isListItem(label: string, peerLabels: string[]): boolean {
  return peerLabels.length > LIST_MIN && peerLabels.some((l) => l !== label);
}
