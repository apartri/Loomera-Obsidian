// Local KOReader sidecar reader + parser (TypeScript port of the server's
// koreader_highlights.py). Lets the plugin read highlights DIRECTLY from a local
// koreader library folder — used on macOS, where the KOReader plugin pushes to the
// bundled local server and Obsidian runs on the same machine, so no HTTP endpoint
// is needed. Produces the SAME ServerBook/ServerHighlight shape the HTTP path
// returns, so the merge engine is identical regardless of source.
//
// Desktop-only: uses Node fs. Parsing mirrors the Python parser exactly (tolerant
// brace-walking that respects Lua strings + escapes), so anchors match byte-for-byte.

import * as fs from "fs";
import * as path from "path";
import type { ServerBook, ServerHighlight } from "./types";

const KV_RE = /\["(\w+)"\]\s*=\s*(?:"((?:\\.|[^"\\])*)"|(-?\d+))/gs;

function unescapeLua(v: string): string {
  // Lua escapes + the '\<newline>' line continuation KOReader writes in
  // multi-line fields (identifiers/keywords/description).
  return v
    .replace(/\\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, "\\");
}

/** Return [content-between-braces, index-past-closer] for the {...} at s[i]. */
function walkBlock(s: string, i: number): [string | null, number] {
  let depth = 0, inStr = false, esc = false, p = i;
  const n = s.length;
  while (p < n) {
    const ch = s[p];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return [s.slice(i + 1, p), p + 1];
    }
    p++;
  }
  return [null, p];
}

function parseKV(body: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  KV_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = KV_RE.exec(body)) !== null) {
    out[m[1]] = m[2] !== undefined ? unescapeLua(m[2]) : parseInt(m[3], 10);
  }
  return out;
}

function parseDocProps(content: string): Record<string, string | number> {
  const i = content.indexOf('["doc_props"]');
  if (i < 0) return {};
  const j = content.indexOf("{", i);
  if (j < 0) return {};
  const [block] = walkBlock(content, j);
  return block === null ? {} : parseKV(block);
}

function parseIdentifiers(props: Record<string, string | number>): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = String(props.identifiers || "");
  for (const line of raw.split("\n")) {
    const idx = line.indexOf(":");
    if (idx >= 0) out[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return out;
}

function parseAnnotations(content: string): Record<string, string | number>[] {
  const i = content.indexOf('["annotations"]');
  if (i < 0) return [];
  const j = content.indexOf("{", i);
  if (j < 0) return [];
  const [block] = walkBlock(content, j);
  if (block === null) return [];
  const out: Record<string, string | number>[] = [];
  const entryRe = /\[\d+\]\s*=\s*\{/g;
  let k = 0;
  while (k < block.length) {
    entryRe.lastIndex = 0;
    const m = entryRe.exec(block.slice(k));
    if (!m) break;
    // Absolute index of the entry's opening "{", then walk to past its "}".
    const open = k + m.index + m[0].length - 1;
    const [body, end] = walkBlock(block, open);
    if (body === null) break;
    out.push(parseKV(body));
    k = end; // `end` is already absolute; advance past this entry (NOT k += end)
  }
  return out;
}

/** Parse one metadata.*.lua sidecar's content into a ServerBook. */
export function parseSidecar(content: string, bookKey: string): ServerBook {
  const props = parseDocProps(content);
  const ids = parseIdentifiers(props);
  const highlights: ServerHighlight[] = [];
  for (const a of parseAnnotations(content)) {
    const dt = String(a.datetime || "");
    const pos0 = a.pos0 != null ? String(a.pos0) : "";
    const pos1 = a.pos1 != null ? String(a.pos1) : "";
    const color = a.color != null ? String(a.color) : "";
    const drawer = a.drawer != null ? String(a.drawer) : "";
    const isHl = !!(pos0 && color && drawer);
    let pageno = 0;
    const pn = a.pageno;
    if (typeof pn === "number") pageno = pn;
    else if (typeof pn === "string" && /^-?\d+$/.test(pn)) pageno = parseInt(pn, 10);
    highlights.push({
      id: "",
      kind: isHl ? "highlight" : "bookmark",
      text: a.text != null ? String(a.text) : "",
      note: a.note != null ? String(a.note) : "",
      color, drawer,
      chapter: a.chapter != null ? String(a.chapter) : "",
      page: a.page != null ? String(a.page) : "",
      pageno,
      pos0, pos1,
      datetime: dt,
      updated: a.datetime_updated != null ? String(a.datetime_updated) : "",
    });
  }
  return {
    book: bookKey,
    title: props.title != null ? String(props.title) : bookKey,
    authors: props.authors != null ? String(props.authors) : "",
    uuid: ids.uuid || "",
    calibre_id: ids.calibre || "",
    series: props.series != null ? String(props.series) : "",
    series_index: props.series_index != null ? String(props.series_index) : "",
    language: props.language != null ? String(props.language) : "",
    identifiers: props.identifiers != null ? String(props.identifiers) : "",
    highlights,
  };
}

/** Read every <dir>/*.sdr/metadata.*.lua and return books with >=1 annotation. */
export function readLibrary(dir: string): ServerBook[] {
  const books: ServerBook[] = [];
  let entries: string[];
  try {
    entries = fs.readdirSync(dir).sort();
  } catch {
    return books;
  }
  for (const sdr of entries) {
    if (!sdr.endsWith(".sdr")) continue;
    const sdrPath = path.join(dir, sdr);
    let lua = path.join(sdrPath, "metadata.epub.lua");
    if (!fs.existsSync(lua)) {
      let alt: string | undefined;
      try {
        alt = fs.readdirSync(sdrPath).find((f) => f.startsWith("metadata.") && f.endsWith(".lua"));
      } catch {
        alt = undefined;
      }
      if (!alt) continue;
      lua = path.join(sdrPath, alt);
    }
    let content: string;
    try {
      content = fs.readFileSync(lua, "utf8");
    } catch {
      continue;
    }
    const book = parseSidecar(content, sdr.slice(0, -4));
    if (book.highlights.length) books.push(book);
  }
  return books;
}

/** True if `p` is a readable directory on THIS machine (local-source gate). */
export function isReadableDir(p: string): boolean {
  if (!p) return false;
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}
