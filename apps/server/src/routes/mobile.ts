import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { withoutTrailingSlashes } from "../../runner/install-script";
import { requestLimitIp } from "../http/client-ip";
import { apiError, errorResponse } from "../http/errors";
import { type AppDeps, json } from "./app/context";

const tags = ["Mobile app"];

/** One Android release: built by GitHub Actions, published to GitHub Releases, and read here by the app. */
export const MOBILE_TAG_PREFIX = "android-v";
export const MOBILE_MANIFEST = "mobile-release.json";
const GITHUB_API = "https://api.github.com";
const LATEST_TTL_MS = 5 * 60_000;
const SHA256 = /^[0-9a-f]{64}$/i;
const FILE_NAME = /^[\w.-]{1,200}$/;

interface GitHubAsset {
  name: string;
  url: string;
}

interface GitHubRelease {
  tag_name: string;
  body?: string | null;
  published_at?: string | null;
  created_at?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubAsset[];
}

const MobileManifest = z
  .object({
    platform: z.literal("android"),
    variant: z.enum(["preview", "production"]),
    packageName: z.string().min(1),
    version: z.string().min(1),
    versionCode: z.number().int().min(1),
    file: z.string().regex(FILE_NAME),
    sha256: z.string().regex(SHA256),
    size: z.number().int().min(1),
    notes: z.string().default(""),
    publishedAt: z.string().min(1),
    minVersion: z.string().min(1).optional(),
    required: z.boolean().default(false),
  })
  .strict();

type MobileManifest = z.infer<typeof MobileManifest>;

export interface MobileRelease extends MobileManifest {
  /** This server's download address, so the app never needs GitHub or the token. */
  url: string;
}

interface MobileReleaseSource {
  repo: string;
  token?: string;
  fetch?: typeof fetch;
  now?: () => number;
}

