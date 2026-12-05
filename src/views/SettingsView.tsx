import { FolderPlus, KeyRound, Paintbrush, RefreshCw, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import type { CSSProperties } from "react";
import { Switch } from "../components/Switch";
import { AudioSettingsPanel } from "../components/AudioSettingsPanel";
import { DiscordSettingsPanel } from "../components/DiscordSettingsPanel";
import type { FetcherDescriptor, MusicFolder, ScanProgress, ScanSummary } from "../types";
import { languageSetting, locale, setLanguageSetting, t, type LanguageSetting } from "../lib/i18n";

const ACCENT_PRESETS = [
  { name: "Iris", value: "#a3adff" },
  { name: "Honey", value: "#f2b661" },
  { name: "Rose", value: "#f08aa6" },
  { name: "Lilac", value: "#b49cf2" },
  { name: "Lagoon", value: "#7cc8d6" },
  { name: "Fern", value: "#8fd19e" },
  { name: "Ember", value: "#f2876b" }
];

type Props = {
  folders: MusicFolder[];
  fetchers: FetcherDescriptor[];
  scanning: boolean;
  scanSummary: ScanSummary | null;
  scanProgress: ScanProgress | null;
  theme: string;
  accent: string;
  density: string;
  cardStyle: string;
  playerStyle: string;
  offlineMode: boolean;
  backgroundMode: boolean;
  fontScale: string;
  showCovers: boolean;
  reduceMotion: boolean;
  cornerStyle: string;
  backgroundStyle: string;
  highContrast: boolean;
  glass: boolean;
  /** False on Linux, where windows can't be see-through. */
  glassAvailable?: boolean;
  glassOpacity: number;
  onGlassChange: (enabled: boolean) => void;
  onGlassOpacityChange: (opacity: number) => void;
  showTrackFormat: boolean;
  onAddFolder: () => void;
  onRemoveFolder: (folderId: number) => void;
  onScan: () => void;
  onCancelScan: () => void;
  onThemeChange: (theme: string) => void;
  onAccentChange: (accent: string) => void;
  onDensityChange: (density: string) => void;
  onCardStyleChange: (cardStyle: string) => void;
  onPlayerStyleChange: (playerStyle: string) => void;
  onFontScaleChange: (fontScale: string) => void;
  onShowCoversChange: (enabled: boolean) => void;
  onReduceMotionChange: (enabled: boolean) => void;
  onCornerStyleChange: (style: string) => void;
  onBackgroundStyleChange: (style: string) => void;
  onHighContrastChange: (enabled: boolean) => void;
  onShowTrackFormatChange: (enabled: boolean) => void;
  onOfflineModeChange: (enabled: boolean) => void;
  onBackgroundModeChange: (enabled: boolean) => void;
  onApiKeyChange: (provider: string, key: string) => void;
};

export function SettingsView(props: Props) {
  const folderCountLabel = props.folders.length === 1 ? t("1 folder") : t("{0} folders", props.folders.length);
  const lastScanLabel = props.folders.some((folder) => folder.lastScannedAt)
    ? t("Recent scan available")
    : t("No scan activity yet");

  return (
    <section className="settingsStack">
      <div className="settingsHero">
        <div>
          <span className="eyebrow">{t("Configuration")}</span>
          <h2>{t("Settings")}</h2>
          <p>{t("Where Loavy finds your music, how it sounds, and how it looks.")}</p>
        </div>
        <div className="settingsHeroChips">
          <span className="chip"><Sparkles size={15} /> {folderCountLabel}</span>
          <span className="chip"><ShieldCheck size={15} /> {props.offlineMode ? t("Offline ready") : t("Online ready")}</span>
        </div>
      </div>

      <div className="settingsPanel">
        <header><FolderPlus size={19} /><h2>{t("Music folders")}</h2></header>
        <div className="settingsPanelIntro">
          <p>{t("Pick the folders that Loavy should watch and keep in sync.")}</p>
          <div className="settingsMeta">
            <span>{folderCountLabel}</span>
            <span>{lastScanLabel}</span>
          </div>
        </div>
        <div className="settingsActions">
          <button className="primaryAction" onClick={props.onAddFolder}><FolderPlus size={17} /> {t("Add folder")}</button>
          <button className="secondaryAction" onClick={props.onScan} disabled={props.scanning}>
            <RefreshCw size={17} className={props.scanning ? "spin" : ""} /> {props.scanning ? t("Scanning") : t("Scan")}
          </button>
          {props.scanning && <button className="secondaryAction" onClick={props.onCancelScan}>{t("Cancel")}</button>}
        </div>
        <div className="folderList">
          {props.folders.map((folder) => (
            <div className="folderRow" key={folder.id}>
              <div>
                <strong>{folder.path}</strong>
                <span title={folder.lastScannedAt ? new Date(folder.lastScannedAt).toLocaleString() : undefined}>{folder.lastScannedAt ? t("Last scanned {0}", relativeTime(folder.lastScannedAt)) : t("Not scanned yet")}</span>
              </div>
              <button className="secondaryAction dangerAction" onClick={() => props.onRemoveFolder(folder.id)} title={t("Remove folder")}>
                <Trash2 size={16} /> {t("Remove")}
              </button>
            </div>
          ))}
          {!props.folders.length && <p className="muted">{t("No folders selected yet.")}</p>}
        </div>
        {props.scanSummary && (
          <p className="scanSummary">
            {t("Saw {0} files, updated {1}, removed {2}.", props.scanSummary.filesSeen, props.scanSummary.tracksAddedOrUpdated, props.scanSummary.tracksRemoved)}
          </p>
        )}
        {props.scanProgress && (
          <div className="scanProgress">
            <div>
              <span style={{ width: `${scanPercent(props.scanProgress)}%` }} />
            </div>
            <p>
              {t("{0} - {1}{2} files - {3} updated", props.scanProgress.running ? t("Scanning") : t("Scan finished"), props.scanProgress.filesSeen, props.scanProgress.totalFiles ? ` / ${props.scanProgress.totalFiles}` : "", props.scanProgress.tracksAddedOrUpdated)}
            </p>
            {props.scanProgress.currentPath && <small>{props.scanProgress.currentPath}</small>}
          </div>
        )}
      </div>

      <div className="settingsPanel audioSettingsPanel"><header><Sparkles size={19} /><h2>{t("Sound")}</h2></header><AudioSettingsPanel /></div>
      <div className="settingsPanel">
        <header><Paintbrush size={19} /><h2>{t("Appearance")}</h2></header>
        <div className="glassSettings">
          <label className="soundToggle"><span><strong>{t("Glass & blur")}</strong><small>{props.glassAvailable === false ? t("Available on Windows; Linux windows can't show the desktop through.") : t("Translucent surfaces and native desktop blur on Windows.")}</small></span><Switch label={t("Glass and blur")} checked={props.glass} onChange={props.onGlassChange} disabled={props.glassAvailable === false} /></label>
          <label className="crossfadeControl"><span><strong>{t("Surface opacity")}</strong><output>{props.glassOpacity}%</output></span><input aria-label={t("Surface opacity")} type="range" min={40} max={95} step={5} disabled={!props.glass} value={props.glassOpacity} onChange={(event) => props.onGlassOpacityChange(Number(event.target.value))} /><small>{t("Lower opacity lets more of your desktop show through.")}</small></label>
        </div>
        <div className="settingsPanelIntro">
          <p>{t("Shape the look and behavior of lists, cards, and the player shell.")}</p>
        </div>

        <div className="settingsGroup">
          <div className="settingsGroupHeader">{t("Look & feel")}</div>
          <div className="settingsGrid">
            <label className="field">
              <div className="fieldMeta">
                <span>{t("Language")}</span>
                <small>{languageSetting() === "auto" ? t("Follows Windows") : languageSetting() === "pt-BR" ? "Português" : "English"}</small>
              </div>
              <select aria-label={t("Language")} value={languageSetting()} onChange={(event) => { setLanguageSetting(event.target.value as LanguageSetting); window.location.reload(); }}>
                <option value="auto">{t("Automatic")}</option>
                <option value="en">English (US)</option>
                <option value="pt-BR">Português (Brasil)</option>
              </select>
            </label>
            <label className="field">
              <div className="fieldMeta">
                <span>{t("Mode")}</span>
                <small>{props.theme === "dark" ? t("Cinematic") : t("Bright")}</small>
              </div>
              <select value={props.theme} onChange={(event) => props.onThemeChange(event.target.value)}>
                <option value="dark">{t("Dark")}</option>
                <option value="light">{t("Light")}</option>
              </select>
            </label>
            <div className="field accentField" role="group" aria-label={t("Accent color")}>
              <div className="fieldMeta">
                <span>{t("Accent")}</span>
                <small>{ACCENT_PRESETS.find((preset) => preset.value === props.accent.toLowerCase())?.name || t("Custom")}</small>
              </div>
              <div className="accentSwatches">
                {ACCENT_PRESETS.map((preset) => (
                  <button key={preset.value} type="button" className={preset.value === props.accent.toLowerCase() ? "accentSwatch active" : "accentSwatch"} style={{ "--swatch": preset.value } as CSSProperties} onClick={() => props.onAccentChange(preset.value)} aria-label={t("Use {0} accent", preset.name)} aria-pressed={preset.value === props.accent.toLowerCase()} title={preset.name} />
                ))}
                <label className="accentCustom" title={t("Pick any color")}>
                  <input type="color" value={props.accent} onChange={(event) => props.onAccentChange(event.target.value)} aria-label={t("Custom accent color")} />
                </label>
              </div>
            </div>
            <label className="field">
              <div className="fieldMeta">
                <span>{t("Density")}</span>
                <small>{optionLabel(props.density)}</small>
              </div>
              <select value={props.density} onChange={(event) => props.onDensityChange(event.target.value)}>
                <option value="comfortable">{t("Comfortable")}</option>
                <option value="compact">{t("Compact")}</option>
                <option value="spacious">{t("Spacious")}</option>
              </select>
            </label>
            <label className="field">
              <div className="fieldMeta">
                <span>{t("Cards")}</span>
                <small>{optionLabel(props.cardStyle)}</small>
              </div>
              <select value={props.cardStyle} onChange={(event) => props.onCardStyleChange(event.target.value)}>
                <option value="soft">{t("Soft")}</option>
                <option value="flat">{t("Flat")}</option>
                <option value="glass">{t("Glass")}</option>
              </select>
            </label>
            <label className="field">
              <div className="fieldMeta">
                <span>{t("Corners")}</span>
                <small>{optionLabel(props.cornerStyle)}</small>
              </div>
              <select value={props.cornerStyle} onChange={(event) => props.onCornerStyleChange(event.target.value)}>
                <option value="rounded">{t("Rounded")}</option>
                <option value="soft">{t("Soft")}</option>
                <option value="square">{t("Square")}</option>
              </select>
            </label>
            <label className="field">
              <div className="fieldMeta">
                <span>{t("Background")}</span>
                <small>{optionLabel(props.backgroundStyle)}</small>
              </div>
              <select value={props.backgroundStyle} onChange={(event) => props.onBackgroundStyleChange(event.target.value)}>
                <option value="ambient">{t("Ambient glow")}</option>
                <option value="subtle">{t("Subtle glow")}</option>
                <option value="solid">{t("Solid")}</option>
              </select>
            </label>
            <label className="field">
              <div className="fieldMeta">
                <span>{t("Player")}</span>
                <small>{optionLabel(props.playerStyle)}</small>
              </div>
              <select value={props.playerStyle} onChange={(event) => props.onPlayerStyleChange(event.target.value)}>
                <option value="docked">{t("Docked")}</option>
                <option value="floating">{t("Floating")}</option>
                <option value="compact">{t("Compact")}</option>
              </select>
            </label>
            <label className="field">
              <div className="fieldMeta">
                <span>{t("Font size")}</span>
                <small>{props.fontScale}%</small>
              </div>
              <input type="range" min={90} max={115} step={5} value={props.fontScale} onChange={(event) => props.onFontScaleChange(event.target.value)} />
            </label>
          </div>
        </div>

        <div className="settingsGroup">
          <div className="settingsGroupHeader">{t("Behavior")}</div>
          <div className="settingsGrid">
            <label className="toggleRow toggleCard">
              <span>
                <strong>{t("Show covers")}</strong>
                <small>{t("Use artwork in list views")}</small>
              </span>
              <Switch checked={props.showCovers} onChange={props.onShowCoversChange} label={t("Show covers")} />
            </label>
            <label className="toggleRow toggleCard">
              <span>
                <strong>{t("Show file format")}</strong>
                <small>{t("Display extensions alongside titles")}</small>
              </span>
              <Switch checked={props.showTrackFormat} onChange={props.onShowTrackFormatChange} label={t("Show file format")} />
            </label>
            <label className="toggleRow toggleCard">
              <span>
                <strong>{t("High contrast")}</strong>
                <small>{t("Improve readability on busy surfaces")}</small>
              </span>
              <Switch checked={props.highContrast} onChange={props.onHighContrastChange} label={t("High contrast")} />
            </label>
            <label className="toggleRow toggleCard">
              <span>
                <strong>{t("Reduce motion")}</strong>
                <small>{t("Keep animations calmer and lighter")}</small>
              </span>
              <Switch checked={props.reduceMotion} onChange={props.onReduceMotionChange} label={t("Reduce motion")} />
            </label>
            <label className="toggleRow toggleCard">
              <span>
                <strong>{t("Offline mode")}</strong>
                <small>{t("Prefer local data and skip remote lookups")}</small>
              </span>
              <Switch checked={props.offlineMode} onChange={props.onOfflineModeChange} label={t("Offline mode")} />
            </label>
            <label className="toggleRow toggleCard">
              <span>
                <strong>{t("Keep running in background")}</strong>
                <small>{t("Close to the system tray instead of quitting")}</small>
              </span>
              <Switch checked={props.backgroundMode} onChange={props.onBackgroundModeChange} label={t("Keep running in background")} />
            </label>
          </div>
        </div>
      </div>

      <DiscordSettingsPanel />

      <div className="settingsPanel">
        <header><KeyRound size={19} /><h2>{t("Fetcher providers")}</h2></header>
        <div className="settingsPanelIntro">
          <p>{t("These providers enrich artist and album details. Your keys stay on this device.")}</p>
        </div>
        <div className="fetcherList">
          {props.fetchers.map((fetcher) => (
            <div className="fetcherRow" key={fetcher.id}>
              <div className="fetcherInfo">
                <div className="fetcherHeading">
                  <strong>{fetcher.name}</strong>
                  <span className={`providerBadge ${fetcher.requiresApiKey ? "needsKey" : "ready"}`}>
                    {fetcher.requiresApiKey ? t("Needs key") : t("Ready")}
                  </span>
                </div>
                <span>{fetcher.capabilities.join(", ")}{fetcher.requiresApiKey ? t(" - API key required") : t(" - no key required")}</span>
              </div>
              {fetcher.requiresApiKey && (
                <input
                  type="password"
                  placeholder={t("API key")}
                  onBlur={(event) => props.onApiKeyChange(fetcher.id, event.target.value)}
                />
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function scanPercent(progress: ScanProgress) {
  if (!progress.running && !progress.cancelled) return 100;
  if (!progress.totalFiles) return progress.running ? 8 : 100;
  return Math.min(100, Math.max(4, Math.round((progress.filesSeen / progress.totalFiles) * 100)));
}

const OPTION_LABELS: Record<string, string> = {
  comfortable: "Comfortable", compact: "Compact", spacious: "Spacious", soft: "Soft", flat: "Flat", glass: "Glass",
  rounded: "Rounded", square: "Square", ambient: "Ambient glow", subtle: "Subtle glow", solid: "Solid", docked: "Docked", floating: "Floating"
};

function optionLabel(value: string) {
  return OPTION_LABELS[value] ? t(OPTION_LABELS[value]) : value;
}

function relativeTime(at: number) {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return t("just now");
  if (minutes < 60) return t("{0} min ago", minutes);
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("{0} h ago", hours);
  const days = Math.round(hours / 24);
  if (days < 7) return days === 1 ? t("yesterday") : t("{0} days ago", days);
  return new Date(at).toLocaleDateString(locale());
}
