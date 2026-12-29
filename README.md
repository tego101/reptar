<p align="center"><img src="public/logo.png" width="110" alt="Reptar"></p>
<h1 align="center">Reptar</h1>
<p align="center">A free, self-hosted notes app for Markdown. Your notes stay plain <code>.md</code> files in normal folders.</p>

<p align="center"><img src="docs/screenshots/reptar-cover.jpg" alt="Reptar — Your notes. Plain Markdown. Self-hosted editor with local Markdown folders." width="860"></p>

## Features

- **Plain files, no lock-in.** Point Reptar at any folder (or create new ones). Notes are ordinary `.md` files you can also edit in VS Code, git, Obsidian, etc.
- **Nested folders** in a tree, with clickable breadcrumbs and a Home dashboard: search across titles, text and tags, pinned notes, recents, tag browsing, and folder view with bulk move/delete.
- **Comfortable writing**: a readable column, your choice of text size, font and line width (**Aa**), focus mode (⌘.), optional centred typing line, and on phones a format bar right above the keyboard.
- **Rich editor** ([Tiptap](https://tiptap.dev)): `/` slash menu, floating format bar, tables, task lists, syntax-highlighted code, ⌘K links, outline panel, word count, paste-Markdown conversion.
- **Links between notes**: type `[[` to link to another note, `[[Note|other text]]` to change the wording, or `[[Note#Heading]]` to jump to a section. Each note lists the notes that link to it. Renaming or moving a note updates the `[[links]]` that point to it, and clicking a link to a note that doesn't exist yet offers to create it.
- **Your own order**: choose **Manual** in the sort menu, then drag notes and folders into place (or use the arrows in folder view). The order is the same on all your devices.
- **Move freely**: moving a note or folder keeps its images working. Files that only that note uses move along; links to shared ones are updated.
- **Images you can resize**: S/M/L/Full presets or drag, plus alt text. Width is stored Obsidian-style: `![alt|300](src)`.
- **Whiteboard** ([Excalidraw](https://excalidraw.com)): drawings are saved as editable `.excalidraw.svg` files that render as images everywhere.
- **Image uploads.** Paste, drop or pick an image and it goes straight to Cloudflare R2. Without R2 (or when it can't be reached), images are saved in a hidden `.assets/` folder next to the note, and one click on **Upload assets** sends them later and rewrites the links.
- **Safe by default.** Deleted notes go to a 30-day Trash with Undo. If a note changes on disk while you have unsaved edits (git, sync, another tab), Reptar shows a conflict banner instead of overwriting. Notes the visual editor can't round-trip faithfully (MDX, raw HTML) open in Markdown source mode, and a note you merely open is never rewritten.
- **Works offline.** Your notes are kept on the device. Lose the connection and you can still read, search, edit and create; changes sync when you're back. See [Offline](#offline).
- Dark mode and a warm paper-yellow light mode, installable on phones as a PWA, responsive layout.
- Front matter (YAML) is preserved byte-for-byte and editable under **Properties**.

| | |
|---|---|
| ![Home](docs/screenshots/home-dark.png) | ![Folder view](docs/screenshots/folder-view-light.png) |
| ![Slash menu](docs/screenshots/slash-menu.png) | ![Light mode](docs/screenshots/editor-light.png) |

<p align="center"><img src="docs/screenshots/mobile-home.png" alt="Reptar on a phone" width="300"></p>

## Quick start

Requires Node 20+.

```bash
git clone https://github.com/tego101/reptar.git && cd reptar
npm install
npm run build
npm start            # → http://localhost:7777
```

Open the app, click **Add folder**, and pick (or create) a notes folder. For development use `npm run dev` (API + Vite with hot reload).

### Run as a service (macOS and Linux)

```bash
scripts/reptar install     # starts at login, restarts if it crashes; also symlinks `reptar` into ~/.local/bin
reptar status | start | stop | restart | rebuild | logs | uninstall
```

`restart`/`start` regenerate the service entry with your current Node, so upgrading Node can't break it.

- **macOS** uses launchd. Logs: `~/Library/Logs/reptar.log`.
- **Linux** uses a systemd user service, so no root is needed. On a home server, run `loginctl enable-linger` once so Reptar also runs while you're logged out. Without systemd, run `npm start` under your own supervisor.

### Run at sign-in (Windows)

```bat
scripts\reptar.cmd install
scripts\reptar.cmd status
```

The other commands are the same as above. It starts when you sign in, runs without a window, restarts after a crash and doesn't need administrator rights. Logs: `%LOCALAPPDATA%\Reptar\reptar.log`. Windows support is new, so please report problems.

## Security model — read this

**Reptar has no login.** It is designed for a private network such as [Tailscale](https://tailscale.com).

- By default it listens only on `127.0.0.1` and your Tailscale IPv4 address, **not** your LAN or Wi-Fi.
- Requests with an unrecognised `Host` header are rejected (DNS-rebinding protection), and state-changing requests must come from the same origin (CSRF protection).
- It can read and write any folder you add. Do **not** expose it to the public internet or bind it to `0.0.0.0` on an untrusted network.
- Your R2 secret is stored in `~/.reptar/config.json` (mode `600`), is never sent back to the browser, and is never written into your notes.

- Attachments are served sandboxed, HTML files always download instead of opening, and symlinks that lead out of a notes folder are refused.

Settings: `HOST`, `ALLOWED_HOSTS` — see [`.env.example`](.env.example).

### Using it on your phone

Install Tailscale on the phone and open `http://<your-mac>:7777` (the MagicDNS name or the Tailscale IP). For HTTPS (needed for "install as app" on some browsers) use Tailscale's built-in proxy:

```bash
tailscale serve --bg 7777     # then open https://<machine>.<tailnet>.ts.net
```

**Headscale or your own domain:** only `*.ts.net`, `*.local`, `localhost`, this machine's hostname and its IP addresses are trusted by default. Any other name gets a 403 until you add it, for example `ALLOWED_HOSTS=notes.example.com` in `.env`, then restart.

Already serving something else? Check `tailscale serve status` first, because that command replaces it. Use another port instead: `tailscale serve --bg --https=8443 7777`, then open `https://<machine>.<tailnet>.ts.net:8443`.

*Phone editing hasn't been exhaustively tested on every device — please report issues.*

## Offline

- **Read, search, edit and create notes** without a connection. Every note is cached on the device in the background (up to 2,000, plus up to 500 of their images when using HTTPS). Notes created offline can also be renamed, moved and deleted before they sync.
- **Syncs by itself** when the server is reachable again, or next time you open the app. Tap the pill at the bottom to see what's unsynced, retry, download a copy or discard.
- **Doesn't overwrite.** If a note also changed elsewhere, your version is saved next to it as `<name> (offline copy).md`. If a new note's name was taken, it becomes `<name> 1.md`.
- **Starting the app with no connection** (and offline images) needs a service worker, which browsers only allow on **HTTPS** or `localhost`. Run `tailscale serve --bg 7777`, open the `https://….ts.net` address and add it to your home screen. Over plain `http://`, offline only works while the app stays open.
- **Still needs a connection:** folders, renaming/moving/deleting notes that are already on the server, attachments, opening or saving drawings, pins, manual ordering and Trash.
- Unsynced changes live in that browser only, so sync before clearing site data. The `http://` and `https://` addresses have separate storage.

## Cloudflare R2 (optional)

1. Create an R2 bucket, enable public access (or a custom domain), and create an API token with Object Read & Write.
2. In Reptar click the **gear** icon, fill in account ID, keys, bucket, and public URL, then **Test connection**.
3. Add images normally: they upload to your bucket right away. They're public to anyone with the link, and photos keep their metadata, including location.
4. Other attachments, and images saved locally, wait for **Upload assets** in the sidebar. Files are uploaded once, links in all referencing notes are rewritten, and local copies go to the Trash (a file that a note still mentions some other way stays where it is). Drawings stay local on purpose.

Environment variables (`R2_*`) work too; in-app settings take priority. Without R2, everything still works with local assets.

## Configuration & data

| What | Where |
|---|---|
| Notes | Your folders, as `.md` files |
| Local assets | `.assets/` next to the notes that use them |
| Folder list, pins, manual order, R2 settings | `~/.reptar/config.json` (override with `REPTAR_HOME`) |
| Trash | `~/.reptar/trash` (purged after 30 days) |
| New-folder location | `~/Notes` (override with `REPTAR_NOTES_DIR`) |

Images referenced by site-root paths (like `/media/x.jpg` in an Astro/Hugo site) are resolved from the folder's `public/`, `static/` or `src/assets/` so previews work for static-site content.

## Troubleshooting

- **403 "host not allowed"**: you're using a hostname Reptar doesn't recognise. Add it to `ALLOWED_HOSTS`.
- **Can't reach it from the phone**: check Tailscale is connected on both devices; `lsof -iTCP:7777 -sTCP:LISTEN` should show `127.0.0.1` and your `100.x` address. Reptar re-checks for the Tailscale address every 30 s.
- **A note opened as source**: it contains syntax the visual editor would rewrite (MDX/HTML). Edit it as source, or click *Edit visually anyway*.
- **Service won't start**: `reptar logs`.

## Development

```bash
npm run dev      # API on :7777 + Vite with HMR
npm test         # API, links, safety and offline-sync tests (real server with a temp config, mock S3)
npx tsc --noEmit
```

The dev server listens on `localhost` only. `DEV_HOST=0.0.0.0 npm run dev` opens it to your network. **Reptar has no login, so anyone who can reach that port can read and write files on this machine.** Only do that on a network you trust.

Every push runs the type check, build and tests on Linux and macOS, and installs and removes the service on Linux and Windows.

Stack: Vite, React 18, TypeScript, Express 5, Tiptap 3, Excalidraw, AWS SDK v3 (S3 API for R2).

## Roadmap / not yet

- Multi-user / authentication (intentionally out of scope; use your network layer)

## Author

Made by [Tego](https://github.com/tego101).

## License

MIT — see [LICENSE](LICENSE). Bundles open-source libraries under their own licenses (Tiptap, React, Excalidraw: MIT; lowlight: MIT). The Reptar logo is project artwork; replace `public/logo.png` and the icons if you fork.
