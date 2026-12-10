import { describe, expect, test } from "bun:test";
import {
  captureFile,
  EVENT_FULL_SNAPSHOT,
  EVENT_META,
  idless,
  maskText,
  type RrEvent,
  scrubNode,
} from "../src/clicks/capture";
import { clickPosition } from "../src/clicks/collector";
import {
  DEAD_CLICK_WAIT_MS,
  isDeadClick,
  isDeadClickCandidate,
  isListItem,
  RAGE_WINDOW_MS,
  RageDetector,
} from "../src/clicks/detect";
import { backoff, failureOutcome, MAX_PER_PAGE, outcomeOf, SIGNAL_FLUSH_MS, SignalQueue } from "../src/clicks/queue";
import {
  CLICK_LIMITS,
  type FrictionSignal,
  isClickLabel,
  PAGE_URL,
  type PageClick,
  type SignalsBody,
} from "../src/protocol";
import { testClock } from "./helpers";

const PAGE = "https://app.example.com/org/$orgId/c/$channelId";

describe("rage clicks", () => {
  const at = (ts: number, target = "1", x = 10, y = 10) => ({ x, y, ts, target });

  test("three clicks on one element within the window are rage, reported once the burst ends", () => {
    const d = new RageDetector();
    expect(d.onClick(at(0)).finished).toBeNull();
    expect(d.onClick(at(200)).finished).toBeNull();
    expect(d.onClick(at(400)).finished).toBeNull();
    expect(d.onClick(at(600)).finished).toBeNull();
    expect(d.currentCount()).toBe(4);
    // Quiet for the window: done, with every click counted.
    expect(d.flush(600 + RAGE_WINDOW_MS)).toBeNull();
    expect(d.flush(601 + RAGE_WINDOW_MS)?.count).toBe(4);
    expect(d.currentCount()).toBe(0);
  });

  test("two clicks, a click elsewhere, or a click that can't be rage ends a burst that wasn't one", () => {
    const d = new RageDetector();
    d.onClick(at(0));
    d.onClick(at(100));
    expect(d.onClick(at(200, "2", 500, 500)).finished).toBeNull();
    d.onClick(at(300, "2", 500, 500));
    d.onClick(at(400, "2", 500, 500));
    expect(d.interrupt()?.count).toBe(3);
    expect(d.interrupt()).toBeNull();
  });

  test("the same element counts even when the mouse drifts; another element nearby counts too", () => {
    const d = new RageDetector();
    d.onClick(at(0, "1", 0, 0));
    d.onClick(at(100, "1", 200, 0));
    // Near the burst's first click.
    d.onClick(at(200, "3", 15, 5));
    expect(d.currentCount()).toBe(3);
  });

  test("steady clicking slower than the window is never rage", () => {
    const d = new RageDetector();
    for (let i = 0; i < 6; i++) expect(d.onClick(at(i * 900)).finished).toBeNull();
    expect(d.flush(10_000)).toBeNull();
  });
});

describe("dead clicks", () => {
  const facts = {
    tag: "button",
    insideInteractive: true,
    isFormField: false,
    pointerCursor: false,
    hasSelection: false,
  };
  const calm = { mutations: 0, urlChanged: false, scrolled: false, focusChanged: false, unloading: false };

  test("only an element that promised something can be dead: a field, a selection or the page itself can't", () => {
    expect(isDeadClickCandidate(facts)).toBe(true);
    expect(isDeadClickCandidate({ ...facts, tag: "div", insideInteractive: false, pointerCursor: true })).toBe(true);
    expect(isDeadClickCandidate({ ...facts, tag: "div", insideInteractive: false })).toBe(false);
    expect(isDeadClickCandidate({ ...facts, isFormField: true })).toBe(false);
    expect(isDeadClickCandidate({ ...facts, hasSelection: true })).toBe(false);
    expect(isDeadClickCandidate({ ...facts, tag: "body", pointerCursor: true })).toBe(false);
  });

  test(`dead when nothing answered within ${DEAD_CLICK_WAIT_MS} ms`, () => {
    expect(isDeadClick(calm)).toBe(true);
    expect(isDeadClick({ ...calm, mutations: 1 })).toBe(false);
    expect(isDeadClick({ ...calm, urlChanged: true })).toBe(false);
    expect(isDeadClick({ ...calm, scrolled: true })).toBe(false);
    expect(isDeadClick({ ...calm, focusChanged: true })).toBe(false);
    expect(isDeadClick({ ...calm, unloading: true })).toBe(false);
  });

  test("a list's items are rows with different labels; the same label on every row is a control", () => {
    expect(isListItem("Ana", ["Ana", "Bruno", "Carla", "Davi"])).toBe(true);
    expect(isListItem("Edit", ["Edit", "Edit", "Edit", "Edit"])).toBe(false);
    expect(isListItem("Ana", ["Ana", "Bruno", "Carla"])).toBe(false);
  });
});

