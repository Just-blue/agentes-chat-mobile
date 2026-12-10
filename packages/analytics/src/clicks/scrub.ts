/**
 * What a heatmap page capture keeps (ADR 0295): the page's layout and, of its words, only the app's own labels. One
 * scrub for both ends: the web app runs it before a capture leaves the page (`./capture`), and the server runs it again
 * on what arrives, before sending it on (`POST /api/app/t/r/snapshot`), so no capture carries what these rules leave
 * out, even from a page that got something wrong.
 *
 * - Private areas become empty boxes of their size: anything marked `data-private` (the app marks every message,
 *   document and rich text it shows), editors and fields people type in, code, pictures, videos, frames and canvases.
 * - Text stays only when it is one of the app's own strings (`known`, its catalog) and the whole label of a control or
 *   a heading (a button, a link, a tab, a field's label, a title). The same words anywhere else, a message's "Ok" in a
 *   list say, are masked; so are words that read as someone's data (an e-mail, 4 digits in a row), even the app's
 *   own. Masked text is asterisks in groups of five: a line keeps its length and wraps about where it did, and its
 *   words' lengths are gone.
 * - Attributes that show text follow the same rule; fields' values are empty; links, sources and downloads are
 *   dropped; ids that aren't plain words become `:id`; a `data-*` stays only where the page's own CSS reads it, with
 *   its value only when that CSS names it; inline `url()`s become `none`; any other value that reads as prose is
 *   masked. The app's stylesheets stay as they are. Only what rrweb's nodes carry is kept: no other field of a node
 *   gets through.
 */
import { CLICK_LIMITS, PAGE_URL } from "../protocol";

/** One rrweb event, as far as a capture reads it. */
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
  events: RrEvent[];
}

/** A node of rrweb's serialized page, as far as a capture keeps it. */
export interface SerializedNode {
  type: number;
  id?: number;
  rootId?: number;
  tagName?: string;
  attributes?: Record<string, string | number | boolean>;
  childNodes?: SerializedNode[];
  textContent?: string;
  isStyle?: boolean;
  isSVG?: boolean;
  isCustom?: boolean;
  isShadowHost?: boolean;
  isShadow?: boolean;
  compatMode?: string;
  name?: string;
  publicId?: string;
  systemId?: string;
}

const DOCUMENT = 0;
const DOCUMENT_TYPE = 1;
const ELEMENT = 2;
const TEXT = 3;

const PRIVATE_TAGS = [
  "textarea",
  "pre",
  "code",
  "img",
  "picture",
  "video",
  "audio",
  "iframe",
  "frame",
  "canvas",
  "object",
  "embed",
];

/** The page's private areas: never in a capture (an empty box of the same size), never a click's label. */
export const PRIVATE_AREAS = [
  "[data-private]",
  '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]',
  'input[type="password"]',
  '[autocomplete^="cc-"]',
  ...PRIVATE_TAGS,
].join(",");

const privateTags = new Set(PRIVATE_TAGS);

/** `PRIVATE_AREAS` read on a serialized element. */
function isPrivate(tag: string, a: Record<string, unknown>): boolean {
  if (privateTags.has(tag) || "data-private" in a || a.role === "textbox") return true;
  if (a.contenteditable !== undefined && a.contenteditable !== "false") return true;
  if (tag === "input" && a.type === "password") return true;
  return typeof a.autocomplete === "string" && a.autocomplete.startsWith("cc-");
}

/** Elements whose whole text is a label: the only places the app's words stay. */
const LABEL_TAGS = new Set([
  "button",
  "a",
  "label",
  "summary",
  "legend",
  "th",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "option",
  "dt",
  "caption",
  "figcaption",
]);
const LABEL_ROLES = new Set([
  "button",
  "link",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "heading",
  "columnheader",
  "switch",
  "checkbox",
  "radio",
  "treeitem",
]);

const said = (text: string) => text.replace(/\s+/g, " ").trim();

/** Masked text: asterisks in groups of five, the spaces at either end kept, so a line keeps its length. */
export function stars(text: string): string {
  const start = text.length - text.trimStart().length;
  const end = text.trimEnd().length;
  if (end <= start) return text;
  const length = end - start;
  let masked = "***** ".repeat(Math.ceil(length / 6)).slice(0, length);
  if (masked.endsWith(" ")) masked = `${masked.slice(0, -1)}*`;
  return text.slice(0, start) + masked + text.slice(end);
}

