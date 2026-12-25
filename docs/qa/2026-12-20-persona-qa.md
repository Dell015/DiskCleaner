# Persona QA, frontend and backend, 2026-12-20

Asked by the owner: "a dedicated QA for both frontend and backend of Rhizome ... multiple
personalities from an expert in OS to a random old lady with low comprehension ... find references,
studies, skills, resources ... be thorough, detailed, meticulous ... be harsh". This report is the
result. It changes no code. Fixes are proposed per finding, and the owner picks which ones to do.

Code state reviewed: `main` at `91ff3f0` plus the uncommitted D151/D152 batch (every word readable,
same verdict words), the version on the owner's laptop on 2026-12-20.

## 1. Method

Several established inspection methods, used together because each one catches what the others
miss:

| Method | What it is for here | Source |
|---|---|---|
| Cognitive walkthrough with personas | Step through each task as a specific person and ask at every step: will they try this, will they see the control, will they understand it, will they know it worked? One walkthrough per persona. | Wharton, Rieman, Lewis & Polson (1992/1994); NN/g "Cognitive walkthroughs"; GenderMag (persona-driven walkthrough) |
| Heuristic evaluation | Nielsen's 10 heuristics, mainly visibility of system status, match with the real world, user control and freedom, error prevention, recognition over recall | NN/g |
| Heuristic Test Strategy Model (SFDIPOT) | Make sure the whole product is covered, not only the visible parts: Structure, Function, Data, Interfaces, Platform, Operations, Time | James Bach, HTSM v6 |
| WCAG 2.2 AA | Contrast, resize and reflow, keyboard, focus not obscured (2.4.11), target size at least 24 by 24 CSS px (2.5.8), status messages | W3C |
| Older-adult and lower-literacy research | Older adults: learnability, memorability, error recovery, double-click habits, low vision. Lower-literacy readers read word by word ("plow" the text), miss things outside the main reading line, and settle for the first plausible option. Recommended level: about grade 6. | NN/g senior usability studies (2001, 2013, 2018–19); Nielsen, "Lower-literacy users" (2005); Gomez-Hernandez et al., JMIR mHealth 2023 (systematic review, 40 studies) |
| Platform failure modes | Junctions and symbolic links, hard links, 260-character paths, OneDrive cloud-only files, what users lost to Storage Sense and Disk Cleanup | Microsoft Learn (reparse points, hard links and junctions, maximum path length); Microsoft OneDrive support; Windows 10 20H1 removal of Downloads from Disk Cleanup after user complaints |
| Confirmation and undo design | When to confirm, when to offer undo, why "are you sure" dialogs get clicked through | NN/g "Confirmation dialogs"; Microsoft Win32 UX guide "Confirmations" |
| Security | Tauri 2 capabilities, CSP and the isolation pattern; MCP prompt injection and tool poisoning | Tauri 2 security docs; Microsoft "State of MCP security in 2026"; Huang et al. 2026 (MCP tool poisoning) |

**Evidence.** Each finding says how it was established:

- **[Seen]**: observed in the running page (the browser version of Rhizome with the demo scan),
  by screenshot or by a scripted test I ran.
- **[Code]**: read in the source, with the file and line.
- **[Windows]**: needs a run on Windows to confirm. I have no Windows machine, so Windows-only
  code (`win.rs`, real links, the desktop window, WebView2) was read but not run.

**Limits.** The personas are evaluation lenses, not real people. A walkthrough finds likely
problems; it does not replace watching real users. Five sessions with real people (one older adult,
one low-vision user, one screen-reader user, one gamer, one office worker) would test this report.
No screen reader was run; screen-reader findings come from the markup.

**Severity.**

| Level | Meaning |
|---|---|
| **S1 Critical** | Can lose data for good, or fails the main reason people open Rhizome (a full disk) |
| **S2 Major** | A persona cannot finish a task, or is misled, or a safety net has a hole |
| **S3 Minor** | Slows people down, confuses, looks unfinished |
| **S4 Polish** | Small |

## 2. Personas

