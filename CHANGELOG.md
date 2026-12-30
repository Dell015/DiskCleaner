# Changelog

## Unreleased
Nothing yet.

## 0.1.0 - 2026-12-26
The first version. Rhizome shows what uses the space on your drive and which app it belongs to, finds what uninstalled
apps left behind, and lets you remove what you pick. Removed things can be put back for 30 days, unless you choose to
delete them for good. It is an early version for 64-bit Windows 11, and its downloads are not signed yet.

### Ready for a first release (D162)
- The README says how to install Rhizome, what to do if Windows warns you, and how to check a download. Its safety and privacy claims were checked against the code and corrected.
- Release files get plain names, a release cannot be built from code that failed a check, and Vite is updated to 7.3.8 (a known security hole in 7.3.7).
- `field-offset` is updated to 0.3.8, because its maker withdrew the older versions. Only the Linux build uses it; the Windows app does not contain it.

### "Older than 7 days" leaves newer files alone (D157)
- Fixed (critical): clean-ups that say "older than N days" (your Temp folder, crash dumps, logs, Steam's unfinished downloads: 33 rules) moved the whole folder, newer files included. Now only files past the limit go, each one checked again right before it moves; newer files stay where they are.
- The sizes on Home, in Free up space and in the review count only those old files, and the newer ones stay in the picture after removing.
- A cache folder picked on its own inside such a folder (for example `Temp\Cache`) keeps the limit too.

### Closed before the first release: what the logic and security checks found (D163)
- Opening a scan file someone else made can no longer make Windows contact their server (for an
  app icon).
- Saved games also stay when they are inside a Temp or cache folder that can be cleaned.
- Hyper-V checkpoints and KeePass 1 and Password Safe files are never offered.
- Put back says which files are missing instead of calling everything restored, and what Rhizome
  cannot put back by itself is never deleted automatically.
- One failed write on a full drive no longer blocks deleting a removal for good.
- Nothing is moved into a holding folder that another user of the PC made, and links on a prepared
  USB stick are not followed when Rhizome lists what was removed.
- Rhizome says so when removed items exist but cannot be read (after running it as administrator).
- A removal Rhizome cannot put back by itself is kept until you delete it, and the Removed tab says so.
- Fixed: the Removed tab could show everything twice after "Put back".
- Clean-up rows and removed items say whose they are ("Cache (Spotify)"), items you put back leave the list of what can still be put back, and the review window says that kept items free their space later, not today.
- Reading the scan report through the AI connection is in the log too.

### Easier to read and reach (D160)
- Settings has a Text size: Normal, Large or Larger. Ctrl and + also zooms.
- The window fits small laptop screens, and the main buttons stay in view.
- Better support for keyboards, screen readers and Windows contrast themes.
- Details say why a size can differ from File Explorer.
- The « in the folder path opens a list of the hidden folders.

### Found by GitHub's checks (D166)
- If the folder of something you removed is swapped for a link, Rhizome says so when you try to delete it or put it back.
  Before, it only said that there was no such clean-up. When its time is over and it cannot be emptied because of such a
  link, the log says so in most cases. Rhizome never touched what the link led to.

### Found by trying the real app (D165)
- "Older than 7 days" now means changed *and* put there that long ago. Files unpacked or copied today keep their old
  "last changed" date, so a running installer's files in Temp could count as old.
- What you removed can be put back right after opening Rhizome. The Removed tab was empty until a scan was done; the start
  screen now says when something can still be put back.
- When something comes back under another name, because a newer file has the old one, Rhizome says so.
- Files no longer says "Can go" next to things that cannot be ticked. It says "Leave it", and why.
- Files with more than one name (hard links) cannot be ticked. The removal engine always refused them; the page did not know.
- Things picked inside a clean-up go by their own names, not all by the clean-up's.
- The start screen says in plain words what Rhizome does.

### Last design check before the first version (D164)
- Ticking with the keyboard keeps your place on "Free up space"; before, every tick jumped back to the top.
- A greyed-out Remove button says what is still missing, and takes you there.
- Windows' own files at the top of a drive (`pagefile.sys`, `hiberfil.sys` and others) can't be ticked in Files.
- "Look first" items say what they are, or how Rhizome knows an app left them behind.
- Things keep one name from the list to the review, the Removed tab and the messages.
- After removing, "Put them back" is in the window itself, and Home says what you cleaned instead of "0 B".
- The Removed and Clean-up panel has a × and closes with Escape. App pages lead back to where you came from.
- In a small window, Files keeps the "Can it go?" column. H and F work only on the map. More closes with Escape.
- "Can go" and "Look first" are darker in light mode, so they are easier to read.

### Synced folders, mail, passwords and saved games are never offered (D158)
- Folders synced by Dropbox, Google Drive, iCloud, Box, MEGA, pCloud and similar apps are never offered or removed: removing a file there deletes it on all your devices.
- Outlook mail, KeePass passwords, virtual computers and saved games can't be picked, and Rhizome says why.
- Cleaning old files out of a folder leaves logins and cookies inside where they are.
- The scan report shows your own folder as `%USERPROFILE%`, not with your Windows user name.

### Honest numbers and plainer words when cleaning up (D159)
- "Can be freed safely" counts only what can go. "Look first" has its own number.
- Before deleting for good you see the biggest names, and afterwards what could not be deleted.
- "Cache" is explained where it first appears, and folder paths sit behind "Where is it?".
- Rhizome asks before deleting old removals if it was not opened for a week or the clock looks wrong.

### Removed things are kept as long as you were told, and deleting says what really went (D161)
- Each removal remembers how many days you were told it is kept. A shorter time in Settings no longer cuts older removals short; a longer one extends them.
- Deleting for good: one item that is in use no longer stops the others, the number shown is what was really freed, and what is left stays in the Removed tab. A completely full drive can be emptied too.
- When some files in a folder were in use, the Removed tab now shows the size of what moved, not of the whole folder.

### Removing says when the space comes back (D156)
- Removed items stay on your drive for 30 days so you can put them back; the review now says the day the drive gets the space back, and offers "Delete them for good now" to get it back today (hold to confirm). Your own files are always kept 30 days.
- Home shows removed items still on the drive as "Removed, waiting". After removing, "See what was removed" opens the Removed tab.

### Home says how much space is free (D155)
- Home's headline is now the free space, as Windows counts it ("341 GB free of 932 GB"), with what Rhizome looked at underneath. The bar shows the whole drive: what the scan found, "Not looked at" (in use, but the scan could not read it) and Free.

### Delete for good needs a hold, never a double-click (D153)
- Fixed (critical): one ordinary double-click on "Delete for good" in the Removed tab deleted for good, because the "Click again" step took the second click of the double-click.
- Every "Delete for good" (each removal, "all", and the question at start-up about old removals) now asks you to hold the button for 1.5 seconds while a bar fills. Clicks and double-clicks do nothing; letting go early says to keep holding. Enter and Space work the same way; a screen reader is asked to press again.
- Settings: choosing fewer days to keep removed items no longer takes a double-click as the confirmation.

### Removals never share a holding folder (D154)
- Fixed: two removals started in the same millisecond got the same name and shared one holding folder. Also explains the removal test that failed now and then.

### Every word can be read in full (D151)
- No more names cut off with "…": long file names wrap and their row grows; long paths in the top bar drop earlier folders behind « instead of being sliced; labels in an app's drawing wrap.
- Nothing smaller than 12px; dimmed rows use a readable grey.
- All the numbers uses the whole window (the clean-up list is under More).
- The Your files pages are quieter, and kinds of files have one matching set of line icons.

### Same words everywhere (D152)
- Can go / Look first / Leave it, on every screen. The clean-up list's filters are Offered / Not offered / Kept.

### A calmer Files view (D150)
- Fixed: the Files list could keep showing the previous scan after you opened another one.
- In the light Calm look, Files uses the whole window: details open beside the list when you pick something; the clean-up list is under More. Folders Windows did not let Rhizome read are shown in the header ("Not read").
- "Can it go?" says "Leave it" where nothing says an entry can go, instead of staying empty. "1 file", not "1 files".

### Your AI: less by default (D149)
- Settings, AI assistant: choose **Summary only** (the default: the report, where the space goes, what can go, your apps) or **Everything in the scan** (also any folder and search). With Summary only your AI cannot look inside folders or search.
- Your own folder is shown to the AI as `%USERPROFILE%`, not with your Windows user name. A file or folder name that contains your name still shows it.
- Settings now says plainly what your AI can see and that your AI app sends it to the company that runs it.

### Housekeeping (N99)
- Removed four unused entries from the workspace's list of internal crates (Rust 1.100 warned about them) and added `.gitattributes` so line endings no longer show as changes on Windows.

### Moving apps: second safety review (D148; moving is still off)
- Ten fixes so a move, a move back or Finish safely after a crash can never delete the only copy of an app or leave its old path empty: a held original is never deleted, an empty folder is not taken for the app, the link stays until something can take its place, files changed during the copy stop the move (and keep the other copy when moving back), the link is made again if the journal cannot be written, a failed undo stays finishable, copies are flushed to disk before the compare, deleting a copy touches only its own folder, and a new install at the new place is never deleted. Nine new tests.

### Release QA fixes (2026-12-12 QA report; D147)
- Protected places inside a folder (Q1): a folder is no longer offered, or removed, as a whole when something inside it is on the protected list (a `.git` repository or a virtual disk at any depth), even if it appeared after the scan. The scan check (`dc-api` `holds_protected`) shows it as Never; the removal engine checks every entry on the disk again right before the move (`check::look_guarded`, `Guard::refuse_inside`) and skips the folder. Remove smaller parts instead.
- Security (Q2): serde 1.0.230 and serde_json 1.0.157 (RUSTSEC-2026-0649, -0650, -0659; serde 1.0.229 was yanked), and `pin-project-lite` 0.2.19 (0.2.17 was yanked; pulled in by Tauri). `cargo deny` is clean again, with no ignores.

### Easier to use (D146)
- Plainer words everywhere: Clean-up (was Findings), Can go / Look only / Kept, "Can it go?", "What's in here?". Fewer buttons in the top bar (Save, Open, the demo and the clean-up list are under **More**). Home no longer repeats the same items twice. Library names are no longer cut off. Settings shows the everyday choices first; the rest are under "More settings".

### Looking at your files (D143, D144)
- A preview window inside Rhizome: videos and music play, pictures and PDFs show, text shows its start, with Previous/Next and Show in Files. From a file's details (Play / View) and from Your files in the Library (Play all for a folder). Read-only; only files the latest scan saw; links and cloud-only files are not opened.
- Same-named apps are told apart: websites installed as apps by a browser say "web app in Brave" (the second, tiny "Spotify"); other duplicates show their publisher or place.

### Phase B11 - Moving an app to another drive (D141; off until tested)
- `tools/check-all.ps1` runs every check on Windows in one command (prints ALL CHECKS PASSED).
- GOG Galaxy and Ubisoft Connect games are found from their launchers' records (D142); Ubisoft games can be moved and found again with "Locate installed game"; uninstall steps for both. Free up space step 3 has a Move button per game when moving is on.
- An app's page in the Library gets **Move to another drive** (desktop app built with `--features moving`; off by default until the owner's tests pass). Rhizome copies the app's folder to the other drive, compares every byte, moves the original into the holding folder and leaves a junction so shortcuts, updates and the uninstaller keep working. You open the app and press **It works** (the old copy is deleted and the space is free) or **Move it back** (everything as it was; also later). Games from HoYoPlay, Riot and Battle.net move without a junction and the window shows the launcher's "Locate game" steps; Steam and Microsoft Store games get their own Move button's steps; Epic, EA and GOG get "reinstall on the other drive". Checks: the folder Windows lists for the app now, nothing in use, no links, drivers or hard links inside, NTFS, size + 10% free, not Office, Visual Studio or Vanguard; warnings for USB drives and apps with background parts. Every step is journaled and a stopped move is finished or undone with **Finish safely**. Home reminds about apps waiting for a check and lists moved apps. Requirements and design: `docs/phases/b11-move-apps/`.
### Phase B9 - Removing safely (step 1: the engine)
- Calm redesign (D140): the app opens on **Home** in a new light "Calm" look (Windows' own font, one green accent; the old looks stay in Settings). Home shows how full the drive is (apps, your files, Windows, other), four tasks (Free up space, What's taking my space?, My apps, My files), the biggest things in plain words (what, where, when last used, size), how much can be freed safely, and what is worth a look. **Free up space** is one guided flow, safest first: 1. caches and leftovers (tick, then the usual review), 2. apps not used in six months (each opens its page to uninstall), 3. big games (moving them comes with B11). The side panel stays hidden on Home, Free up space and the Library until you open something or press Findings. The details panel starts simple (size, where, last used, what it is, "Can I delete it?") with a **Show details** switch for the rest (remembered). Search also finds apps and kinds of your files by name, without AI. The map is unchanged.
- QA fixes (D130, `docs/qa/b9-qa-report.md`): nothing is ever moved into a holding folder or slot that is a link; a folder a "don't touch" rule names inside an offered folder (Teams backgrounds) blocks the offer; the previous Windows installation's user folders (`Windows.old\Users`) are never offered; a pick inside a folder that moved only partly is reported; a failed automatic emptying is logged.
- `dc-quarantine` (feature `destructive-actions`, off by default): remove moves items into a holding folder on the same drive after re-checking each one; restore (keep both on a name clash, parent folders made again); empty only inside the holding folder; empty after the retention time; an append-only journal that survives crashes; folders with files in use moved file by file. Tested on temporary folders only, with injected crashes, full disk and access errors. Not used by the app yet.
- The scanner skips DiskCleaner's holding folders.
- Removing: holding folders are re-protected each time; network drives are never used for removing; the Removed tab says when a drive with removed items is not connected; failed automatic emptying is shown; files with more than one name (hard links) are never removed; old programs in Downloads are no longer suggested (D131). The removal engine's tests passed on real Windows for the first time (N84).
- About 125 app-specific rules from researched sources (D129): caches of Spotify, Steam, Epic, Battle.net, VS Code, Visual Studio, JetBrains, Unity, Adobe, OBS, Teams, Zoom, Telegram, Figma, Minecraft and more, plus explicit "don't touch" rules for things that look like caches but are not (offline songs, saves, sign-ins, install records). Each app page draws its network: the app in the middle and a line to every place it keeps things.
- Games are found through Steam, Epic, Riot and HoYoPlay's own records of where they installed them (D128), so a game counts as its own app wherever its folder is.
- Security (D139): updated `url` to 2.5.9 and `cookie` to 0.18.3 (RUSTSEC-2026-0592, RUSTSEC-2026-0594), both pulled in by Tauri; `cargo deny` is clean again.
- Name (D138): the app is called **Rhizome - Disk Space Manager** everywhere people see it (window, installer, Installed apps, the report, messages). Inside, the names stay (`diskcleaner.exe`, its data and holding folders, the AI connection's id), so nothing already set up breaks.
- Releases (D137, Phase R1): a release workflow that builds the Windows installer on GitHub from the public code after the same checks as CI, with SHA-256 checksums and a build attestation, as a draft release. A code signing policy page (for SignPath Foundation's free signing for open source), a README section "If Windows warns you", and the installer's publisher details.
- "What is this?" (D136): the details panel says, for any folder or file, what it is for, what happens if it is deleted, and the right way to free its space. From a list of about 95 places every Windows PC, game launcher and developer tool keeps things (WinSxS, Installer, hiberfil.sys, Windows.old, node_modules, Steam folders, Muse Hub, browser caches and profiles, Teams, Outlook, Delivery Optimization, Search index, crash dumps, shader caches, Adobe media cache, Epic, Minecraft, pip/conda/yarn/pnpm/Maven/Go caches, JetBrains, ...), the app that owns it and what kind of place that is for the app, the checks' verdict, or the file's type. For anything unknown it shows clues (what is inside, which programs, how recent) and copies a ready question for your AI with your user name hidden.
- Removing and uninstalling are on in the desktop app (D135, B9 step 4), after the owner's tests passed. A read-only build: `npm run tauri dev -- -- --no-default-features`.
- Removed tab, friendlier: it starts with how much can still be put back and when it is deleted for good (a date, not only a count of days); what can still be put back comes first, newest first, with "Put back" and "Delete for good"; finished cleanups go into a closed History, one line each; times read "Today, 5:11 AM". While something is being deleted for good or put back, the card says so with a spinner and every button waits, so a second click cannot start it again.
- QA pass (D134, N86): the "still installed?" check while an uninstaller runs now reads only Windows' uninstall list (it re-read every Start-menu shortcut every 3 seconds); COM is set up before opening an uninstaller or Windows' Installed apps page; a quoted MsiExec line removes instead of opening the change screen.
- Uninstalling apps (D133, B9 step 5; only with `--features cleaning`): an app's page in the Library can start the app's own uninstaller after you confirm, with its own window (never silently, never through a shell; a doubtful command opens Windows' Installed apps page instead). A launcher's page guides the order: its games and other apps from the same maker first, anti-cheat drivers next (with a restart reminder), the launcher last. Rhizome notices when an uninstaller has finished, then checks only that app's folders (no full scan) and lists what it left behind, to tick and remove right there. A game its launcher manages (no Windows uninstaller, like League of Legends) gets the launcher's own steps instead, and Rhizome watches its folder; any wait can be ended with "I've uninstalled it" or "Stop waiting". Fixed: a home folder with a `package.json` or `.git` in it was counted as one huge code project; the Library's tick boxes now appear as soon as a scan finishes.
- Library (D132): the Apps view is now the Library. Apps are grouped by kind (games, launchers, developer tools, creative, browsers, chat, office, AI, players, hardware, security, utilities, other, system parts), with chips to show one kind; a launcher shows the games it installed and each game says which launcher it came from; right-click an app to move it to another kind (remembered). Your files are grouped by what they are (videos, pictures, music, documents, code projects, downloads, archives and installers, other) and then by kind (screenshots, camera photos, recordings, PDFs, ...), each with the folders holding the most and the biggest files.
- Details panel: "Show on map" in the Files view opens the map with the folder in the middle (a file shows in its folder's map); a launcher's details list the games it installed and a game's details name its launcher, each with a link to its folder.
- Apps view (F5 step 1): every app as a card with its icon, size and last use; an app's page shows what can be cleared and what it needs, and "Show on the map" lights up only that app.
- Apps: launcher games that share the launcher's registered folder (Genshin Impact in HoYoPlay) and data kept under a studio's folder are now found (D124); the Apps tab lists every installed app, with app icons in the desktop app (D125). Plans for the Apps and Your files views (F5) and for moving apps to another drive (B11).
- Safety review fixes (all 11 findings, design section 14): the journal survives damaged writes; old cleanups are never emptied on a lost or wrong date, and several at once are asked first; "your own files" is one rule on the full path shared by the page, the rules and the engine (Program Files scanned as a folder is no longer "yours"); Documents, Desktop, Pictures, Music and Videos are shown as protected; a stopped file-by-file restore can be finished; emptying deletes only recorded items; on Windows each move checks the item's real location and never replaces anything (`win.rs`, the crate's only `unsafe`); removing needs a scan from the last hour; one job at a time; several screen fixes. A test for each finding.
- Step 2, the screens (only with `--features cleaning`): tick boxes in Files, Findings and duplicates; the selection bar; the review screen with per-item ticks for Probably safe items and hold-to-confirm for your own files; Undo; the Removed tab (restore, empty now); retention in Settings. `dc_api::cleanup` decides each pick's group from the latest scan.
### Your own AI as storage advisor (MCP) and scan reports
- Each finished scan writes a report (`latest-report.md`) and the scan behind it into DiskCleaner's own data folder; `dc report <view file>` prints the same report.
- `diskcleaner.exe --mcp` (and `dc mcp`): a read-only MCP server so Claude Desktop, Claude Code or any MCP app can answer "is this safe to delete?", "what breaks if I move this?", "which apps don't I use?", "where are my projects?" from the latest scan. Off until switched on in Settings, every question logged; any other AI can be given the report by copy and paste.
- `dc-api`: `inspect` (index over a view file), `advice` (explanations: owner, verdict, what deleting or moving would do, projects, apps), `report`, `mcp`, `datadir`.
### Overview (F4, read-only)
- New **Overview** page, now the default: where the space goes (apps, your files, Windows, everything else); every installed app with size, places, install date and last used (from Windows' record of started programs); programs nobody installed (portable tools, unpacked games); Downloads sorted by type with hints (installers of apps you have, archives already unpacked, untouched for a year); biggest files; files not changed for a year.
- "Sort this folder" in Files shows any folder (a messy drive) sorted the same way.
- Duplicate files on request (Overview): exact copies found by reading the files (same size, then the first and last 64 KiB, then the whole file with BLAKE3), biggest first, one file at a time for hard disks, with progress and Stop; for the whole scan or a sorted folder. Each set shows every copy and the space the extra copies take.
- Scans read Users first at the top of a drive, and Downloads, Desktop and Documents first in a profile (same result, sooner where it matters).
- Settings, Privacy: "Show when apps were last used" can be switched off.
- Backend: `dc-winmeta` reads Windows' record of started programs (UserAssist, current user, read-only; decoding tested, the Windows read itself unverified here); `dc-api` lists every installed app with version, install date, stated size, uninstaller and last use.
- Plans written: `docs/phases/f4-overview/plan.md`, `docs/phases/b9-cleaning/plan.md`.
### Desktop app - Files view and stuck-highlight fixes
- New default **Files** view: a simple, sortable folder list (size bars, share of folder, files, last change, verdict, owner); the node graph is now the **Map** view, one click away in the header.
- The map always shows how to clear a highlight ("Clear selection", "Show everything", Esc, click empty space); left-over hover highlights are cleared.
- Focusing a folder during or after a live scan no longer leaves an unresponsive screen; a live scan can no longer wait forever to finish.
- Settings: choose how sizes are written: like Windows (GB, default), precise (GiB) or like drive boxes (1000s).
- Known apps: Riot Client / Riot Games (report-only).
- Scattered traces: app folders in Documents, My Games, Saved Games and at the top of a drive are linked to their app; leftovers there are shown, never offered. The Apps tab lists every place an app keeps things.
- Save scan (desktop): save a finished scan as a file and open it again later with Open file. Only new files are created.
- "Not read" tab: lists what the scan could not read, with the reason.
### Phase B5 - Leftovers
- `dc-leftovers`: finds folders that apps left behind, with evidence and confidence (points: High >= 80, Medium >= 50). Four kinds: data of an app whose program folder is gone, backup-named copies (`X.old`), well-known apps that are not installed (built-in list of 31, validated data file), program files nobody registered. Never `Safe`; weak evidence, personal-looking data, games launchers and protected/Windows/Microsoft/linked folders are shown only or refused. Second look at the real disk (`verify`), `explain`.
- `dc-cli`: `dc leftovers scan.json --apps apps.json [--limit] [--explain PATH] [--out FILE] [--timing]`.
- `dc-rules`: `child_lists` and `folder_blocker` are public; candidates are serializable. `dc-attrib`: `container_kind` is public.
### Performance (classify)
- Dev profile optimized (D68 rule: speed never at the cost of correctness), allocation-free wildcard matching, parallel candidate search, one owner-lookup index, `--timing`.
### Phase B4b - Rules and classification
- `dc-rules`: TOML rule packs (validated on load, examples required), built-in pack v1 (about 45 rules), classifier (protected list first, highest risk wins, unknown = DontTouch), candidate finder with folder checks and a second check against the real file system.
- `dc-protected`: `$WINDOWS.~BT` / `$WINDOWS.~WS` are no longer protected (decision D63); `Pattern` is public.
- `dc-cli`: `dc classify scan.json [--apps] [--risk] [--limit] [--explain PATH]`, `dc rules --list|--check FILE`.
### Phase B3 - Attribution (slice 1)
- `dc-attrib`: who owns which folder, with evidence and confidence. Install folder, main-program folder, Windows areas, exact-name data folders, publisher (vendor) folders; ties are ambiguous. Every byte lands in one bucket (owner / shared / unattributed).
- `dc-cli`: `dc attrib scan.json --apps apps.json [--out] [--limit] [--explain PATH]`.
### Phase B4a - Protected paths
- `dc-protected`: path normalization (text only), built-in protected list as data, check against both the typed path and the OS-resolved path (links, junctions, 8.3 names), fail closed on anything odd, runtime additions that can only add protection. `Verdict` has no "safe" value.
- `dc-cli`: `dc protected <path>...` and `dc protected --list`.
### Phase B1 - Scanner v1
- `dc-core`: `Node`, `Kind`, `Flags`, `Category`, arena `Tree` with bottom-up aggregation and pruning, top-N / by-extension / by-category / oldest queries, `ScanResult` (stored form), property tests, 1M-node criterion benchmark.
- `dc-scan`: read-only parallel walker (rayon). Links never followed, hardlinks counted once (deterministic: first name wins), errors collected without aborting, cancel token, throttled progress, `--max-depth` / `--min-size` filters that keep totals exact, drive roots need explicit permission. `FileProbe` trait keeps the crate free of `unsafe`.
- `dc-winmeta`: `WindowsProbe` (file identity, link count and real allocated size via attribute-only handles; never reads file data, never hydrates cloud files).
- `dc-cli`: `dc scan <path> --out scan.json` and `dc top <scan.json> --files|--dirs|--ext|--category|--oldest`. Never overwrites the output file. Exit code 2 = scan finished but partial.

### Phase B0 – Foundations
- Cargo workspace with stub crates for every planned component.
- `dc-core`: `Risk` enum (`Safe < ProbablySafe < DontTouch`, default-deny, escalate-only) with property and snapshot tests.
- `tools/fixture-gen`: deterministic, create-only dummy file-tree generator with output guard and manifest.
- CI (fmt, clippy, build, test on Windows and Linux; cargo-deny).

- `dc leftovers` now takes several scan files and merges the results (`dc_leftovers::merge`), so ProgramData and Program Files can be covered.
- `dc view-data`: writes one compact file for the graph view from one or more scans (with `--apps`: owner apps and leftovers). Read-only, never overwrites.
- Graph view (`ui/`): the disk as a live, draggable, zoomable graph. Grows like a scan, opens folders as you zoom in, colours by risk, app or file type, and explains every finding. Loads `dc view-data` files or a built-in demo. Unit tests (vitest) and browser checks (`ui/qa/e2e.cjs`).
- Project layout: rule packs moved to `rules/` (junk/, apps/), the graph view to `apps/desktop/` (src/core, src/graph, src/panels, tests/unit, tests/e2e), your own scan files to `data/` (ignored by git); internal crates declared once in the workspace; docs index; CI checks the frontend too.
- Desktop app (`apps/desktop/src-tauri`, Tauri 2): pick a folder and the graph grows from the live scan; findings and owners arrive when it is done; stop any time; a whole drive needs a yes. `dc-scan` reports folders as they are read; `dc-api` turns that into live events and now holds the checks and the view format shared with `dc view-data`.
