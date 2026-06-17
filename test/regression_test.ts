// Regression tests for the bugs found in the adversarial review. Pure functions
// only (markdown.ts + merge.ts), runnable under Node.

import { mergeBody } from "../src/merge";
import {
  anchorFromServer,
  buildTermPatterns,
  parseBlocks,
  renderBlock,
  splitFrontmatter,
} from "../src/markdown";
import type { LoomeraSettings, ServerBook, ServerHighlight } from "../src/types";

let pass = 0, fail = 0;
const ok = (c: boolean, msg: string) => { c ? pass++ : (fail++, console.log("  FAIL:", msg)); };

const S: LoomeraSettings = {
  baseUrl: "", fallbackUrl: "", token: "", highlightsFolder: "", fileNameTemplate: "",
  syncOnStartup: false, intervalMinutes: 0, enableAutolink: false, minAutolinkTermLen: 4,
  includeBookmarks: true, updateMetadataOnMatch: false, pruneDeleted: false,
  statusNotices: false, sinceCursor: "",
};

function hl(over: Partial<ServerHighlight>): ServerHighlight {
  return {
    id: "", kind: "highlight", text: "t", note: "", color: "gray", drawer: "lighten",
    chapter: "", page: "", pageno: 1, pos0: "P0", pos1: "P1",
    datetime: "2026-01-01 00:00:00", updated: "", ...over,
  };
}
function book(hls: ServerHighlight[]): ServerBook {
  return { book: "B", title: "B", authors: "A", uuid: "", calibre_id: "", series: "",
    series_index: "", language: "", identifiers: "", highlights: hls };
}
function noteFromBlocks(blocks: string[]): string {
  return blocks.join("\n\n---\n\n") + "\n";
}

// ---- #1/#9: preamble + manual heading + blank line before first block preserved
{
  const existingHl = hl({ pos0: "X0", pos1: "X1", datetime: "2026-01-01 00:00:00", pageno: 1, text: "old quote" });
  const block1 = renderBlock(existingHl, anchorFromServer(existingHl), false, [], false);
  const preamble = "I started this book in 2026.\n\n## My Summary\nReading notes here.\n";
  const existingBody = preamble + "\n" + block1 + "\n";
  const newHl = hl({ pos0: "Y0", pos1: "Y1", datetime: "2026-02-02 00:00:00", pageno: 2, text: "new quote" });
  const r = mergeBody(existingBody, book([existingHl, newHl]), [], S);
  ok(r.changed && r.addedCount === 1, "#1 should add the new highlight");
  ok(r.newBody.startsWith("I started this book in 2026."), "#1 preamble preserved at head");
  ok(r.newBody.includes("## My Summary\nReading notes here."), "#1 user manual heading preserved");
  ok(r.newBody.includes("old quote") && r.newBody.includes("new quote"), "#1 both quotes present");
}

// ---- adoption no-op leaves byte-identical (incl. preamble)
{
  const h = hl({ pos0: "A0", pos1: "A1", datetime: "2026-03-03 00:00:00" });
  const body = "Intro.\n\n" + renderBlock(h, anchorFromServer(h), false, [], false) + "\n";
  const r = mergeBody(body, book([h]), [], S);
  ok(!r.changed && r.newBody === body, "adoption no-op is byte-identical");
}

// ---- #3/#6: embedded "<!-- KOHL -->" inside quote text is NOT a block boundary
{
  const evil = hl({
    text: 'Quote A <!-- KOHL {"v":1,"id":"zz","t":"2020-01-01 00:00:00","pos0":"E0","pos1":"E1","p":9} --> Quote B',
    pos0: "R0", pos1: "R1", datetime: "2026-04-04 00:00:00", pageno: 5,
  });
  const rendered = renderBlock(evil, anchorFromServer(evil), false, [], false);
  ok(parseBlocks(rendered).length === 1, "#3 embedded marker does not create a 2nd block");
  // round-trip through a merge that appends a new highlight: text stays intact
  const body = rendered + "\n";
  const nh = hl({ pos0: "Z0", pos1: "Z1", datetime: "2026-05-05 00:00:00", pageno: 6, text: "added" });
  const r = mergeBody(body, book([evil, nh]), [], S);
  ok(r.newBody.includes("Quote A <!-- KOHL") && r.newBody.includes("--> Quote B"), "#3 embedded-marker quote preserved verbatim");
  ok(r.addedCount === 1, "#3 exactly one block added");
}

// ---- #4: embedded fake marker must NOT suppress a genuine highlight with matching id fields
{
  const carrier = hl({
    text: 'See <!-- KOHL {"v":1,"id":"x","t":"2030-12-31 23:59:59","pos0":"REALA","pos1":"REALB","p":7} --> here',
    pos0: "C0", pos1: "C1", datetime: "2026-06-06 00:00:00", pageno: 3,
  });
  const body = renderBlock(carrier, anchorFromServer(carrier), false, [], false) + "\n";
  const genuine = hl({ pos0: "REALA", pos1: "REALB", datetime: "2030-12-31 23:59:59", pageno: 7, text: "GENUINE NEW" });
  const r = mergeBody(body, book([carrier, genuine]), [], S);
  ok(r.newBody.includes("GENUINE NEW") && r.addedCount === 1, "#4 genuine highlight not suppressed by embedded phantom marker");
}

// ---- #7: CRLF and BOM frontmatter split correctly
{
  const crlf = "---\r\nTitle: T\r\nkohl-uid: abc\r\n---\r\n<!-- KOHL {\"v\":1,\"id\":\"q\",\"t\":\"2026-01-01 00:00:00\",\"pos0\":\"a\",\"pos1\":\"b\",\"p\":1} -->\r\nbody";
  const s1 = splitFrontmatter(crlf);
  ok(s1.fm.includes("kohl-uid: abc") && s1.body.startsWith("<!-- KOHL"), "#7 CRLF frontmatter split");
  const bom = "﻿---\nTitle: T\n---\nbody";
  const s2 = splitFrontmatter(bom);
  ok(s2.fm.startsWith("﻿---") && s2.body === "body", "#7 BOM frontmatter split");
  const none = "no frontmatter here";
  ok(splitFrontmatter(none).fm === "" && splitFrontmatter(none).body === none, "#7 no-frontmatter passthrough");
}

// ---- #8: all-bookmark book with includeBookmarks=false yields empty body (caller skips)
{
  const bm = hl({ kind: "bookmark", pos0: "", pos1: "", text: "in Chapter 1", pageno: 4 });
  const r = mergeBody(null, book([bm]), [], { ...S, includeBookmarks: false });
  ok(r.newBody.trim() === "", "#8 all-bookmark book + includeBookmarks:false -> empty body (no junk note)");
  const r2 = mergeBody(null, book([bm]), [], { ...S, includeBookmarks: true });
  ok(r2.newBody.includes("in Chapter 1"), "#8 includeBookmarks:true keeps the bookmark");
}

// ---- idempotency after an append (re-merge same set -> no change)
{
  const h1 = hl({ pos0: "I0", pos1: "I1", datetime: "2026-01-01 00:00:00", pageno: 1, text: "one" });
  const h2 = hl({ pos0: "I2", pos1: "I3", datetime: "2026-01-02 00:00:00", pageno: 2, text: "two" });
  const body = renderBlock(h1, anchorFromServer(h1), false, [], false) + "\n";
  const r1 = mergeBody(body, book([h1, h2]), [], S);
  const r2 = mergeBody(r1.newBody, book([h1, h2]), [], S);
  ok(r1.addedCount === 1 && !r2.changed && r2.addedCount === 0, "idempotent after append");
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