describe("labels and pages", () => {
  test("a label is short, without an e-mail or a number's worth of digits", () => {
    expect(isClickLabel("Copy link")).toBe(true);
    expect(isClickLabel("Step 2 of 3")).toBe(true);
    expect(isClickLabel("")).toBe(false);
    expect(isClickLabel("x".repeat(CLICK_LIMITS.label + 1))).toBe(false);
    expect(isClickLabel("one two three four five six")).toBe(false);
    expect(isClickLabel("ana@example.com")).toBe(false);
    expect(isClickLabel("Call 5550100")).toBe(false);
  });

  test("a page is a route's template on an origin, never an address with a query or a fragment", () => {
    expect(PAGE_URL.test(PAGE)).toBe(true);
    expect(PAGE_URL.test("http://localhost:3000/")).toBe(true);
    expect(PAGE_URL.test(`${PAGE}?tab=files`)).toBe(false);
    expect(PAGE_URL.test(`${PAGE}#m-1`)).toBe(false);
    expect(PAGE_URL.test("https://app.example.com/search/ana%40example.com")).toBe(false);
    expect(PAGE_URL.test("javascript:alert(1)")).toBe(false);
  });

  test("where a pointer click landed: in its element, on the page, among its peers; a keyboard's has no point", () => {
    const box = { left: 100, top: 50, width: 200, height: 40 };
    expect(clickPosition({ clientX: 150, clientY: 60, detail: 1 }, box, 2, { x: 0, y: 300 }, 1440)).toEqual({
      rx: 0.25,
      ry: 0.25,
      nth: 2,
      px: 150,
      py: 360,
      vw: 1440,
    });
    expect(clickPosition({ clientX: 0, clientY: 0, detail: 0 }, box, 0, { x: 0, y: 0 }, 1440)).toBeNull();
    expect(
      clickPosition({ clientX: 150, clientY: 60, detail: 1 }, { ...box, width: 0 }, 0, { x: 0, y: 0 }, 1440),
    ).toBeNull();
    expect(clickPosition({ clientX: 150, clientY: 60, detail: 1 }, box, -1, { x: 0, y: 0 }, 1440)).toBeNull();
    // Outside its box (a pseudo-element): kept at its edge.
    expect(clickPosition({ clientX: 400, clientY: 60, detail: 1 }, box, 0, { x: 0, y: 0 }, 1440)?.rx).toBe(1);
  });
});

