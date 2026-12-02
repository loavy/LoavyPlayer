import {
  Disc3,
  FolderOpen,
  Heart,
  ListMusic,
  ListPlus,
  Pin,
  PinOff,
  Play,
  SkipForward,
  Trash2,
  UserRound
} from "lucide-react";
import { useState } from "react";
import type { Track, TrackDeleteResult } from "../types";
import { api } from "../lib/api";
import { audioEngine } from "../lib/audioEngine";
import { toggleAudioTrackFavorite } from "../lib/favoriteActions";
import { displayTrackTitle } from "../lib/format";
import { errorMessage, useLibraryActions } from "../lib/LibraryContext";
import { ConfirmDialog } from "./OverlayDialogs";
import { ContextMenu, MenuItem, MenuSeparator, type MenuPoint } from "./ContextMenu";
import { PlaylistPicker } from "./PlaylistPicker";
import { t } from "../lib/i18n";
import { pinForTrack, pinStore, usePins } from "../lib/pins";
import { isYtMusicTrack } from "../lib/ytmusic";

export type SongContextMenuProps = {
  track: Track;
  point: MenuPoint;
  onClose: () => void;
  onNavigate?: () => void;
  playbackQueue?: readonly Track[];
  queueIndex?: number;
};

export function SongContextMenu({
  track,
  point,
  onClose,
  onNavigate,
  playbackQueue,
  queueIndex
}: SongContextMenuProps) {
  const { notify, openAlbum, openArtist } = useLibraryActions();
  const [showPlaylistPicker, setShowPlaylistPicker] = useState(false);
  const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const localTrack = !isRemoteTrack(track);
  const title = displayTrackTitle(track);
  const artist = track.artist?.trim();
  const album = track.album?.trim();
  const youtube = isYtMusicTrack(track);
  const pin = pinForTrack(track);
  usePins();
  const pinned = !!pin && pinStore.has(pin.kind, pin.key);

  function closeThen(action: () => unknown | Promise<unknown>) {
    onClose();
    void Promise.resolve()
      .then(action)
      .catch((error) => notify(errorMessage(error), "error"));
  }

  function play() {
    const requestedQueue = playbackQueue?.length ? [...playbackQueue] : [track];
    const requestedMatch = requestedQueue.findIndex((candidate) => sameTrack(candidate, track));
    const queue = requestedMatch >= 0 ? requestedQueue : [track];
    const matchingIndex = requestedMatch >= 0 ? requestedMatch : 0;
    const requestedIndex = queueIndex ?? matchingIndex;
    const index = requestedIndex >= 0
      && requestedIndex < queue.length
      && sameTrack(queue[requestedIndex], track)
      ? requestedIndex
      : Math.max(0, matchingIndex);
    closeThen(() => audioEngine.playTrack(track, queue, index));
  }

  function playNext() {
    closeThen(() => audioEngine.playNext(track));
  }

  function addToQueue() {
    closeThen(() => audioEngine.addToQueue(track));
  }

  async function toggleFavorite() {
    try {
      const favorite = await toggleAudioTrackFavorite(track.id, track.favorite);
      notify(favorite ? t("Added “{0}” to Favorites.", title) : t("Removed “{0}” from Favorites.", title), "success");
    } catch (error) {
      notify(t("Could not update Favorites: {0}", errorMessage(error)), "error");
    }
  }

  async function revealTrack() {
    try {
      await api.revealTrack(track.id);
    } catch (error) {
      notify(t("Could not show “{0}” in File Explorer: {1}", title, errorMessage(error)), "error");
    }
  }

  async function deleteTrack() {
    setDeleting(true);
    let removal: ReturnType<typeof audioEngine.prepareTrackRemoval> = null;
    try {
      removal = audioEngine.prepareTrackRemoval(track);
    } catch (error) {
      notify(t("Could not prepare “{0}” for deletion: {1}", title, errorMessage(error)), "error");
      setDeleting(false);
      return;
    }

    let result: TrackDeleteResult;
    try {
      result = await api.deleteTrackToTrash(track.id);
    } catch (error) {
      let rollbackMessage = "";
      if (removal) {
        try {
          const restored = await audioEngine.rollbackTrackRemoval(removal);
          if (!restored) rollbackMessage = " Playback state also could not be restored.";
        } catch (rollbackError) {
          rollbackMessage = ` Playback state also could not be restored: ${errorMessage(rollbackError)}`;
        }
      }
      notify(t("Could not move “{0}” to the Recycle Bin: {1}{2}", title, errorMessage(error), rollbackMessage), "error");
      setDeleting(false);
      return;
    }

    let queueWarning = "";
    if (removal) {
      try {
        const committed = await audioEngine.commitTrackRemoval(removal);
        if (!committed) queueWarning = "The playback queue changed before the deleted song could be removed from it.";
      } catch (error) {
        queueWarning = `The song was deleted, but the playback queue could not update: ${errorMessage(error)}`;
      }
    }

    notify(
      result.alreadyMissing
        ? t("“{0}” was already missing and has been removed from Loavy.", title)
        : t("Moved “{0}” to the Recycle Bin.", title),
      "success"
    );
    if (queueWarning) notify(queueWarning, "error");
    onClose();
  }

  if (showPlaylistPicker) {
    return <PlaylistPicker track={track} onClose={onClose} />;
  }

  if (showDeleteConfirmation) {
    return (
      <ConfirmDialog
        title={t("Delete song from disk?")}
        description={t("The audio file will be removed from Loavy and moved to the Windows Recycle Bin.")}
        detail={(
          <div className="songDeleteDetail">
            <strong>{title}</strong>
            <span className="songDeletePath">{track.path}</span>
          </div>
        )}
        confirmLabel={t("Move to Recycle Bin")}
        busy={deleting}
        danger
        onConfirm={() => void deleteTrack()}
        onClose={onClose}
      />
    );
  }

  return (
    <ContextMenu point={point} label={t("Actions for {0}", title)} onClose={onClose}>
      <MenuItem icon={<Play size={17} />} onSelect={play}>{t("Play")}</MenuItem>
      <MenuItem icon={<SkipForward size={17} />} onSelect={playNext}>{t("Play next")}</MenuItem>
      <MenuItem icon={<ListPlus size={17} />} onSelect={addToQueue}>{t("Add to queue")}</MenuItem>
      {pin && (
        <MenuItem icon={pinned ? <PinOff size={17} /> : <Pin size={17} />} onSelect={() => closeThen(() => {
          const nowPinned = pinStore.toggle(pin);
          notify(nowPinned ? t("Pinned “{0}” to the sidebar.", title) : t("Unpinned “{0}”.", title), "success");
        })}>
          {pinned ? t("Unpin from sidebar") : t("Pin to sidebar")}
        </MenuItem>
      )}

      {localTrack && <MenuSeparator />}
      {localTrack && (
        <MenuItem icon={<ListMusic size={17} />} onSelect={() => setShowPlaylistPicker(true)}>
          {t("Add to playlist…")}
        </MenuItem>
      )}
      {localTrack && (
        <MenuItem icon={<Heart size={17} fill={track.favorite ? "currentColor" : "none"} />} onSelect={() => closeThen(toggleFavorite)}>
          {track.favorite ? t("Remove from Favorites") : t("Add to Favorites")}
        </MenuItem>
      )}

      {!youtube && (artist || album) && <MenuSeparator />}
      {!youtube && artist && (
        <MenuItem icon={<UserRound size={17} />} onSelect={() => closeThen(() => {
          openArtist(artist);
          onNavigate?.();
        })}>
          {t("Go to artist")}
        </MenuItem>
      )}
      {!youtube && album && (
        <MenuItem icon={<Disc3 size={17} />} onSelect={() => closeThen(() => {
          openAlbum(album);
          onNavigate?.();
        })}>
          {t("Go to album")}
        </MenuItem>
      )}

      {localTrack && <MenuSeparator />}
      {localTrack && (
        <MenuItem icon={<FolderOpen size={17} />} onSelect={() => closeThen(revealTrack)}>
          {t("Show in File Explorer")}
        </MenuItem>
      )}
      {localTrack && (
        <MenuItem danger icon={<Trash2 size={17} />} onSelect={() => setShowDeleteConfirmation(true)}>
          {t("Delete song from disk…")}
        </MenuItem>
      )}
    </ContextMenu>
  );
}

export function isRemoteTrack(track: Track) {
  return track.id <= 0
    || /^https?:\/\//i.test(track.path)
    || track.fileExt.trim().toLocaleLowerCase() === "stream";
}

function sameTrack(left: Track, right: Track) {
  return left.id > 0 && right.id > 0
    ? left.id === right.id
    : left.path === right.path;
}
