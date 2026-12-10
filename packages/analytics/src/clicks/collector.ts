/**
 * The page side of clicks and heatmaps (ADR 0295): passive listeners that turn clicks, the back button and forms into
 * clicks and friction signals (`./detect` decides what is a rage or a dead click). Nothing on the page is patched; the
 * observer a dead click needs runs for `DEAD_CLICK_WAIT_MS` after a candidate and is gone right after.
 *
 * What leaves the page: an element's short selector and tag, where in it a click landed, the page as its route's
 * template, and a label only when it is the app's own words (`known`: its catalog of strings), a short name of a link
 * or a button. Never what was typed, a field's text, a name in a list, a message, or a link's address with its ids;
 * nothing of a private area (`PRIVATE_AREAS`: messages, documents, editors) but its own selector and where in it it
 * was clicked (`shownElement`).
 */
import { CLICK_LIMITS, type FrictionSignal, isClickLabel, type PageClick, type PageScroll } from "../protocol";
import {
  type ClickTargetFacts,
  DEAD_CLICK_WAIT_MS,
  isDeadClick,
  isDeadClickCandidate,
  isListItem,
  RAGE_WINDOW_MS,
  RageDetector,
} from "./detect";
import { PRIVATE_AREAS } from "./scrub";

export interface CollectorHooks {
  now(): number;
  /** The page on screen (its template on the app's origin), or null before the first. */
  page(): string | null;
  /** Whether a text is the app's own words: only those leave the page. */
  known(text: string): boolean;
  /** A link on this site: its page's template, or null. */
  template(pathname: string): string | null;
  signal(s: FrictionSignal): void;
  click(c: PageClick): void;
  scroll(s: PageScroll): void;
}

const INTERACTIVE =
  'a[href],button,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="switch"],[role="option"],[onclick]';
/** Elements whose visible text is their name. */
const NAMED = 'a[href],button,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"]';
const FIELD = "input,textarea,select,label,option,[contenteditable],[contenteditable=true]";

/**
 * A short CSS path: up to 3 levels, stopping at an id made of plain words (one with a number or a record's id in it is
 * no id here). Class names with ids or hashes in them and state modifiers (`--active`, `is-open`) are left out, so one
 * element has one selector whatever its state. `query` escapes the parts for `querySelectorAll`.
 */
export function selectorOf(el: Element | null, query = false): string {
  const esc = (v: string) => (query && typeof CSS !== "undefined" && CSS.escape ? CSS.escape(v) : v);
  const parts: string[] = [];
  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 3 && cur.nodeType === 1; depth++) {
    const tag = cur.tagName.toLowerCase();
    if (tag === "html" || tag === "body") break;
    if (cur.id && /^[A-Za-z][A-Za-z_-]{0,40}$/.test(cur.id)) {
      parts.unshift(`${tag}#${esc(cur.id)}`);
      break;
    }
    const classes = (typeof cur.className === "string" ? cur.className : "")
      .split(/\s+/)
      .filter((c) => c && c.length < 40 && !/\d{3,}|^css-|^sc-|--|^is-|^has-/.test(c))
      .slice(0, 2);
    parts.unshift(tag + classes.map((c) => `.${esc(c)}`).join(""));
    cur = cur.parentElement;
  }
  return parts.join(" > ");
}