describe("the queue", () => {
  const ids = { sid: "session-0001", vid: "visitor-0001" };
  const click = (ts = 1, extra: Partial<PageClick> = {}): PageClick => ({
    ts,
    url: PAGE,
    selector: "button.composer__send",
    tag: "button",
    interactive: true,
    rx: 0.5,
    ry: 0.5,
    nth: 0,
    px: 10,
    py: 20,
    vw: 1440,
    ...extra,
  });
  const dead = (ts = 1, selector = "button.x"): FrictionSignal => ({ type: "dead_click", ts, url: PAGE, selector });

  /** A queue on a test clock, its server answering `answer()` (a function that throws is a failed send). */
  function world(answer: (body: SignalsBody) => unknown = () => null) {
    const clock = testClock();
    const sent: SignalsBody[] = [];
    const queue = new SignalQueue({
      send: async (body) => {
        sent.push(structuredClone(body));
        return answer(body);
      },
      ids: () => ids,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });
    /** Moves the clock and lets the sends' promises settle. */
    const pass = async (ms: number) => {
      clock.advance(ms);
      for (let i = 0; i < 10; i++) await Promise.resolve();
    };
    return { clock, sent, queue, pass };
  }

  test("nothing goes before r/init answers; then a batch, every few seconds", async () => {
    const w = world();
    w.queue.add(dead());
    w.queue.addClick(click());
    await w.pass(SIGNAL_FLUSH_MS * 2);
    expect(w.sent).toEqual([]);
    w.queue.release(true, true, true);
    await w.pass(0);
    expect(w.sent).toEqual([{ ...ids, signals: [dead()], clicks: [click()] }]);
    w.queue.add(dead(10_000, "button.y"));
    await w.pass(SIGNAL_FLUSH_MS - 1);
    expect(w.sent).toHaveLength(1);
    await w.pass(1);
    expect(w.sent[1]?.signals).toEqual([dead(10_000, "button.y")]);
  });

  test("signals off: everything collected is dropped and nothing more is kept", async () => {
    const w = world();
    w.queue.add(dead());
    w.queue.release(false);
    w.queue.add(dead(5));
    await w.pass(SIGNAL_FLUSH_MS);
    expect(w.sent).toEqual([]);
    expect(w.queue.size).toBe(0);
  });

  test("clicks off: signals only; heatmaps off: clicks without where they landed, no scrolls", async () => {
    const off = world();
    off.queue.addClick(click());
    off.queue.addView({ ts: 1, url: PAGE, vw: 1440 });
    off.queue.add(dead());
    off.queue.release(true, false, false);
    off.queue.addClick(click(2));
    await off.pass(0);
    expect(off.sent).toEqual([{ ...ids, signals: [dead()] }]);

    const plain = world();
    plain.queue.addClick(click());
    plain.queue.addView({ ts: 1, url: PAGE, vw: 1440 });
    plain.queue.addScroll({ ts: 1, url: PAGE, depth: 1800, height: 2400, vw: 1440, vh: 900 });
    plain.queue.release(true, true, false);
    plain.queue.addClick(click(2));
    await plain.pass(SIGNAL_FLUSH_MS);
    const bare = { url: PAGE, selector: "button.composer__send", tag: "button", interactive: true };
    expect(plain.sent.flatMap((b) => b.clicks ?? [])).toEqual([
      { ts: 1, ...bare },
      { ts: 2, ...bare },
    ]);
    expect(plain.sent[0]?.views).toEqual([{ ts: 1, url: PAGE }]);
    expect(plain.sent.some((b) => b.scrolls)).toBe(false);
  });

  test("the same signal within two seconds counts once, and a page load sends at most its cap", async () => {
    const w = world();
    w.queue.release(true, true, true);
    w.queue.add(dead(1));
    w.queue.add(dead(500));
    w.queue.add(dead(2_500));
    for (let i = 0; i < MAX_PER_PAGE + 50; i++) w.queue.add(dead(10_000 + i, `button.n${i}`));
    for (let i = 0; i < 20; i++) await w.pass(SIGNAL_FLUSH_MS);
    const all = w.sent.flatMap((b) => b.signals);
    expect(all.filter((s) => s.selector === "button.x").map((s) => s.ts)).toEqual([1, 2_500]);
    expect(all).toHaveLength(MAX_PER_PAGE);
    expect(Math.max(...w.sent.map((b) => b.signals.length))).toBeLessThanOrEqual(CLICK_LIMITS.signalsPerBatch);
  });

  test("a full batch goes at once", async () => {
    const w = world();
    w.queue.release(true, true, true);
    for (let i = 0; i < CLICK_LIMITS.clicksPerBatch; i++) w.queue.addClick(click(i));
    await w.pass(0);
    expect(w.sent).toHaveLength(1);
    expect(w.sent[0]?.clicks).toHaveLength(CLICK_LIMITS.clicksPerBatch);
  });

  test("answers: a 5xx tries again later, a 4xx drops the batch, a 401 or 403 stops the page load", async () => {
    expect([200, 204, 401, 403, 400, 422, 408, 429, 500, 503].map(outcomeOf)).toEqual([
      "ok",
      "ok",
      "off",
      "off",
      "drop",
      "drop",
      "retry",
      "drop",
      "retry",
      "retry",
    ]);
    expect(failureOutcome(Object.assign(new Error("x"), { status: 403 }))).toBe("off");
    expect(failureOutcome(new TypeError("offline"))).toBe("retry");
    expect([1, 2, 3, 10].map(backoff)).toEqual([2_000, 4_000, 8_000, 60_000]);

    let fail: number | null = 503;
    const w = world(() => {
      if (fail) throw Object.assign(new Error("no"), { status: fail });
      return null;
    });
    w.queue.add(dead());
    w.queue.release(true, true, true);
    await w.pass(0);
    expect(w.sent).toHaveLength(1);
    fail = null;
    await w.pass(backoff(1));
    expect(w.sent).toHaveLength(2);
    expect(w.queue.size).toBe(0);

    fail = 422;
    w.queue.add(dead(9_000, "button.z"));
    await w.pass(SIGNAL_FLUSH_MS);
    expect(w.queue.size).toBe(0);
    fail = 403;
    w.queue.add(dead(20_000, "button.w"));
    await w.pass(SIGNAL_FLUSH_MS);
    expect(w.queue.disabled).toBe(true);
    w.queue.add(dead(30_000, "button.v"));
    await w.pass(SIGNAL_FLUSH_MS * 4);
    expect(w.sent).toHaveLength(4);
  });

  test("the collector's ask for a capture reaches onSnapshot", async () => {
    const w = world(() => ({ snapshot: { url: PAGE } }));
    const asked: string[] = [];
    w.queue.onSnapshot = (url) => asked.push(url);
    w.queue.addClick(click());
    w.queue.release(true, true, true);
    await w.pass(0);
    expect(asked).toEqual([PAGE]);
  });

  test("the page hiding sends everything left at once, without waiting", async () => {
    const w = world(() => new Promise(() => undefined));
    w.queue.release(true, true, true);
    for (let i = 0; i < CLICK_LIMITS.signalsPerBatch + 5; i++) w.queue.add(dead(i * 3_000, `button.n${i}`));
    w.queue.beacon();
    expect(w.sent.map((b) => b.signals.length)).toEqual([CLICK_LIMITS.signalsPerBatch, 5]);
    expect(w.queue.size).toBe(0);
  });
});