| # | Who | What they want | What they bring |
|---|---|---|---|
| P1 | **Dr. Ramon**, Windows file-system engineer | Check that Rhizome never touches what it shouldn't | Knows junctions, hard links, cloud-only files, ACLs, long paths, Volume Shadow Copies |
| P2 | **Kai**, security researcher | Make Rhizome do something it shouldn't | Malicious file names, a page compromise, a hostile AI conversation |
| P3 | **Mara**, reliability engineer | Make sure nothing is lost if something fails | Power cut mid-move, disk full, antivirus locking files, two windows open |
| P4 | **Jun**, blind, uses NVDA and only the keyboard | Find what takes space and free some | Screen reader, Tab and arrows, no mouse |
| P5 | **Lola Remedios**, 74, Tuguegarao | "The computer says the disk is full and my grandson is in Manila" | Low vision (reading glasses, still squints), Ilocano and Tagalog first, reads English word by word, double-clicks everything, afraid of breaking the laptop, trusts big green buttons |
| P6 | **Tita Grace**, 52, office clerk | Windows Update fails: "not enough space". Fix it before 5 pm | Clicks the biggest button, doesn't read, wants the number to go down |
| P7 | **Migs**, 16, gamer | Make room for a 120 GB game | 1 TB of Steam games, a second drive, understands "move" |
| P8 | **Ana**, developer | Clear old build output, not her work | node_modules, WSL, Docker, Android SDK, 40 git repos |
| P9 | **Carlo**, the family's IT helper | Clean four relatives' PCs, often remotely | Standard (non-admin) accounts, several Windows users per PC |
| P10 | **Bea**, privacy-minded | Use the AI feature without leaking her life | Reads every setting, distrusts "AI" |
| P11 | **Mang Ben**, 8-year-old laptop | It's slow and full | 4 GB RAM, 128 GB SSD at 99%, 1366×768 screen at 125% scaling, a slow hard disk as D: |
| P12 | **Sofía**, Spanish Windows | Same as everyone | User name `José María`, accented folder names, OneDrive redirecting Documents ("Documentos") |

## 3. Findings, most serious first

### S1 Critical

**F01. A double-click on "Delete for good" deletes for good, skipping its own confirmation.** [Seen] [Code]
*Who:* P5, P6 (and anyone with a double-click habit; older adults double-click buttons and links
by habit).
*What happens:* "Delete for good (X GB)" in the Removed tab arms on the first click and redraws as
"Click again: this cannot be undone". The redraw takes milliseconds, so the second click of an
ordinary double-click lands on the armed button and deletes at once. I scripted exactly one
double-click in the browser version: the cleanup was deleted for good, and the warning text was
never readable.
*Where:* `apps/desktop/src/main.ts` `emptyButton` and `armEmpty` (the second click is accepted from
the moment of redraw until 5 s later). "Empty now" (`armEmpty`) and the expired-items button
(`#expireGo`) look like the same pattern; check them too.
*Why it matters:* This is the only step in Rhizome that cannot be undone. Microsoft's guidance is to
separate destructive commands from other commands and require more than one action, and a
confirmation that a double-click can satisfy does neither.
*Fix:* Ignore a second click that arrives less than about 700 ms after the first. Better: use the
press-and-hold you already have for own files (`#reviewGo`, "Hold to confirm") for every
delete-for-good. Add a browser check: one double-click must not delete.
[Windows]: in the desktop app the redraw waits for `listCleanups()` from the back end, so the race
is a little wider there. Confirm, but fix regardless.

