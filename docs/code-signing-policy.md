# Code signing policy

Rhizome's Windows downloads will be signed so Windows and antivirus programs can check who made
them and that nobody changed them after they were built (Phase R1, D137).

**Status:** not signed yet. Applying to [SignPath Foundation](https://signpath.org), which signs
open-source projects for free, once the first release is out. Until then Windows may warn about
the download: see [If Windows warns you](../README.md#if-windows-warns-you).

When signing is in place, this page will say:

> Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by
> [SignPath Foundation](https://signpath.org).

## What gets signed

Only files built by GitHub Actions from this repository's own source code, by the release
workflow (`.github/workflows/release.yml`), after every check in `.github/workflows/ci.yml` has
passed on that same code. Nothing built on a person's PC is ever signed. Each
release also publishes SHA-256 checksums and a GitHub build attestation, so anyone can check that a
download came from that workflow and that commit:

```
gh attestation verify <downloaded file> --repo Dell015/DiskCleaner
```

## Team roles

| Role | Who | What they do |
| --- | --- | --- |
| Author (committer) | Randel Jhon L Serafica (GitHub: Dell015) | Writes and merges changes |
| Reviewer | Randel Jhon L Serafica | Reviews every change from anyone who is not a committer |
| Approver | Randel Jhon L Serafica | Approves every signing request by hand, after reading the release |

Everyone in these roles uses two-factor sign-in on GitHub and SignPath.

## Privacy

Rhizome sends nothing anywhere. It has no telemetry, no analytics and no update check. (Its installer
downloads Microsoft's WebView2 from Microsoft if the PC does not have it; Windows 11 does.)

You can let an AI app that you already use read your latest scan. This is off by default. When it is
on, Rhizome answers that app's questions on your own PC with names, places, sizes and dates, never
what is inside files, and with your user folder hidden. By default the app gets a summary only. What
the AI app reads, it sends to the company that runs it, under that company's terms. Settings shows
what was asked. See [SAFETY.md](../SAFETY.md).

## Changes to your system

Rhizome changes nothing unless you pick it and confirm it:

- **Removing** moves what you picked to a holding folder on the same drive; you can put it back for
  30 days (changeable), then it is deleted for good. You can also choose to delete what Rhizome
  found for good right away; your own files always wait in the holding folder first.
- **Uninstalling** starts only that app's own uninstaller, with its own window, after you confirm.
- The installer adds a normal entry to Windows' Installed apps, so Rhizome uninstalls like any app.
  Uninstalling does not empty the holding folder: put back or delete what is in **Removed** first.