/** A link's or a button's visible text, else its aria-label or title; anything else, only those two. */
function nameOf(el: Element): string {
  const own = el.matches(NAMED) ? ((el as HTMLElement).innerText ?? el.textContent ?? "") : "";
  return (own.replace(/\s+/g, " ").trim() || el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
}

/** The elements sharing this one's selector, in the page's order (none when the browser refuses it). */
function peersOf(el: Element): ArrayLike<Element> {
  try {
    return document.querySelectorAll(selectorOf(el, true));
  } catch {
    return [];
  }
}

function peerNames(peers: ArrayLike<Element>): string[] {
  const out: string[] = [];
  for (let i = 0; i < peers.length && i < 20; i++) {
    const peer = peers[i];
    if (peer) out.push(nameOf(peer));
  }
  return out;
}

/** The most peers looked through for an element's place: past it the click has no `nth` (and no position). */
const MAX_NTH = 5000;
const round3 = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000;

/**
 * Where a pointer click landed, for the heatmaps, or null: a keyboard's click has no point, an element without a box
 * or not among its peers can't be placed.
 */
export function clickPosition(
  e: Pick<MouseEvent, "clientX" | "clientY" | "detail">,
  box: { left: number; top: number; width: number; height: number },
  nth: number,
  scroll: { x: number; y: number },
  vw: number,
): Pick<PageClick, "rx" | "ry" | "nth" | "px" | "py" | "vw"> | null {
  if (e.detail === 0 && e.clientX === 0 && e.clientY === 0) return null;
  if (nth < 0 || nth >= MAX_NTH || !(box.width > 0) || !(box.height > 0) || !(vw > 0)) return null;
  return {
    rx: round3((e.clientX - box.left) / box.width),
    ry: round3((e.clientY - box.top) / box.height),
    nth,
    px: Math.max(0, Math.round(e.clientX + scroll.x)),
    py: Math.max(0, Math.round(e.clientY + scroll.y)),
    vw: Math.round(vw),
  };
}

function indexIn(peers: ArrayLike<Element>, el: Element): number {
  for (let i = 0; i < peers.length && i < MAX_NTH; i++) if (peers[i] === el) return i;
  return -1;
}

/** The document's height: the larger of the root's and the body's. */
export function pageHeight(): number {
  return Math.max(document.documentElement?.scrollHeight ?? 0, document.body?.scrollHeight ?? 0);
}

function targetFacts(el: Element): ClickTargetFacts {
  let pointer = false;
  try {
    pointer = getComputedStyle(el).cursor === "pointer";
  } catch {
    pointer = false;
  }
  const sel = typeof getSelection === "function" ? getSelection() : null;
  return {
    tag: el.tagName.toLowerCase(),
    insideInteractive: !!el.closest(INTERACTIVE),
    isFormField: !!el.closest(FIELD),
    pointerCursor: pointer,
    hasSelection: !!sel && !sel.isCollapsed && sel.toString().trim().length > 0,
  };
}

/** The element a click means: the nearest interactive one around it, else the target itself. */
function clickedElement(target: EventTarget | null): Element | null {
  const el = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  if (!el) return null;
  return el.closest(INTERACTIVE) || el;
}

/**
 * The element a click is reported as: inside a private area, the outermost area itself. In one, ids and classes may be
 * made of someone's words (a heading's anchor in a message, a code block's language), and the page capture has only
 * the area's box to place the click on. What the click does (a dead click, a rage burst) is still judged on what was
 * clicked.
 */
export function shownElement(el: Element): Element {
  let shown = el;
  for (let cur = el.closest(PRIVATE_AREAS); cur; cur = cur.parentElement?.closest(PRIVATE_AREAS) ?? null) shown = cur;
  return shown;
}

export class SignalCollector {
  private rage = new RageDetector();
  private rageEl: Element | null = null;
  private rageTimer: ReturnType<typeof setTimeout> | null = null;
  private elKeys = new WeakMap<Element, string>();
  private elSeq = 0;
  /** Clicks on each element: one clicked again within the wait was no lone click (a burst, a double click). */
  private clickCounts = new WeakMap<Element, number>();
  /** The dead-click waits running, each with its observer, ended by `stop()`. */
  private waits = new Map<ReturnType<typeof setTimeout>, MutationObserver>();
  private unloading = false;
  private lastScroll = 0;
  private forms = new Map<HTMLFormElement, Set<string>>();
  /** The deepest point seen on this page (scroll offset and viewport), the one last reported, and the page's height. */
  private depth = 0;
  private reportedDepth = 0;
  private height = 0;
  /** The back button was pressed: the next page says so, with where it led (`back_nav`). */
  private backAt: number | null = null;
  private off: (() => void)[] = [];

  constructor(private readonly h: CollectorHooks) {}

  start(): void {
    this.measureScroll();
    const on = <K extends keyof WindowEventMap>(type: K, fn: (e: WindowEventMap[K]) => void) => {
      const opts = { capture: true, passive: true };
      window.addEventListener(type, fn as EventListener, opts);
      this.off.push(() => window.removeEventListener(type, fn as EventListener, opts));
    };
    on("click", (e) => this.onClick(e));
    on("scroll", (e) => {
      // Only the window's: a list scrolling inside the page changes nothing here (the app's views mostly do that).
      if (e.target !== document && e.target !== window) return;
      const now = this.h.now();
      if (now - this.lastScroll > 250) {
        this.lastScroll = now;
        this.measureScroll();
      }
    });
    on("popstate", () => {
      this.backAt = this.h.now();
    });
    on("input", (e) => this.onField(e.target));
    on("change", (e) => this.onField(e.target));
    on("submit", (e) => {
      if (e.target instanceof HTMLFormElement) this.forms.delete(e.target);
    });
    on("pageshow", () => {
      this.unloading = false;
    });
    try {
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      if (nav?.type === "back_forward") this.backAt = this.h.now();
    } catch {
      // No navigation timing.
    }
  }

  stop(): void {
    for (const f of this.off) f();
    this.off = [];
    if (this.rageTimer) clearTimeout(this.rageTimer);
    this.rageTimer = null;
    for (const [timer, observer] of this.waits) {
      clearTimeout(timer);
      observer.disconnect();
    }
    this.waits.clear();
  }

  /** The page is going (`pagehide`): what it leaves behind is reported before the queue's last send. */
  pageHide(): void {
    this.unloading = true;
    this.flushForms();
    this.flushRage(true);
    this.reportScroll();
  }

  /**
   * Another page is on screen (`url`, after `left`, the one before): the one before reports its depth, and a back
   * button pressed on the way says where it led.
   */
  navigated(url: string, left: string | null): void {
    if (left) this.reportScroll(left, false);
    this.depth = this.reportedDepth = this.height = 0;
    this.measureScroll();
    if (this.backAt !== null && left) {
      this.h.signal({ type: "back_nav", ts: this.backAt, url: left, detail: url });
    }
    this.backAt = null;
  }

  private measureScroll(): void {
    try {
      this.depth = Math.max(this.depth, Math.round(scrollY + innerHeight));
      this.height = Math.max(this.height, pageHeight());
    } catch {
      // No layout.
    }
  }

  /**
   * The page's deepest point, once deeper than the last report (a tab hidden and shown again is the same page). A
   * page that doesn't scroll, as the app's own views mostly don't (their lists scroll inside), says nothing.
   */
  reportScroll(url = this.h.page(), measure = true): void {
    if (!url) return;
    if (measure) this.measureScroll();
    let vh = 0;
    let vw = 0;
    try {
      vh = Math.round(innerHeight);
      vw = Math.round(innerWidth);
    } catch {
      return;
    }
    if (this.depth <= this.reportedDepth || this.height <= vh) return;
    this.reportedDepth = this.depth;
    this.h.scroll({ ts: this.h.now(), url, depth: Math.min(this.depth, this.height), height: this.height, vw, vh });
  }

  private emit(s: Omit<FrictionSignal, "ts" | "url"> & { ts?: number }): void {
    const url = this.h.page();
    if (url) this.h.signal({ ...s, ts: s.ts ?? this.h.now(), url });
  }

  private onClick(e: MouseEvent): void {
    const ts = this.h.now();
    const el = clickedElement(e.target);
    if (!el) return;
    const facts = targetFacts(el);
    const candidate = isDeadClickCandidate(facts);
    // For clicks a field (a checkbox, a select) is something to use, unlike for dead clicks.
    this.reportClick(shownElement(el), facts, candidate || facts.isFormField, ts, e);
    // Text, backgrounds and fields promise nothing: clicking them fast (selecting a paragraph) isn't friction.
    if (!candidate) {
      const ended = this.rage.interrupt();
      if (ended) this.reportRage(ended.count, ended.first.ts);
      return;
    }
    const selector = selectorOf(shownElement(el));
    this.clickCounts.set(el, (this.clickCounts.get(el) ?? 0) + 1);
    const r = this.rage.onClick({ x: e.clientX, y: e.clientY, ts, target: this.keyOf(el) });
    if (r.finished) this.reportRage(r.finished.count, r.finished.first.ts);
    if (this.rage.currentCount() === 1) this.rageEl = el;
    if (this.rageTimer) clearTimeout(this.rageTimer);
    this.rageTimer = setTimeout(() => this.flushRage(false), RAGE_WINDOW_MS + 50);
    if (this.rage.currentCount() === 1) this.watchDeadClick(el, selector, ts);
  }

  private reportClick(el: Element, facts: ClickTargetFacts, interactive: boolean, ts: number, e: MouseEvent): void {
    // Selecting text is reading, not clicking; the page itself names nothing.
    if (facts.hasSelection || facts.tag === "html" || facts.tag === "body") return;
    const url = this.h.page();
    const selector = selectorOf(el);
    if (!url || !selector) return;
    const peers = peersOf(el);
    const c: PageClick = { ts, url, selector, tag: el.tagName.toLowerCase(), interactive };
    const text = this.label(el, peers);
    if (text) c.text = text;
    const href = this.hrefOf(el);
    if (href) c.href = href;
    let pos: ReturnType<typeof clickPosition> = null;
    try {
      pos = clickPosition(e, el.getBoundingClientRect(), indexIn(peers, el), { x: scrollX, y: scrollY }, innerWidth);
    } catch {
      pos = null;
    }
    if (pos) Object.assign(c, pos);
    this.h.click(c);
  }

  /**
   * An element's label, or none: in a field or a private area, around a message or a document (a card that opens one
   * reads its words), a list's item, words that aren't a label or aren't the app's own.
   */
  private label(el: Element, peers: ArrayLike<Element> = peersOf(el)): string | undefined {
    if (el.closest(FIELD) || el.closest(PRIVATE_AREAS) || el.querySelector("[data-private]")) return undefined;
    const name = nameOf(el);
    if (!isClickLabel(name) || !this.h.known(name) || isListItem(name, peerNames(peers))) return undefined;
    return name;
  }

  /**
   * A link on this site: its page's template on this origin; elsewhere or in a private area (a link in a message),
   * nothing: whose page it is, and what someone linked to, is data.
   */
  private hrefOf(el: Element): string | undefined {
    const a = el.closest("a[href]") as HTMLAnchorElement | null;
    if (!a || a.closest(PRIVATE_AREAS)) return undefined;
    try {
      const target = new URL(a.href);
      if (target.origin !== location.origin) return undefined;
      const template = this.h.template(target.pathname);
      return template ? `${target.origin}${template}`.slice(0, CLICK_LIMITS.url) : undefined;
    } catch {
      return undefined;
    }
  }

  /** One key per DOM node: a list's items share a selector but are not the same button. */
  private keyOf(el: Element): string {
    let k = this.elKeys.get(el);
    if (!k) {
      k = String(++this.elSeq);
      this.elKeys.set(el, k);
    }
    return k;
  }

  private flushRage(force: boolean): void {
    const b = this.rage.flush(force ? Number.MAX_SAFE_INTEGER : this.h.now());
    if (b) this.reportRage(b.count, b.first.ts);
  }

  private reportRage(count: number, ts: number): void {
    const el = this.rageEl;
    const text = el ? this.label(el) : undefined;
    this.emit({
      type: "rage_click",
      ts,
      count,
      ...(el ? { selector: selectorOf(shownElement(el)) } : {}),
      ...(text ? { text } : {}),
    });
  }

  /** Only for candidates (`onClick`). */
  private watchDeadClick(el: Element, selector: string, ts: number): void {
    const hrefBefore = location.href;
    const scrollBefore = `${scrollX},${scrollY}`;
    const focusBefore = document.activeElement;
    const clicksBefore = this.clickCounts.get(el) ?? 0;
    let mutations = 0;
    let mo: MutationObserver;
    try {
      mo = new MutationObserver((list) => {
        mutations += list.length;
      });
      mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    } catch {
      return;
    }
    const timer = setTimeout(() => {
      this.waits.delete(timer);
      mo.disconnect();
      // Clicked again, or part of a rage burst: reported as one, not also as a dead click.
      if ((this.clickCounts.get(el) ?? 0) > clicksBefore || this.rage.currentCount() > 1) return;
      const dead = isDeadClick({
        mutations,
        urlChanged: location.href !== hrefBefore,
        scrolled: `${scrollX},${scrollY}` !== scrollBefore,
        focusChanged: document.activeElement !== focusBefore && document.activeElement !== el,
        unloading: this.unloading,
      });
      if (!dead) return;
      const text = this.label(el);
      this.emit({ type: "dead_click", ts, selector, ...(text ? { text } : {}) });
    }, DEAD_CLICK_WAIT_MS);
    this.waits.set(timer, mo);
  }

  private onField(target: EventTarget | null): void {
    if (!(target instanceof Element)) return;
    const form = target.closest("form");
    if (!form) return;
    const key = target.getAttribute("name") || target.id || selectorOf(target);
    let set = this.forms.get(form);
    if (!set) {
      set = new Set();
      this.forms.set(form, set);
    }
    set.add(key);
  }

  /** Forms filled in and never sent, when the page goes. */
  private flushForms(): void {
    for (const [form, fields] of this.forms) {
      if (!form.isConnected && fields.size === 0) continue;
      this.emit({ type: "form_abandon", selector: selectorOf(form), count: fields.size });
    }
    this.forms.clear();
  }
}
