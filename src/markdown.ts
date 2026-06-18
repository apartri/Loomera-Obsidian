// Pure, Obsidian-free, unit-testable functions: anchor identity, frontmatter
// split, KOHL block parsing, block rendering, and the autolink pass.
//
// Identity ("anchor") is keyed on IMMUTABLE KOReader fields so it is reproducible
// from BOTH the server JSON and the on-disk marker, and survives the user splicing
// [[wikilinks]] into the quote text:
//   highlight (has pos0):        sha1(datetime \x1f pos0 \x1f pos1)[:16]
//   bookmark/note-only (no pos0): sha1(datetime \x1f # \x1f pageno)[:16]
// NOTE: bookmarks key on pageno (the int the marker stores as "p"), NOT the page
// XPointer string — the XPointer is not present in legacy markers, so keying on it
// would make on-disk recomputation impossible.

import { createHash } from "crypto";
import type { ServerHighlight } from "./types";

const SEP = "\x1f";
// Greedy single-line capture so markers carrying nested objects (PDF pos tables)
// are captured whole, not truncated at the first inner "}".
export const KOHL_RE = /<!--\s*KOHL\s*(\{.*\})\s*-->/g;
// Block boundaries are ONLY recognized for a marker that begins a line. This stops
// a literal "<!-- KOHL ... -->" embedded mid-quote (in book text or a user note)
// from being treated as a block split / phantom anchor.
const BLOCK_MARKER_RE = /^[ \t]*<!--\s*KOHL\s*(\{.*\})\s*-->/gm;
const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

export interface MarkerObj {
  v?: number;
  id: string;
  p?: number;
  pos0?: string;
  pos1?: string;
  t: string;
  c?: string;
  d?: string;
}

export interface ParsedBlock {
  marker: MarkerObj;
  anchor: string;
  /** Chapter title if this block carries a "## " heading line, else "". */
  chapter: string;
  /** Verbatim block text (marker line + content), trailing separator/whitespace trimmed. */
  full: string;
  /** True when the marker carries pos0 (a highlight, not a bookmark). */
  isHighlight: boolean;
}

export function sha1_16(s: string): string {
  return createHash("sha1").update(s, "utf8").digest("hex").slice(0, 16);
}

export function anchorFromParts(
  t: string,
  pos0: string,
  pos1: string,
  pageno: number | string,
): string {
  const sig = pos0
    ? `${t}${SEP}${pos0}${SEP}${pos1}`
    : `${t}${SEP}#${SEP}${pageno}`;
  return sha1_16(sig);
}

export function anchorFromServer(h: ServerHighlight): string {
  return anchorFromParts(h.datetime || "", h.pos0 || "", h.pos1 || "", h.pageno ?? "");
}

export function anchorFromMarker(m: MarkerObj): string {
  // pos0/pos1 may be a PDF-coordinate OBJECT in legacy markers — only a non-empty
  // STRING xpointer counts as a position; otherwise fall back to the pageno anchor
  // (which matches what the server emits, since its regex drops object-valued pos).
  const pos0 = typeof m.pos0 === "string" ? m.pos0 : "";
  const pos1 = typeof m.pos1 === "string" ? m.pos1 : "";
  return anchorFromParts(m.t || "", pos0, pos1, m.p ?? "");
}

// A YAML frontmatter fence at the very start, tolerant of CRLF line endings and a
// leading UTF-8 BOM (notes edited on Windows / synced through git autocrlf).
const FM_RE = /^(?:﻿)?---\r?\n[\s\S]*?\r?\n---\r?\n/;

/** Split the leading YAML frontmatter fence (if any) off the front of a note. */
export function splitFrontmatter(text: string): { fm: string; body: string } {
  const m = FM_RE.exec(text);
  if (m) return { fm: m[0], body: text.slice(m[0].length) };
  return { fm: "", body: text };
}

