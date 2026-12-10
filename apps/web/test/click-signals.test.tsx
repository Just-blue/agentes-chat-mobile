import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { SignalsBody, TrackerCall } from "@agenteschat/analytics";
import { type ClickTracker, createClickTracker } from "@agenteschat/analytics/web";
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import i18next from "i18next";
import { knownText, routeTemplate } from "../src/lib/analytics";

const PAGE = "/org/$orgId/c/$channelId";
const APP_WORDS = new Set(["Send", "Copy link", "Edit"]);

let tracker: ClickTracker | null = null;
afterEach(() => {
  tracker?.stop();
  tracker = null;
  document.body.innerHTML = "";
});

/** A click tracker on this page, its server answering r/init with `takes`; what it sent, by call. */
function world(takes = { signals: true, clicks: true, heatmaps: true }) {
  const sent: { call: TrackerCall; body: unknown }[] = [];
  tracker = createClickTracker({
    send: async (call, body) => {
      sent.push({ call, body: structuredClone(body) });
      return call === "r/init" ? takes : null;
    },
    capture: async () => null,
    ids: () => ({ sid: "session-0001", vid: "visitor-0001" }),
    known: (text) => APP_WORDS.has(text),
    template: (pathname) => (/^\/org\/[^/]+\/c\/[^/]+$/.test(pathname) ? PAGE : null),
    origin: location.origin,
  });
  const batches = () => sent.filter((s) => s.call === "r/signals").map((s) => s.body as SignalsBody);
  return {
    sent,
    tracker,
    batches,
    clicks: () => batches().flatMap((b) => b.clicks ?? []),
    signals: () => batches().flatMap((b) => b.signals),
  };
}

const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** A pointer's click at a point (`el.click()` is a keyboard's, at 0,0: every one would be "near" the last). */
function clickAt(selector: string, x: number, y: number, nth = 0) {
  const el = document.querySelectorAll(selector)[nth] as HTMLElement;
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y, detail: 1 }));
}

function html(markup: string) {
  document.body.innerHTML = markup;
}