describe("page captures", () => {
  /** A serialized node, as far as the scrub reads it. */
  type N = {
    type: number;
    tagName?: string;
    attributes?: Record<string, unknown>;
    textContent?: string;
    isStyle?: boolean;
    childNodes?: N[];
  };
  const known = (text: string) => ["Send", "Copy link", "Channels"].includes(text);

  test("a text that is the app's own stays; anything else becomes asterisks of its length", () => {
    expect(maskText("Send", known)).toBe("Send");
    expect(maskText("  Copy   link ", known)).toBe("  Copy   link ");
    expect(maskText("Hi Ana, the deal closed", known)).toBe("** **** *** **** ******");
    expect(maskText("   ", known)).toBe("   ");
  });

  test("record ids in attributes become :id", () => {
    expect(idless("msg-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed")).toBe("msg-:id");
    expect(idless("row 01HZX3K8P2Q9R7T5V4W6Y8Z0AB")).toBe("row :id");
    expect(idless("composer-input")).toBe("composer-input");
  });

  test("a capture keeps the layout and the app's words: other text masked, links and sources dropped, ids hidden", () => {
    const node: N = {
      type: 0,
      childNodes: [
        {
          type: 2,
          tagName: "a",
          attributes: {
            href: "https://app.example.com/org/8f1c/c/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
            title: "Ana Souza",
            class: "sidebar__item",
            "data-channel": "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
          },
          childNodes: [{ type: 3, textContent: "Ana Souza" }],
        },
        {
          type: 2,
          tagName: "button",
          attributes: { "aria-label": "Copy link", style: "background: url(https://cdn.example/a.png) no-repeat" },
          childNodes: [{ type: 3, textContent: "Send" }],
        },
        {
          type: 2,
          tagName: "svg",
          attributes: {},
          childNodes: [{ type: 2, tagName: "use", attributes: { href: "#i-send" } }],
        },
        {
          type: 2,
          tagName: "style",
          attributes: {},
          childNodes: [{ type: 3, isStyle: true, textContent: ".a{color:red}" }],
        },
      ],
    };
    const events: RrEvent[] = [
      {
        type: EVENT_META,
        timestamp: 1,
        data: { href: "https://app.example.com/org/8f1c/c/1b9d?x=1", width: 1440, height: 900 },
      },
      { type: EVENT_FULL_SNAPSHOT, timestamp: 1, data: { node, initialOffset: { top: 0, left: 0 } } },
    ];
    const file = captureFile(PAGE, events, 42, 1440.4, 2400.6, known);
    expect(file).toMatchObject({ v: 1, url: PAGE, takenAt: 42, width: 1440, height: 2401 });
    const [meta, full] = file.events as [RrEvent, RrEvent];
    expect((meta.data as { href: string }).href).toBe(PAGE);
    const out = (full.data as { node: N }).node;
    const [link, button, svg, style] = out.childNodes ?? [];
    expect(link?.attributes).toEqual({ title: "*** *****", class: "sidebar__item", "data-channel": ":id" });
    expect(link?.childNodes?.[0]?.textContent).toBe("*** *****");
    expect(button?.attributes).toEqual({ "aria-label": "Copy link", style: "background: none no-repeat" });
    expect(button?.childNodes?.[0]?.textContent).toBe("Send");
    expect(svg?.childNodes?.[0]?.attributes).toEqual({ href: "#i-send" });
    expect(style?.childNodes?.[0]?.textContent).toBe(".a{color:red}");
    // The events given are left as they were.
    expect(((events[0] as RrEvent).data as { href: string }).href).toContain("?x=1");
  });

  test("scrubNode leaves nothing that isn't the app's own under any depth", () => {
    let deep: N = { type: 3, textContent: "secret plan" };
    for (let i = 0; i < 50; i++) {
      deep = { type: 2, tagName: "div", attributes: { placeholder: "Search Ana" }, childNodes: [deep] };
    }
    scrubNode(deep, known);
    expect(JSON.stringify(deep)).not.toMatch(/secret|Ana/);
  });
});