/** Words that read as someone's data: never kept, even when the app says them. */
const PERSONAL = /@|\d{4,}/;

/** Whether a text is one of the app's own strings and reads as no one's data. */
export function isAppText(text: string, known: (text: string) => boolean): boolean {
  const words = said(text);
  return words !== "" && !PERSONAL.test(words) && known(words);
}

/** A text the app wrote itself stays; any other becomes asterisks. */
export const maskText = (text: string, known: (text: string) => boolean): string =>
  isAppText(text, known) ? text : stars(text);

/** Plain-word ids stay (`composer-input`); one with a number or a record's id in it becomes `:id`. */
export const plainId = (value: string): string =>
  value
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => (/^[A-Za-z][A-Za-z_-]{0,63}$/.test(id) ? id : ":id"))
    .join(" ");

/** Class names as tokens: anything else, or one with a record's number in it, is dropped. */
const cleanClass = (value: string): string =>
  value
    .split(/\s+/)
    .filter((c) => /^-?[A-Za-z_][\w-]{0,63}$/.test(c) && !/\d{4,}/.test(c))
    .join(" ");

/** Attributes that show text. */
const TEXT_ATTRS = new Set([
  "title",
  "alt",
  "aria-label",
  "aria-description",
  "aria-valuetext",
  "aria-placeholder",
  "aria-roledescription",
  "placeholder",
  "label",
  "abbr",
  "summary",
]);
/** A field's hint is the app's wherever it is. */
const HINTS = new Set(["placeholder", "aria-placeholder"]);
/** Attributes that point somewhere or say when or whose: never kept. */
const DROPPED = new Set([
  "src",
  "srcset",
  "poster",
  "action",
  "formaction",
  "data",
  "ping",
  "download",
  "datetime",
  "cite",
  "srcdoc",
  "background",
  "longdesc",
  "manifest",
  "codebase",
  "archive",
  "nonce",
  "integrity",
]);
/** Links: kept only within the page (`#…`, an icon's sprite). */
const LINKS = new Set(["href", "xlink:href"]);
/** Attributes that may carry a record's id. */
const ID_ATTRS = new Set([
  "id",
  "for",
  "name",
  "form",
  "list",
  "headers",
  "aria-controls",
  "aria-labelledby",
  "aria-describedby",
  "aria-owns",
  "aria-activedescendant",
  "aria-details",
  "aria-errormessage",
  "aria-flowto",
]);
/** rrweb's own attributes a rebuilt page needs. */
const RR_KEPT = new Set(["rr_width", "rr_height", "rr_scrollleft", "rr_scrolltop", "rr_open_mode"]);
/** Values that are layout or geometry, whatever words are in them. */
const LAYOUT = new Set(["style", "media", "sizes", "d", "points", "viewbox", "transform"]);
const PROSE = /\p{L}{2,}\s+\p{L}{2,}/u;
const URL_IN_STYLE = /url\([^)]*\)/gi;
const PX = /^\d{1,7}(\.\d+)?px$/;
const NUMBER = /^-?\d{1,9}(\.\d+)?$/;

/** Every stylesheet in a serialized page: its `<style>`s' text and the inlined `_cssText`s. */
function cssOf(root: unknown): string {
  const out: string[] = [];
  const stack: unknown[] = [root];
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (typeof n !== "object") continue;
    const node = n as { attributes?: unknown; textContent?: unknown; isStyle?: unknown; childNodes?: unknown };
    if (node.isStyle === true && typeof node.textContent === "string") out.push(node.textContent);
    const css = (node.attributes as { _cssText?: unknown } | undefined)?._cssText;
    if (typeof css === "string") out.push(css);
    if (Array.isArray(node.childNodes)) for (const c of node.childNodes) stack.push(c);
  }
  return out.join("\n");
}

