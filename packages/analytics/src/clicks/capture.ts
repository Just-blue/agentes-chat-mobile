/**
 * Heatmap page captures (ADR 0295): the page on screen as rrweb serializes it (its Meta and FullSnapshot events), taken
 * once when the collector asks, so the heatmaps can rebuild the page and draw its clicks and scroll on it. rrweb loads
 * only then: a page that just sends clicks never downloads it.
 *
 * Everything on the app's screens is someone's (messages, names, files), so a capture keeps the layout and none of
 * that: every text node and every attribute that shows text becomes asterisks of its length unless it is the app's own
 * words (`known`: its catalog of strings, the buttons' and titles' labels); fields are masked; pictures, videos,
 * frames and canvases are empty boxes of their size; links, sources and inline `url()`s are dropped; ids in the
 * remaining attributes become `:id`. The page's address is its template.
 */
/** One rrweb event, as far as the capture reads it. */
export interface RrEvent {
  type: number;
  timestamp: number;
  data?: unknown;
}

export const EVENT_FULL_SNAPSHOT = 2;
export const EVENT_META = 4;

/** What a capture file holds: its page, when, the viewport's width, the page's height, and the two events. */
export interface PageCaptureFile {
  v: 1;
  url: string;
  takenAt: number;
  width: number;
  height: number;
  events: unknown[];
}

/** rrweb's own masking: every character but spaces becomes `*`, so the layout keeps its size. */
export const stars = (s: string): string => s.replace(/\S/g, "*");

/** Never in a capture, an empty box of the same size instead. */
const BLOCK = 'img,picture,video,audio,iframe,canvas,object,embed,input[type="password"],[autocomplete^="cc-"]';
/** Attributes that show text. */
const TEXT_ATTRS = ["title", "alt", "aria-label", "aria-description", "aria-valuetext", "placeholder", "value"];
/** Attributes that point somewhere: dropped, but for a link within the page (`#…`). */
const POINTERS = ["href", "xlink:href", "src", "srcset", "poster", "action", "formaction", "data", "ping"];
/** Attributes that may carry a record's id. */
const ID_ATTRS = /^(id|for|name|aria-(controls|labelledby|describedby|owns|activedescendant|details)|data-.+)$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LONG_ID = /\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}\b/g;
const URL_IN_STYLE = /url\([^)]*\)/gi;

/** A text the app wrote itself stays; any other becomes asterisks. */
export function maskText(text: string, known: (text: string) => boolean): string {
  const said = text.replace(/\s+/g, " ").trim();
  return !said || known(said) ? text : stars(text);
}

/** A value with its record ids as `:id`. */
export const idless = (value: string) => value.replace(UUID, ":id").replace(LONG_ID, ":id");

interface SerializedNode {
  id?: number;
  type?: number;
  textContent?: string;
  isStyle?: boolean;
  tagName?: string;
  attributes?: Record<string, unknown>;
  childNodes?: SerializedNode[];
}

const NODE_ELEMENT = 2;
const NODE_TEXT = 3;

/** Scrubs a serialized node tree in place (rrweb already masked its text nodes and fields; this goes past rrweb). */
export function scrubNode(root: SerializedNode, known: (text: string) => boolean): void {
  const stack: SerializedNode[] = [root];
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (n.type === NODE_TEXT && !n.isStyle && typeof n.textContent === "string") {
      n.textContent = maskText(n.textContent, known);
    } else if (n.type === NODE_ELEMENT && n.attributes && n.tagName !== "style") {
      const attrs = n.attributes;
      for (const name of Object.keys(attrs)) {
        const value = attrs[name];
        if (typeof value !== "string" || name === "_cssText") continue;
        if (TEXT_ATTRS.includes(name)) attrs[name] = maskText(value, known);
        else if (POINTERS.includes(name)) {
          if (!value.startsWith("#")) delete attrs[name];
        } else if (name === "style") attrs[name] = value.replace(URL_IN_STYLE, "none");
        else if (ID_ATTRS.test(name)) attrs[name] = idless(value);
      }
    }
    if (n.childNodes) for (const c of n.childNodes) stack.push(c);
  }
}

/** The capture file for `url`: scrubbed copies of the events, the Meta's address as the page's template. */
export function captureFile(
  url: string,
  events: RrEvent[],
  takenAt: number,
  width: number,
  height: number,
  known: (text: string) => boolean,
): PageCaptureFile {
  const copy = JSON.parse(JSON.stringify(events)) as RrEvent[];
  for (const e of copy) {
    if (e.type === EVENT_META && e.data && typeof e.data === "object") (e.data as { href?: string }).href = url;
    if (e.type !== EVENT_FULL_SNAPSHOT) continue;
    const node = (e.data as { node?: SerializedNode } | undefined)?.node;
    if (node) scrubNode(node, known);
  }
  return { v: 1, url, takenAt, width: Math.round(width), height: Math.round(height), events: copy };
}

type RecordFn = typeof import("@rrweb/record").record;
let recordFn: Promise<RecordFn> | null = null;
const loadRecord = (): Promise<RecordFn> => {
  recordFn ??= import("@rrweb/record").then((m) => m.record);
  return recordFn;
};

/**
 * The page's Meta and FullSnapshot, or null: rrweb emits both at once on a loaded page and is stopped in the same
 * turn. `canRun` is asked once rrweb loaded (the person may have moved on).
 */
export async function captureOnce(known: (text: string) => boolean, canRun: () => boolean): Promise<RrEvent[] | null> {
  let record: RecordFn;
  try {
    record = await loadRecord();
  } catch {
    return null;
  }
  if (!canRun()) return null;
  const events: RrEvent[] = [];
  let stop: (() => void) | undefined;
  try {
    stop =
      record({
        emit: (e) => void events.push(e as unknown as RrEvent),
        maskAllInputs: true,
        maskInputOptions: { password: true },
        maskTextSelector: "*",
        maskTextFn: (text) => maskText(text, known),
        blockSelector: BLOCK,
        recordCanvas: false,
        recordCrossOriginIframes: false,
        inlineImages: false,
        collectFonts: false,
        slimDOMOptions: {
          script: true,
          comment: true,
          headFavicon: true,
          headWhitespace: true,
          headMetaSocial: true,
          headMetaRobots: true,
          headMetaHttpEquiv: true,
          headMetaVerification: true,
          headMetaAuthorship: true,
        },
      }) ?? undefined;
  } catch {
    return null;
  } finally {
    try {
      stop?.();
    } catch {
      // Already stopped.
    }
  }
  const meta = events.find((e) => e.type === EVENT_META);
  const full = events.find((e) => e.type === EVENT_FULL_SNAPSHOT);
  return meta && full ? [meta, full] : null;
}

/** gzip, or null where the browser has no `CompressionStream`. */
export async function gzip(text: string): Promise<Blob | null> {
  if (typeof CompressionStream === "undefined") return null;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).blob();
}

/** Resolves when the page is idle (or after `max`), so a capture doesn't cut into what the person is doing. */
export function whenIdle(max = 2000): Promise<void> {
  return new Promise((resolve) => {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
      .requestIdleCallback;
    if (ric) ric(() => resolve(), { timeout: max });
    else setTimeout(resolve, 300);
  });
}
