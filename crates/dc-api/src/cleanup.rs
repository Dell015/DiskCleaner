//! Which group a picked path is in for removing (design: `docs/phases/b9-cleaning/design.md`,
//! section 2): Suggested (a Safe or Probably safe finding), Your call (the person's own places),
//! or Never. Decided from the latest scan; the removal engine then checks the disk again.
//! Read-only.

use std::sync::OnceLock;

use dc_protected::{not_your_own, FakeResolver, ProtectedList};
use serde::Serialize;

use crate::inspect::Inspector;

/// The group of a picked path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "group", rename_all = "snake_case")]
pub enum Eligibility {
    /// A finding marked Safe.
    Safe {
        /// Title of the finding.
        title: String,
        /// Reason id.
        reason: String,
    },
    /// A finding marked Probably safe (needs its own tick).
    ProbablySafe {
        /// Title of the finding.
        title: String,
        /// Reason id.
        reason: String,
    },
    /// The person's own files (needs the stronger confirmation).
    YourCall,
    /// Cannot be removed.
    Never {
        /// Why, in plain words.
        why: String,
    },
}

const NEVER_REASONS: [&str; 2] = ["browser_profile_data", "wallet_or_vault"];
fn never(why: &str) -> Eligibility {
    Eligibility::Never {
        why: why.to_owned(),
    }
}

/// The names from the scanned drive or folder down to `i` (the scanned root first).
fn chain(ins: &Inspector, i: u32) -> Vec<u32> {
    let mut out = Vec::new();
    let mut at = Some(i);
    while let Some(a) = at {
        if a == 0 {
            break;
        }
        out.push(a);
        at = ins.parent(a);
    }
    out.reverse();
    out
}

/// The compiled-in protected list, checked on the text of a path only (the removal engine checks
/// it again on the disk). The engine refuses everything on it, so it is Never here too.
pub(crate) fn protected(path: &str) -> Option<String> {
    static LIST: OnceLock<ProtectedList> = OnceLock::new();
    let verdict = LIST
        .get_or_init(ProtectedList::builtin)
        .check(path, &FakeResolver::new());
    verdict.protected.then(|| {
        verdict.reasons.first().map_or_else(
            || "Rhizome protects it".to_owned(),
            |r| format!("Rhizome protects it: {}", r.description),
        )
    })
}

/// Is anything inside `i` on the protected list (a `.git` repository, a virtual disk, ...)?
/// Removing `i` would take it along, so `i` cannot be removed as a whole either (QA Q1). Checked
/// on the scanned names; the removal engine checks the disk again right before anything moves.
pub(crate) fn holds_protected(ins: &Inspector, i: u32) -> Option<String> {
    let base = ins.path(i);
    let sep = if base.contains('/') && !base.contains('\\') {
        '/'
    } else {
        '\\'
    };
    let mut stack = vec![(i, base)];
    while let Some((at, path)) = stack.pop() {
        for child in ins.children(at) {
            let mut inner = path.clone();
            if !inner.ends_with(sep) {
                inner.push(sep);
            }
            inner.push_str(ins.name(child));
            if let Some(why) = protected(&inner) {
                return Some(format!(
                    "something inside it is protected ({inner}): {why}; remove smaller parts instead"
                ));
            }
            stack.push((child, inner));
        }
    }
    None
}

/// Is `i`, or anything inside it, a file with more than one name?
pub(crate) fn holds_hard_link(ins: &Inspector, i: u32) -> bool {
    let mut stack = vec![i];
    while let Some(at) = stack.pop() {
        if ins.flags(at) & crate::view::flag::HARDLINK != 0 {
            return true;
        }
        stack.extend(ins.children(at));
    }
    false
}

