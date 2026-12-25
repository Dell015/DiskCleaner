# Rhizome

**Rhizome - Disk Space Manager.** See and clean your disk: an open-source, Windows-first disk space manager.

Rhizome reads your drive and shows where the space goes: **which app owns which files and why**,
what uninstalled apps left behind, which downloads you no longer need, and which files are
duplicates. It explains every finding in plain words, and it never changes anything you did not
pick and confirm yourself.

> Rhizome was called **DiskCleaner** until November 2026. Some internal names (the `dc-…` crates,
> the `dc` command, the data folder) still use the old name.

> **Status: early development.** Scanning, removing files, uninstalling apps and the AI connection
> work in the desktop app. Nothing changes unless you pick it and confirm it, and removed things can
> be put back for 30 days, unless you choose to delete them for good. The command line and the AI
> connection are **read-only**. See [SAFETY.md](SAFETY.md).

## Install

Rhizome is for 64-bit Windows 11. Windows 10 (22H2) may work, but is not tested.

1. Open the [Releases](https://github.com/Dell015/DiskCleaner/releases) page. If it is empty, the
   first release is not out yet; you can still [build it yourself](#build-it-yourself).
2. Under the newest release, download the file whose name ends in **`_x64-setup.exe`**.
3. Open it and follow the steps. It installs for your Windows account only, so it does not ask for
   administrator rights. Windows will probably warn you first: see the next section.

The file ending in `_x64-portable.exe` is the same program without an installer. Both need
Microsoft's WebView2, which is part of Windows 11; where it is missing, the installer downloads it
from Microsoft.

**To remove Rhizome,** use Windows' Settings, Apps, Installed apps. Before that, open **Removed** in
Rhizome and put back or delete for good what is still waiting there: uninstalling does not empty the
holding folder, so those things would stay on your drive.

## If Windows warns you

Rhizome is new, and its downloads are not signed yet (see the
[code signing policy](docs/code-signing-policy.md)). So your browser may say the file is not commonly
downloaded, Windows may show "Windows protected your PC", or an antivirus may flag it. That is common
for new, unsigned programs, especially ones that can move and delete files, as Rhizome can when you
ask it to. It is also what a fake copy would look like, so check the download first:

1. Download only from this repository's [Releases](https://github.com/Dell015/DiskCleaner/releases) page.
2. **Compare its checksum.** Open PowerShell in your Downloads folder and run this, with the name of
   your file:

   ```powershell
   Get-FileHash .\Rhizome_0.1.0_x64-setup.exe -Algorithm SHA256
   ```

   The long code must be the same as the one next to that name in `SHA256SUMS.txt`, from the same
   release (capital or small letters do not matter).
3. **Optional, stronger:** check that GitHub built it from this code, with
   [GitHub's `gh` program](https://cli.github.com) (it asks you to sign in to GitHub):

   ```powershell
   gh attestation verify .\Rhizome_0.1.0_x64-setup.exe --repo Dell015/DiskCleaner
   ```

If it matches, choose "More info", then "Run anyway" on the Windows warning. If anything does not
match, do not run it, and please
[open an issue](https://github.com/Dell015/DiskCleaner/issues). Do not turn your antivirus off for
Rhizome: if it blocks the file, leave it blocked and tell us in an issue.

## What it does

- **Home:** how much space is free and what uses the rest (apps, your files, Windows, everything
  else), the biggest things, and what can go. "All the numbers" has the full tables: every installed
  app with its size, places, install date and when you last used it; programs nobody installed;
  your Downloads sorted by type with hints (installers of apps you already have, archives you
  already unpacked, files untouched for a year); the biggest and oldest files.
- **Free up space:** goes through what can go, step by step, with the reason for each thing.
- **Library:** every app grouped by kind (games, launchers, developer tools, creative, browsers,
  chat, office, AI, players, hardware, security, utilities, system parts). A launcher lists the
  games it installed, and each game says where it came from; you can move an app to another kind.
  **Your files** are grouped by what they are (videos, pictures, music, documents, code projects,
  downloads, archives), then by kind (screenshots, camera photos, recordings, PDFs, ...).
  Videos, pictures, music, PDFs and text can be opened in a look-only preview.
- **Files:** a sortable folder list with size bars, owners and "Can it go?". Click anything to see
  **what it is for, what happens if you delete it, and the right way to free its space**. "What's in
  here?" sums up any messy folder or drive by kind of file.
- **Map:** the whole disk as a graph of nodes you can drag and zoom, coloured by risk, app or type.
- **Leftovers:** folders that uninstalled apps left behind, with the evidence and how sure it is.
- **Duplicates:** exact copies found by reading the files, biggest first, gentle on hard disks.
- **Scan report:** every finished scan writes a plain report for you (and for an AI, if you want).
  You can switch it off in Settings.
- **Your own AI as advisor:** a read-only [MCP](https://modelcontextprotocol.io) server lets
  Claude or any MCP app answer "is this safe to delete?" or "which apps don't I use?" from your
  latest scan. Off until you switch it on. It sees a summary only, unless you allow more, and
  every question is logged.
- **Removing safely:** picked items move to a holding folder on the same drive. You can put them
  back for 30 days (you can change that); then they are deleted for good. They still take up space
  while they wait, so you can also choose to delete what Rhizome found for good right away. Your own
  files always wait first.
- **Uninstalling:** from an app's Library page, Rhizome starts the app's own
  uninstaller (never silently, never through a command prompt). A launcher is guided in order: its
  games and anti-cheat first, the launcher last. Afterwards Rhizome checks just that app's folders
  and lists what it left behind, to remove in the same place.

## Safety first

- Default-deny: anything Rhizome is unsure about is shown, never offered.
- A protected list built into the program can never be removed: Windows itself, saved passwords and
  keys, Outlook mail, saved games, virtual machines, code repositories, the usual folders of OneDrive,
  Dropbox, Google Drive, iCloud and similar apps, and the Documents, Desktop, Pictures, Music and
  Videos folders in every user's folder.
- Installed apps are only ever removed by their own uninstaller. In app and program folders, Rhizome
  offers only the caches, temporary files and leftovers it knows, never browser profiles or crypto
  wallets.
- Links and junctions are never followed.
- Rhizome itself sends nothing anywhere. If you connect an AI app, that app can read names, places,
  sizes and dates from your latest scan, never what is inside your files.
- Tests never touch real files.

The full rules are in [SAFETY.md](SAFETY.md).

## Build it yourself

You need [Rust](https://rustup.rs) 1.97 or newer, [Node.js](https://nodejs.org) 22.12 or newer, and
on Windows the Visual Studio C++ Build Tools and the WebView2 runtime (part of Windows 11).

```powershell
cd apps/desktop
npm install
npm run tauri dev     # the first build takes several minutes; then a window opens
npx tauri build       # makes the installer, in target\release\bundle\nsis
```

Pick a folder or drive and watch it fill in while the scan runs. More in
[apps/desktop/README.md](apps/desktop/README.md), including a browser demo that needs no Rust.

## Command line (read-only)

```
cargo run -p dc-cli -- scan <folder> --out scan.json
cargo run -p dc-cli -- top scan.json --dirs
cargo run -p dc-cli -- report <view file>
cargo run -p dc-cli -- mcp
```

The scan file must not exist yet; nothing in the scanned folder is ever changed.

## Developing

```
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo test -p dc-quarantine --features destructive-actions
```

In `apps/desktop`: `npm test` (unit tests), `npm run build` (type check and build),
`npm run e2e` (browser checks; needs Playwright and `npm run preview` running). On Windows,
`tools\check-all.ps1` runs all of this, and says what it skipped because it is not installed.

### Dummy test data

Tests and experiments must never touch real files. Generate a deterministic fake tree:

```
cargo run -p fixture-gen -- --out fixtures\sample
```

The output folder must be new or empty. The generator only creates files; it never deletes.

## Project layout

```
crates/         Rust crates (scanner, rules, leftovers, removal engine, CLI `dc`, ...), one folder each
rules/          rule packs as data: junk/ cleanup rules, apps/ well-known apps
apps/desktop/   the desktop app (Tauri + TypeScript): Home, Library, Files and Map
tools/          check-all.ps1 (every check), test helpers (fixture-gen)
docs/           architecture, decisions, notes, per-phase plans (start at docs/README.md)
data/           your own scans and view files; ignored by git
```

See [docs/architecture.md](docs/architecture.md), [ROADMAP.md](ROADMAP.md) and
[CHANGELOG.md](CHANGELOG.md).

## License

MIT. See [LICENSE](LICENSE).