**F02. Home never says how much space is left.** [Code] [Seen]
*Who:* P5, P6, P11, everyone with a full disk, which is the main reason anyone opens Rhizome.
*What happens:* Home's headline is "577 GB used", and the bar under it splits that 577 GB into
Apps, Your files, Windows and Other. Neither says how big the drive is or how much is free. Windows
says "C: 12 GB free of 237 GB". Rhizome can't answer "how much space do I have?", and its "used"
number differs from Windows' number with no explanation.
*Where:* `panels/home.ts:91` (`total: tree.agg[0]`, the scanned total), `:121`, `:133`. The back end
already reads the drive's real size and free space (`dc_winmeta::volume_space`,
`dc-api/src/system.rs:72` `volume_usage`) but only the scan progress bar uses it
(`main.ts:758`, `:898`).
*Why it matters:* Visibility of system status, Nielsen's first heuristic. Lower-literacy readers
settle for the first number they see, so this headline is the one they will act on.
*Fix:* Headline "12 GB free of 237 GB" (from the drive). Bar: the four parts plus **Free**, and, if
any, **Not looked at** (space Windows reports as used that the scan could not read, such as other
users' folders and System Volume Information). Keep "577 GB in what Rhizome looked at" as the
second line.

**F03. "Removed 30.8 GB" frees no space for 30 days, and Rhizome's own numbers hide that.** [Code] [Seen]
*Who:* P6 ("Windows Update still says not enough space"), P11 (SSD at 99%), P5.
*What happens:* Removing moves items into a holding folder **on the same drive**
(`dc-quarantine/src/places.rs:66-77`: `AppData\Local\DiskCleaner\Holding` or `X:\.diskcleaner-holding`).
So the drive's free space does not change until the items are deleted for good (after 30 days, or
by hand). But:
- Home says "30.8 GB can go right away" and "Review and free it".
- The result says "Removed 14 items (30.8 GB)".
- The next scan skips the holding folders (`dc-scan/src/walk.rs:254`), so Rhizome's "used" drops by
  30.8 GB while Windows shows the same free space as before.

