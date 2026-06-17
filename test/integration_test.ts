// End-to-end test of main.ts orchestration against the in-memory Obsidian mock.
// Bundled with: esbuild --alias:obsidian=test/obsidian_mock.js
import LoomeraKoreaderSync from "../main";
import { Vault, FileManager, __setRequestUrl } from "obsidian";
import { anchorFromServer, renderBlock } from "../src/markdown";
import { DEFAULT_SETTINGS } from "../src/types";
import type { ServerBook, ServerHighlight } from "../src/types";

let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { c ? pass++ : (fail++, console.log("  FAIL:", m)); };

function hl(o: Partial<ServerHighlight>): ServerHighlight {
  return { id: "", kind: "highlight", text: "quote", note: "", color: "gray", drawer: "lighten",
    chapter: "", page: "", pageno: 1, pos0: "p0", pos1: "p1", datetime: "2026-01-01 00:00:00", updated: "", ...o };
}
function book(o: Partial<ServerBook>, hls: ServerHighlight[]): ServerBook {
  return { book: "b", title: "T", authors: "A", uuid: "", calibre_id: "", series: "", series_index: "",
    language: "", identifiers: "", highlights: hls, ...o };
}
function noteWith(hls: ServerHighlight[], preamble = ""): string {
  const body = hls.map((h) => renderBlock(h, anchorFromServer(h), false, [], false)).join("\n\n---\n\n");
  return `---\nTitle: X\nkohl-uid: uid-123\n---\n${preamble}${body}\n`;
}

async function freshPlugin(payload: any, settingsOver: any = {}) {
  const vault = new Vault();
  const app: any = {
    vault,
    fileManager: new FileManager(vault),
    metadataCache: { resolvedLinks: {}, unresolvedLinks: {} },
    workspace: { onLayoutReady: (cb: () => void) => cb() },
  };
  const plugin: any = new (LoomeraKoreaderSync as any)(app, { id: "loomera-koreader-sync" });
  await plugin.loadSettings();
  Object.assign(plugin.settings, { token: "tok", baseUrl: "http://x", statusNotices: false }, settingsOver);
  __setRequestUrl(async () => ({ status: 200, json: payload, text: "" }));
  return { plugin, vault, app };
}
const FOLDER = DEFAULT_SETTINGS.highlightsFolder;
const mdFiles = (vault: any) => [...vault.files.keys()].filter((p: string) => p.startsWith(FOLDER));

