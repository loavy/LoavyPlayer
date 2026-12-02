export type Track = {
  id: number;
  path: string;
  fileName: string;
  fileExt: string;
  fileSize: number;
  modifiedAt: number;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  albumArtist?: string | null;
  genre?: string | null;
  year?: number | null;
  trackNumber?: number | null;
  durationMs?: number | null;
  coverPath?: string | null;
  favorite: boolean;
  dateAdded: number;
  lastPlayedAt?: number | null;
  playCount: number;
};

export type Album = {
  title: string;
  artist?: string | null;
  year?: number | null;
  coverPath?: string | null;
  trackCount: number;
};

export type Artist = {
  name: string;
  trackCount: number;
  albumCount: number;
};

export type MusicFolder = {
  id: number;
  path: string;
  enabled: boolean;
  createdAt: number;
  lastScannedAt?: number | null;
};

export type ScanSummary = {
  foldersScanned: number;
  filesSeen: number;
  tracksAddedOrUpdated: number;
  tracksRemoved: number;
  errors: string[];
};

export type ScanProgress = {
  running: boolean;
  foldersScanned: number;
  totalFiles: number;
  filesSeen: number;
  tracksAddedOrUpdated: number;
  tracksRemoved: number;
  currentPath?: string | null;
  cancelled: boolean;
  errors: string[];
};

export type ScanTaskState = {
  running: boolean;
  cancelRequested: boolean;
};

export type FetcherDescriptor = {
  id: string;
  name: string;
  capabilities: string[];
  requiresApiKey: boolean;
};

export type ViewKey =
  | "home"
  | "stats"
  | "spotify"
  | "ytmusic"
  | "songs"
  | "albums"
  | "artists"
  | "playlists"
  | "folders"
  | "folderQueue"
  | "recent"
  | "favorites"
  | "room"
  | "downloader"
  | "settings";

export type RepeatMode = "off" | "all" | "one";

/** A song on YouTube Music. */
export type YtMusicTrack = {
  videoId: string;
  title: string;
  artists: string[];
  album?: string | null;
  durationMs?: number | null;
  thumbnail?: string | null;
};

export type YtMusicPlaylist = {
  id: string;
  title: string;
  subtitle?: string | null;
  thumbnail?: string | null;
  count?: number | null;
};

/** A card on a YouTube Music page (home, artist). */
export type YtMusicCard = {
  kind: "song" | "playlist" | "album" | "artist";
  /** Video ID for songs, playlist ID for playlists and albums, channel for artists. */
  id: string;
  title: string;
  subtitle?: string | null;
  thumbnail?: string | null;
  song?: YtMusicTrack | null;
};

export type YtMusicShelf = {
  title: string;
  cards: YtMusicCard[];
  /** Songs shown as a list ("Quick picks", "Top songs"). */
  list: boolean;
  /** The whole shelf as a playlist, for "See all". */
  morePlaylist?: string | null;
};

export type YtMusicPage = {
  title?: string | null;
  subtitle?: string | null;
  thumbnail?: string | null;
  shelves: YtMusicShelf[];
};

export type YtMusicPlaylistDetail = {
  id: string;
  title: string;
  tracks: YtMusicTrack[];
};

export type StreamedAudio = {
  path: string;
  bytes: number;
};

export type DiscordPresenceUpdate = {
  clientId: string;
  title: string;
  artist?: string | null;
  album?: string | null;
  coverUrl?: string | null;
  durationMs?: number | null;
  positionMs?: number | null;
  linkUrl?: string | null;
  linkLabel?: string | null;
};

export type DiscordPresenceStatus = {
  connected: boolean;
  message?: string | null;
  showing?: string | null;
};

export type DownloadSource = "spotify" | "web";

export type DownloadMode = "single" | "album" | "playlist";

export type DownloadFormat = "m4a" | "mp3" | "opus" | "flac";

export type MediaDownloadRequest = {
  source: DownloadSource;
  url: string;
  destinationDir: string | null;
  mode: DownloadMode;
  format: DownloadFormat;
  filenameTemplate: string;
  folderTemplate: string;
  applyFolderToSingle: boolean;
  /** Browser whose YouTube sign-in yt-dlp may use ("firefox", "chrome", ...). */
  cookiesFromBrowser?: string | null;
};

export type DownloadProgress = {
  source: DownloadSource;
  phase: "preparing" | "reading" | "matching" | "downloading" | "processing" | "embedding" | "saving";
  percent: number | null;
  bytesWritten: number;
  totalBytes: number | null;
  title: string;
  itemIndex: number | null;
  itemCount: number | null;
};

export type DownloadResult = {
  url: string;
  destination: string;
  files: string[];
  downloadedCount: number;
  /** Songs that were already in the folder and were left as they were. */
  skippedCount?: number;
  failedCount: number;
  warnings: string[];
  source: DownloadSource;
  mode: DownloadMode;
  format: DownloadFormat;
};

export type DownloaderStatus = {
  installed: boolean;
  version: string | null;
  running: boolean;
  spotdlInstalled: boolean;
  spotdlVersion: string | null;
  ffmpegInstalled: boolean;
  ffmpegVersion: string | null;
  jsRuntimeInstalled: boolean;
  jsRuntimeVersion: string | null;
  jsRuntimeName: string | null;
  ytDlp: DownloaderToolHealth;
  ffmpeg: DownloaderToolHealth;
  jsRuntime: DownloaderToolHealth;
  spotdl: DownloaderToolHealth;
};

