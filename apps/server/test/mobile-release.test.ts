import { afterEach, expect, test } from "bun:test";
import { createTestServer, type TestServer } from "./harness";

let t: TestServer | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

const SHA = "b".repeat(64);
const manifest = {
  platform: "android",
  variant: "preview",
  packageName: "chat.agentes.app.preview",
  version: "0.1.26",
  versionCode: 26,
  file: "agenteschat-android-0.1.26.apk",
  sha256: SHA,
  size: 3,
  notes: "",
  publishedAt: "2026-12-10T09:00:00Z",
  required: false,
};

function fakeGithub() {
  const calls: string[] = [];
  const fetch = (async (input: string | URL | Request, _init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/releases?per_page=30")) {
      return Response.json([
        { tag_name: "desktop-v9.9.9", assets: [] },
        {
          tag_name: "android-v0.1.26",
          body: "Bug fixes",
          published_at: "2026-12-10T09:00:00Z",
          assets: [
            { name: "mobile-release.json", url: "https://api.github.com/assets/mobile-release.json" },
            { name: manifest.file, url: "https://api.github.com/assets/apk" },
          ],
        },
      ]);
    }
    if (url.endsWith("/releases/tags/android-v0.1.26")) {
      return Response.json({
        tag_name: "android-v0.1.26",
        body: "Bug fixes",
        published_at: "2026-12-10T09:00:00Z",
        assets: [
          { name: "mobile-release.json", url: "https://api.github.com/assets/mobile-release.json" },
          { name: manifest.file, url: "https://api.github.com/assets/apk" },
        ],
      });
    }
    if (url.endsWith("/assets/mobile-release.json")) {
      return new Response(JSON.stringify(manifest), { headers: { "content-type": "application/json" } });
    }
    if (url.endsWith("/assets/apk")) {
      return new Response("APK", { headers: { "content-type": "application/vnd.android.package-archive" } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

test("the Android update feed reads GitHub Releases and serves the APK through this server", async () => {
  const github = fakeGithub();
  t = await createTestServer({ env: { PUBLIC_URL: "https://agentes.example" }, desktopFetch: github.fetch });
  const latest = await t.app.request("/api/mobile/latest?platform=android&variant=preview");
  expect(latest.status).toBe(200);
  expect(await latest.json()).toEqual({
    ...manifest,
    notes: "Bug fixes",
    url: "https://agentes.example/api/mobile/download/0.1.26/agenteschat-android-0.1.26.apk",
  });
  const apk = await t.app.request("/api/mobile/download/0.1.26/agenteschat-android-0.1.26.apk");
  expect(apk.status).toBe(200);
  expect(await apk.text()).toBe("APK");
  expect(await t.app.request("/api/mobile/download/0.1.26/mobile-release.json")).toBeInstanceOf(Response);
  expect((await t.app.request("/api/mobile/download/0.1.26/secret.txt")).status).toBe(404);
});