/** The `data-*` attributes a page's CSS reads, each with the values it names. */
export function cssDataAttributes(css: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const SELECTOR = /\[\s*(data-[\w-]+)\s*(?:[~|^$*]?=\s*(?:"([^"]*)"|'([^']*)'|([\w-]+)))?/g;
  for (const m of css.matchAll(SELECTOR)) {
    const name = (m[1] ?? "").toLowerCase();
    let values = out.get(name);
    if (!values) {
      values = new Set();
      out.set(name, values);
    }
    const value = m[2] ?? m[3] ?? m[4];
    if (value !== undefined) values.add(value);
  }
  return out;
}

/** A field's value: empty, but a number a bar or a slider draws and the app's own words on a button. */
function fieldValue(tag: string, a: Record<string, unknown>, value: string, known: (text: string) => boolean): string {
  const type = typeof a.type === "string" ? a.type.toLowerCase() : "";
  if ((tag === "progress" || tag === "meter" || (tag === "input" && type === "range")) && NUMBER.test(value)) {
    return value;
  }
  if (tag === "input" && (type === "submit" || type === "button" || type === "reset") && isAppText(value, known)) {
    return value;
  }
  return "";
}

interface Rules {
  known: (text: string) => boolean;
  data: Map<string, Set<string>>;
}

function cleanAttributes(
  tag: string,
  a: Record<string, unknown>,
  label: boolean,
  rules: Rules,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(a)) {
    const name = key.toLowerCase();
    if (name.startsWith("on") || DROPPED.has(name) || !/^[\w:.-]{1,64}$/.test(name)) continue;
    if (name.startsWith("rr_")) {
      if (
        RR_KEPT.has(name) &&
        (typeof value === "number" || (typeof value === "string" && /^[\w.-]{0,32}$/.test(value)))
      ) {
        out[key] = value;
      }
      continue;
    }
    if (typeof value === "boolean") {
      out[key] = value;
      continue;
    }
    if (typeof value === "number") {
      if (Number.isFinite(value)) out[key] = value;
      continue;
    }
    if (typeof value !== "string") continue;
    if (name === "_csstext") {
      // The app's own stylesheets, its fonts and pictures' addresses with them: what the page looks like.
      if (tag === "style" || tag === "link") out[key] = value;
    } else if (LINKS.has(name)) {
      if (value.startsWith("#")) out[key] = `#${plainId(value.slice(1))}`;
    } else if (name === "value") {
      const kept = fieldValue(tag, a, value, rules.known);
      if (kept) out[key] = kept;
    } else if (TEXT_ATTRS.has(name)) {
      out[key] = (label || HINTS.has(name)) && isAppText(value, rules.known) ? value : stars(value);
    } else if (ID_ATTRS.has(name)) {
      out[key] = plainId(value);
    } else if (name.startsWith("data-")) {
      const named = rules.data.get(name);
      if (named) out[key] = named.has(value) ? value : "";
    } else if (name === "class") {
      out[key] = cleanClass(value);
    } else if (name === "style") {
      out[key] = value.replace(URL_IN_STYLE, "none");
    } else {
      out[key] = !LAYOUT.has(name) && PROSE.test(value) ? stars(value) : value;
    }
  }
  return out;
}

/** A private area's box: its size, its classes, nothing in it. */
function box(a: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof a.class === "string") out.class = cleanClass(a.class);
  for (const k of ["rr_width", "rr_height"]) {
    const v = a[k];
    if (typeof v === "string" && PX.test(v)) out[k] = v;
  }
  return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const int = (v: unknown, max = Number.MAX_SAFE_INTEGER) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : 0;

/** A node's own fields, those rrweb gives every node: its kind, ids and flags. */
function shell(src: Record<string, unknown>): SerializedNode {
  const out: SerializedNode = { type: int(src.type, 5) };
  if (typeof src.id === "number" && Number.isInteger(src.id)) out.id = src.id;
  if (typeof src.rootId === "number" && Number.isInteger(src.rootId)) out.rootId = src.rootId;
  for (const flag of ["isSVG", "isCustom", "isShadowHost", "isShadow"] as const)
    if (src[flag] === true) out[flag] = true;
  return out;
}

/** A label's whole text, as a scrub compares it. */
function textOf(node: Record<string, unknown>): string {
  const parts: string[] = [];
  const stack: unknown[] = [node];
  for (let n = stack.pop(); n; n = stack.pop()) {
    if (!isObject(n)) continue;
    if (n.type === TEXT && typeof n.textContent === "string") parts.push(n.textContent);
    if (Array.isArray(n.childNodes)) for (let i = n.childNodes.length - 1; i >= 0; i--) stack.push(n.childNodes[i]);
  }
  return said(parts.join(""));
}

/**
 * A serialized page scrubbed (the rules above), as a new tree of only what rrweb's nodes carry; null for anything that
 * isn't one. `known`: whether a text is one of the app's own strings.
 */