(async () => {
  // 1) ADOPTION + new highlight: existing note (with preamble) adopted, 1 appended, no dup.
  {
    const existing = hl({ pos0: "E0", pos1: "E1", datetime: "2026-01-01 00:00:00", text: "old" });
    const fresh = hl({ pos0: "N0", pos1: "N1", datetime: "2026-02-02 00:00:00", pageno: 2, text: "new one" });
    const payload = { books: [book({ book: "k1", title: "Book One", authors: "Smith" }, [existing, fresh])], count: 2 };
    const { plugin, vault } = await freshPlugin(payload);
    await vault.create(`${FOLDER}/Book One - Smith.md`, noteWith([existing], "Intro preamble.\n\n## Notes\nmine.\n\n"));
    await plugin.runSync("manual");
    const files = mdFiles(vault);
    ok(files.length === 1, `#1 adoption: expected 1 file, got ${files.length}`);
    const c = vault.files.get(files[0])._content;
    ok(c.includes("Intro preamble.") && c.includes("## Notes\nmine."), "#1 preamble + manual heading preserved");
    ok(c.includes("old") && c.includes("new one"), "#1 old + new highlights present");
    // idempotent second run: no change
    const before = c;
    await plugin.runSync("manual");
    ok(vault.files.get(files[0])._content === before, "#1 second run idempotent (byte-identical)");
  }

  // 2) COLLISION (#5): two distinct books, same sanitized filename -> two files, not collapsed.
  {
    const a = hl({ pos0: "A0", pos1: "A1", datetime: "2026-03-01 00:00:00", text: "alpha" });
    const b = hl({ pos0: "B0", pos1: "B1", datetime: "2026-03-02 00:00:00", text: "beta" });
    const payload = { books: [
      book({ book: "ka", title: "My: Book", authors: "Smith" }, [a]),
      book({ book: "kb", title: "My_ Book", authors: "Smith" }, [b]),
    ], count: 2 };
    const { plugin, vault } = await freshPlugin(payload);
    await plugin.runSync("manual");
    const files = mdFiles(vault);
    ok(files.length === 2, `#5 collision: expected 2 separate files, got ${files.length}`);
    const all = files.map((f: string) => vault.files.get(f)._content).join("\n");
    ok(all.includes("alpha") && all.includes("beta"), "#5 both books' highlights present");
    const perFile = files.map((f: string) => {
      const c = vault.files.get(f)._content; return [c.includes("alpha"), c.includes("beta")];
    });
    ok(perFile.every(([x, y]: boolean[]) => !(x && y)), "#5 no single file holds BOTH books");
    // idempotent
    const snap = files.map((f: string) => vault.files.get(f)._content);
    await plugin.runSync("manual");
    ok(mdFiles(vault).length === 2 && files.every((f: string, i: number) => vault.files.get(f)._content === snap[i]), "#5 idempotent (still 2, unchanged)");
  }

  // 3) EMPTY (#8): all-bookmark book + includeBookmarks=false -> NO file created.
  {
    const bm = hl({ kind: "bookmark", pos0: "", pos1: "", text: "in Ch 1", pageno: 3 });
    const payload = { books: [book({ book: "kbm", title: "Bookmarks Only", authors: "Z" }, [bm])], count: 1 };
    const { plugin, vault } = await freshPlugin(payload, { includeBookmarks: false });
    await plugin.runSync("manual");
    ok(mdFiles(vault).length === 0, `#8 expected 0 files (no junk empty note), got ${mdFiles(vault).length}`);
    // with includeBookmarks true -> 1 file
    const { plugin: p2, vault: v2 } = await freshPlugin(payload, { includeBookmarks: true });
    await p2.runSync("manual");
    ok(mdFiles(v2).length === 1, "#8 includeBookmarks:true creates the note");
  }

  // 4) DRIFT: existing note at a DIFFERENT filename than expected, matched by anchor -> adopted, no dup.
  {
    const h1 = hl({ pos0: "D0", pos1: "D1", datetime: "2026-04-01 00:00:00", text: "drift quote" });
    const h2 = hl({ pos0: "D2", pos1: "D3", datetime: "2026-04-02 00:00:00", pageno: 2, text: "drift new" });
    const payload = { books: [book({ book: "kd", title: "New Title", authors: "Author B" }, [h1, h2])], count: 2 };
    const { plugin, vault } = await freshPlugin(payload);
    // seed under an OLD/drifted name that won't match expectedPath "New Title - Author B.md"
    await vault.create(`${FOLDER}/Old Drifted Name - Author B.md`, noteWith([h1]));
    await plugin.runSync("manual");
    const files = mdFiles(vault);
    ok(files.length === 1, `#4 drift: expected 1 file (adopted, no dup), got ${files.length}`);
    ok(files[0].includes("Old Drifted Name"), "#4 adopted the existing drifted file");
    ok(vault.files.get(files[0])._content.includes("drift new"), "#4 appended new highlight to drifted file");
  }

  // 5) NEW book: no existing note -> creates exactly one at expected path.
  {
    const h1 = hl({ pos0: "F0", pos1: "F1", datetime: "2026-05-01 00:00:00", text: "brand new book" });
    const payload = { books: [book({ book: "kf", title: "Brand New", authors: "Q" }, [h1])], count: 1 };
    const { plugin, vault } = await freshPlugin(payload);
    await plugin.runSync("manual");
    const files = mdFiles(vault);
    ok(files.length === 1 && files[0] === `${FOLDER}/Brand New - Q.md`, "#new book created at expected path");
    ok(/Title: Brand New/.test(vault.files.get(files[0])._content), "#new book frontmatter Title set");
  }

  console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