The review note does say items "move to a holding folder on the same drive", but it never draws the
conclusion a person needs: **your drive gets this space back in 30 days**.
*Why it matters:* This defeats the main task for the people who need it most. Getting it wrong
twice (wrong number, then a Windows error) will send Lola and Grace to the "Delete for good"
button, which is F01. Windows' own history shows this kind of cleanup mistake is real: Microsoft
removed Downloads from Disk Cleanup in Windows 10 20H1 after people deleted files they needed.
*Fix:*
1. Say it plainly where it matters: in the review ("Your drive gets this space back on 19 January,
   when these are deleted for good. Need it now? Choose 'Free the space now' below."), in the result,
   and on Home ("Waiting to be deleted: 30.8 GB, still on your drive").
2. In the review, offer both choices: "Keep for 30 days (can put back)" (default) and "Free the
   space now (cannot be put back)", the second with hold-to-confirm. When the drive is nearly full,
   pre-select neither and explain the trade.
3. Count held bytes as their own part of the Home bar ("Removed, waiting").

### S2 Major

**F04. "Delete for good" has no safety net of its own: no list of what goes, no second chance.** [Code]
*Who:* P5, P6. Before deleting permanently, the Removed tab shows a size but not the names. Show
the five biggest names and "and 9 more", like the review does. Pair with F01.

**F05. A scan older than one hour blocks removing, and the fix is a full rescan.** [Code]
*Who:* P5 (reads every word; a review can take over an hour), P11 (a hard-disk scan can take 20+
minutes).
*Where:* `src-tauri/src/main.rs:56` `SCAN_FRESH_FOR = 60 min`, checked in `remove_items`.
*What happens:* "The latest scan is 63 minutes old. Scan again before removing". The person loses
their place, rescans, and has to tick everything again.
*Why it's overkill:* Each item is already "checked again right before it moves; anything that
changed or is in use is skipped" (review note), and eligibility is judged in the back end.
*Fix:* When the scan is old, re-check only the picked items (exists, same size and time, same
owner, still eligible) instead of asking for a rescan. Keep the full rescan for scans over a day
old. Keep the ticks.

**F06. Synced folders other than OneDrive are not protected.** [Code]
*Who:* P9, P12, anyone with Dropbox, Google Drive (mirror mode puts "My Drive" in the user folder),
iCloud Drive, Box, MEGA or pCloud.
*Where:* `dc-protected/src/own.rs` protects names starting with `onedrive`; `list.rs:175` likewise.
`C:\Users\me\Dropbox\...`, `C:\Users\me\iCloudDrive\...`, `C:\Users\me\My Drive\...` are "your own
files" and can be picked.
*What happens:* Removing a file there makes the sync app delete it from the cloud and from every
other device, right away. "Put back" re-uploads it later, but the other devices have already lost
it in the meantime.
*Fix:* Protect sync roots the same way as OneDrive. Better: recognise them by Windows' Cloud Files
sync-root registration (`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\SyncRootManager`)
and Dropbox's `info.json`, not only by name. The same reason ("removing it here also deletes it
everywhere it syncs") applies.

**F07. Files that break an app when removed are pickable as "your own files".** [Code]
*Who:* P9, P8, P6.
*What:* Outlook data files (`.pst`, often 5–50 GB, in `Documents\Outlook Files` on older setups;
Documents is protected, but a `.pst` moved anywhere else is not), virtual machine disks (`.vdi`,
`.vmdk`, `.qcow2`; only `.vhd`/`.vhdx` are protected, `list.rs:194-200`), password databases
(`.kdbx`), game saves outside the dot-folders (`Saved Games` is explicitly "own" in `own.rs` tests).
These are exactly the big files that show up in "Biggest files" and "Other files", and the ones
Grace would tick.
*Fix:* Treat these as "Leave it" with a reason ("this is Outlook's mailbox; removing it removes
your email"), and never offer them in Free up space. At least ask twice with the reason shown.

**F08. No way to make text bigger in the app, and Windows contrast themes are ignored.** [Code] [Seen]
*Who:* P5, P4, P11.
*What:* No in-app text size setting, and Ctrl and + does nothing (Tauri's zoom keys are off by
default; `tauri.conf.json` doesn't turn them on). `style.css` has no `forced-colors` rules, so in a
Windows contrast theme the colours that carry meaning (verdict colours, the bar, the map) are
overridden or lost. Body text is 13px and quiet text 12px. Today's change made every word readable,
but not big.
*Why it matters:* WCAG 1.4.4 (resize text to 200%) and the older-adult guidelines (larger text,
high contrast) both point here. Lola squints at 13px.
*Fix:* Turn on zoom keys (`zoomHotkeysEnabled`), add Settings → Text size (Normal / Large / Larger:
13/15/17px base), add a `@media (forced-colors: active)` block (system colours, borders on
everything that relied on fills, text labels already present), and run the read-in-full check at
Large too.

**F09. The window can be taller than a small laptop screen.** [Code] [Windows]
*Who:* P11.
*What:* `minWidth 900`, `minHeight 600` (`tauri.conf.json:19-20`). On a 1366×768 screen at 125%
(common), the usable height is about 614 − 48 (taskbar) = 566 px. The window can't fit, and
whatever is at the bottom (Review and remove, the pick bar) may be off-screen.
*Fix:* Set `minHeight` to 500 and check the guard at 900×500. Keep primary buttons out of the bottom
edge, or make them sticky inside a scrolling area.

**F10. Jargon and raw paths where Lola needs plain words.** [Seen]
*Who:* P5, P6, P12.
*What:* Sentence length is fine (about grade 4–5, measured on Home, Free up space and details). The
words aren't: Free up space and the details panel show "cache" 22 times with no explanation and a
raw `C:\Users\...\AppData\...` path on 20 rows. "Leftovers", "installers", "disk images (iso,
vhd)", "launcher", "holding folder", "evidence" and "rules" appear unexplained.
*Why it matters:* Lower-literacy readers read word by word and stall on long unfamiliar words
(Nielsen 2005). A path is about twelve unfamiliar words.
*Fix:* Explain "cache" once where it first appears ("copies an app keeps so it opens faster; the app
makes them again"). Hide paths behind a "Where is it?" line on Free up space (keep them in Files and
the details). Rename "holding folder" to "Removed items (kept 30 days)".

**F11. English only.** [Code]
*Who:* P5 (Ilocano and Tagalog first), P12.
*What:* All text is in the code; no translation layer. Dates and numbers use the browser's default
locale in some places and fixed English in others.
*Fix (later):* Move UI strings into one file per language (start with Filipino), and use `Intl` for
every number and date. Low cost to start, high value for the people this app is written for.

**F12. The details panel and the map are weak for a screen reader.** [Code] (not run with NVDA)
*Who:* P4.
*What:* The map is a canvas (`#graph`, no role or label). The Files list is the accessible
alternative, but nothing tells a screen-reader user that. Only two `aria-live` regions exist; scan
progress, "Removed 14 items" and "Deleted for good" need to be announced (WCAG 4.1.3 status
messages).
*Fix:* Give `#graph` `role="img"` and a label that points to Files ("Map of folders by size. The
same information is in Files."), add a skip link, and make the result lines `role="status"`.
Then run NVDA through Home → Free up space → Review → Removed.

### S3 Minor

**F13. The Removed tab is hard to find in the calm look.** [Seen]
Since today's change, Files and All the numbers keep the side panel closed. The Removed tab is
reached from Home ("Removed, can still be put back") or More → Clean-up list. After removing, the
result should have a button "See what was removed" that opens it. (The double-click test above had
to open More first.)

**F14. Items Windows keeps locked are offered, then skipped.** [Code] [Windows]
Thumbnail and icon caches (`thumbcache_*.db`, `iconcache_*.db`) are almost always open in
Explorer, and parts of `Temp` are in use. They are offered, then reported as "skipped: in use". For
Grace that reads as failure. Either mark them "usually in use; Windows clears them itself" and
don't count them in "can go right away", or tick them but leave them out of the promised total.

**F15. Network-drive items can't be removed, and long network paths would fail.** [Code]
`places.rs` returns no holding folder for network drives (good), so those items can't be removed;
say so on the item. `win.rs:46` `wide()` keeps `\\server\share` paths as they are instead of
`\\?\UNC\server\share`, so network paths over 260 characters fail. Edge case.

**F16. "Copy the scan report" still includes the Windows user name.** [Code]
Documented in D149 as open. Bea (P10) will paste it into ChatGPT. Apply the same `%USERPROFILE%`
hiding, or ask once ("Hide your user name?").

**F17. (Checked, fine.)** The AI log is capped at 512 KB (`datadir.rs:30`, `LOG_LIMIT`) and the
report is one file that is replaced. No finding; kept here so the numbering stays stable.

**F18. Scan numbers don't match Explorer's "Size on disk" for some files, and nothing says why.** [Code]
The scanner counts allocated size, skips links and counts hard links once (`walk.rs:350-407`;
correct). Ramon would expect this; Grace would see "Rhizome says 2 GB, Explorer says 3 GB". One
line in the details panel ("Space it takes on the disk; compressed and linked files count once")
prevents the support question.

### S4 Polish

**F19.** The « crumb button shows its earlier folders only as a tooltip; touchscreen users can't
hover. Make it open a small menu.
**F20.** The quiet grey (`--text-2`, 6.0:1 on the light background) passes WCAG AA comfortably, but
at 12px it's the smallest text Lola meets. Consider 13px for quiet text once Text size (F08) exists.
**F21.** "unknown" in the Changed column for folders with no readable dates reads like an error. Use
"—" with a tooltip "No date Windows could give".

## 4. Walkthroughs, persona by persona

Each walkthrough asks, at every step: will they try it, will they see it, will they understand it,
will they know it worked. Only the steps where an answer is "no" are listed.

**P5 Lola, "the disk is full".**
1. Opens Rhizome, sees "577 GB used". Asks: "Is that full?" No answer on screen (F02). **Fails.**
2. Clicks the green "Free up space" (big and green, as expected; good). Sees "cache" and paths
   (F10). Ticks everything because it says "Can go". Good: the default is safe.
3. Clicks Remove. Reads "Removed 14 items (30.8 GB)". Thinks the disk is fixed (F03). **Misled.**
4. Windows still says the disk is full. Grandson on the phone: "delete it for good". She
   double-clicks "Delete for good" (F01). **Unrecoverable.** The result happens to be harmless
   here, because only caches were removed, but the same path deletes own files picked in Files.

**P6 Tita Grace, Windows Update needs 20 GB.**
Same as Lola through step 3, faster. Then picks "Biggest files" in Your files, ticks a 22 GB `.pst`
that sits in her Desktop folder (F07). It goes to Removed, so it can be put back, but Outlook
breaks the next morning and nobody connects the two. She then needs the space for real (F03), so
she uses Delete for good (F01). **Real data loss is reachable in four clicks.**

**P11 Mang Ben, 1366×768 at 125%.**
The window doesn't fit (F09). The scan of the SSD is quick, but the scan of D: (hard disk) takes
25 minutes. He reviews slowly, the hour runs out (F05), and he has to rescan. **Abandons.**

**P4 Jun, NVDA, keyboard only.**
Focus is visible (checked) and every control is a real button (good). Unknown: what NVDA reads on
Home's bar (it has a label; good), the map (no label, F12), and whether "Removed 14 items" is
announced (F12). **Needs an NVDA run.**

**P7 Migs, wants 120 GB.**
Library → Steam → games by size: clear. Moving is still off by default and needs the owner's hand
test (D148). Rhizome tells Migs to uninstall through Steam (good: the app's own uninstaller is
used). No S1/S2 found on this path; it waits for the moving hand test.

**P8 Ana, developer.**
`.git` and dot-folders are protected (good). node_modules, build output and caches are explained in
the details. Docker and WSL disks (`.vhdx`) are protected (good). `.vdi`/`.vmdk` VMs are not (F07).
Projects are counted whole (good).

**P9 Carlo, standard accounts.**
Rhizome never asks for admin (good, by design). Other users' folders show as "Not read" (good,
since today in the Files header). Home doesn't say how much it couldn't read (F02). Dropbox on one
relative's PC is unprotected (F06).

**P10 Bea, privacy.**
AI is off by default; Summary only is the default; the user name is hidden from the AI (D149, good).
The copied report still has the user name (F16). The AI log is capped (F17, fine).
Settings says the AI app sends what it reads to its company (good, honest).

**P12 Sofía, Spanish Windows.**
The user name `José María` is hidden correctly from the AI (tested in D149 with non-ASCII names).
Known folders are found by Windows' own API (`dc-winmeta/src/windows/folders.rs`), not by English
names (good). English-only UI (F11).

**P1 Ramon, file-system engineer: what holds up.**
- Links, junctions and cloud-only files are never followed and never removed
  (`walk.rs:350`, `check.rs:37-41,111`, `cleanup.rs:124,201`).
- Hard links are counted once (`walk.rs:391-407`); allocated size is used, and compressed and sparse
  files are flagged.
- Moves use `\\?\` paths, so there is no 260-character limit (`win.rs:46`; see F15 for network
  paths).
- Removing is a rename on the same volume, so there is no copy and no partial state for big
  folders, and a journal is kept for crash recovery (`engine.rs:234-320`).
- A held item whose folder became a link is not restored automatically (`engine.rs:374`).

His only S2s are F06 and F07.

**P2 Kai, security: what holds up.**
- The CSP is strict (no inline script, no remote hosts; `tauri.conf.json:25`), so a file named
  `<img onerror=…>` can't run script (also covered by an existing browser check).
- The page has no file-system or shell permissions (`capabilities/default.json`).
- Removing is judged in the back end against the scan (`remove_items` → `cleanup::eligibility`), so
  a compromised page can't remove arbitrary paths.
- File names in AI answers are marked as untrusted text.
- Residual: a compromised page could start an installed app's own uninstaller (`uninstall_app` takes
  a name). That is interactive and limited to apps Windows lists, so it's low risk. Tauri's
  isolation pattern would close it; worth considering before 1.0.

**P3 Mara, reliability: what holds up, and what to test on Windows.**
The holding journal and recovery were hardened in D147/D148. To test by hand: pull the power during
a big remove (expect the next start to finish or undo cleanly); fill the drive to 0 bytes free
before removing (a rename needs no space, so it should work); run two Rhizome windows at once (one
disk job at a time is enforced per process, but is it enforced across processes?); remove while
antivirus scans the folder (expect "in use, skipped").

## 5. What works well

- Safety first, by construction: nothing is deleted at remove time, every removal is re-judged in
  the back end, unknown means "Leave it", links and cloud placeholders are never touched, and
  Windows-managed items point to Windows' own cleanup.
- Since today, every word can be read in full at three window sizes (checked automatically), and the
  same three verdict words are used everywhere.
- Own files need a hold-to-confirm. That's the right pattern, and F01 should reuse it.
- The AI feature is off by default, honest about what it sends, and hides the user name.

## 6. What to do, in order

1. **F01** double-click deletes for good: block a second click under 700 ms, and use hold-to-confirm. Small. Do now.
2. **F02** show free space on Home, from the drive. Small: the back end already has the number.
3. **F03** say when space comes back; offer "Free the space now" with hold-to-confirm. Medium.
4. **F05** re-check only the picked items instead of a full rescan. Medium.
5. **F06, F07** protect sync roots and app-breaking files. Small to medium.
6. **F08** text size and contrast themes. Medium.
7. **F09, F10, F12, F13**. Small each.
8. Then a Windows pass for everything marked [Windows], and five sessions with real people.

## 7. Checks to add so these stay fixed

- Browser: one double-click on any delete-for-good button must not delete (F01).
- Browser: Home shows "free of" when the scan reports a drive size (F02, with a stand-in drive size).
- Browser: the read-in-full check at Large text size (F08).
- Rust: `own.rs` refuses `Dropbox`, `iCloudDrive`, `My Drive`, `Box` and a registered sync root (F06),
  and `.pst`, `.vdi`, `.vmdk`, `.kdbx` (F07).

## Sources

- Wharton, Rieman, Lewis & Polson, "The cognitive walkthrough method: a practitioner's guide" (1994); NN/g, "Cognitive walkthroughs", https://www.nngroup.com/articles/cognitive-walkthroughs/
- NN/g, "Cognitive walkthrough workshop", https://www.nngroup.com/articles/cognitive-walkthrough-workshop/
- GenderMag tutorial (persona-driven walkthrough), https://www.inf.ed.ac.uk/teaching/courses/hci/1617/tuts/GenderMag-tutorial-sheet.pdf
- James Bach, Heuristic Test Strategy Model, https://www.satisfice.com/download/heuristic-test-strategy-model
- NN/g, "Why design for older adults?" (studies 2001, 2013, 2018–19), https://www.nngroup.com/alertbox/seniors.html
- Gomez-Hernandez et al., "Design guidelines of mobile apps for older adults: systematic review", JMIR mHealth 2023, https://mhealth.jmir.org/2023/1/e43186
- Nielsen, "Lower-literacy users: writing for a broad consumer audience" (2005), https://www.nngroup.com/articles/writing-for-lower-literacy-users/
- W3C, "What's new in WCAG 2.2", https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/
- NN/g, "Confirmation dialogs", https://www.nngroup.com/articles/confirmation-dialog/
- Microsoft, Win32 UX guide, "Confirmations", https://learn.microsoft.com/windows/win32/uxguide/mess-confirm
- Microsoft Learn, "Reparse points and file operations", https://learn.microsoft.com/windows/win32/fileio/reparse-points-and-file-operations
- Microsoft Learn, "Hard links and junctions", https://learn.microsoft.com/windows/win32/fileio/hard-links-and-junctions
- Microsoft Learn, "Maximum path length limitation", https://learn.microsoft.com/windows/win32/fileio/maximum-file-path-limitation
- Microsoft Support, "Save disk space with OneDrive Files On-Demand for Windows", https://support.microsoft.com/office/onedrive-files-on-demand-0e6860d3-d9f3-4971-b321-7092438fb38e
- Downloads removed from Disk Cleanup after user feedback (Windows 10 20H1), https://wccftech.com/microsoft-removes-downloads-folder-from-windows-10-disk-cleanup-storage-sense/
- Tauri 2, "Isolation pattern", https://v2.tauri.app/concept/inter-process-communication/isolation
- Microsoft Security blog, "The state of MCP security in 2026", https://techcommunity.microsoft.com/blog/microsoft-security-blog/the-state-of-mcp-security-in-2026/4531327
- Huang et al., "MCP threat modeling and vulnerabilities to prompt injection with tool poisoning" (2026), https://arxiv.org/html/2603.22489v1
- CWE-1386, "Insecure operation on Windows junction / mount point", https://cwe.mitre.org/data/definitions/1386.html
