import { ListMusic, Quote, X } from "lucide-react";
import { useAudioSelector } from "../lib/useAudio";
import { LyricsPanel } from "./LyricsPanel";
import { QueuePanel } from "./QueuePanel";
import { SegmentedTabs } from "./SegmentedTabs";
import { useId } from "react";
import { t } from "../lib/i18n";

export type InspectorMode = "queue" | "lyrics" | "closed";

export function ListeningPanel({ mode, onModeChange }: { mode: Exclude<InspectorMode, "closed">; onModeChange: (mode: InspectorMode) => void }) {
  const current = useAudioSelector((state) => state.current);
  const upcoming = useAudioSelector((state) => state.upNext.length);
  const id = useId();
  return <aside className="sideInspector" aria-label={t("Listening panel")}>
    <header className="inspectorHeader">
      <SegmentedTabs id={id} label={t("Listening panel view")} value={mode} onChange={onModeChange} panelId={`${id}-panel`} options={[{ value: "queue", label: t("Queue"), icon: <ListMusic size={15} />, badge: upcoming }, { value: "lyrics", label: t("Lyrics"), icon: <Quote size={14} /> }]} />
      <button className="iconButton" aria-label={t("Close listening panel")} onClick={() => onModeChange("closed")}><X size={16} /></button>
    </header>
    <div className="inspectorTabPanel" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${mode}`}>{mode === "queue" ? <QueuePanel embedded onClose={() => onModeChange("closed")} /> : current ? <LyricsPanel track={current} /> : <div className="inspectorEmpty"><Quote size={30} strokeWidth={1} /><strong>{t("Lyrics live here")}</strong><p>{t("Play a song to follow along.")}</p></div>}</div>
  </aside>;
}
