# 0295. Clicks and heatmaps on the web: which element, where in it, and friction, through this server to the collector

- Status: Accepted
- Date: 2026-12-10
- Code: `packages/analytics/src/clicks/*`: the detectors `detect.ts` (`RageDetector`, `isDeadClickCandidate`,
  `isDeadClick`, `isListItem`), the page side `collector.ts` (`SignalCollector`, `selectorOf`, `shownElement`,
  `clickPosition`), the queue `queue.ts` (`SignalQueue`, `outcomeOf`), the page capture `capture.ts` (`captureOnce`,
  `captureFile`, rrweb's recorder loaded only then) and its scrub `scrub.ts` (`scrubCapture`, `scrubNode`,
  `PRIVATE_AREAS`, `stars`), and the whole `index.ts` (`createClickTracker`), run by `src/web.ts` (`clicks`); the
  calls and limits in `src/protocol.ts`
  (`r/init`, `r/signals`, `CLICK_LIMITS`, `PAGE_URL`, `isClickLabel`, `catalogWords`, `TrackerCapture`); the app's
  capture upload `api.account.trackCapture` (`packages/client`); web `apps/web/src/lib/analytics/index.ts`
  (`knownText`: the app's own strings from its i18n catalog; `routeTemplate`: a link's route) and `root.ts`, private
  areas marked `data-private` in `lib/markdown.tsx` (`Markdown`), `components/live/rich/RichText.tsx`,
  `components/RequestCard.tsx` and `components/blocks/{LiveBlock,PollCard}.tsx`; routes
  `apps/server/src/routes/app/tracker.ts`
  (`POST /api/app/t/r/{init,signals,snapshot}`), sizes in `apps/server/src/http/body-limit.ts` and `MULTIPART_PATHS`
  (`routes/app/context.ts`); sender `packages/adapters/src/product-analytics.ts` (`capture`); tests
  `packages/analytics/test/clicks.test.ts`, `apps/web/test/click-signals.test.tsx`,
  `apps/server/test/product-analytics.test.ts`, `packages/adapters/test/product-analytics.test.ts`

## Context

Product analytics (ADR 0274) says which screens people open and how long they stay, but not what they do on a screen:
which button they press, what they never find, where they click and nothing happens, which forms they start and leave.
Those answers need clicks, and a heatmap needs where each click landed on a picture of the page.

The app's screens are full of what people wrote and whose work it is: messages, names, files, a workspace's channels.
A click tracker that records text or a session recording would carry all of it to the collector. The collector's own
script in the page would also see everything, and break ADR 0274's rule that no app loads anyone else's analytics
code.

## Decision

1. **Clicks, not recordings.** The web tracker gains a click tracker (`createClickTracker`), started with the first
   view where the server collects and the person allows it (the same switch, region rule and browser signals as ADR
   0274). It sends each page's clicks, the pages shown and four friction signals: a rage click (3 clicks on one element
   within a second), a dead click (an element that promised something, a link, a button or a pointer cursor, and
   nothing changed for 500 ms: no change to the page, the address, the scroll or the focus), the back button (with the
   page it led to) and a form filled in and left (how many fields). No session is recorded, no errors are reported, and
   the phone app sends none of this.
