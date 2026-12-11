import { useQuery } from "@tanstack/react-query";
import { requireOptionalNativeModule } from "expo";
import Constants from "expo-constants";
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import { APP_VARIANT } from "@/config";
import { useServer } from "@/lib/server";

/**
 * The Android app's own update check (apps/server/src/routes/mobile.ts). The server holds the release's manifest; the
 * phone checks it, downloads the APK, verifies it, and hands it to Android's installer. The person still confirms.
 */
export interface AppUpdateRelease {
  platform: "android";
  variant: "preview" | "production";
  packageName: string;
  version: string;
  versionCode: number;
  file: string;
  sha256: string;
  size: number;
  notes: string;
  publishedAt: string;
  minVersion?: string;
  required?: boolean;
  url: string;
}

interface ApkInstallerNative {
  canInstall(): Promise<boolean>;
  openInstallSettings(): Promise<void>;
  sha256(path: string): Promise<string>;
  install(path: string): Promise<void>;
}

const native = requireOptionalNativeModule<ApkInstallerNative>("ApkInstaller");

/** Only a build that has the installer module offers an update in the app. */
export const appUpdateSupported = Platform.OS === "android" && native !== null;

const appVersionCode = () => Constants.expoConfig?.android?.versionCode;
const appPackageName = () => Constants.expoConfig?.android?.package;

/** Whether the release is genuinely newer and for this build, not a server mistake or another app's package. */
export function isNewerAppRelease(release: AppUpdateRelease | null | undefined): release is AppUpdateRelease {
  if (!release) return false;
  const here = appVersionCode();
  if (!here || release.versionCode <= here) return false;
  return release.packageName === appPackageName();
}

/** The current server's newest Android release, remembered briefly and refreshed by hand or on a push. */
export function useAppUpdate() {
  const server = useServer();
  const query = useQuery({
    queryKey: ["app-update", server, APP_VARIANT],
    staleTime: 5 * 60_000,
    enabled: appUpdateSupported,
    queryFn: async (): Promise<AppUpdateRelease | null> => {
      const res = await fetch(`${server}/api/mobile/latest?platform=android&variant=${APP_VARIANT}`);
      if (!res.ok) return null;
      return (await res.json()) as AppUpdateRelease;
    },
  });
  const release = query.data ?? null;
  return {
    release,
    supported: appUpdateSupported,
    available: isNewerAppRelease(release),
    loading: query.isPending,
    refreshing: query.isFetching,
    refresh: () => query.refetch(),
  };
}

/** Downloads the APK, hashes it, and rejects anything that isn't exactly what the server announced. */
export async function downloadAppUpdate(release: AppUpdateRelease): Promise<string> {
  if (!native) throw new Error("This build can't install updates");
  const file = await File.downloadFileAsync(release.url, new Directory(Paths.cache), { idempotent: true });
  const digest = await native.sha256(file.uri);
  if (digest.toLowerCase() !== release.sha256.toLowerCase()) throw new Error("The downloaded update did not verify");
  return file.uri;
}

/** Android's installer takes over; the person confirms there and the app restarts as the new version. */
export async function installAppUpdate(path: string): Promise<void> {
  if (!native) throw new Error("This build can't install updates");
  if (!(await native.canInstall())) {
    await native.openInstallSettings();
    return;
  }
  await native.install(path);
}

/** Opens Android's "Install unknown apps" page for this app, so the first update can be allowed. */
export async function openInstallSettings(): Promise<void> {
  if (!native) return;
  await native.openInstallSettings();
}
