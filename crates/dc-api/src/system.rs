//! Things read from this computer: the protected list (with the real Windows folders) and the
//! installed apps. On other systems these fall back to the built-in list and "no apps".

use dc_protected::ProtectedList;
use dc_winmeta::AppSnapshot;

/// The built-in protected list plus, on Windows, the real Windows and System folders.
#[must_use]
pub fn protected_list() -> ProtectedList {
    let list = ProtectedList::builtin();
    #[cfg(windows)]
    let list = {
        use dc_winmeta::SystemInfoSource;
        let mut list = list;
        for folder in dc_winmeta::WindowsSource.known_folders() {
            if matches!(folder.name.as_str(), "Windows" | "System") {
                if let Some(path) = folder.path {
                    list = list.with_extra(
                        &path,
                        "known_system_folder",
                        "Windows system folder on this computer",
                    );
                }
            }
        }
        list
    };
    list
}

/// Is `path` a full path on a drive of this PC? Never a server (`\\server\share`) or a device:
/// only looking at one makes Windows sign in there. The desktop app asks this before it looks at
/// any path its page names, which can come from a scan file someone else made (D163).
#[must_use]
pub fn is_on_a_drive(path: &str) -> bool {
    let b = path.as_bytes();
    let slash = |k: usize| matches!(b.get(k), Some(b'\\' | b'/'));
    if cfg!(windows) {
        b.first().is_some_and(u8::is_ascii_alphabetic) && b.get(1) == Some(&b':') && slash(2)
    } else {
        slash(0) && !slash(1)
    }
}

/// Installed apps from the Windows registry (read-only). With `read_usage`, also Windows' record
/// of started programs (for "last used"). `None` on other systems.
#[must_use]
pub fn installed_apps(verify_signatures: bool, read_usage: bool) -> Option<AppSnapshot> {
    #[cfg(windows)]
    {
        Some(dc_winmeta::build_snapshot_with(
            &dc_winmeta::WindowsSource,
            &dc_winmeta::BuildOptions {
                verify_signatures,
                read_usage,
            },
        ))
    }
    #[cfg(not(windows))]
    {
        let _ = (verify_signatures, read_usage);
        None
    }
}

/// The apps Windows lists as installed right now (name, publisher, recorded uninstall command):
/// a light read of the uninstall entries only. Empty on other systems.
#[must_use]
pub fn listed_apps() -> Vec<(String, Option<String>, Option<String>)> {
    #[cfg(windows)]
    {
        dc_winmeta::listed_apps(&dc_winmeta::WindowsSource)
            .into_iter()
            .map(|a| (a.name, a.publisher, a.uninstall_command))
            .collect()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// Size and used space of the volume holding `path`, as `(total, used)` bytes (read-only query).
/// Only known on Windows; `None` elsewhere or when it cannot be read.
#[must_use]
pub fn volume_usage(path: &std::path::Path) -> Option<(u64, u64)> {
    #[cfg(windows)]
    {
        dc_winmeta::volume_space(path).map(|(total, free)| (total, total.saturating_sub(free)))
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

/// Installed apps as Windows lists them right now, for moving (B11): name, publisher, install
/// folder, launcher folders and launcher. Read-only; empty on other systems.
#[must_use]
pub fn apps_now() -> Vec<crate::moving::AppNow> {
    installed_apps(false, false)
        .map(|s| {
            s.apps
                .into_iter()
                .filter(|a| !a.name.is_empty())
                .map(|a| crate::moving::AppNow {
                    name: a.name,
                    publisher: a.publisher,
                    folder: a.install_folder,
                    launcher_folders: a.launcher_folders,
                    launcher: a.launcher,
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Programs that run in the background (Windows services and start-with-Windows entries), as
/// (label, command). Read-only; empty on other systems.
#[must_use]
pub fn background_programs() -> Vec<(String, String)> {
    #[cfg(windows)]
    {
        dc_winmeta::background_programs()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(windows)]
    fn only_drives_of_this_pc_are_looked_at() {
        for here in [r"C:\", r"d:\Games\x", "C:/Users/me"] {
            assert!(super::is_on_a_drive(here), "{here}");
        }
        for away in [
            r"\\server\share\x",
            "//server/share/x",
            r"\\?\UNC\server\share",
            r"\\.\pipe\x",
            "C:x",
            "x",
            "",
        ] {
            assert!(!super::is_on_a_drive(away), "{away}");
        }
    }
}