/** Reads GitHub Releases for the Android app; `latest` is cached for a few minutes per process. */
export function createMobileReleases(options: MobileReleaseSource) {
  const http = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const latestCache = new Map<string, { at: number; value: MobileRelease | null }>();
  const byTag = new Map<string, { at: number; value: GitHubRelease | null }>();
  const headers = () => ({
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "agentes.chat",
    ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
  });

  const api = (path: string) => `${GITHUB_API}/repos/${options.repo}${path}`;

  async function getJson<R>(path: string): Promise<R | null> {
    const res = await http(api(path), { headers: headers() });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return (await res.json()) as R;
  }

  /** A release asset's bytes. GitHub redirects to a signed URL; never forward the API token there. */
  const assetResponse = async (asset: GitHubAsset): Promise<Response> => {
    const first = await http(asset.url, {
      headers: { ...headers(), accept: "application/octet-stream" },
      redirect: "manual",
    });
    const location = first.headers.get("location");
    if (first.status >= 300 && first.status < 400 && location) return http(location, { redirect: "follow" });
    return first;
  };

  const versionOf = (tag: string) => tag.slice(MOBILE_TAG_PREFIX.length);

  async function releaseList(): Promise<GitHubRelease[]> {
    const value = (await getJson<GitHubRelease[]>("/releases?per_page=30")) ?? [];
    return value.filter(
      (r) =>
        !r.draft &&
        !r.prerelease &&
        r.tag_name.startsWith(MOBILE_TAG_PREFIX) &&
        /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(versionOf(r.tag_name)),
    );
  }

  async function releaseByTag(tag: string): Promise<GitHubRelease | null> {
    const cached = byTag.get(tag);
    if (cached && now() - cached.at < LATEST_TTL_MS) return cached.value;
    const value = await getJson<GitHubRelease>(`/releases/tags/${encodeURIComponent(tag)}`);
    byTag.set(tag, { at: now(), value });
    return value;
  }

  async function readManifest(release: GitHubRelease): Promise<MobileManifest | null> {
    const asset = (release.assets ?? []).find((a) => a.name === MOBILE_MANIFEST);
    if (!asset) return null;
    const res = await assetResponse(asset);
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${MOBILE_MANIFEST}`);
    const parsed = MobileManifest.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  }

  async function latest(variant: "preview" | "production"): Promise<MobileRelease | null> {
    const cached = latestCache.get(variant);
    if (cached && now() - cached.at < LATEST_TTL_MS) return cached.value;
    let value: MobileRelease | null = null;
    for (const release of await releaseList()) {
      const manifest = await readManifest(release).catch(() => null);
      if (manifest?.variant !== variant) continue;
      value = {
        ...manifest,
        notes: manifest.notes || (release.body ?? ""),
        publishedAt: release.published_at ?? release.created_at ?? manifest.publishedAt,
        url: `/api/mobile/download/${versionOf(release.tag_name)}/${manifest.file}`,
      };
      break;
    }
    latestCache.set(variant, { at: now(), value });
    return value;
  }

  async function asset(version: string, file: string): Promise<Response | null> {
    if (!FILE_NAME.test(file)) return null;
    const release = await releaseByTag(`${MOBILE_TAG_PREFIX}${version}`);
    const found = (release?.assets ?? []).find((a) => a.name === file);
    if (!found) return null;
    const res = await assetResponse(found);
    return res.ok ? res : null;
  }

  return { latest, asset };
}

export type MobileReleases = ReturnType<typeof createMobileReleases>;

const Latest = MobileManifest.extend({ url: z.string() }).openapi("MobileRelease");

/** `GET /api/mobile/latest` and `GET /api/mobile/download/...`: public release metadata and APK bytes. */
export function registerMobileRoutes(api: OpenAPIHono, deps: AppDeps, releases: MobileReleases) {
  const base = withoutTrailingSlashes(deps.config.PUBLIC_URL);

  api.use("/mobile/*", async (c, next) => {
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, OPTIONS",
      });
    }
    await next();
  });

  api.openapi(
    createRoute({
      method: "get",
      path: "/mobile/latest",
      tags,
      summary: "The newest Android app release this server can install",
      request: {
        query: z.object({
          platform: z.literal("android").default("android"),
          variant: z.enum(["preview", "production"]).default("preview"),
        }),
      },
      responses: {
        200: json(Latest),
        404: errorResponse("No release is published"),
        429: errorResponse("Too many requests"),
      },
    }),
    async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
      const limit = await deps.adapters.rateLimiter.consume(`mobile-latest:${ip}`, {
        limit: 30,
        windowMs: 60_000,
      });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
      const { variant } = c.req.valid("query");
      const release = await releases.latest(variant).catch(() => null);
      if (!release) return apiError(c, 404, "mobile.no_release", "No Android release is published yet");
      return c.json({ ...release, url: `${base}${release.url}` }, 200);
    },
  );

  api.openapi(
    createRoute({
      method: "get",
      path: "/mobile/download/:version/:file",
      tags,
      summary: "One file of an Android app release",
      request: { params: z.object({ version: z.string().min(1), file: z.string().min(1) }) },
      responses: {
        200: { description: "The APK, its checksum or its manifest" },
        404: errorResponse("This file is not available"),
        429: errorResponse("Too many requests"),
      },
    }),
    async (c) => {
      const ip = requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
      const limit = await deps.adapters.rateLimiter.consume(`mobile-download:${ip}`, {
        limit: 10,
        windowMs: 60_000,
      });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Too many requests. Try again in a minute.");
      const { version, file } = c.req.valid("param");
      const upstream = await releases.asset(version, file).catch(() => null);
      if (!upstream) return apiError(c, 404, "mobile.not_found", "This build is not available");
      return new Response(upstream.body, {
        status: 200,
        headers: {
          "content-type": upstream.headers.get("content-type") || "application/octet-stream",
          "content-disposition": `attachment; filename="${file}"`,
          "cache-control": "private, max-age=300",
          "x-content-type-options": "nosniff",
        },
      });
    },
  );
}
