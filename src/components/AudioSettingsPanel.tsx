import { useId } from "react";
import { AudioLines, RotateCcw, SlidersHorizontal } from "lucide-react";
import { audioPreferences, EQ_FREQUENCIES, EQ_PRESETS, useAudioPreferences } from "../lib/audioPreferences";
import { Switch } from "./Switch";
import { DialogShell } from "./OverlayDialogs";
import { t } from "../lib/i18n";

export function AudioSettingsPanel() {
  const settings = useAudioPreferences();
  return <section className="soundPanel" aria-label={t("Sound settings")}>
    <div className="soundSectionHeader"><div><SlidersHorizontal size={17} /><h3>{t("Equalizer")}</h3></div><Switch label={t("Enable equalizer")} checked={settings.eqEnabled} onChange={(eqEnabled) => audioPreferences.update({ eqEnabled })} /></div>
    <div className="eqPresetRow"><label>{t("Preset")}<select aria-label={t("Equalizer preset")} value={settings.preset} onChange={(event) => audioPreferences.preset(event.target.value)}>{!EQ_PRESETS[settings.preset] && <option value="Custom">{t("Custom")}</option>}{Object.keys(EQ_PRESETS).map((name) => <option key={name} value={name}>{t(name)}</option>)}</select></label><button className="secondaryAction" onClick={() => audioPreferences.update({ preset: "Flat", bands: [...EQ_PRESETS.Flat] })}><RotateCcw size={13} /> {t("Reset")}</button></div>
    <div className={settings.eqEnabled ? "eqBands" : "eqBands bypassed"}>
      {EQ_FREQUENCIES.map((frequency, index) => <label className="eqBand" key={frequency}><output>{settings.bands[index] > 0 ? "+" : ""}{settings.bands[index].toFixed(1)}</output><input type="range" aria-label={t("{0} Hz gain", frequency)} aria-valuetext={t("{0} decibels", settings.bands[index])} min={-12} max={12} step={.5} value={settings.bands[index]} onChange={(event) => audioPreferences.band(index, Number(event.target.value))} /><span>{frequency >= 1000 ? t("{0}k", frequency / 1000) : frequency}</span></label>)}
    </div>
    <p className="soundHint">{t("Ten bands · ±12 dB · automatic headroom for boosted presets")}</p>
    <div className="soundSectionHeader"><div><AudioLines size={17} /><h3>{t("Playback & movement")}</h3></div></div>
    <label className="soundToggle"><span><strong>{t("Gapless playback")}</strong><small>{t("Join prepared local tracks without a pause.")}</small></span><Switch label={t("Gapless playback")} checked={settings.gapless} onChange={(gapless) => audioPreferences.update({ gapless })} /></label>
    <label className="crossfadeControl"><span><strong>{t("Crossfade")}</strong><output>{settings.crossfade ? t("{0} seconds", settings.crossfade) : t("Off")}</output></span><input aria-label={t("Crossfade duration")} type="range" min={0} max={12} step={.5} value={settings.crossfade} onChange={(event) => audioPreferences.update({ crossfade: Number(event.target.value) })} /><small>{t("Overlap the end and beginning of songs. Set to zero for gapless joins.")}</small></label>
    <label className="soundToggle"><span><strong>{t("Subtle visualizer")}</strong><small>{t("Follow the music in the player. Respects reduced motion.")}</small></span><Switch label={t("Music visualizer")} checked={settings.visualizer} onChange={(visualizer) => audioPreferences.update({ visualizer })} /></label>
    <p className="soundHint">{t("Transitions are suspended in Jams to preserve synchronization. Very large or unsupported files use standard playback. EQ and visualization apply to local music.")}</p>
  </section>;
}

export function AudioSettingsDialog({ onClose }: { onClose: () => void }) {
  const id = useId();
  return <DialogShell title={t("Make it sound like you")} description={t("Equalizer, smooth transitions, and a little movement.")} labelledBy={id} onClose={onClose}><AudioSettingsPanel /></DialogShell>;
}
