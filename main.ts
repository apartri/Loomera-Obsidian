import {
  Notice,
  Plugin,
  TFile,
  TFolder,
  normalizePath,
} from "obsidian";
import { randomUUID } from "crypto";
import { DEFAULT_SETTINGS, LoomeraSettings, ServerBook } from "./src/types";
import { fetchHighlights } from "./src/api";
import { isReadableDir, readLibrary } from "./src/sidecar";
import { mergeBody } from "./src/merge";
import {
  anchorFromServer,
  buildTermPatterns,
  parseBlocks,
  sha1_16,
  splitFrontmatter,
  TermPattern,
} from "./src/markdown";
import { LoomeraSyncSettingTab } from "./src/settings";

type Trigger = "startup" | "interval" | "manual";

export default class LoomeraKoreaderSync extends Plugin {
  settings!: LoomeraSettings;
  private syncing = false;
  private intervalId: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new LoomeraSyncSettingTab(this.app, this));

    this.addCommand({
      id: "sync-now",
      name: "Sync KOReader highlights now",
      callback: () => void this.runSync("manual"),
    });

    this.app.workspace.onLayoutReady(() => {
      if (this.settings.syncOnStartup) void this.runSync("startup");
      this.rearmInterval();
    });
  }

  onunload(): void {
    // registerInterval-managed timer is auto-cleared; nothing else to do.
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** (Re)arm the background interval to match the current setting. */
  rearmInterval(): void {
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
    const mins = this.settings.intervalMinutes;
    if (mins && mins > 0) {
      this.intervalId = window.setInterval(
        () => void this.runSync("interval"),
        mins * 60 * 1000,
      );
      this.registerInterval(this.intervalId);
    }
  }

  /** Lightweight reachability/auth check used by the settings "Test connection" button. */
  async testConnection(): Promise<boolean> {
    const localDir = (this.settings.koreaderLibraryPath || "").trim();
    if (localDir && isReadableDir(localDir)) {
      const books = readLibrary(localDir);
      const n = books.reduce((a, b) => a + b.highlights.length, 0);
      new Notice(`Loomera: reading local library — ${n} highlights in ${books.length} books`);
      return true;
    }
    const out = await fetchHighlights(this.settings, "");
    if (!out.ok) {
      new Notice(`Loomera: ${out.reason ?? "failed"}`);
      return false;
    }
    new Notice(`Loomera: reachable — ${out.data?.count ?? 0} highlights available`);
    return true;
  }

  // ----------------------------------------------------------------- sync

  async runSync(trigger: Trigger): Promise<void> {
    if (this.syncing) {
      if (trigger === "manual") new Notice("Loomera: a sync is already running");
      return;
    }
    this.syncing = true;
    try {
      // Source selection. On macOS the KOReader plugin pushes to the bundled local
      // server and Obsidian runs on the same machine, so the sidecars are a local
      // folder we can read + parse DIRECTLY — no HTTP endpoint. We use that whenever
      // koreaderLibraryPath is set and readable on THIS machine; otherwise we fall
      // back to the HTTP endpoint (the box / remote-server case). Either way it's a
      // FULL read, keeping the disk anchor-index complete so drift can't dup.
      let books: ServerBook[];
      const localDir = (this.settings.koreaderLibraryPath || "").trim();
      if (localDir && isReadableDir(localDir)) {
        books = readLibrary(localDir);
      } else {
        const out = await fetchHighlights(this.settings, "");
        if (!out.ok || !out.data) {
          if (this.settings.statusNotices || trigger === "manual") {
            new Notice(`Loomera sync failed: ${out.reason ?? "unknown"}`);
          }
          return;
        }
        books = out.data.books;
      }

      // Build autolink vocabulary BEFORE any write (reflects the vault pre-run).
      const patterns: TermPattern[] = this.settings.enableAutolink
        ? buildTermPatterns(this.collectVocab(), this.settings.minAutolinkTermLen)
        : [];

      // Disk anchor-index for the filename-drift fallback.
      const folder = normalizePath(this.settings.highlightsFolder);
      const anchorIndex = await this.buildAnchorIndex(folder);

      let added = 0;
      let touchedBooks = 0;
      let createdBooks = 0;
      let skipped = 0;

      for (const book of books) {
        try {
          const res = await this.mergeOneBook(book, folder, patterns, anchorIndex);
          if (res === "skipped") {
            skipped += 1;
          } else if (res.created) {
            createdBooks += 1;
            touchedBooks += 1;
            added += res.added;
          } else if (res.added > 0) {
            touchedBooks += 1;
            added += res.added;
          }
        } catch (e) {
          skipped += 1;
          const msg = e instanceof Error ? e.message : String(e);
          console.error(`Loomera: book "${book.book}" failed: ${msg}`);
        }
      }

      if (this.settings.statusNotices || trigger === "manual") {
        const parts = [`${added} new`];
        if (touchedBooks) parts.push(`${touchedBooks} book(s)`);
        if (createdBooks) parts.push(`${createdBooks} new note(s)`);
        if (skipped) parts.push(`${skipped} skipped`);
        new Notice(`Loomera: ${parts.join(", ")}`);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      new Notice(`Loomera sync error: ${msg}`);
      console.error("Loomera sync error", e);
    } finally {
      this.syncing = false;
    }
  }

  private collectVocab(): Set<string> {
    const terms = new Set<string>();
    for (const f of this.app.vault.getMarkdownFiles()) terms.add(f.basename);
    const resolved = this.app.metadataCache.resolvedLinks;
    for (const src in resolved) {
      for (const dest in resolved[src]) {
        const base = dest.replace(/\.md$/, "").split("/").pop();
        if (base) terms.add(base);
      }
    }
    const unresolved = this.app.metadataCache.unresolvedLinks;
    for (const src in unresolved) {
      for (const dest in unresolved[src]) terms.add(dest);
    }
    return terms;
  }

  private async buildAnchorIndex(folder: string): Promise<Map<string, string>> {
    const index = new Map<string, string>();
    const af = this.app.vault.getAbstractFileByPath(folder);
    if (!(af instanceof TFolder)) return index;
    const walk = async (dir: TFolder): Promise<void> => {
      for (const child of dir.children) {
        if (child instanceof TFile && child.extension === "md") {
          try {
            const content = await this.app.vault.read(child);
            const { body } = splitFrontmatter(content);
            const blocks = parseBlocks(body);
            if (blocks.length === 0 && body.trim()) {
              // A non-empty note with no parseable markers can't be matched by
              // anchor → a later title drift could spawn a duplicate. Surface it.
              console.warn(`Loomera: no parseable KOHL markers in ${child.path} (won't anchor-match)`);
            }
            for (const b of blocks) {
              if (!index.has(b.anchor)) index.set(b.anchor, child.path);
            }
          } catch {
            /* unreadable file — ignore */
          }
        } else if (child instanceof TFolder) {
          await walk(child);
        }
      }
    };
    await walk(af);
    return index;
  }

  private displayTitle(book: ServerBook): string {
    return (book.title || book.book || "Untitled").replace(/^\[[^\]]*\]\s*•\s*/, "").trim();
  }

  private sanitize(s: string): string {
    return s
      .replace(/[\\/:*?"<>|]/g, "_")
      .replace(/[\r\n]+/g, " ")
      .replace(/\s+$/g, "")
      .replace(/\.+$/g, "")
      .trim();
  }

  private authorLinks(authors: string): string | string[] {
    const list = (authors || "")
      .split(";")
      .map((a) => a.trim())
      .filter(Boolean);
    if (list.length === 0) return "";
    if (list.length === 1) return `[[${list[0]}]]`;
    return list.map((a) => `[[${a}]]`);
  }

  private async mergeOneBook(
    book: ServerBook,
    folder: string,
    patterns: TermPattern[],
    anchorIndex: Map<string, string>,
  ): Promise<"skipped" | { created: boolean; added: number }> {
    const t = this.sanitize(this.displayTitle(book));
    const a = this.sanitize(book.authors || "");
    let baseName = [t, a].filter(Boolean).join(" - ");
    if (!baseName) baseName = this.sanitize(book.book) || "Untitled";
    const expectedPath = normalizePath(`${folder}/${baseName}.md`);

    // 1) PRIMARY match: by SHARED ANCHOR. A note belongs to this book iff it already
    //    contains one of this book's highlights. This is both drift-proof (filename
    //    can differ) and collision-proof (two books with the same name never merge
    //    into each other). Full pull guarantees existing anchors are in `book`.
    const mergeInto = async (f: TFile): Promise<{ created: boolean; added: number }> => {
      const original = await this.app.vault.read(f);
      const { fm, body } = splitFrontmatter(original);
      const res = mergeBody(body, book, patterns, this.settings);
      if (!res.changed) return { created: false, added: 0 };
      await this.app.vault.modify(f, fm + res.newBody);
      await this.updateFrontmatter(f, book, res.highlightCount, res.addedNotes, res.lastReadDate, false);
      return { created: false, added: res.addedCount };
    };

    for (const h of book.highlights) {
      const hit = anchorIndex.get(anchorFromServer(h));
      if (hit) {
        const f = this.app.vault.getAbstractFileByPath(hit);
        if (f instanceof TFile) return mergeInto(f);
      }
    }

    // 2) No existing note for this book → create one. Nothing to write (e.g. an
    //    all-bookmarks book with includeBookmarks off) → skip, never make an empty note.
    const res = mergeBody(null, book, patterns, this.settings);
    if (!res.newBody.trim()) return "skipped";

    // Choose a create path. If expectedPath is taken by a DIFFERENT book (step 1
    // found no shared anchor), disambiguate with a stable per-book suffix so two
    // same-named books can never collapse into one note.
    let createPath = expectedPath;
    const atPath = this.app.vault.getAbstractFileByPath(expectedPath);
    if (atPath instanceof TFolder) {
      new Notice(`Loomera: "${baseName}.md" path is a folder — skipping`);
      return "skipped";
    }
    if (atPath instanceof TFile) {
      const suffix = sha1_16(book.book || baseName).slice(0, 6);
      createPath = normalizePath(`${folder}/${baseName} (${suffix}).md`);
      const at2 = this.app.vault.getAbstractFileByPath(createPath);
      if (at2 instanceof TFile) return mergeInto(at2); // our prior disambiguated note
      if (at2 instanceof TFolder) return "skipped";
    }

    await this.ensureFolder(folder);
    const created = await this.app.vault.create(createPath, res.newBody);
    await this.updateFrontmatter(created, book, res.highlightCount, res.addedNotes, res.lastReadDate, true);
    return { created: true, added: res.addedCount };
  }

  private async ensureFolder(folder: string): Promise<void> {
    if (this.app.vault.getAbstractFileByPath(folder)) return;
    try {
      await this.app.vault.createFolder(folder);
    } catch {
      /* already exists / race — ignore */
    }
  }

  private async updateFrontmatter(
    file: TFile,
    book: ServerBook,
    highlightCount: number,
    addedNotes: number,
    lastReadDate: string,
    isNew: boolean,
  ): Promise<void> {
    if (typeof this.app.fileManager.processFrontMatter !== "function") return;
    await this.app.fileManager.processFrontMatter(file, (fm) => {
      if (isNew) {
        fm["Title"] = this.displayTitle(book);
        const authors = this.authorLinks(book.authors);
        if (authors && (typeof authors === "string" ? authors : authors.length)) {
          fm["Author(s)"] = authors;
        }
        if (!fm["Status"]) fm["Status"] = "reading";
        if (!fm["kohl-uid"]) fm["kohl-uid"] = randomUUID();
      } else if (!fm["Status"]) {
        fm["Status"] = "reading";
      }
      if (lastReadDate) fm["Last Read Date"] = lastReadDate;
      fm["Highlight Count"] = highlightCount;
      const prevNotes = Number(fm["Note Count"]) || 0;
      const noteTotal = (isNew ? 0 : prevNotes) + addedNotes;
      if (noteTotal > 0) fm["Note Count"] = noteTotal;
      else delete fm["Note Count"];
    });
  }
}
