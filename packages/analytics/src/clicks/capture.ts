/**
 * Heatmap page captures (ADR 0295): the page on screen as rrweb serializes it (its Meta and FullSnapshot events), taken
 * once when the collector asks, so the heatmaps can rebuild the page and draw its clicks and scroll on it. rrweb loads
 * only then: a page that just sends clicks never downloads it.
 *
 * Everything on the app's screens is someone's (messages, names, files): rrweb leaves the private areas out as empty
 * boxes and the fields' values masked, and `./scrub` decides every word and attribute before the capture leaves the
 * page (the server scrubs it again). The page's address is its template.
 */
import {
  EVENT_FULL_SNAPSHOT,
  EVENT_META,
  type PageCaptureFile,
  PRIVATE_AREAS,
  type RrEvent,
  scrubCapture,
} from "./scrub";

/**
 * The capture file for `url`, scrubbed (`./scrub`), or null. The events are `captureOnce`'s own, read once: no copy of
 * them is made.
 */
export function captureFile(
  url: string,
  events: RrEvent[],
  takenAt: number,
  width: number,
  height: number,
  known: (text: string) => boolean,
): PageCaptureFile | null {
  return scrubCapture({ v: 1, url, takenAt, width, height, events }, known);
}

type RecordFn = typeof import("@rrweb/record").record;
let recordFn: Promise<RecordFn> | null = null;
const loadRecord = (): Promise<RecordFn> => {
  recordFn ??= import("@rrweb/record").then((m) => m.record);
  return recordFn;
};

/**
 * The page's Meta and FullSnapshot, or null: rrweb emits both at once on a loaded page and is stopped in the same
 * turn. Its words stay as they are here, in memory, for `captureFile` to decide. `canRun` is asked once rrweb loaded
 * (the person may have moved on).
 */
export async function captureOnce(canRun: () => boolean): Promise<RrEvent[] | null> {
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
        blockSelector: PRIVATE_AREAS,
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