2. **An element by its place, never by its content.** A click names its element by a short CSS path (3 levels at
   most, stopping at an id; class names with digits or hashes and state modifiers left out, so one element has one
   selector whatever its state) and its tag; an id counts only when it is plain words, never one with a number or a
   record's id in it. A label goes only when it is the app's own words: a short name (5 words, 40 characters, no
   e-mail, fewer than 4 digits) that the app's i18n catalog has as written (`catalogWords`: a string with a placeholder
   or markup never counts), not a list's row (more than 3 elements sharing the selector, with different labels), and
   not in a private area (below) nor around one (a card that opens a message reads its words). A field's text, a name
   in a list or a message never goes. A click inside a private area is the area's own (`shownElement`): its selector
   and where in its box, never what's inside, whose ids and classes may be someone's words (a heading's anchor, a code
   block's language); what the click did is still judged on what was clicked. A link on this site goes as its route's
   template on the app's origin; one elsewhere or in a private area, not at all. A page is always
   `origin + route template` (`PAGE_URL`: no query, no fragment, no id).
3. **The heatmaps' data, when the collector draws them.** With heatmaps on, a pointer click also says where it landed
   in its element (fractions of its box), which of the elements sharing its selector it was, where on the page, and the
   viewport's width; a page that scrolls says how far it was read when it is left or hidden. Only the window's own
   scroll is read: the app's views mostly scroll inside their lists, so most pages say nothing of scroll, and a list
   scrolling costs the page nothing.
4. **A capture of a page's layout, with nothing of anyone's in it.** The collector may answer a batch with a page it
   wants a picture of. The app then takes one capture of that page, once per page load, only while the person is still
   on it, at an idle moment, with rrweb's serializer (loaded only then, its own chunk), and scrubs it (`scrubCapture`)
   before it leaves the page:
   - **Private areas are empty boxes of their size**, nothing inside: whatever the app marks `data-private` (every
     message and document it renders, rich text, an agent's asks, blocks and polls), anything people type in (editors,
     text areas, text boxes), code, pictures, videos, frames and canvases (`PRIVATE_AREAS`). A conversation never
     reaches a capture, not even the length of its words.
   - **Text stays only as the app's own label**: one of its strings, as the whole text of a control or a heading (a
     button, a link, a tab, a menu item, a field's label, a title). The same words anywhere else (a message's preview
     that says "Ok") and words that read as data (an e-mail, 4 digits in a row) are masked, as asterisks in groups of
     five: a line keeps its length and wraps about where it did, and the lengths of its words are gone.
   - **Attributes**: those that show text follow the same rule (a field's placeholder wherever it is); fields' values
     are empty but a bar's number and a button's own word; links, sources, downloads and times are dropped but a link
     within the page; ids that aren't plain words become `:id`; a `data-*` stays only where the app's CSS reads it, and
     its value only when that CSS names it; inline `url()`s become `none`; any other value that reads as prose is
     masked. The app's stylesheets stay as they are.

   The capture is gzip, 3 MiB at most (12 MiB unzipped), and its address is the page's template.
5. **Through this server, as every call.** `POST /api/app/t/r/init` once a page load asks what the collector takes
   (friction signals, clicks and pages, heatmaps; whatever it doesn't say is off, and a refusal is all off);
   `POST /api/app/t/r/signals` sends a batch (50 signals, 25 clicks, 25 pages, 25 scrolls, 64 KiB), every 5 seconds or
   when one is full, and what is left when the page hides; `POST /api/app/t/r/snapshot` sends a capture as a multipart
   form. The routes check every field (a page that is a template, a label that reads as one and is one of the app's
   strings in any of its languages, a back button's page that is a page) and read every capture through: unzipped
   (12 MiB at most), scrubbed again by the same rules with the whole catalog, and sent on only as a capture of the page
   it says (10 a minute from one address). A page that got its masks wrong still sends nothing of anyone's. They wait
   for the collector and say how it answered: 403 when it takes none of this
   (the app stops for the page load), 422 when it refused one batch (dropped), 503 when it couldn't answer (tried
   again later). They forward to `<ANALYTICS_API_URL>/t/r/<call>` with the server's key, as ADR 0274's calls, a capture
   as its gzip body with its fields in the query. No app talks to the collector or its storage.
6. **A page in a loop is no request loop.** At most 200 signals and 300 clicks a page load, identical signals within
   2 seconds counted once, a backoff after a failure, and nothing sent before `r/init` answers.

## Consequences

- A collector that takes these three calls, or a relay in front of one, is the whole integration (ADR 0002); with
  `ANALYTICS_API_URL` unset nothing changes.
- The privacy policy has to say that the web app records which elements are clicked and, now and then, a page's layout
  without its text, before a server turns the collector's clicks on.
- A dead click is a guess: a page that changes on its own (a message arriving) hides some, and a button that does its
  work elsewhere (a download) may show as one.
- Labels in languages the app doesn't load are never known, so a click there goes without one.
- A heatmap shows the app's controls and headings by name and the rest as asterisks; a conversation's messages and an
  agent's cards are blank boxes. A control whose whole label is someone's word that is also one of the app's strings
  (a channel named like one of them) shows that word.
- A screen that renders someone's words outside the components marked private shows them only as masked text; a new
  component that renders messages or documents marks itself `data-private`.
