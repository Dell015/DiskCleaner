//! An "older than N days" rule keeps its age limit all the way from the scan to the pick (D157).
//! Hand-made scans only; no disk is read or changed.

use dc_api::cleanup::{eligibility, Eligibility};
use dc_api::inspect::Inspector;
use dc_core::{
    Kind, Node, ScanResult, ScanStatus, StoredOptions, Timestamp, Totals, Tree, SCHEMA_VERSION,
};

const NOW: i64 = 1_800_000_000;
const DAY: i64 = 86_400;

/// A scan of `C:\` with these files: path below the drive, size, age in days.
fn scan(files: &[(&str, u64, i64)]) -> ScanResult {
    let mut tree = Tree::with_root(Node::new(r"C:\", Kind::Dir));
    let mut dirs: std::collections::BTreeMap<String, u32> = std::collections::BTreeMap::new();
    for (path, size, age) in files {
        let (folders, name) = path.rsplit_once('\\').unwrap();
        let mut parent = 0;
        let mut so_far = String::new();
        for part in folders.split('\\') {
            so_far.push('\\');
            so_far.push_str(part);
            parent = match dirs.get(&so_far) {
                Some(&id) => id,
                None => {
                    let id = tree.push(parent, Node::new(part, Kind::Dir)).unwrap();
                    dirs.insert(so_far.clone(), id);
                    id
                }
            };
        }
        let mut node = Node::new(name, Kind::File);
        node.logical_size = *size;
        node.size_on_disk = *size;
        node.mtime = Some(Timestamp {
            secs: NOW - age * DAY,
            nanos: 0,
        });
        tree.push(parent, node).unwrap();
    }
    tree.aggregate();
    ScanResult {
        schema_version: SCHEMA_VERSION,
        tool_version: "test".into(),
        root: r"C:\".into(),
        started_unix: NOW,
        finished_unix: NOW,
        status: ScanStatus::Complete,
        options: StoredOptions::default(),
        totals: Totals::default(),
        errors: Vec::new(),
        nodes: tree.into_nodes(),
        app_labels: Vec::new(),
    }
}

/// The age limit of a pick, or why it is not offered.
fn limit(ins: &Inspector, path: &str) -> Result<Option<u32>, String> {
    match eligibility(ins, path) {
        Eligibility::Safe { min_age_days, .. } | Eligibility::ProbablySafe { min_age_days, .. } => {
            Ok(min_age_days)
        }
        other => Err(format!("{other:?}")),
    }
}

#[test]
fn a_pick_keeps_the_age_limit_of_its_rule() {
    let scan = scan(&[
        (r"Users\bob\AppData\Local\Temp\old.tmp", 100, 30),
        (r"Users\bob\AppData\Local\Temp\today.docx", 900, 0),
        (r"Users\bob\AppData\Local\Temp\sub\old.tmp", 200, 40),
        (r"Users\bob\AppData\Local\Temp\Cache\today.bin", 10, 0),
        (r"Users\bob\AppData\Local\Temp\Cache\old.bin", 20, 20),
        (r"Users\bob\AppData\Local\Acme\Logs\a.log", 50, 45),
        (r"Users\bob\AppData\Local\D3DSCache\new.bin", 70, 0),
    ]);
    let view = dc_api::view::build(&scan, None).unwrap();
    let ins = Inspector::from_json(&serde_json::to_string(&view).unwrap()).unwrap();

    let local = r"C:\Users\bob\AppData\Local";
    // The folder, and anything picked inside it.
    for inside in ["", r"\old.tmp", r"\today.docx", r"\sub"] {
        assert_eq!(
            limit(&ins, &format!(r"{local}\Temp{inside}")),
            Ok(Some(7)),
            "Temp{inside}"
        );
    }
    assert_eq!(limit(&ins, &format!(r"{local}\Acme\Logs")), Ok(Some(30)));
    // Another rule finds a cache folder inside Temp and has no age limit: Temp's still holds.
    let cache = ins.find(&format!(r"{local}\Temp\Cache")).unwrap();
    let (mark, at) = ins.mark(cache).unwrap();
    assert_eq!(
        (mark.min_age_days, at),
        (None, cache),
        "the case under test"
    );
    for inside in ["", r"\today.bin"] {
        assert_eq!(
            limit(&ins, &format!(r"{local}\Temp\Cache{inside}")),
            Ok(Some(7))
        );
    }
    // A rule without an age limit still means the whole folder.
    assert_eq!(limit(&ins, &format!(r"{local}\D3DSCache")), Ok(None));

    // The size offered is that of the old files only.
    let temp = ins.find(&format!(r"{local}\Temp")).unwrap();
    let (mark, at) = ins.mark(temp).unwrap();
    assert_eq!((mark.bytes, at), (300, temp));
}

fn inspect(scan: &ScanResult) -> Inspector {
    let view = dc_api::view::build(scan, None).unwrap();
    Inspector::from_json(&serde_json::to_string(&view).unwrap()).unwrap()
}

#[test]
fn a_file_that_must_stay_inside_an_old_files_folder_is_marked_and_cannot_be_picked() {
    let ins = inspect(&scan(&[
        (r"Users\bob\AppData\Local\Temp\old.tmp", 100, 30),
        (
            r"Users\bob\AppData\Local\Temp\x\User Data\Default\Cookies",
            40,
            30,
        ),
        (
            r"Users\bob\AppData\Local\Temp\x\User Data\Default\other.tmp",
            7,
            30,
        ),
        (
            r"Users\bob\AppData\Local\Temp\x\User Data\Default\Local Storage\leveldb\1.ldb",
            50,
            30,
        ),
    ]));
    let temp = r"C:\Users\bob\AppData\Local\Temp";
    let profile = format!(r"{temp}\x\User Data\Default");
    let at = |p: &str| ins.find(p).unwrap_or_else(|| panic!("{p}"));

    let cookies = at(&format!(r"{profile}\Cookies"));
    let (mark, on) = ins.mark(cookies).unwrap();
    assert_eq!(on, cookies, "the mark is on the file itself");
    assert_eq!(
        (mark.risk.as_str(), mark.offered, mark.reason.as_str()),
        ("dont_touch", false, "browser_profile_data")
    );

    // Picked alone, each of these is refused, with a reason a person understands.
    for (kept, word) in [
        ("Cookies", "signs you out"),
        ("Local Storage", "Site data"),
        (r"Local Storage\leveldb\1.ldb", "Site data"),
    ] {
        match eligibility(&ins, &format!(r"{profile}\{kept}")) {
            Eligibility::Never { why } => assert!(why.contains(word), "{kept}: {why}"),
            other => panic!("{kept} could be picked: {other:?}"),
        }
    }
    // The folders around them, and other old files next to them, can still be picked.
    for inside in ["", r"\x", r"\x\User Data\Default\other.tmp"] {
        assert_eq!(limit(&ins, &format!("{temp}{inside}")), Ok(Some(7)));
    }

    // What the removal engine is told to leave where it is.
    let stay = vec![
        format!(r"{profile}\Cookies"),
        format!(r"{profile}\Local Storage"),
    ];
    for inside in [temp, &format!(r"{temp}\x"), &profile] {
        let mut kept = ins.kept_inside(at(inside));
        kept.sort();
        assert_eq!(kept, stay, "{inside}");
    }
    assert!(ins.kept_inside(at(&format!(r"{temp}\old.tmp"))).is_empty());

    // These marks are not findings: they are in no list, count or total.
    let (own, _) = ins.mark(at(temp)).unwrap();
    assert_eq!(own.bytes, 107, "only what goes is counted");
    assert_eq!(dc_api::advice::cleanable(&ins, true).len(), 1);
    let overview = dc_api::advice::overview(&ins);
    assert_eq!(
        (overview.suggested, overview.shown_only),
        ((1, 107), (0, 0))
    );
}

#[test]
fn everything_inside_that_is_refused_or_not_offered_is_listed_as_staying() {
    use serde_json::json;
    let mark = |node: u32, risk: &str, source: &str, offered: bool| {
        json!({ "node": node, "risk": risk, "source": source, "title": "t", "reason": "r",
                "detail": "", "offered": offered, "bytes": 1 })
    };
    let v = json!({
        "schema": "dc-view", "schema_version": 1, "roots": ["C:\\"],
        "nodes": {
            "name": ["This PC", "C:\\", "Temp", "a", "b", "c", "d", "Other", "e"],
            "parent": [-1, 0, 1, 2, 2, 2, 2, 1, 7],
            "kind": [1, 1, 1, 1, 0, 0, 0, 1, 0],
            "size": [0, 0, 0, 0, 1, 1, 1, 0, 1],
            "mtime": [0, 0, 0, 0, 0, 0, 0, 0, 0],
            "flags": [0, 0, 0, 0, 0, 0, 0, 0, 0]
        },
        "owners": [], "assignments": [],
        "marks": [
            mark(2, "safe", "rule", true),
            mark(3, "dont_touch", "refused", false),
            mark(4, "probably_safe", "leftover", false),
            mark(5, "safe", "rule", true),
            // Both on one entry: the careful one counts, and it is listed once.
            mark(6, "safe", "rule", true),
            mark(6, "dont_touch", "refused", false),
            mark(6, "dont_touch", "rule", false),
            mark(8, "dont_touch", "rule", false)
        ]
    });
    let ins = Inspector::from_json(&v.to_string()).unwrap();
    assert_eq!(
        ins.kept_inside(2),
        [r"C:\Temp\a", r"C:\Temp\b", r"C:\Temp\d"]
    );
    assert_eq!(ins.kept_inside(7), [r"C:\Other\e"]);
    // Only what is inside, not the entry itself.
    assert!(ins.kept_inside(4).is_empty());
}

/// Saved games are never offered or taken along, wherever a rule finds them (D163).
#[test]
fn saved_games_inside_a_finding_stay() {
    let ins = inspect(&scan(&[
        (r"Users\bob\AppData\Local\Temp\old.tmp", 100, 30),
        (r"Users\bob\AppData\Local\Temp\Game\saves\1.sav", 40, 30),
        (r"Users\bob\AppData\Local\Temp\Game\Saves2\1.sav", 7, 30),
        // A plain file with that name is left too, as the removal engine does.
        (r"Users\bob\AppData\Local\Temp\savegame", 3, 30),
        (r"Users\bob\AppData\Local\D3DSCache\x\SaveGames\1", 50, 30),
    ]));
    let temp = r"C:\Users\bob\AppData\Local\Temp";
    for never in [
        format!(r"{temp}\Game\saves"),
        format!(r"{temp}\Game\saves\1.sav"),
        r"C:\Users\bob\AppData\Local\D3DSCache".to_owned(),
        r"C:\Users\bob\AppData\Local\D3DSCache\x\SaveGames".to_owned(),
    ] {
        match eligibility(&ins, &never) {
            Eligibility::Never { why } => assert!(why.contains("saved games"), "{never}: {why}"),
            other => panic!("{never} could be picked: {other:?}"),
        }
    }
    // The old files around them still go, and only they are counted.
    assert_eq!(limit(&ins, temp), Ok(Some(7)));
    let at = ins.find(temp).unwrap();
    let mut kept = ins.kept_inside(at);
    kept.sort();
    assert_eq!(
        kept,
        [format!(r"{temp}\Game\saves"), format!(r"{temp}\savegame")]
    );
    assert_eq!(ins.mark(at).unwrap().0.bytes, 107);
}

/// A file unpacked today keeps its old "last changed" date: it is not old (D165).
#[test]
fn a_file_put_there_today_is_not_offered_as_old() {
    let mut scan = scan(&[
        (r"Users\bob\AppData\Local\Temp\old.tmp", 100, 30),
        (r"Users\bob\AppData\Local\Temp\setup.dll", 4000, 900),
    ]);
    for n in &mut scan.nodes {
        let days = if n.name == "setup.dll" { 0 } else { 30 };
        n.ctime = Some(Timestamp {
            secs: NOW - days * DAY,
            nanos: 0,
        });
    }
    let tree = scan.tree().unwrap();
    let classifier = dc_rules::Classifier::builtin();
    let found = dc_api::analysis::analyze(&scan, &tree, None, &classifier).unwrap();
    let offered: Vec<u64> = found
        .marks
        .iter()
        .filter(|m| m.offered)
        .map(|m| m.bytes)
        .collect();
    assert_eq!(offered, [100]);
}