/** Parse a note body into ordered KOHL blocks, keeping each block's text verbatim. */
export function parseBlocks(body: string): ParsedBlock[] {
  const out: ParsedBlock[] = [];
  const matches = [...body.matchAll(BLOCK_MARKER_RE)];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const start = m.index ?? 0;
    const end = i + 1 < matches.length ? (matches[i + 1].index ?? body.length) : body.length;
    let chunk = body.slice(start, end);
    // Trim a trailing "---" separator and surrounding whitespace (matches the
    // retired postprocess join semantics).
    chunk = chunk.replace(/\n+\s*---\s*\n*\s*$/, "").replace(/\s+$/, "");
    let marker: MarkerObj;
    try {
      marker = JSON.parse(m[1]);
    } catch {
      continue; // skip a malformed marker rather than corrupt the file
    }
    if (!marker || typeof marker.t !== "string") continue;
    // Chapter heading: a "## " line appearing before the "_Page " line.
    let chapter = "";
    for (const ln of chunk.split("\n")) {
      if (ln.startsWith("## ")) { chapter = ln.slice(3).trim(); break; }
      if (ln.startsWith("_Page ")) break;
    }
    out.push({
      marker,
      anchor: anchorFromMarker(marker),
      chapter,
      full: chunk,
      isHighlight: !!marker.pos0,
    });
  }
  return out;
}

export function formatDate(dt: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dt || "");
  if (!m) return dt || "";
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  if (mo < 1 || mo > 12) return dt;
  return `${MONTHS[mo - 1]} ${d}, ${m[1]}`;
}

/** Build the compact KOHL marker comment, matching the on-disk key order/shape. */
export function renderMarker(h: ServerHighlight, anchor: string): string {
  const obj: Record<string, unknown> = { v: 1, id: anchor, p: h.pageno };
  if (h.pos0) {
    obj.pos0 = h.pos0;
    obj.pos1 = h.pos1;
  }
  obj.t = h.datetime;
  if (h.color) obj.c = h.color;
  if (h.drawer) obj.d = h.drawer;
  return `<!-- KOHL ${JSON.stringify(obj)} -->`;
}

// ----------------------------------------------------------------- autolink

const MASK = String.fromCharCode(0); // \u0000 sentinel, never appears in note text

