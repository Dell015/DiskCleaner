# Release checklist

What to do for the first release, in order. **You** marks what only a person can do. Everything else
happens by itself on GitHub.

## The version number

It is **0.1.0** now, in one place that counts: `"version"` near the top of
`apps/desktop/src-tauri/tauri.conf.json`. The installer's name, Windows' Installed apps list and the
release all take it from there. Every later release needs a higher number.

`Cargo.toml` and `apps/desktop/package.json` say `0.0.0`. Leave them: they do not appear in the
desktop app (only `dc --version` and saved scan files show the one in `Cargo.toml`).

## 1. Before you start (you)

- [ ] Everything you want in the release is merged into `main`.
- [ ] The newest CI run on `main` is green (GitHub, Actions tab). If it is red, stop here.
- [ ] The antivirus question is closed. On 2026-11-21 Windows Defender blocked your own test build as
      `Trojan:Win32/Cloxer`, and no result is written down yet (`docs/NOTES.md`, N90). Do a full
      Defender scan of the PC, and write the result there.
- [ ] Private problem reports are switched on: GitHub, Settings, Security, "Private vulnerability
      reporting". `SAFETY.md` asks people to use it, and it was off on 2026-12-25.
- [ ] Two-factor sign-in is on for your GitHub account.
- [ ] In `CHANGELOG.md`, "Unreleased" is renamed to "0.1.0" with the date.

## 2. Make a trial build

- [ ] **You:** GitHub, Actions, Release, "Run workflow", branch `main`. The checks alone took about
      20 minutes in December; the build comes after them.

By itself, GitHub then runs every CI check, builds the installer, writes the checksums, and makes a
**draft** named "Trial build ...". Only you can see drafts. If a check fails, nothing is built.

## 3. Try it like a stranger would (you)

- [ ] Download `Rhizome_0.1.0_x64-setup.exe` from the draft, and check it as the README says
      ("If Windows warns you"). If Defender blocks it, stop: do not publish.
- [ ] Install it and open it from the Start menu.
- [ ] Make a throwaway folder, for example `Downloads\rhizome-test`, with **copies** of files you do
      not need. Scan only that folder.
- [ ] Remove a file there, put it back, and open it to see that it still works.
- [ ] Remove it again and delete it for good. Only that file is gone; the others are untouched.
- [ ] Scan your whole drive and only look. Is anything offered that you would want to keep? Stop if so.
- [ ] Remove one finding that says "older than ... days", such as your Temp folder, and keep it for
      30 days. The newer files must still be there. (This rule was fixed in D157 and has not been
      tried on a real Temp folder.)
- [ ] Uninstall a small app you do not need, from its page in the Library.
- [ ] Put back or delete what is left in Removed, then uninstall Rhizome in Windows' Settings.
- [ ] Delete the trial draft on the Releases page.

Found a problem? Fix it, wait for a green CI run, and start again at step 2.

## 4. Make the real release

- [ ] **You:** in PowerShell, in the project folder:

      git switch main
      git pull
      git tag v0.1.0
      git push origin v0.1.0

The tag must be `v` plus the version number, or the build stops at once and says so. GitHub then does
the same as in step 2 and makes a draft named "Rhizome 0.1.0".

## 5. Publish (you)

- [ ] Download the installer from this draft, check its checksum, and install it once more. It is a
      new build, not the file you tried in step 3.
- [ ] Upload it to [VirusTotal](https://www.virustotal.com) and put the link to the report in the
      release notes. One or two unknown names among about 70 are common for unsigned programs. If
      Microsoft or several well-known ones object, do not publish yet.
- [ ] Send it to [Microsoft](https://www.microsoft.com/en-us/wdsi/filesubmission) as a software
      developer, so Defender learns it.
- [ ] Add a few plain lines at the top of the notes: what Rhizome does, and that it is an early version.
- [ ] Press **Publish release**. From then on, anyone can download it.

If something bad turns up later, edit the release and delete its files first, then fix it and release
0.1.1. Never swap a file inside a published release: its checksum would no longer match.

## 6. Afterwards (you)

- [ ] Apply for free signing at [SignPath Foundation](https://signpath.org/apply). They want a published
      release first. Our side of it is ready: [code-signing-policy.md](code-signing-policy.md). With
      their certificate, Windows shows "SignPath Foundation" as the publisher, not your name.
- [ ] When they accept, the signing step still has to be added to `.github/workflows/release.yml`, and
      you approve every signing by hand.

## What is automatic, and what never is

| Automatic, on GitHub | Never automatic |
| --- | --- |
| Every CI check, before every release build | Trying the app on a real PC |
| Building the installer from the public code | Publishing the draft |
| Checksums, and the proof that GitHub built the files | VirusTotal, and sending the file to Microsoft |
| The draft release and its basic notes | Applying for signing, and approving each signing |
