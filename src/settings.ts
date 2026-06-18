import { App, PluginSettingTab, Setting, Notice } from "obsidian";
import type LoomeraKoreaderSync from "../main";

export class LoomeraSyncSettingTab extends PluginSettingTab {
  plugin: LoomeraKoreaderSync;

  constructor(app: App, plugin: LoomeraKoreaderSync) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Server URL")
      .setDesc("Primary base URL of your Loomera server (LAN). Tried first.")
      .addText((t) =>
        t
          .setPlaceholder("http://192.168.1.50:5090")
          .setValue(this.plugin.settings.baseUrl)
          .onChange(async (v) => {
            this.plugin.settings.baseUrl = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Fallback URL (Tailscale)")
      .setDesc("Used only when the primary URL is unreachable. Leave blank to disable.")
      .addText((t) =>
        t
          .setPlaceholder("https://your-host.your-tailnet.ts.net")
          .setValue(this.plugin.settings.fallbackUrl)
          .onChange(async (v) => {
            this.plugin.settings.fallbackUrl = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Sync token")
      .setDesc("Your SYNC_TOKEN (Bearer). Stored locally; never synced or logged.")
      .addText((t) => {
        t.setPlaceholder("paste SYNC_TOKEN")
          .setValue(this.plugin.settings.token)
          .onChange(async (v) => {
            this.plugin.settings.token = v.trim();
            await this.plugin.saveSettings();
          });
        t.inputEl.type = "password";
      });

    new Setting(containerEl)
      .setName("Local KOReader library folder")
      .setDesc("Advanced / macOS: if Loomera runs on THIS computer, point this at its koreader-sync/library folder. When set and readable, the plugin reads highlights directly from disk and ignores the server URL above (no HTTP). Leave blank to use the server.")
      .addText((t) =>
        t
          .setPlaceholder("/Users/you/Library/Application Support/Loomera/koreader-sync/library")
          .setValue(this.plugin.settings.koreaderLibraryPath)
          .onChange(async (v) => {
            this.plugin.settings.koreaderLibraryPath = v.trim();
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Sync on startup")
      .setDesc("Pull highlights when Obsidian launches.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.syncOnStartup).onChange(async (v) => {
          this.plugin.settings.syncOnStartup = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Sync interval (minutes)")
      .setDesc("Background polling while Obsidian is open. 0 disables the timer.")
      .addText((t) =>
        t
          .setValue(String(this.plugin.settings.intervalMinutes))
          .onChange(async (v) => {
            const n = parseInt(v, 10);
            this.plugin.settings.intervalMinutes = Number.isFinite(n) && n >= 0 ? n : 0;
            await this.plugin.saveSettings();
            this.plugin.rearmInterval();
          }),
      );

    new Setting(containerEl)
      .setName("Include bookmarks")
      .setDesc("Import bookmark / note-only annotations as well as text highlights.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.includeBookmarks).onChange(async (v) => {
          this.plugin.settings.includeBookmarks = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Auto-link terms")
      .setDesc("In NEW highlights only, wrap terms that already exist as [[links]] anywhere in the vault.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.enableAutolink).onChange(async (v) => {
          this.plugin.settings.enableAutolink = v;
          await this.plugin.saveSettings();
        }),
      );

    new Setting(containerEl)
      .setName("Minimum auto-link term length")
      .setDesc("Do not auto-link terms shorter than this.")
      .addText((t) =>
        t
          .setValue(String(this.plugin.settings.minAutolinkTermLen))
          .onChange(async (v) => {
            const n = parseInt(v, 10);
            this.plugin.settings.minAutolinkTermLen = Number.isFinite(n) && n >= 1 ? n : 4;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Mimic KOReader highlight style")
      .setDesc("Render NEW highlights in their KOReader colour and drawer (lighten = colored highlight, underscore = underline, strikeout, invert). Affects newly-synced highlights only; existing notes are left as-is.")
      .addToggle((tg) =>
        tg.setValue(this.plugin.settings.mimicKoreaderStyle).onChange(async (v) => {
          this.plugin.settings.mimicKoreaderStyle = v;
          await this.plugin.saveSettings();
        }),
      );

    // --- actions ---
    new Setting(containerEl)
      .setName("Actions")
      .setDesc("Test the connection or run a sync now.")
      .addButton((b) =>
        b.setButtonText("Test connection").onClick(async () => {
          b.setDisabled(true);
          const ok = await this.plugin.testConnection();
          b.setDisabled(false);
          new Notice(ok ? "Loomera: connection OK" : "Loomera: connection failed (see notice)");
        }),
      )
      .addButton((b) =>
        b
          .setButtonText("Sync now")
          .setCta()
          .onClick(async () => {
            await this.plugin.runSync("manual");
          }),
      );

    new Setting(containerEl)
      .setName("Full resync")
      .setDesc("Clear the incremental cursor and re-pull everything (still idempotent; never overwrites your edits).")
      .addButton((b) =>
        b.setButtonText("Full resync").onClick(async () => {
          this.plugin.settings.sinceCursor = "";
          await this.plugin.saveSettings();
          await this.plugin.runSync("manual");
        }),
      );
  }
}