export function scrubNode(root: unknown, known: (text: string) => boolean): SerializedNode | null {
  if (!isObject(root)) return null;
  const rules: Rules = { known, data: cssDataAttributes(cssOf(root)) };
  const labels = new Map<Record<string, unknown>, string>();
  const labelText = (owner: Record<string, unknown>) => {
    let text = labels.get(owner);
    if (text === undefined) {
      text = textOf(owner);
      labels.set(owner, text);
    }
    return text;
  };
  const top = shell(root);
  type Frame = { src: Record<string, unknown>; out: SerializedNode; label: Record<string, unknown> | null; in: string };
  const stack: Frame[] = [{ src: root, out: top, label: null, in: "" }];
  for (let f = stack.pop(); f; f = stack.pop()) {
    const { src, out } = f;
    if (out.type === TEXT) {
      const text = typeof src.textContent === "string" ? src.textContent : "";
      if (f.in === "style") {
        out.textContent = text;
        out.isStyle = true;
      } else if (f.in === "script") out.textContent = "";
      else {
        const kept = f.label && isAppText(text, known) && said(text) === labelText(f.label);
        out.textContent = kept ? text : stars(text);
      }
      continue;
    }
    if (out.type === DOCUMENT_TYPE) {
      Object.assign(out, { name: "html", publicId: "", systemId: "" });
      continue;
    }
    if (out.type !== ELEMENT && out.type !== DOCUMENT) {
      // A comment or a CDATA section: nothing a page shows.
      out.textContent = "";
      continue;
    }
    let tag = "";
    let label = f.label;
    if (out.type === DOCUMENT) {
      if (typeof src.compatMode === "string" && /^\w{1,16}$/.test(src.compatMode)) out.compatMode = src.compatMode;
    } else {
      tag = typeof src.tagName === "string" && /^[A-Za-z][\w:-]{0,63}$/.test(src.tagName) ? src.tagName : "div";
      tag = tag.toLowerCase();
      out.tagName = tag;
      const a = isObject(src.attributes) ? src.attributes : {};
      if (isPrivate(tag, a)) {
        out.attributes = box(a);
        out.childNodes = [];
        continue;
      }
      if (LABEL_TAGS.has(tag) || (typeof a.role === "string" && LABEL_ROLES.has(a.role))) label = src;
      out.attributes = cleanAttributes(tag, a, label === src, rules);
    }
    out.childNodes = [];
    if (!Array.isArray(src.childNodes)) continue;
    for (const child of src.childNodes) {
      if (!isObject(child)) continue;
      const copy = shell(child);
      out.childNodes.push(copy);
      stack.push({ src: child, out: copy, label, in: tag });
    }
  }
  return top;
}

/**
 * A capture file as it may go on (the rules above), or null for anything that isn't one: its page a template, its
 * numbers in range, and of its events only the Meta, with the page's template for its address, and the FullSnapshot,
 * scrubbed.
 */
export function scrubCapture(file: unknown, known: (text: string) => boolean): PageCaptureFile | null {
  if (!isObject(file) || file.v !== 1) return null;
  const { url } = file;
  if (typeof url !== "string" || url.length > CLICK_LIMITS.url || !PAGE_URL.test(url)) return null;
  if (!Array.isArray(file.events)) return null;
  const events = file.events.filter(isObject);
  const meta = events.find((e) => e.type === EVENT_META);
  const full = events.find((e) => e.type === EVENT_FULL_SNAPSHOT);
  if (!meta || !full || !isObject(full.data)) return null;
  const node = scrubNode(full.data.node, known);
  if (!node) return null;
  const shown = isObject(meta.data) ? meta.data : {};
  const offset = isObject(full.data.initialOffset) ? full.data.initialOffset : {};
  return {
    v: 1,
    url,
    takenAt: int(file.takenAt),
    width: int(file.width, CLICK_LIMITS.viewport),
    height: int(file.height, CLICK_LIMITS.pagePx),
    events: [
      {
        type: EVENT_META,
        timestamp: int(meta.timestamp),
        data: {
          href: url,
          width: int(shown.width, CLICK_LIMITS.viewport),
          height: int(shown.height, CLICK_LIMITS.pagePx),
        },
      },
      {
        type: EVENT_FULL_SNAPSHOT,
        timestamp: int(full.timestamp),
        data: {
          node,
          initialOffset: { top: int(offset.top, CLICK_LIMITS.pagePx), left: int(offset.left, CLICK_LIMITS.pagePx) },
        },
      },
    ],
  };
}
