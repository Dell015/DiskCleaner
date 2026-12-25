//! Synced folders (F06) and files that hold a person's mail, passwords or a whole computer (F07):
//! protected like OneDrive and `.vhdx`, without catching folders that only sound alike.

use dc_protected::{not_your_own, FakeResolver, ProtectedList};

/// Why `path` is protected, or `None`.
fn why(path: &str) -> Option<String> {
    ProtectedList::builtin()
        .check(path, &FakeResolver::new())
        .reasons
        .first()
        .map(|r| r.description.clone())
}

#[test]
fn folders_that_sync_apps_use_are_protected() {
    for (path, app) in [
        (r"C:\Users\me\OneDrive\a.jpg", "OneDrive"),
        (r"D:\OneDrive - Work\a.jpg", "OneDrive"),
        (r"C:\Users\me\Dropbox", "Dropbox"),
        (r"C:\Users\me\DROPBOX\Photos\a.jpg", "Dropbox"),
        (r"C:\Users\me\Dropbox (Personal)\a", "Dropbox"),
        (r"C:\Users\me\Dropbox (Acme Inc)\a", "Dropbox"),
        (r"C:\Users\me\Acme Dropbox\Me\a", "Dropbox"),
        (r"D:\Dropbox\a", "Dropbox"),
        (r"C:\Users\me\My Drive\a", "Google Drive"),
        (r"C:\Users\me\My Drive (me@example.com)\a", "Google Drive"),
        (r"C:\Users\me\Google Drive\a", "Google Drive"),
        (r"G:\My Drive\a", "Google Drive"),
        (r"G:\Shared drives\Team\a", "Google Drive"),
        // The same folder on Spanish and German Windows.
        (r"C:\Users\José\Mi unidad\a", "Google Drive"),
        (r"G:\Meine Ablage\a", "Google Drive"),
        (
            r"C:\Users\me\AppData\Local\Google\DriveFS\123\content_cache\d1",
            "Google Drive",
        ),
        (r"C:\Users\me\iCloudDrive\a", "iCloud"),
        (r"C:\Users\me\iCloud Drive\a", "iCloud"),
        (r"C:\Users\me\iCloudPhotos\Photos\a.jpg", "iCloud"),
        (r"C:\Users\me\Box\a", "Box"),
        (r"C:\Users\me\Box Sync\a", "Box"),
        (r"C:\Users\me\MEGA\a", "MEGA"),
        (r"C:\Users\me\MEGAsync\a", "MEGA"),
        (r"C:\Users\me\pCloud Drive\a", "pCloud"),
        (r"C:\Users\me\pCloudDrive\a", "pCloud"),
        (r"C:\Users\me\pCloud Sync\a", "pCloud"),
        (r"C:\Users\me\AppData\Local\pCloud\Cache\cached", "pCloud"),
        (r"C:\Users\me\Nextcloud\a", "Nextcloud"),
        (r"C:\Users\me\ownCloud\a", "ownCloud"),
        (r"C:\Users\me\Proton Drive\me\My files\a", "Proton Drive"),
        (r"C:\Users\me\SynologyDrive\a", "Synology Drive"),
        (r"C:\Users\me\Creative Cloud Files\a", "Creative Cloud"),
        (r"C:\Users\me\Sync\a", "Sync"),
    ] {
        let text = why(path).unwrap_or_else(|| panic!("should be protected: {path}"));
        assert!(text.contains(app), "{path}: {text}");
        assert!(
            text.contains("devices") || text.contains("cloud") || text.contains("uploaded"),
            "the reason must say what goes wrong: {path}: {text}"
        );
        // Both places that decide say the same.
        assert!(not_your_own(path).is_some(), "{path}");
    }
}

#[test]
fn folders_that_only_sound_alike_stay_the_persons_own() {
    for path in [
        r"C:\Users\me\Downloads\box",
        r"C:\Users\me\projects\box\src\main.rs",
        r"C:\Users\me\boxes\a",
        r"C:\Users\me\Toolbox\a",
        r"C:\Users\me\VirtualBox VMs\readme.txt",
        r"C:\Users\me\sandbox\a",
        r"C:\Users\me\Xbox\a",
        r"D:\Box\a",
        r"D:\Projects\dropbox-api\a",
        r"C:\Users\me\dropbox-sdk\a",
        r"C:\Users\me\megaman\a",
        r"C:\Users\me\Synced\a",
        r"D:\Sync\a",
        r"C:\Users\me\My Drives\a",
        r"C:\Users\me\Downloads\My Drive.zip",
        r"C:\Users\me\Downloads\iCloudSetup.exe",
    ] {
        assert_eq!(why(path), None, "{path}");
        assert_eq!(not_your_own(path), None, "{path}");
    }
    // The apps themselves (not the synced folder) are judged by the rules as before.
    for path in [
        r"C:\ProgramData\Dropbox",
        r"C:\Users\me\AppData\Local\Dropbox\logs",
        r"C:\Program Files\Google\Drive File Stream",
    ] {
        assert_eq!(why(path), None, "{path}");
    }
}

#[test]
fn mail_password_and_virtual_computer_files_are_protected_anywhere() {
    for (path, word) in [
        (r"C:\Users\me\Downloads\backup.pst", "email"),
        (r"E:\old\Archive.PST", "email"),
        (r"C:\Users\me\Downloads\me@example.com.ost", "email"),
        (r"D:\Keys\Passwords.kdbx", "passwords"),
        (r"C:\Users\me\VirtualBox VMs\win\win.vdi", "computer"),
        (r"D:\VMs\linux.VMDK", "computer"),
        (r"D:\VMs\linux.qcow2", "computer"),
    ] {
        let text = why(path).unwrap_or_else(|| panic!("should be protected: {path}"));
        assert!(text.contains(word), "{path}: {text}");
        assert!(text.contains("removing it removes"), "{path}: {text}");
        assert!(not_your_own(path).is_some(), "{path}");
    }
    for path in [
        r"C:\Users\me\Downloads\pst-viewer.zip",
        r"C:\Users\me\Downloads\notes.post",
        r"C:\Users\me\Downloads\kdbx.txt",
    ] {
        assert_eq!(why(path), None, "{path}");
    }
}

#[test]
fn spelling_tricks_do_not_hide_a_synced_folder() {
    for path in [
        r"C:/Users/me/dropbox/a",
        r"\\?\C:\Users\me\Dropbox\a",
        r"C:\Users\me\Dropbox.\a",
        r"C:\Users\me\x\..\Dropbox (Personal) \a",
        r"D:\Keys\Passwords.kdbx::$DATA",
    ] {
        assert!(why(path).is_some(), "{path}");
    }
}

#[test]
fn game_saves_are_never_the_persons_own_to_remove() {
    for path in [
        r"C:\Users\me\Saved Games",
        r"C:\Users\me\Saved Games\Witcher\save1.sav",
        r"D:\Backup\saved games\x",
        r"D:\Games\Old\Saved\SaveGames\slot1.sav",
        r"D:\Games\Old\saves\1",
    ] {
        let text = not_your_own(path).unwrap_or_else(|| panic!("should be kept: {path}"));
        assert!(text.contains("progress"), "{path}: {text}");
        assert!(dc_protected::game_saves(path).is_some(), "{path}");
    }
    for path in [r"D:\Games\Old", r"D:\Games\Old\saves.txt", r"D:\Saved\x"] {
        assert_eq!(not_your_own(path), None, "{path}");
        assert_eq!(dc_protected::game_saves(path), None, "{path}");
    }
}