function escapeReg(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface TermPattern {
  term: string;
  rx: RegExp;
}

/** Build longest-first term patterns from a vocabulary of existing link targets. */
export function buildTermPatterns(terms: Iterable<string>, minLen: number): TermPattern[] {
  const uniq = new Set<string>();
  for (const t of terms) {
    const term = t.trim();
    if (term.length >= minLen && !/^\d+$/.test(term)) uniq.add(term);
  }
  return [...uniq]
    .sort((a, b) => b.length - a.length)
    .map((term) => ({
      term,
      // word-ish boundaries; never start right after a word char or "[".
      rx: new RegExp(`(?<![\\w\\[])${escapeReg(term)}(?![\\w\\]])`, "g"),
    }));
}

const PROSE_SKIP = ["<!--", "#", "_Page", "---", ">", "- ", "* "];

function isProseLine(line: string): boolean {
  const s = line.replace(/^\s+/, "");
  if (!s) return false;
  return !PROSE_SKIP.some((p) => s.startsWith(p));
}

/** Wrap bare vocabulary terms in a single line, never nesting inside existing links/code/URLs. */
export function autolinkLine(line: string, patterns: TermPattern[]): string {
  if (!patterns.length) return line;
  const masks: string[] = [];
  // Mask existing [[...]] / `code` / URLs first.
  let masked = line.replace(/(\[\[[^\]]*\]\])|(`[^`]*`)|(https?:\/\/\S+)/g, (mm) => {
    masks.push(mm);
    return `${MASK}${masks.length - 1}${MASK}`;
  });
  // Wrap each term; mask the freshly-inserted link immediately so a shorter term
  // can never nest inside it.
  for (const { term, rx } of patterns) {
    masked = masked.replace(rx, () => {
      masks.push(`[[${term}]]`);
      return `${MASK}${masks.length - 1}${MASK}`;
    });
  }
  // Restore all masked spans (originals + inserted links), innermost-safe.
  masked = masked.replace(new RegExp(`${MASK}(\\d+)${MASK}`, "g"), (_m, i) => masks[parseInt(i, 10)] ?? _m);
  return masked;
}

/** Autolink only prose lines of a (possibly multi-paragraph) text blob. */
export function autolinkProse(text: string, patterns: TermPattern[]): string {
  if (!patterns.length) return text;
  return text
    .split("\n")
    .map((line) => (isProseLine(line) ? autolinkLine(line, patterns) : line))
    .join("\n");
}

// ---------------------------------------------------------------- KOReader style

// KOReader highlight colors -> "R,G,B". Backgrounds use a translucent version so
// the text stays readable in both light and dark Obsidian themes.
const KO_COLORS: Record<string, string> = {
  red: "244,67,54", orange: "255,145,0", yellow: "255,214,0",
  green: "76,175,80", olive: "175,180,43", cyan: "0,188,212",
  blue: "33,150,243", purple: "156,39,176", gray: "150,150,150", grey: "150,150,150",
};
function koRgb(color: string): string {
  return KO_COLORS[(color || "").toLowerCase()] || KO_COLORS.yellow;
}

/** Wrap one paragraph of quote text to mimic a KOReader highlight's color + drawer.
 *  Uses inline HTML so Obsidian's reading view shows the colour (and still renders
 *  any inline [[links]] inside it). */
function styleParagraph(p: string, color: string, drawer: string): string {
  const rgb = koRgb(color);
  switch ((drawer || "lighten").toLowerCase()) {
    case "underscore":
    case "underline":
      return `<span style="border-bottom:0.14em solid rgb(${rgb})">${p}</span>`;
    case "strikeout":
    case "strikethrough":
      return `<span style="text-decoration:line-through;text-decoration-color:rgb(${rgb})">${p}</span>`;
    case "invert":
      return `<mark style="background-color:rgb(${rgb});color:#fff">${p}</mark>`;
    default: // "lighten" — a translucent highlighter
      return `<mark style="background-color:rgba(${rgb},0.4)">${p}</mark>`;
  }
}

/** Apply KOReader styling per paragraph (blank-line separated), leaving blanks alone. */
export function styleQuote(text: string, color: string, drawer: string): string {
  return text
    .split("\n\n")
    .map((p) => (p.trim() ? styleParagraph(p, color, drawer) : p))
    .join("\n\n");
}

// ----------------------------------------------------------------- render block

/** Render a fresh block for a NEW highlight. Existing blocks are never re-rendered. */
export function renderBlock(
  h: ServerHighlight,
  anchor: string,
  showChapter: boolean,
  patterns: TermPattern[],
  enableAutolink: boolean,
  mimicStyle = false,
): string {
  const lines: string[] = [renderMarker(h, anchor)];
  if (showChapter && h.chapter) lines.push(`## ${h.chapter}`);
  lines.push(`_Page ${h.pageno} • ${formatDate(h.datetime)}_`);
  let quote = (h.text || "").replace(/\s+$/, "");
  if (enableAutolink) quote = autolinkProse(quote, patterns);
  // Style only real highlights (they carry a color/pos); bookmarks stay plain.
  if (mimicStyle && h.kind !== "bookmark" && (h.color || h.pos0)) {
    quote = styleQuote(quote, h.color, h.drawer);
  }
  lines.push(quote);
  const note = (h.note || "").trim();
  if (note) {
    let noteText = (h.note || "").replace(/\s+$/, "");
    if (enableAutolink) noteText = autolinkProse(noteText, patterns);
    lines.push("");
    lines.push(noteText);
  }
  return lines.join("\n");
}

export function joinBlocks(blocks: string[]): string {
  return blocks.join("\n\n---\n\n");
}
