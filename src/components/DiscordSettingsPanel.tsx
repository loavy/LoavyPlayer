import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, MessageCircle } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../lib/api";
import { discordSettings, validDiscordClientId } from "../lib/discordPresence";
import { t, tMessage } from "../lib/i18n";
import type { DiscordPresenceStatus } from "../types";
import { Switch } from "./Switch";

const PORTAL_URL = "https://discord.com/developers/applications";

function discordMessage(message: string) {
  const refused = /^Discord refused the status: (.*)$/s.exec(message);
  return refused ? t("Discord refused the status: {0}", refused[1]) : tMessage(message);
}

export function DiscordSettingsPanel() {
  const settings = useSyncExternalStore(discordSettings.subscribe, discordSettings.get, discordSettings.get);
  const [clientId, setClientId] = useState(settings.clientId);
  const [status, setStatus] = useState<DiscordPresenceStatus | null>(null);
  const validId = validDiscordClientId(clientId);

  useEffect(() => setClientId(settings.clientId), [settings.clientId]);

  useEffect(() => {
    if (!settings.enabled) {
      setStatus(null);
      return;
    }
    let disposed = false;
    const refresh = () => void api.discordStatus().then((next) => { if (!disposed) setStatus(next); }).catch(() => undefined);
    refresh();
    const timer = window.setInterval(refresh, 3000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [settings.enabled, settings.clientId]);

  function saveClientId(value = clientId) {
    const trimmed = value.replace(/\s+/g, "");
    setClientId(trimmed);
    if (trimmed !== settings.clientId) discordSettings.update({ clientId: trimmed });
  }

  function toggle(enabled: boolean) {
    saveClientId();
    discordSettings.update({ enabled });
  }

  const statusText = !settings.enabled
    ? t("Off")
    : !validDiscordClientId(settings.clientId)
      ? t("Paste the Application ID below to turn it on.")
      : status?.message
        ? discordMessage(status.message)
        : status?.showing
          ? t("Discord is showing “{0}”.", status.showing)
          : status?.connected
            ? t("Connected. Discord shows the song while music plays.")
            : t("Waiting for Discord…");

  return (
    <div className="settingsPanel discordPanel">
      <header><MessageCircle size={19} /><h2>{t("Discord status")}</h2></header>
      <div className="settingsPanelIntro">
        <p>{t("Show the song you're playing on your Discord profile. It appears next to your other activities and never replaces your custom status.")}</p>
      </div>
      <label className="soundToggle discordToggle">
        <span><strong>{t("Show what I'm listening to")}</strong><small data-connected={settings.enabled && status?.connected ? "true" : undefined}>{statusText}</small></span>
        <Switch label={t("Show what I'm listening to")} checked={settings.enabled} onChange={toggle} />
      </label>
      <label className="discordField">
        <span>{t("Application ID")}</span>
        <input
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          maxLength={32}
          value={clientId}
          placeholder={t("Only numbers, for example 1234567890123456789")}
          aria-invalid={clientId !== "" && !validId}
          onChange={(event) => setClientId(event.target.value)}
          onBlur={() => saveClientId()}
          onKeyDown={(event) => { if (event.key === "Enter") saveClientId(); }}
        />
      </label>
      {clientId !== "" && !validId && <p className="discordHint" role="alert">{t("The Application ID has 17 to 20 numbers. Copy it from General Information.")}</p>}
      <p className="discordNote">{t("Not showing on your profile? In Discord, open User Settings → Activity Privacy and turn on “Share your detected activities with others”.")}</p>
      <details className="discordGuide" open={!validDiscordClientId(settings.clientId)}>
        <summary>{t("How to get the Application ID (once, about a minute)")}</summary>
        <ol>
          <li>
            <span>{t("Open the Discord Developer Portal and sign in with your Discord account.")}</span>
            <button type="button" className="secondaryAction" onClick={() => void openUrl(PORTAL_URL).catch(() => undefined)}><ExternalLink size={14} />{t("Open Developer Portal")}</button>
          </li>
          <li><span>{t("Choose New Application and name it Loavy. Your friends will see “Listening to Loavy”.")}</span></li>
          <li><span>{t("Optional: upload a picture as the app icon. It shows next to songs from your own folders; YouTube Music songs show their cover.")}</span></li>
          <li><span>{t("Copy the Application ID from General Information, paste it above and turn the switch on.")}</span></li>
        </ol>
      </details>
    </div>
  );
}
