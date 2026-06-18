// The merge engine. Operates on a note BODY (frontmatter handled separately by
// the caller via processFrontMatter). Identity is the anchor; existing blocks are
// kept byte-for-byte so the user's inline [[wikilinks]] and notes survive.

import type { LoomeraSettings, ServerBook, ServerHighlight } from "./types";
import {
  anchorFromServer,
  joinBlocks,
  parseBlocks,
  renderBlock,
  TermPattern,
} from "./markdown";

export interface MergeResult {
  /** New body text (after frontmatter). */
  newBody: string;
  /** True when newBody differs from the input (i.e. we should write). */
  changed: boolean;
  /** Number of net-new blocks appended. */
  addedCount: number;
  /** Number of net-new blocks that carried a user note. */
  addedNotes: number;
  /** Final count of highlight-kind blocks (markers with pos0). */
  highlightCount: number;
  /** Max "YYYY-MM-DD" date across all final blocks, or "" if none. */
  lastReadDate: string;
}

function dateOf(t: string): string {
  return (t || "").slice(0, 10);
}

export function mergeBody(
  existingBody: string | null,
  book: ServerBook,
  patterns: TermPattern[],
  settings: LoomeraSettings,
): MergeResult {
  const existing = existingBody ? parseBlocks(existingBody) : [];
  const byAnchor = new Set(existing.map((b) => b.anchor));

  // Chapter context flowing into any appended blocks.
  let lastChapter = "";
  let maxDate = "";
  let highlightCount = 0;
  for (const b of existing) {
    if (b.chapter) lastChapter = b.chapter;
    if (b.isHighlight) highlightCount += 1;
    const d = dateOf(b.marker.t);
    if (d > maxDate) maxDate = d;
  }

  // Filter incoming.
  let incoming: ServerHighlight[] = book.highlights || [];
  if (!settings.includeBookmarks) {
    incoming = incoming.filter((h) => h.kind !== "bookmark");
  }

  // Classify: keep only genuinely-new anchors, deduping within the incoming set.
  const seen = new Set<string>();
  const news: ServerHighlight[] = [];
  for (const h of incoming) {
    const a = anchorFromServer(h);
    if (byAnchor.has(a) || seen.has(a)) continue;
    seen.add(a);
    news.push(h);
  }

  // No new highlights for an existing note -> keep the file byte-for-byte. This is
  // the adoption no-op and the edit-preservation guarantee: we never re-serialize
  // (and thus never normalize whitespace in) a note we have nothing to add to.
  if (news.length === 0 && existingBody !== null) {
    return {
      newBody: existingBody,
      changed: false,
      addedCount: 0,
      addedNotes: 0,
      highlightCount,
      lastReadDate: maxDate,
    };
  }

  // Append new blocks in page order (then datetime), preserving existing order.
  news.sort((x, y) => {
    const p = (x.pageno || 0) - (y.pageno || 0);
    if (p !== 0) return p;
    return x.datetime < y.datetime ? -1 : x.datetime > y.datetime ? 1 : 0;
  });

  let prevChapter = lastChapter;
  let addedNotes = 0;
  const renderedNew: string[] = [];
  for (const h of news) {
    const a = anchorFromServer(h);
    const showChapter = !!h.chapter && h.chapter !== prevChapter;
    renderedNew.push(renderBlock(h, a, showChapter, patterns, settings.enableAutolink, settings.mimicKoreaderStyle));
    if (h.chapter) prevChapter = h.chapter;
    if ((h.note || "").trim()) addedNotes += 1;
    if (h.kind === "highlight") highlightCount += 1;
    const d = dateOf(h.datetime);
    if (d > maxDate) maxDate = d;
  }

  // SPLICE, never rebuild: keep the original body byte-for-byte and append the new
  // blocks after it. This preserves any user preamble, manual headings, trailing
  // prose, embedded "<!-- KOHL -->" text, CRLF/BOM, and exact whitespace — only NEW
  // content is ever added. Existing blocks are matched by anchor for dedup only.
  const appended = joinBlocks(renderedNew);
  let newBody: string;
  if (existingBody === null) {
    newBody = appended ? appended + "\n" : "";
  } else {
    const head = existingBody.replace(/\s+$/, "");
    newBody = head ? head + "\n\n---\n\n" + appended + "\n" : appended + "\n";
  }

  return {
    newBody,
    changed: existingBody === null ? true : newBody !== existingBody,
    addedCount: renderedNew.length,
    addedNotes,
    highlightCount,
    lastReadDate: maxDate,
  };
}
