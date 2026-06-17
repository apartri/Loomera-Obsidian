# Loomera KOReader Sync (Obsidian plugin)

Pull your **KOReader highlights and notes** from a [Loomera / Life Calendar](https://github.com/apartri/Life-Enterprise) server into Obsidian — automatically, on launch and on a timer — as clean, linkable Markdown notes (one per book).

- **No rclone, no rsync, no third-party importer.** The plugin fetches over HTTP(S) directly from your Loomera server (LAN or Tailscale) and writes notes into your vault.
- **Your edits are safe.** Notes are merged by a reproducible *position anchor* (`sha1(datetime␟pos0␟pos1)`), so re-syncs only ever *append* new highlights — the inline `[[wikilinks]]`, notes, and ordering you add are never overwritten.
- **Auto-link.** New highlight text is wrapped in `[[links]]` for terms that already exist as link targets anywhere in your vault.
- **Safe on failure.** Any non-200 / non-JSON response writes nothing.

Desktop-only (uses Node `crypto` for stable hashing).

## Install (the easy way)

If you run Loomera, open the setup wizard → **Books & e-reader** → **Download Obsidian plugin**. The downloaded zip already has your server URL and sync token baked into `data.json`. Unzip it into your vault's `.obsidian/plugins/` folder and enable **Loomera KOReader Sync** in Settings → Community plugins.

## Install (manual / from source)

```bash
npm install
npm run build          # type-checks, then bundles main.ts -> main.js
```

Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/loomera-koreader-sync/`, enable the plugin, then open its settings and set:

- **Server URL** — your Loomera server, e.g. `http://192.168.1.50:5090` (LAN) or `https://your-host.your-tailnet.ts.net`
- **Sync token** — your `LIFE_SYNC_TOKEN`

Click **Test connection**, then **Sync now**.

## Two ways to read your highlights

- **Over HTTP** (default) — the plugin fetches from your Loomera server's `GET /api/koreader/highlights`. Use this when Obsidian and the server are on **different machines** (e.g. a home-server box reached over LAN/Tailscale).
- **Local folder** (macOS / same-machine) — if Loomera runs on the *same* computer as Obsidian (the **macOS app**, or a self-host where you edit notes on the server), set **Local KOReader library folder** in settings to the server's `koreader-sync/library` path. The plugin then reads + parses the sidecars **directly from disk — no HTTP, no token needed**. When you download the plugin from the Loomera wizard, this is filled in automatically where applicable.

The plugin auto-selects: if the local folder is set and readable on this machine it uses it; otherwise it falls back to the server URL.

## Server requirement (HTTP mode)

For the HTTP mode the plugin needs one read-only endpoint on your server:

```
GET /api/koreader/highlights        (Authorization: Bearer <SYNC_TOKEN>)
  -> { "books": [ { "title", "authors", "highlights": [ {text, note, pos0, pos1, datetime, ...} ] } ] }
```

Loomera ships this. If you self-host the parser yourself, see [`server/koreader_highlights.py`](server/koreader_highlights.py) (dependency-free) and [`server/app_route_to_add.py`](server/app_route_to_add.py).

## How it works

1. KOReader pushes each book's `metadata.epub.lua` sidecar to the server (via the [Loomera KOReader plugin](https://github.com/apartri/Loomera-Koreader)).
2. The server parses those sidecars and serves them as JSON.
3. This plugin fetches the JSON and merges each book into `KOReader/Highlights/<Title> - <Authors>.md`, keyed on the anchor so it's idempotent and edit-preserving.

## License

MIT
