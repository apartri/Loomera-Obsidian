// Minimal in-memory mock of the Obsidian API surface the plugin uses, so main.ts
// can be driven end-to-end under Node (esbuild --alias:obsidian=this file).
"use strict";

class TFile {
  constructor(path) {
    this.path = path;
    const base = path.split("/").pop();
    const dot = base.lastIndexOf(".");
    this.name = base;
    this.basename = dot > 0 ? base.slice(0, dot) : base;
    this.extension = dot > 0 ? base.slice(dot + 1) : "";
  }
}
class TFolder {
  constructor(path) { this.path = path; this.children = []; }
}
class Notice { constructor(msg) { Notice.log.push(String(msg)); } }
Notice.log = [];

function normalizePath(p) { return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, ""); }

class Vault {
  constructor() { this.files = new Map(); this.folders = new Set([""]); }
  _ensureFolderRecords(path) {
    const parts = path.split("/");
    let cur = "";
    for (let i = 0; i < parts.length - 1; i++) {
      cur = cur ? `${cur}/${parts[i]}` : parts[i];
      this.folders.add(cur);
    }
  }
  getAbstractFileByPath(path) {
    path = normalizePath(path);
    if (this.files.has(path)) return this.files.get(path);
    if (this.folders.has(path)) {
      const f = new TFolder(path);
      for (const [p, file] of this.files) {
        const parent = p.split("/").slice(0, -1).join("/");
        if (parent === path) f.children.push(file);
      }
      for (const fp of this.folders) {
        if (fp === path || fp === "") continue;
        const parent = fp.split("/").slice(0, -1).join("/");
        if (parent === path) f.children.push(new TFolderProxy(fp, this));
      }
      return f;
    }
    return null;
  }
  async read(file) { return this.files.get(normalizePath(file.path))._content; }
  async modify(file, content) {
    const tf = this.files.get(normalizePath(file.path));
    tf._content = content;
  }
  async create(path, content) {
    path = normalizePath(path);
    this._ensureFolderRecords(path);
    const tf = new TFile(path);
    tf._content = content;
    this.files.set(path, tf);
    return tf;
  }
  async createFolder(path) { this.folders.add(normalizePath(path)); }
  getMarkdownFiles() { return [...this.files.values()].filter((f) => f.extension === "md"); }
}
// folder children that are themselves folders need a live `children` getter
class TFolderProxy extends TFolder {
  constructor(path, vault) { super(path); this._vault = vault; }
  get children() {
    const real = this._vault.getAbstractFileByPath(this.path);
    return real instanceof TFolder ? real.children : [];
  }
  set children(_v) { /* ignore */ }
}

// very rough YAML for processFrontMatter: parse "Key: value" lines between --- fences
function parseFM(content) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(content);
  const fm = {};
  if (!m) return { fm, body: content };
  for (const line of m[1].split(/\r?\n/)) {
    const mm = /^([^:]+):\s?(.*)$/.exec(line);
    if (mm) fm[mm[1]] = mm[2];
  }
  return { fm, body: content.slice(m[0].length) };
}
function serializeFM(fm, body) {
  const lines = Object.entries(fm).map(([k, v]) =>
    Array.isArray(v) ? `${k}:\n${v.map((x) => `  - ${x}`).join("\n")}` : `${k}: ${v}`);
  return `---\n${lines.join("\n")}\n---\n${body}`;
}
class FileManager {
  constructor(vault) { this.vault = vault; }
  async processFrontMatter(file, fn) {
    const tf = this.vault.files.get(normalizePath(file.path));
    const { fm, body } = parseFM(tf._content);
    fn(fm);
    tf._content = serializeFM(fm, body);
  }
}

class Plugin {
  constructor(app, manifest) { this.app = app; this.manifest = manifest; this._data = null; this._intervals = []; }
  addCommand() {}
  addSettingTab() {}
  registerInterval(id) { this._intervals.push(id); return id; }
  async loadData() { return this._data; }
  async saveData(d) { this._data = d; }
}
class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = { empty() {}, createEl() { return {}; } }; } }
class Setting {
  constructor() {}
  setName() { return this; } setDesc() { return this; }
  addText(cb) { cb({ setPlaceholder: () => this, setValue: () => this, onChange: () => this, inputEl: {} }); return this; }
  addToggle(cb) { cb({ setValue: () => this, onChange: () => this }); return this; }
  addButton(cb) { cb({ setButtonText: () => this, setCta: () => this, onClick: () => this, setDisabled: () => this }); return this; }
}

let _fetchImpl = async () => ({ status: 200, json: { books: [], count: 0 }, text: "" });
function __setRequestUrl(fn) { _fetchImpl = fn; }
async function requestUrl(opts) { return _fetchImpl(opts); }

module.exports = {
  TFile, TFolder, Notice, normalizePath, Vault, FileManager, Plugin,
  PluginSettingTab, Setting, requestUrl, __setRequestUrl,
};