/// The group of `path` in the scan `ins`.
#[must_use]
pub fn eligibility(ins: &Inspector, path: &str) -> Eligibility {
    let Some(i) = ins.find(path) else {
        return never("it is not in the latest scan");
    };
    let links = ins.flags(i) & (crate::view::flag::LINK | crate::view::flag::CLOUD);
    if links != 0 {
        return never("it is a link or a cloud-only file");
    }
    if holds_hard_link(ins, i) {
        return never(
            "it is or holds a file with more than one name (a hard link); removing one name frees no space",
        );
    }
    let path_chain = chain(ins, i);
    if path_chain.len() <= 1 {
        return never("it is the whole scanned drive or folder");
    }
    if let Some(why) = protected(&ins.path(i)) {
        return never(&why);
    }
    if let Some(why) = holds_protected(ins, i) {
        return never(&why);
    }
    // What the checks say comes first: refusals and "never" verdicts win over everything.
    if let Some((m, _)) = ins.mark(i) {
        if m.source == "refused" {
            return never(&format!("Rhizome refuses it: {}", m.detail));
        }
        if NEVER_REASONS.contains(&m.reason.as_str()) {
            return never("it holds browser logins or keys; losing it can lose them for good");
        }
        if m.offered {
            return match m.risk.as_str() {
                "safe" => Eligibility::Safe {
                    title: m.title.clone(),
                    reason: m.reason.clone(),
                },
                "probably_safe" => Eligibility::ProbablySafe {
                    title: m.title.clone(),
                    reason: m.reason.clone(),
                },
                _ => never("its verdict is Don't touch"),
            };
        }
    }
    if let Some((o, _, _)) = ins.owner(i) {
        return match o.kind.as_str() {
            "windows" => never("it belongs to Windows"),
            _ if ins.path(i).to_lowercase().get(2..).is_some_and(|rest| rest.starts_with("\\program files\\") || rest.starts_with("\\program files (x86)\\")) || o.folder.as_deref().is_some_and(|f| {
                let p = ins.path(i).to_lowercase();
                let f = f.to_lowercase();
                let f = f.trim_end_matches('\\');
                p == f || p.starts_with(&format!("{f}\\"))
            }) => never(&format!("it is part of the installed app \"{}\": remove the app with its own uninstaller", o.name)),
            _ => never(&format!("it belongs to \"{}\" (app data); removing it can break or reset that app", o.name)),
        };
    }
    // The person's own places: the same rule the removal engine checks last, on the full path
    // (not relative to the scanned folder: scanning C:\Program Files itself changes nothing).
    match not_your_own(&ins.path(i)) {
        Some(why) => never(why),
        None => Eligibility::YourCall,
    }
}