export type DownloaderToolHealthState = "ready" | "missing" | "corrupt" | "updateAvailable";

export type DownloaderToolHealth = {
  state: DownloaderToolHealthState;
  version: string | null;
  expectedVersion: string | null;
  provider: string | null;
  detail: string | null;
};

export type DownloadDiagnostic = {
  loavyVersion: string;
  ytDlpVersion: string | null;
  ffmpegVersion: string | null;
  jsRuntime: string | null;
  source: DownloadSource;
  requestedFormat: DownloadFormat;
  exitCode: number | null;
  reason: string;
  relevantStderr: string;
};

export type DownloadFailure = {
  message: string;
  category: string;
  retryable: boolean;
  diagnostic: DownloadDiagnostic | null;
};

export type RoomCreateRequest = {
  name: string;
  password: string;
  maxUsers?: number | null;
  allowGuestQueue: boolean;
  allowGuestControl: boolean;
  guestSongDir?: string | null;
  bindAddr?: string | null;
  port?: number | null;
};

export type RoomJoinRequest = {
  host: string;
  port: number;
  roomName: string;
  password: string;
  displayName: string;
};

export type RoomStatus = {
  running: boolean;
  name?: string | null;
  bindAddr?: string | null;
  port?: number | null;
  shareAddr?: string | null;
  publicAddr?: string | null;
  localJoin?: string | null;
  publicJoin?: string | null;
  connectedUsers: number;
  users: RoomUser[];
  maxUsers?: number | null;
  allowGuestQueue: boolean;
  allowGuestControl: boolean;
  guestSongDir?: string | null;
  networkAddresses: RoomNetworkAddress[];
};

export type RoomNetworkAddress = {
  interfaceName: string;
  address: string;
  joinAddress: string;
};

export type RoomUser = {
  id: number;
  displayName: string;
  remoteAddr: string;
  joinedAt: number;
};

export type RoomPlaybackState = {
  trackId?: number | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  coverPath?: string | null;
  streamPath?: string | null;
  durationMs?: number | null;
  positionMs: number;
  playing: boolean;
  hostTimestampMs: number;
  /** Where the song comes from. Older Loavy versions leave it out. */
  source?: "local" | "ytmusic" | "spotify" | null;
  videoId?: string | null;
  spotifyUri?: string | null;
};

export type TrackLyrics = {
  trackId: number;
  plainText?: string | null;
  syncedText?: string | null;
  source?: string | null;
  updatedAt: number;
};

export type TrackLyricsUpdate = {
  trackId: number;
  plainText?: string | null;
  syncedText?: string | null;
  source?: string | null;
};

export type LyricsMatch = {
  id: number;
  trackName: string | null;
  artistName: string | null;
  albumName: string | null;
  duration: number | null;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
};

export type TrackPlaybackStats = {
  trackId: number;
  lastPlayedAt: number;
  playCount: number;
};

export type LibraryFolderEntry = {
  rootId: number;
  relativePath: string;
  name: string;
  path: string;
  directTrackCount: number;
  indexedTrackCount: number;
};

export type LibraryTrackCopyConflictAction = "report" | "keepBoth";

export type LibraryTrackCopyResult =
  | { status: "copied"; folder: LibraryFolderEntry; track: Track }
  | { status: "alreadyPresent"; folder: LibraryFolderEntry; track: Track }
  | {
      status: "conflict";
      folder: LibraryFolderEntry;
      existingPath: string;
      suggestedFileName: string;
    };

export type PlaylistFolderCreateResult =
  | { status: "created"; folder: LibraryFolderEntry; copy?: LibraryTrackCopyResult | null }
  | { status: "alreadyExists"; folder: LibraryFolderEntry };

export type LibraryFolderListing = {
  rootId: number;
  relativePath: string;
  path: string;
  folders: LibraryFolderEntry[];
};

export type FolderRenameResult = {
  rootId: number;
  oldRelativePath: string;
  newRelativePath: string;
  path: string;
  affectedTrackIds: number[];
};

export type FolderInspection = {
  rootId: number;
  relativePath: string;
  path: string;
  indexedTrackCount: number;
  descendantFolderCount: number;
};

export type FolderDeleteResult = {
  rootId: number;
  relativePath: string;
  path: string;
  removedTrackIds: number[];
  alreadyMissing: boolean;
};

export type TrackDeleteResult = {
  trackId: number;
  path: string;
  alreadyMissing: boolean;
  coverRemoved: boolean;
};

export type LibraryChange = {
  kind: string;
  trackIds: number[];
  rootId: number | null;
};

export type RoomJoinResult = {
  success: boolean;
  message: string;
  playback?: RoomPlaybackState | null;
};

export type RoomClientStatus = {
  connected: boolean;
  host?: string | null;
  port?: number | null;
  roomName?: string | null;
  displayName?: string | null;
  connectedAt?: number | null;
  allowGuestControl: boolean;
};

export type DiscoveredRoom = {
  name: string;
  host: string;
  port: number;
  passwordRequired: boolean;
  connectedUsers: number;
  maxUsers?: number | null;
  allowGuestControl: boolean;
  lastSeenAt: number;
};

export type RoomGuestTrack = {
  playback: RoomPlaybackState;
  path: string;
};
