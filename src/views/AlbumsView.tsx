import { Disc3, ArrowUpRight } from "lucide-react";
import { Cover } from "../components/Cover";
import { displayArtist } from "../lib/format";
import type { Album } from "../types";
import { t } from "../lib/i18n";

type Props = {
  albums: Album[];
  onOpenAlbum: (album: Album) => void;
  searching?: boolean;
};

export function AlbumsView({ albums, onOpenAlbum, searching = false }: Props) {
  if (!albums.length) {
    return <section className="emptyState"><span className="emptyRecord"><Disc3 size={36} strokeWidth={1.3} /></span><h2>{t("No albums found")}</h2><p>{searching ? t("Try a different album or artist.") : t("Album groupings will appear after a scan.")}</p></section>;
  }

  return (
    <section className="albumCollection">
      <header className="collectionIntro"><span className="libraryEyebrow">{t("YOUR LIBRARY")}</span><h2>{t("Albums")}</h2><p>{albums.length} {albums.length === 1 ? t("album") : t("albums")}</p></header>
      <div className="cardGrid">
      {albums.map((album) => (
        <button
          className="mediaCard"
          key={`${album.artist}-${album.title}`}
          onClick={() => onOpenAlbum(album)}
          title={t("Open {0}", album.title)}
        >
          <span className="albumCardArtwork"><Cover path={album.coverPath} title={album.title} size="lg" /><span className="albumOpenIcon" aria-hidden="true"><ArrowUpRight size={20} /></span></span>
          <h3>{album.title}</h3>
          <p>{displayArtist(album.artist)}</p>
          <small>{t("{0} tracks{1}", album.trackCount, album.year ? ` · ${album.year}` : "")}</small>
        </button>
      ))}
      </div>
    </section>
  );
}
