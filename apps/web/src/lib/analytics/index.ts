import { type AnalyticsState, createAnalytics } from "@agenteschat/analytics";
import { createWebTracker, forgetWebVisitor } from "@agenteschat/analytics/web";
import type { ApiClient, AuthConfig } from "@agenteschat/client";
import { type AnyRouter, rootRouteId } from "@tanstack/react-router";
import type { i18n as I18n } from "i18next";

/**
 * The web app's product analytics (`@agenteschat/analytics`, ADR 0274), apart from the installation's usage report
 * (`TELEMETRY`): its tracker posts to this server, which forwards to where it collects. Imported by the screens that
 * say something and by the root where the server collects (`./root`), never by the first load's code.
 */
export const analytics = createAnalytics();

/** A route's template as a view says it: `/org/$orgId/` → `/org/$orgId` (as `./root` says views). */
const viewPath = (fullPath: string) => fullPath.replace(/\/+$/, "") || "/";

/** The words of a language's catalog as the screens show them, by language: what clicks may name (ADR 0295). */
const catalogs = new Map<string, Set<string>>();

function catalogOf(i18n: I18n, lng: string): Set<string> {
  let words = catalogs.get(lng);
  if (words) return words;
  words = new Set();
  const walk = (node: unknown) => {
    if (typeof node === "string") {
      // A string with a placeholder or markup is never shown as written: what fills it may be anyone's.
      if (!node.includes("{{") && !node.includes("<")) words?.add(node.replace(/\s+/g, " ").trim());
    } else if (node && typeof node === "object") for (const child of Object.values(node)) walk(child);
  };
  walk(i18n.getResourceBundle(lng, "translation"));
  catalogs.set(lng, words);
  return words;
}

/** Whether a text on screen is one of the app's own strings, in the languages loaded. */
export const knownText = (i18n: I18n) => (text: string) =>
  (i18n.languages ?? [i18n.language]).some((lng) => catalogOf(i18n, lng).has(text));

/** A path on this site as its route's template, or null where no route of the app takes it. */
export const routeTemplate = (router: AnyRouter) => (pathname: string) => {
  const match = router.matchRoutes(pathname).at(-1);
  return match && match.routeId !== rootRouteId ? viewPath(match.fullPath) : null;
};

/** Brings the tracker in line with what the app knows (`./root`). */
export function settleAnalytics(
  state: AnalyticsState,
  api: ApiClient,
  cookies: Omit<NonNullable<AuthConfig["analytics"]>, "asks">,
  app: { i18n: I18n; router: AnyRouter },
) {
  const kept = { prefix: cookies.cookiePrefix, cookieDomain: cookies.cookieDomain };
  analytics.settle(
    state,
    () =>
      createWebTracker({
        send: api.account.track,
        ...kept,
        clicks: { capture: api.account.trackCapture, known: knownText(app.i18n), template: routeTemplate(app.router) },
      }),
    () => forgetWebVisitor(kept),
  );
}

/** Says a route's view (`./root`): its template. */
export const viewRoute = (template: string) => analytics.view(template);
