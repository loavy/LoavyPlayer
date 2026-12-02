import { mediaSrc } from "../lib/media";
import { Music } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { t } from "../lib/i18n";

type Props = {
  path?: string | null;
  title?: string;
  size?: "sm" | "md" | "lg";
};

export function Cover({ path, title, size = "md" }: Props) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [path]);
  if (path && !failed) {
    return <img className={`cover ${size}`} src={mediaSrc(path)} referrerPolicy="no-referrer" alt={title || t("Album cover")} loading="lazy" decoding="async" onError={() => setFailed(true)} />;
  }

  return (
    <div className={`cover placeholder ${size}`} role="img" aria-label={title ? t("{0}, no cover", title) : t("No cover")} style={{ "--cover-hue": [...(title || "Loavy")].reduce((hash, letter) => (hash * 31 + letter.charCodeAt(0)) % 360, 0) } as CSSProperties}>
      <Music size={size === "sm" ? 16 : 26} />
    </div>
  );
}