/// The group of a folder an uninstalled app left behind (D133): `path` must have belonged to the
/// app `app` in the latest scan, and the app must not be installed now (`still_installed` comes
/// from Windows' list read just before). Everything that makes a path Never elsewhere still
/// does (protected, links, hard links, refusals, Don't touch rules, Windows). It is then Probably
/// safe (it needs the person's tick), or Your call when it is in the person's own places (saves,
/// files they made). Read-only.
#[must_use]
pub fn left_behind_eligibility(
    ins: &Inspector,
    path: &str,
    app: &str,
    still_installed: bool,
) -> Eligibility {
    let Some(i) = ins.find(path) else {
        return never("it is not in the latest scan");
    };
    if ins.flags(i) & (crate::view::flag::LINK | crate::view::flag::CLOUD) != 0 {
        return never("it is a link or a cloud-only file");
    }
    if holds_hard_link(ins, i) {
        return never(
            "it is or holds a file with more than one name (a hard link); removing one name frees no space",
        );
    }
    if chain(ins, i).len() <= 1 {
        return never("it is the whole scanned drive or folder");
    }
    if let Some(why) = protected(&ins.path(i)) {
        return never(&why);
    }
    if let Some(why) = holds_protected(ins, i) {
        return never(&why);
    }
    if let Some((m, _)) = ins.mark(i) {
        if m.source == "refused" {
            return never(&format!("Rhizome refuses it: {}", m.detail));
        }
        if NEVER_REASONS.contains(&m.reason.as_str()) {
            return never("it holds browser logins or keys; losing it can lose them for good");
        }
        if m.risk == "dont_touch" {
            return never(&format!("its verdict is Don't touch: {}", m.title));
        }
    }
    match ins.owner(i) {
        Some((o, _, _)) if o.kind == "app" && o.name == app => {}
        Some((o, _, _)) if o.kind == "windows" => return never("it belongs to Windows"),
        _ => {
            return never(&format!(
                "it did not belong to \"{app}\" in the latest scan"
            ))
        }
    }
    if still_installed {
        return never(&format!("\"{app}\" is still installed"));
    }
    match not_your_own(&ins.path(i)) {
        // Not one of the person's own places (AppData, ProgramData, Program Files): the app's.
        Some(_) => Eligibility::ProbablySafe {
            title: format!("Left behind by {app}"),
            reason: "leftover_uninstalled".to_owned(),
        },
        // In the person's own places: maybe saves or files they made.
        None => Eligibility::YourCall,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ins() -> Inspector {
        Inspector::from_json(&ins_json()).unwrap_or_else(|e| unreachable!("{e}"))
    }

    fn ins_json() -> String {
        // name, parent, kind
        let nodes: &[(&str, i64, u8)] = &[
            ("This PC", -1, 1),
            ("C:\\", 0, 1),
            ("Users", 1, 1),
            ("me", 2, 1),
            ("Downloads", 3, 1),
            ("a.zip", 4, 0),
            ("AppData", 3, 1),
            ("Local", 6, 1),
            ("Temp", 7, 1),
            ("Windows", 1, 1),
            ("Program Files", 1, 1),
            ("Game", 10, 1),
            ("OneDrive", 3, 1),
            ("doc.docx", 12, 0),
            (".vscode", 3, 1),
            ("Tools", 1, 1),
            ("Chrome", 7, 1),
            ("Profile", 16, 1),
            ("Saved Games", 3, 1),
            ("Documents", 3, 1),
            ("cv.docx", 19, 0),
        ];
        let col = |f: &dyn Fn(&(&str, i64, u8)) -> serde_json::Value| {
            serde_json::Value::Array(nodes.iter().map(f).collect())
        };
        let v = json!({
            "schema": "dc-view", "schema_version": 1, "roots": ["C:\\"],
            "nodes": { "name": col(&|n| json!(n.0)), "parent": col(&|n| json!(n.1)), "kind": col(&|n| json!(n.2)),
                       "size": col(&|_| json!(1)), "mtime": col(&|_| json!(0)), "flags": col(&|_| json!(0)) },
            "owners": [{ "name": "Game", "kind": "app", "folder": "C:\\Program Files\\Game" }, { "name": "Windows", "kind": "windows" }, { "name": "Chrome", "kind": "app" }],
            "assignments": [[11, 0, 2], [9, 1, 2], [16, 2, 1]],
            "marks": [
                { "node": 8, "risk": "safe", "source": "rule", "title": "Temp", "reason": "temp_files", "detail": "", "offered": true, "bytes": 1 },
                { "node": 17, "risk": "dont_touch", "source": "rule", "title": "Profile", "reason": "browser_profile_data", "detail": "", "offered": false, "bytes": 1 }
            ]
        });
        v.to_string()
    }

    fn group(path: &str) -> String {
        match eligibility(&ins(), path) {
            Eligibility::Safe { .. } => "safe".into(),
            Eligibility::ProbablySafe { .. } => "probably_safe".into(),
            Eligibility::YourCall => "your_call".into(),
            Eligibility::Never { why } => format!("never: {why}"),
        }
    }

    #[test]
    fn groups_follow_the_design() {
        assert_eq!(group(r"C:\Users\me\AppData\Local\Temp"), "safe");
        assert_eq!(group(r"C:\Users\me\Downloads\a.zip"), "your_call");
        assert_eq!(group(r"C:\Users\me\Downloads"), "your_call");
        assert_eq!(group(r"C:\Users\me\Saved Games"), "your_call");
        assert_eq!(group(r"C:\Tools"), "your_call");
        assert!(group(r"C:\Windows").starts_with("never: Rhizome protects it"));
        assert!(group(r"C:\Program Files\Game").contains("uninstaller"));
        assert!(group(r"C:\Program Files").starts_with("never"));
        assert!(group(r"C:\Users\me\OneDrive\doc.docx").contains("OneDrive"));
        assert!(group(r"C:\Users\me\.vscode").starts_with("never"));
        assert!(group(r"C:\Users\me\AppData").starts_with("never"));
        assert!(group(r"C:\Users\me").starts_with("never"));
        assert!(group(r"C:\Users\me\AppData\Local\Chrome").contains("app data"));
        assert!(group(r"C:\Users\me\AppData\Local\Chrome\Profile").contains("browser logins"));
        assert!(group(r"C:\").starts_with("never"));
        assert!(group(r"D:\nope").contains("not in the latest scan"));
        // Decision 8 (2026-11-16): a file with more than one name, or a folder holding one.
        let mut v: serde_json::Value = serde_json::from_str(&ins_json()).unwrap();
        v["nodes"]["flags"][5] = json!(crate::view::flag::HARDLINK);
        let linked = Inspector::from_json(&v.to_string()).unwrap();
        for p in [r"C:\Users\me\Downloads\a.zip", r"C:\Users\me\Downloads"] {
            assert!(
                matches!(eligibility(&linked, p), Eligibility::Never { why } if why.contains("more than one name")),
                "{p}"
            );
        }
        // Finding 7: your Documents, Desktop, Pictures, Music and Videos stay protected.
        assert!(group(r"C:\Users\me\Documents\cv.docx").contains("your documents"));
    }

    #[test]
    fn a_folder_holding_something_protected_is_never_offered_whole() {
        // QA Q1: `.git` and virtual disks are protected at any depth, so a folder that holds
        // one cannot be removed as a whole, even when the folder itself would be allowed.
        let nodes: &[(&str, i64, u8)] = &[
            ("This PC", -1, 1),
            ("C:\\", 0, 1),
            ("Users", 1, 1),
            ("me", 2, 1),
            ("Downloads", 3, 1),
            ("old", 4, 1),
            ("proj", 5, 1),
            (".git", 6, 1),
            ("HEAD", 7, 0),
            ("other", 4, 1),
            ("notes.txt", 9, 0),
            ("vms", 4, 1),
            ("box.VHDX", 11, 0),
            ("AppData", 3, 1),
            ("Local", 13, 1),
            ("OldVM", 14, 1),
            ("ext4.vhdx", 15, 0),
            ("logs", 14, 1),
        ];
        let col = |f: &dyn Fn(&(&str, i64, u8)) -> serde_json::Value| {
            serde_json::Value::Array(nodes.iter().map(f).collect())
        };
        let v = json!({
            "schema": "dc-view", "schema_version": 1, "roots": ["C:\\"],
            "nodes": { "name": col(&|n| json!(n.0)), "parent": col(&|n| json!(n.1)), "kind": col(&|n| json!(n.2)),
                       "size": col(&|_| json!(1)), "mtime": col(&|_| json!(0)), "flags": col(&|_| json!(0)) },
            "owners": [{ "name": "OldVM", "kind": "app" }],
            "assignments": [[15, 0, 2], [17, 0, 2]],
            "marks": []
        });
        let ins = Inspector::from_json(&v.to_string()).unwrap_or_else(|e| unreachable!("{e}"));
        let never_protected = |e: Eligibility| matches!(e, Eligibility::Never { why } if why.contains("something inside it is protected"));
        for p in [
            r"C:\Users\me\Downloads\old",
            r"C:\Users\me\Downloads\old\proj",
            r"C:\Users\me\Downloads\vms",
            r"C:\Users\me\Downloads",
        ] {
            assert!(never_protected(eligibility(&ins, p)), "{p}");
        }
        assert_eq!(
            eligibility(&ins, r"C:\Users\me\Downloads\other"),
            Eligibility::YourCall
        );
        // An uninstalled app's leftover holding a virtual disk (a whole machine) stays too.
        assert!(never_protected(left_behind_eligibility(
            &ins,
            r"C:\Users\me\AppData\Local\OldVM",
            "OldVM",
            false
        )));
        assert!(matches!(
            left_behind_eligibility(&ins, r"C:\Users\me\AppData\Local\logs", "OldVM", false),
            Eligibility::ProbablySafe { .. }
        ));
    }

    /// A scan of `root` (a folder, not a drive) holding `child`, with no owner and no finding.
    fn folder_scan(root: &str, child: &str) -> Inspector {
        let v = json!({
            "schema": "dc-view", "schema_version": 1, "roots": [root],
            "nodes": { "name": ["This PC", root, child], "parent": [-1, 0, 1], "kind": [1, 1, 1],
                       "size": [1, 1, 1], "mtime": [0, 0, 0], "flags": [0, 0, 0] },
            "owners": [], "assignments": [], "marks": []
        });
        Inspector::from_json(&v.to_string()).unwrap_or_else(|e| unreachable!("{e}"))
    }

    #[test]
    fn program_folders_scanned_as_the_root_are_still_never_your_own() {
        // Finding 3 of the B9 review.
        for (root, child) in [
            (r"C:\Program Files", "SomeTool"),
            (r"C:\Program Files (x86)", "Game"),
            (r"C:\ProgramData", "Thing"),
            (r"C:\Windows", "Temp"),
            (r"D:\Program Files", "Tool"),
        ] {
            let ins = folder_scan(root, child);
            let path = format!("{root}\\{child}");
            assert!(
                matches!(eligibility(&ins, &path), Eligibility::Never { .. }),
                "{path}"
            );
        }
        let ins = folder_scan(r"E:\Mess", "old");
        assert_eq!(eligibility(&ins, r"E:\Mess\old"), Eligibility::YourCall);
    }

    #[test]
    fn the_rules_and_the_removal_engine_agree_on_your_own_files() {
        // Anything "your call" here passes the engine's text checks: the protected list and
        // `not_your_own` (finding 7: no more "offered, then always skipped").
        let list = ProtectedList::builtin();
        let ins = ins();
        let mut checked = 0;
        for i in 1..ins.len() {
            let path = ins.path(i as u32);
            if eligibility(&ins, &path) == Eligibility::YourCall {
                checked += 1;
                assert!(!list.check(&path, &FakeResolver::new()).protected, "{path}");
                assert_eq!(not_your_own(&path), None, "{path}");
            }
        }
        assert!(checked >= 3);
    }

    #[test]
    fn what_an_uninstalled_app_left_behind_can_be_picked_only_if_it_was_its_own() {
        let ins = ins();
        let game = r"C:\Program Files\Game";
        assert!(matches!(
            left_behind_eligibility(&ins, game, "Game", false),
            Eligibility::ProbablySafe { ref reason, .. } if reason == "leftover_uninstalled"
        ));
        // Still installed, someone else's, Windows', a browser profile, not in the scan: never.
        for (path, app, installed) in [
            (game, "Game", true),
            (game, "Chrome", false),
            (r"C:\Windows", "Game", false),
            (r"C:\Users\me\AppData\Local\Chrome\Profile", "Chrome", false),
            (r"C:\Users\me\Downloads", "Game", false),
            (r"C:\Nowhere", "Game", false),
            (r"C:\", "Game", false),
        ] {
            assert!(
                matches!(
                    left_behind_eligibility(&ins, path, app, installed),
                    Eligibility::Never { .. }
                ),
                "{path} for {app} was allowed"
            );
        }
        // Chrome's own folder (not the profile inside) is Probably safe once Chrome is gone.
        assert!(matches!(
            left_behind_eligibility(&ins, r"C:\Users\me\AppData\Local\Chrome", "Chrome", false),
            Eligibility::ProbablySafe { .. }
        ));
    }
}