describe("clicks on the web", () => {
  test("a click names its element by selector, with a label only when it is the app's own words", async () => {
    html(`
      <nav class="sidebar"><button class="sidebar__new is-active">Send</button></nav>
      <main class="chat"><button class="chat__member">Ana Souza</button></main>
    `);
    const w = world();
    w.tracker.view(PAGE);
    await settle();
    expect(w.sent[0]).toEqual({
      call: "r/init",
      body: { sid: "session-0001", vid: "visitor-0001", url: `${location.origin}${PAGE}` },
    });
    clickAt(".sidebar__new", 10, 10);
    clickAt(".chat__member", 400, 300);
    w.tracker.pageHide();
    const [send, member] = w.clicks();
    // The state class is no part of the element's name.
    expect(send).toMatchObject({ selector: "nav.sidebar > button.sidebar__new", text: "Send", tag: "button" });
    expect(member?.selector).toBe("main.chat > button.chat__member");
    expect(member).not.toHaveProperty("text");
    expect(JSON.stringify(w.sent)).not.toContain("Ana");
  });

  test("a list's rows never send their names, even the app's own words; a field's text never goes", async () => {
    html(`
      <ul class="list">${["Send", "Bruno", "Carla", "Davi", "Elis"].map((n) => `<li><button class="list__row">${n}</button></li>`).join("")}</ul>
      <ul class="rows">${[1, 2, 3, 4, 5].map(() => `<li><button class="rows__edit">Edit</button></li>`).join("")}</ul>
      <form><label class="field">Edit<input name="q" value="ana@example.com"></label></form>
    `);
    const w = world();
    w.tracker.view(PAGE);
    await settle();
    clickAt(".list__row", 10, 10);
    clickAt(".rows__edit", 200, 200, 3);
    clickAt("input", 400, 400);
    w.tracker.pageHide();
    const [row, edit, field] = w.clicks();
    expect(row).not.toHaveProperty("text");
    expect(edit).toMatchObject({ text: "Edit" });
    expect(field).not.toHaveProperty("text");
    expect(JSON.stringify(w.sent)).not.toContain("ana@");
  });

  test("a link on this site says its page's template; one elsewhere says nothing of where", async () => {
    html(`
      <a class="go" href="/org/8f1c2a/c/1b9d6bcd">Copy link</a>
      <a class="out" href="https://elsewhere.example/ana">Copy link</a>
    `);
    // The test's page goes nowhere.
    const stay = (e: Event) => e.preventDefault();
    document.addEventListener("click", stay);
    const w = world();
    w.tracker.view(PAGE);
    await settle();
    clickAt(".go", 10, 10);
    clickAt(".out", 400, 400);
    document.removeEventListener("click", stay);
    w.tracker.pageHide();
    const [inside, outside] = w.clicks();
    expect(inside?.href).toBe(`${location.origin}${PAGE}`);
    expect(outside).not.toHaveProperty("href");
    expect(JSON.stringify(w.sent)).not.toMatch(/8f1c2a|1b9d6bcd|elsewhere/);
  });

  test("in a private area (a message, an editor) a click is the area's: no label, no link, nothing inside", async () => {
    html(`
      <div class="md" data-private=""><a class="in" href="/org/8f1c2a/c/1b9d6bcd">Copy link</a><button class="act">Edit</button><h2 id="h-quarterly-deal-terms">Quarterly deal terms</h2><pre><code class="language-secretlang">select</code></pre></div>
      <div class="editor" contenteditable="true"><button class="chip">Send</button></div>
      <button class="card"><div data-private="">Send</div></button>
    `);
    const stay = (e: Event) => e.preventDefault();
    document.addEventListener("click", stay);
    const w = world();
    w.tracker.view(PAGE);
    await settle();
    clickAt(".in", 10, 10);
    clickAt(".act", 200, 10);
    clickAt("h2", 300, 10);
    clickAt("code", 300, 60);
    clickAt(".chip", 400, 10);
    clickAt(".card", 500, 10);
    document.removeEventListener("click", stay);
    w.tracker.pageHide();
    const clicks = w.clicks();
    const areas = ["div.md", "div.md", "div.md", "div.md", "div.editor", "button.card"];
    expect(clicks.map((c) => c.selector)).toEqual(areas);
    expect(clicks.map((c) => c.tag)).toEqual(["div", "div", "div", "div", "div", "button"]);
    for (const click of clicks) {
      expect(click).not.toHaveProperty("text");
      expect(click).not.toHaveProperty("href");
    }
    expect(JSON.stringify(w.sent)).not.toMatch(/quarterly|secretlang|8f1c2a/i);
  });

  test("a list scrolling inside the page reads nothing of the layout; the window scrolling does", async () => {
    html(`<div class="list"></div>`);
    const root = document.documentElement;
    const own = Object.getOwnPropertyDescriptor(root, "scrollHeight");
    let reads = 0;
    Object.defineProperty(root, "scrollHeight", {
      configurable: true,
      get: () => {
        reads++;
        return 0;
      },
    });
    try {
      const w = world();
      w.tracker.view(PAGE);
      await settle();
      const before = reads;
      (document.querySelector(".list") as HTMLElement).dispatchEvent(new Event("scroll"));
      expect(reads).toBe(before);
      document.dispatchEvent(new Event("scroll"));
      expect(reads).toBeGreaterThan(before);
    } finally {
      if (own) Object.defineProperty(root, "scrollHeight", own);
      else Reflect.deleteProperty(root, "scrollHeight");
    }
  });

  test("a pointer click says where in its element and on the page it landed", async () => {
    html(`<button class="box">Send</button>`);
    const button = document.querySelector(".box") as HTMLElement;
    button.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 40 }) as DOMRect;
    const w = world();
    w.tracker.view(PAGE);
    await settle();
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 150, clientY: 70, detail: 1 }));
    w.tracker.pageHide();
    expect(w.clicks()[0]).toMatchObject({ rx: 0.25, ry: 0.5, nth: 0, px: 150, py: 70 });
  });

  test("three fast clicks on one button are one rage click; one that nothing answers is a dead click", async () => {
    html(`<button class="stuck">Send</button><button class="quiet">Copy link</button>`);
    const w = world();
    w.tracker.view(PAGE);
    await settle();
    for (let i = 0; i < 4; i++) clickAt(".stuck", 10 + i, 10);
    await settle(600);
    clickAt(".quiet", 500, 500);
    await settle(600);
    w.tracker.pageHide();
    const signals = w.signals();
    expect(signals.filter((s) => s.type === "rage_click")).toEqual([
      expect.objectContaining({ selector: "button.stuck", text: "Send", count: 4 }),
    ]);
    // The rage burst isn't also a dead click; the lone click that changed nothing is.
    expect(signals.filter((s) => s.type === "dead_click").map((s) => s.selector)).toEqual(["button.quiet"]);
  });

  test("a click that changes the page isn't dead", async () => {
    html(`<button class="opens">Send</button><div class="panel"></div>`);
    const w = world();
    w.tracker.view(PAGE);
    await settle();
    (document.querySelector(".opens") as HTMLElement).addEventListener("click", () => {
      (document.querySelector(".panel") as HTMLElement).textContent = "open";
    });
    clickAt(".opens", 10, 10);
    await settle(600);
    w.tracker.pageHide();
    expect(w.signals().filter((s) => s.type === "dead_click")).toEqual([]);
  });

  test("a form filled in and left says how many fields, never what they hold", async () => {
    html(`<form class="invite"><input name="email"><input name="role"></form>`);
    const w = world();
    w.tracker.view(PAGE);
    await settle();
    for (const input of document.querySelectorAll("input")) {
      input.value = "ana@example.com";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    w.tracker.pageHide();
    expect(w.signals()).toEqual([expect.objectContaining({ type: "form_abandon", selector: "form.invite", count: 2 })]);
    expect(JSON.stringify(w.sent)).not.toContain("ana@");
  });

  test("the collector takes no clicks: nothing but r/init goes; no signals at all: the tracker stops", async () => {
    html(`<button class="b">Send</button>`);
    const plain = world({ signals: true, clicks: false, heatmaps: false });
    plain.tracker.view(PAGE);
    await settle();
    clickAt(".b", 10, 10);
    plain.tracker.pageHide();
    expect(plain.clicks()).toEqual([]);
    plain.tracker.stop();

    const off = world({ signals: false, clicks: false, heatmaps: false });
    off.tracker.view(PAGE);
    await settle();
    clickAt(".b", 10, 10);
    await settle(600);
    off.tracker.pageHide();
    expect(off.sent.map((s) => s.call)).toEqual(["r/init"]);
  });
});

