import Constants from "expo-constants";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { GroupedList, GroupedRow } from "@/ui";
import { appUpdateSupported, downloadAppUpdate, installAppUpdate, useAppUpdate } from "./app-update";
import { Page } from "./parts";

/** Update this Android app from inside the app: the server announces it, the person taps, Android confirms. */
export function AppUpdatePage() {
  const { t } = useTranslation();
  const update = useAppUpdate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const install = async () => {
    if (!update.release) return;
    setBusy(true);
    setError(null);
    try {
      const path = await downloadAppUpdate(update.release);
      await installAppUpdate(path);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!appUpdateSupported) return <Page title={t("settings.about.version")} />;
  const release = update.available ? update.release : null;
  return (
    <Page title={t("settings.about.version")}>
      <View style={styles.gap} />
      <GroupedList>
        <GroupedRow
          label={t("settings.about.version")}
          value={`${Constants.expoConfig?.version ?? "—"} (${Constants.expoConfig?.android?.versionCode ?? "—"})`}
        />
        {release ? (
          <GroupedRow
            label={t("settings.about.update.title", { version: release.version })}
            sub={release.notes || undefined}
            chevron
            disabled={busy}
            onPress={() => void install()}
          />
        ) : (
          <GroupedRow label={t("settings.about.latest")} value={update.loading ? "…" : "✓"} />
        )}
        {!release ? (
          <GroupedRow
            label={t("common.retry")}
            {...(update.refreshing ? {} : { onPress: () => void update.refresh() })}
          />
        ) : null}
        {error ? <GroupedRow label={t("common.unknownError")} value={error} /> : null}
      </GroupedList>
    </Page>
  );
}

const styles = StyleSheet.create({ gap: { height: 14 } });
