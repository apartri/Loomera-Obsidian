// Shared types for the Loomera KOReader Sync plugin.

/** One annotation as returned by GET /api/koreader/highlights. */
export interface ServerHighlight {
  /** Advisory server-side id. The plugin IGNORES this and computes its own anchor. */
  id: string;
  kind: "highlight" | "bookmark";
  /** Verbatim selected book text (highlight) or "in <chapter>" (bookmark). */
  text: string;
  /** User freeform note attached to the annotation; "" when none. */
  note: string;
  color: string;
  drawer: string;
  chapter: string;
  /** KOReader page XPointer/anchor string (display + bookmark anchor). */
  page: string;
  /** Reflowed page number — DISPLAY ONLY, never part of identity for highlights. */
  pageno: number;
  /** Start XPointer (highlights); "" on bookmarks. */
  pos0: string;
  /** End XPointer (highlights); "" on bookmarks. */
  pos1: string;
  /** Creation timestamp "YYYY-MM-DD HH:MM:SS" local — the stable identity field. */
  datetime: string;
  /** datetime_updated when edited, else "". */
  updated: string;
}

export interface ServerBook {
  /** .sdr folder name minus ".sdr". */
  book: string;
  title: string;
  authors: string;
  uuid: string;
  calibre_id: string;
  series: string;
  series_index: string | number;
  language: string;
  identifiers: string;
  highlights: ServerHighlight[];
}

export interface ServerResponse {
  books: ServerBook[];
  count: number;
  since: string | null;
  generated: string;
  library_missing?: boolean;
}

export interface LoomeraSettings {
  /** Primary base URL (LAN). Tried first. */
  baseUrl: string;
  /** Fallback base URL (Tailscale). Tried only on a network/connection failure. */
  fallbackUrl: string;
  /** Bearer token (SYNC_TOKEN). Never logged. */
  token: string;
  /** Local KOReader library folder. When set + readable on this machine, the
   *  plugin reads + parses sidecars directly (no HTTP) — the macOS case. */
  koreaderLibraryPath: string;
  highlightsFolder: string;
  fileNameTemplate: string;
  syncOnStartup: boolean;
  intervalMinutes: number;
  enableAutolink: boolean;
  minAutolinkTermLen: number;
  /** When true, render NEW highlight quotes with their KOReader color + drawer
   *  (lighten = colored highlight, underscore = underline, strikeout, invert). */
  mimicKoreaderStyle: boolean;
  includeBookmarks: boolean;
  /** When true, a matched (on-disk) block MAY have its marker scalars refreshed. Default OFF. */
  updateMetadataOnMatch: boolean;
  /** When true, never used to delete — reserved; default OFF (we never prune). */
  pruneDeleted: boolean;
  statusNotices: boolean;
  /** Machine state: max datetime successfully merged, for incremental ?since=. */
  sinceCursor: string;
}

export const DEFAULT_SETTINGS: LoomeraSettings = {
  baseUrl: "",
  fallbackUrl: "",
  token: "",
  koreaderLibraryPath: "",
  highlightsFolder: "KOReader/Highlights",
  fileNameTemplate: "{{title}} - {{authors}}",
  syncOnStartup: true,
  intervalMinutes: 180,
  enableAutolink: true,
  minAutolinkTermLen: 4,
  mimicKoreaderStyle: false,
  includeBookmarks: true,
  updateMetadataOnMatch: false,
  pruneDeleted: false,
  statusNotices: true,
  sinceCursor: "",
};