describe("what the web app tells the clicks", () => {
  test("a text is known when the catalog has it as written, never a string filled in at run time", async () => {
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: "zz",
      fallbackLng: false,
      resources: {
        zz: {
          translation: { send: "Send", nested: { copy: "Copy  link" }, hello: "Hi {{name}}", rich: "<b>Bold</b>" },
        },
      },
    });
    const known = knownText(i18n);
    expect(known("Send")).toBe(true);
    expect(known("Copy link")).toBe(true);
    expect(known("Hi Ana")).toBe(false);
    expect(known("Hi {{name}}")).toBe(false);
    expect(known("Bold")).toBe(false);
  });

  test("a path is its route's template; a path no route takes is none", () => {
    const root = createRootRoute();
    const org = createRoute({ getParentRoute: () => root, path: "/org/$orgId" });
    const channel = createRoute({ getParentRoute: () => org, path: "/c/$channelId" });
    const router = createRouter({
      routeTree: root.addChildren([org.addChildren([channel])]),
      history: createMemoryHistory(),
    });
    const template = routeTemplate(router);
    expect(template("/org/8f1c2a/c/1b9d6bcd")).toBe(PAGE);
    expect(template("/org/8f1c2a/")).toBe("/org/$orgId");
    expect(template("/nowhere/at/all")).toBeNull();
  });
});
