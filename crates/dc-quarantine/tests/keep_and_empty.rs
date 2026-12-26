//! What stays when a folder is removed, how long removed things are kept, and deleting for good
//! when something is in use or the drive is full. Temporary folders only, never real data.
#![cfg(feature = "destructive-actions")]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, missing_docs)]

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use dc_quarantine::{Engine, Group, Guard, Item, MoveOps, Ops, Places, RealOps, State};

const DAY: i64 = 86_400;

struct Here(PathBuf);
impl Places for Here {
    fn holding_root(&self, _item: &Path) -> Option<PathBuf> {
        Some(self.0.clone())
    }
}

struct AllowAll;
impl Guard for AllowAll {
    fn refuse(&self, _path: &Path) -> Option<String> {
        None
    }
    fn refuse_own(&self, _path: &Path) -> Option<String> {
        None
    }
}

struct World {
    _dir: tempfile::TempDir,
    disk: PathBuf,
    places: Here,
    data: PathBuf,
}

fn world() -> World {
    let dir = tempfile::Builder::new()
        .prefix("dc-keep-empty")
        .tempdir_in(env!("CARGO_TARGET_TMPDIR"))
        .unwrap();
    let base = std::fs::canonicalize(dir.path()).unwrap();
    World {
        disk: base.join("disk"),
        places: Here(base.join("holding")),
        data: base.join("data"),
        _dir: dir,
    }
}

/// Write a file last changed 30 days ago.
fn old(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
    let then = SystemTime::now() - Duration::from_secs(30 * 86_400);
    let times = std::fs::FileTimes::new().set_modified(then);
    // Put there 30 days ago too (only Windows lets a test set that).
    #[cfg(windows)]
    let times = std::os::windows::fs::FileTimesExt::set_created(times, then);
    let file = std::fs::File::options().write(true).open(path).unwrap();
    file.set_times(times).unwrap();
}

fn item(path: PathBuf) -> Item {
    Item {
        path,
        group: Group::Safe,
        title: "t".into(),
        reason: "r".into(),
        newest_at_scan: 0,
        older_than_days: None,
        keep: Vec::new(),
    }
}

/// The real disk with trouble: journal lines that cannot be written while `full` (or `broken`),
/// and held things with this name that cannot be deleted.
#[derive(Default)]
struct Trouble {
    full: AtomicBool,
    broken: AtomicBool,
    locked: Option<&'static str>,
    in_use: Option<&'static str>,
    /// Journal lines with all of these texts in them cannot be written: the drive is full.
    no_line: &'static [&'static str],
    /// The holding folder cannot be made private (someone else made it).
    not_ours: bool,
}
impl Ops for Trouble {
    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        if self
            .in_use
            .is_some_and(|n| from.ends_with(n) || from.join(n).exists())
        {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "in use"));
        }
        RealOps.rename(from, to)
    }
    fn create_dir_all(&self, path: &Path) -> io::Result<()> {
        RealOps.create_dir_all(path)
    }
    fn append_line(&self, path: &Path, line: &str) -> io::Result<()> {
        if self.full.load(Ordering::SeqCst) {
            return Err(io::Error::new(io::ErrorKind::StorageFull, "disk full"));
        }
        if self.broken.load(Ordering::SeqCst) {
            return Err(io::Error::other("cannot write"));
        }
        if !self.no_line.is_empty() && self.no_line.iter().all(|part| line.contains(part)) {
            return Err(io::Error::new(io::ErrorKind::StorageFull, "disk full"));
        }
        RealOps.append_line(path, line)
    }
    fn remove_tree(&self, path: &Path) -> io::Result<()> {
        if self.locked.is_some_and(|n| path.join(n).exists()) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "in use"));
        }
        RealOps.remove_tree(path)?;
        self.full.store(false, Ordering::SeqCst); // there is room again
        Ok(())
    }
    fn protect_dir(&self, path: &Path) -> io::Result<()> {
        if self.not_ours {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "not ours"));
        }
        RealOps.protect_dir(path)
    }
}

#[test]
fn files_that_must_stay_are_left_whatever_their_age() {
    for days in [Some(7), None] {
        let w = world();
        let temp = w.disk.join("Temp");
        let profile = temp.join("x").join("User Data");
        old(&temp.join("a.tmp"), "aaa");
        old(&profile.join("Cookies"), "logins");
        old(&profile.join("Cookies-journal"), "bb");
        old(&temp.join("vault").join("deep").join("k.db"), "keys");
        let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
        let mut it = item(temp.clone());
        it.older_than_days = days;
        it.keep = vec![profile.join("Cookies"), temp.join("vault")];

        let out = e.remove(&[it], |_, _| {});
        assert!(out.skipped.is_empty(), "{:?}", out.skipped);
        assert!(profile.join("Cookies").exists());
        assert!(temp.join("vault").join("deep").join("k.db").exists());
        assert!(!temp.join("a.tmp").exists());
        assert!(
            !profile.join("Cookies-journal").exists(),
            "only the exact name stays, not names that start with it"
        );
        assert_eq!(out.held[0].record.bytes, 5);
        assert!(e.restore(&out.id, None).problems.is_empty());
        assert!(temp.join("a.tmp").exists());
    }
}

#[test]
fn a_folder_where_everything_must_stay_is_not_touched() {
    let w = world();
    let f = w.disk.join("Temp").join("Cookies");
    old(&f, "logins");
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let mut it = item(w.disk.join("Temp"));
    it.keep = vec![f.clone()];
    let out = e.remove(&[it], |_, _| {});
    assert!(out.held.is_empty());
    assert!(f.exists());
}

/// More files than one journal batch, there and back.
#[test]
fn many_files_move_and_come_back() {
    let w = world();
    let temp = w.disk.join("Temp");
    for i in 0..600 {
        old(
            &temp.join(format!("d{}", i % 7)).join(format!("{i}.tmp")),
            "x",
        );
    }
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let mut it = item(temp.clone());
    it.older_than_days = Some(7);
    let out = e.remove(&[it], |_, _| {});
    assert_eq!(out.held[0].record.files, 600);
    assert_eq!(e.cleanups()[0].held_bytes(), 600);
    assert!(e.restore(&out.id, None).problems.is_empty());
    for i in 0..600 {
        assert!(temp
            .join(format!("d{}", i % 7))
            .join(format!("{i}.tmp"))
            .exists());
    }
}

#[test]
fn nothing_is_emptied_before_the_day_the_person_was_told() {
    let w = world();
    old(&w.disk.join("a").join("f"), "12345");
    old(&w.disk.join("b").join("f"), "123");
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let told = e.remove_for(&[item(w.disk.join("a"))], Some(30), |_, _| {});
    let list = e.cleanups();
    assert_eq!(list[0].keep_days, Some(30), "the page can show the date");
    let made = list[0].created;

    // The setting is lowered to 7 days afterwards: this removal keeps its 30.
    assert!(e.expired(7, made + 29 * DAY).is_empty());
    assert_eq!(e.expired(7, made + 30 * DAY).len(), 1);
    // Raised to 60: it is kept longer.
    assert!(e.expired(60, made + 59 * DAY).is_empty());
    assert!(e.empty_expired(7, made + 29 * DAY).is_empty());
    assert_eq!(e.empty_expired(7, made + 30 * DAY), [(told.id, 5)]);

    // A removal from before this was recorded follows the setting, as it always did.
    e.remove(&[item(w.disk.join("b"))], |_, _| {});
    let older = e
        .cleanups()
        .into_iter()
        .find(|c| c.held_bytes() == 3)
        .unwrap();
    assert_eq!(older.keep_days, None);
    assert_eq!(e.expired(7, older.created + 7 * DAY).len(), 1);
}

#[test]
fn one_locked_item_does_not_keep_the_others_and_the_numbers_are_true() {
    let w = world();
    old(&w.disk.join("one").join("f"), "12345");
    old(&w.disk.join("two").join("f"), "123");
    let ops = Trouble {
        locked: Some("one"),
        ..Trouble::default()
    };
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &ops);
    let out = e.remove(
        &[item(w.disk.join("one")), item(w.disk.join("two"))],
        |_, _| {},
    );
    assert_eq!(e.empty(&out.id).unwrap(), 3, "only what really went");
    let list = e.cleanups();
    assert_eq!(list[0].held_bytes(), 5, "the locked one is still listed");
    let gone = list[0].items.iter().find(|i| i.state == State::Emptied);
    assert!(gone.unwrap().record.original.ends_with("two"));

    // Nothing more can go: say so.
    assert!(e
        .empty(&out.id)
        .unwrap_err()
        .contains("could not be deleted"));

    // Once it is free, it goes too; and it could still have been put back until then.
    let free = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    assert_eq!(free.empty(&out.id).unwrap(), 5);
    assert_eq!(free.cleanups()[0].held_bytes(), 0);
}

#[test]
fn a_full_drive_can_still_be_emptied() {
    let w = world();
    old(&w.disk.join("a").join("f"), "12345");
    let ops = Trouble::default();
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &ops);
    let out = e.remove(&[item(w.disk.join("a"))], |_, _| {});

    // Any other trouble with the journal: nothing is deleted.
    ops.broken.store(true, Ordering::SeqCst);
    assert!(e.empty(&out.id).unwrap_err().contains("journal"));
    assert_eq!(e.cleanups()[0].held_bytes(), 5);
    ops.broken.store(false, Ordering::SeqCst);

    ops.full.store(true, Ordering::SeqCst);
    assert_eq!(e.empty(&out.id).unwrap(), 5);
    assert_eq!(e.cleanups()[0].items[0].state, State::Emptied);
}

#[test]
fn the_removed_list_counts_what_moved_not_what_was_meant_to() {
    let w = world();
    let a = w.disk.join("a");
    old(&a.join("free"), "123");
    old(&a.join("busy"), "1234567");
    let ops = Trouble {
        in_use: Some("busy"),
        ..Trouble::default()
    };
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &ops);
    let out = e.remove(&[item(a.clone())], |_, _| {});
    assert_eq!(out.held[0].record.bytes, 3);
    let list = e.cleanups();
    assert_eq!(
        (list[0].held_bytes(), list[0].items[0].record.files),
        (3, 1)
    );
    assert_eq!(e.empty(&out.id).unwrap(), 3);
    assert!(a.join("busy").exists());
}

// What the logic and security checks before the first release found (D163).

/// The journal of the only cleanup in the holding folder.
fn journal(w: &World, id: &str) -> PathBuf {
    w.places.0.join(id).join("journal.jsonl")
}

#[test]
fn a_journal_line_that_could_not_be_written_does_not_block_deleting_the_rest() {
    let w = world();
    old(&w.disk.join("one").join("f"), "12345");
    old(&w.disk.join("two").join("f"), "123");
    let ops = Trouble {
        no_line: &["\"op\":\"hold\"", "two"],
        ..Trouble::default()
    };
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &ops);
    let out = e.remove(
        &[item(w.disk.join("one")), item(w.disk.join("two"))],
        |_, _| {},
    );
    assert_eq!((out.held.len(), out.skipped.len()), (1, 1));
    assert!(w.disk.join("two").join("f").exists());
    assert_eq!(e.empty(&out.id), Ok(5), "its empty place is not in the way");

    // Something nobody recorded is still never deleted.
    let out = e.remove(&[item(w.disk.join("two"))], |_, _| {});
    assert!(out.held.is_empty());
    let free = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let out = free.remove(&[item(w.disk.join("two"))], |_, _| {});
    let stray = w.places.0.join(&out.id).join("items").join("9").join("x");
    old(&stray, "whose is this?");
    assert!(free.empty(&out.id).unwrap_err().contains("record"));
    assert!(stray.exists());
}

struct RefuseAll;
impl Guard for RefuseAll {
    fn refuse(&self, _path: &Path) -> Option<String> {
        Some("it is protected".into())
    }
    fn refuse_own(&self, _path: &Path) -> Option<String> {
        None
    }
}

#[test]
fn what_cannot_be_put_back_is_not_deleted_automatically() {
    // Removed by a version that did not protect the place yet, then Rhizome was updated.
    let w = world();
    old(&w.disk.join("mail.pst"), "12345");
    let before = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let out = before.remove_for(&[item(w.disk.join("mail.pst"))], Some(7), |_, _| {});
    let made = before.cleanups()[0].created;
    assert_eq!(before.expired(7, made + 90 * DAY).len(), 1);

    let after = Engine::new(w.data.clone(), &w.places, &RefuseAll, &RealOps);
    assert!(!after.restore(&out.id, None).problems.is_empty());
    assert!(after.expired(7, made + 90 * DAY).is_empty());
    assert!(after.cleanups()[0].never_expires, "the page can say so");
    assert!(!before.cleanups()[0].never_expires);
    assert!(after.empty_expired(7, made + 90 * DAY).is_empty());
    assert_eq!(after.cleanups()[0].held_bytes(), 5);
    // The person can still choose to delete it.
    assert_eq!(after.empty(&out.id), Ok(5));
}

/// Removes `Temp` (its files older than 7 days), moved one by one.
fn removed_one_by_one(w: &World, e: &Engine<'_>) -> (String, PathBuf) {
    let mut it = item(w.disk.join("Temp"));
    it.older_than_days = Some(7);
    let out = e.remove(&[it], |_, _| {});
    assert_eq!(out.held.len(), 1, "{:?}", out.skipped);
    (out.id, out.held[0].record.held.clone())
}

#[test]
fn a_held_file_that_is_gone_is_reported_and_not_called_put_back() {
    let w = world();
    let temp = w.disk.join("Temp");
    old(&temp.join("a"), "1");
    old(&temp.join("sub").join("b"), "22");
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let (id, held) = removed_one_by_one(&w, &e);
    RealOps.remove_tree(&held.join("sub")).unwrap(); // an antivirus took what is in it
    let back = e.restore(&id, None);
    assert!(temp.join("a").exists());
    assert_eq!(back.problems.len(), 1, "{:?}", back.problems);
    assert!(
        back.problems[0].why.contains("1 file"),
        "{:?}",
        back.problems
    );
    assert!(back.problems[0].why.contains('b'));

    // A program made a new file with the same name: the lost one is still reported.
    let (id, held) = removed_one_by_one(&w, &e);
    RealOps.remove_tree(&held).unwrap();
    old(&temp.join("a"), "new");
    assert_eq!(e.restore(&id, None).problems.len(), 1);

    // Nothing at all is left of it: it was not put back.
    let (id, held) = removed_one_by_one(&w, &e);
    RealOps.remove_tree(&held).unwrap();
    let back = e.restore(&id, None);
    assert!(back.back.is_empty());
    assert_eq!(back.problems.len(), 1);
}

/// A file name Windows (or Linux) accepts but that is not text.
fn odd_name() -> std::ffi::OsString {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStringExt;
        std::ffi::OsString::from_wide(&[0x61, 0xD800, 0x62])
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::ffi::OsStringExt;
        std::ffi::OsString::from_vec(vec![b'a', 0xFF, b'b'])
    }
}

#[test]
fn files_the_journal_cannot_name_stay_and_are_never_lost() {
    let w = world();
    let temp = w.disk.join("Temp");
    old(&temp.join("a"), "1");
    old(&temp.join(odd_name()), "odd");
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let (id, held) = removed_one_by_one(&w, &e);
    assert!(temp.join(odd_name()).exists(), "it stays where it is");
    assert!(!temp.join("a").exists());

    // Held by an older version, which wrote its name wrongly: said, and still listed.
    old(&held.join(odd_name()), "odd");
    let back = e.restore(&id, None);
    assert!(temp.join("a").exists());
    assert_eq!(back.problems.len(), 1, "{:?}", back.problems);
    let list = e.cleanups();
    assert_eq!(list[0].items[0].state, State::Held);
    assert_eq!(list[0].held_bytes(), 3);
}

/// Every item's top folder on `disk` has its own holding folder, like two drives.
struct TwoDrives(PathBuf);
impl Places for TwoDrives {
    fn holding_root(&self, item: &Path) -> Option<PathBuf> {
        let drive = item.parent()?.file_name()?;
        Some(self.0.join("holding").join(drive))
    }
}

#[test]
fn deleting_on_one_drive_is_reported_when_the_other_one_refuses() {
    let w = world();
    let base = w.disk.parent().unwrap().to_path_buf();
    old(&w.disk.join("c").join("one"), "12345");
    old(&w.disk.join("d").join("two"), "123");
    for stray_on in ["c", "d"] {
        let places = TwoDrives(base.join(stray_on));
        let e = Engine::new(
            base.join(stray_on).join("data"),
            &places,
            &AllowAll,
            &RealOps,
        );
        let items = [
            item(w.disk.join("c").join("one")),
            item(w.disk.join("d").join("two")),
        ];
        let out = e.remove(&items, |_, _| {});
        assert_eq!(out.held.len(), 2);
        let slots = places.0.join("holding").join(stray_on).join(&out.id);
        old(&slots.join("items").join("9").join("x"), "whose?");
        let (gone, left) = if stray_on == "c" { (3, 5) } else { (5, 3) };
        assert_eq!(e.empty(&out.id), Ok(gone), "stray on {stray_on}");
        assert_eq!(e.cleanups()[0].held_bytes(), left);
        old(&w.disk.join("c").join("one"), "12345");
        old(&w.disk.join("d").join("two"), "123");
    }
}

#[test]
fn what_was_deleted_for_good_is_not_shown_as_put_back() {
    let w = world();
    let temp = w.disk.join("Temp");
    old(&temp.join("a"), "1");
    old(&temp.join("busy"), "22");
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let (id, _) = removed_one_by_one(&w, &e);
    let ops = Trouble {
        in_use: Some("busy"),
        ..Trouble::default()
    };
    let half = Engine::new(w.data.clone(), &w.places, &AllowAll, &ops);
    assert_eq!(half.restore(&id, None).problems.len(), 1);
    assert_eq!(e.cleanups()[0].held_bytes(), 2);
    assert_eq!(e.empty(&id), Ok(2));
    assert_eq!(e.cleanups()[0].items[0].state, State::Emptied);
}

#[test]
fn a_folder_that_was_partly_deleted_is_put_back_with_a_warning() {
    for one_by_one in [false, true] {
        let w = world();
        let temp = w.disk.join("Temp");
        old(&temp.join("a"), "1");
        old(&temp.join("sub").join("b"), "22");
        let ops = Trouble {
            locked: Some("Temp"),
            ..Trouble::default()
        };
        let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &ops);
        let (id, held) = if one_by_one {
            removed_one_by_one(&w, &e)
        } else {
            let out = e.remove(&[item(temp.clone())], |_, _| {});
            (out.id, out.held[0].record.held.clone())
        };
        // Deleting stopped half-way: `sub` went, then something was in use.
        assert!(e.empty(&id).is_err());
        assert!(!e.cleanups()[0].items[0].partly_deleted, "nothing went yet");
        RealOps.remove_tree(&held.join("sub")).unwrap();
        assert!(e.cleanups()[0].items[0].partly_deleted);
        let back = e.restore(&id, None);
        assert!(temp.join("a").exists());
        assert_eq!(back.problems.len(), 1, "{:?}", back.problems);
        assert!(back.problems[0].why.contains("deleted for good"));
    }
}

#[test]
fn a_full_drive_is_named_as_the_reason() {
    for line in ["\"op\":\"split\"", "\"op\":\"file\""] {
        let w = world();
        old(&w.disk.join("Temp").join("a"), "1");
        let ops = match line {
            "\"op\":\"split\"" => Trouble {
                no_line: &["\"op\":\"split\""],
                ..Trouble::default()
            },
            _ => Trouble {
                no_line: &["\"op\":\"file\""],
                ..Trouble::default()
            },
        };
        let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &ops);
        let mut it = item(w.disk.join("Temp"));
        it.older_than_days = Some(7);
        let out = e.remove(&[it], |_, _| {});
        assert!(out.held.is_empty());
        assert!(w.disk.join("Temp").join("a").exists());
        assert!(out.skipped[0].why.contains("full"), "{:?}", out.skipped);
    }
}

#[test]
fn nothing_moves_into_a_holding_folder_that_is_not_private() {
    let w = world();
    old(&w.disk.join("a"), "12345");
    let ops = Trouble {
        not_ours: true,
        ..Trouble::default()
    };
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &ops);
    let out = e.remove(&[item(w.disk.join("a"))], |_, _| {});
    assert!(out.held.is_empty());
    assert!(out.skipped[0].why.contains("private"), "{:?}", out.skipped);
    assert!(w.disk.join("a").exists());
}

#[test]
fn a_journal_someone_changed_cannot_reach_outside_its_own_folder() {
    let w = world();
    let temp = w.disk.join("Temp");
    old(&temp.join("a"), "1");
    let theirs = w.disk.join("theirs");
    old(&theirs, "not removed by anyone");
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let (id, held) = removed_one_by_one(&w, &e);
    let file = journal(&w, &id);

    // A file "inside" the item that is somewhere else.
    let mut text = std::fs::read_to_string(&file).unwrap();
    for rel in [
        "../../../../../disk/theirs".to_owned(),
        theirs.to_string_lossy().into_owned(),
    ] {
        let rel = serde_json::to_string(&rel).unwrap();
        text.push_str(&format!(
            "{{\"op\":\"file_held\",\"n\":1,\"rel\":{rel},\"bytes\":1}}\n"
        ));
    }
    // And an item that says it is held at a place of theirs.
    let json = |p: &Path| serde_json::to_string(p).unwrap();
    assert!(text.contains(&json(&held)));
    let text = text.replace(&json(&held), &json(&theirs));
    std::fs::write(&file, text).unwrap();

    assert_eq!(e.cleanups()[0].items[0].record.held, held);
    e.restore(&id, None);
    assert!(theirs.exists());
    assert_eq!(std::fs::read_dir(&w.disk).unwrap().count(), 2);
    assert!(temp.join("a").exists(), "the real one still comes back");
}

/// Looking at a `\\server\share` path makes Windows sign in to that server.
#[test]
#[cfg(windows)]
fn a_journal_that_names_a_network_place_is_ignored() {
    let w = world();
    old(&w.disk.join("a"), "12345");
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let out = e.remove(&[item(w.disk.join("a"))], |_, _| {});
    let file = journal(&w, &out.id);
    let json = |p: &Path| serde_json::to_string(p).unwrap();
    let text = std::fs::read_to_string(&file).unwrap();
    let away = Path::new(r"\\127.0.0.1\none\a");
    let changed = text.replace(&json(&out.held[0].record.original), &json(away));
    assert_ne!(changed, text);
    std::fs::write(&file, changed).unwrap();
    assert!(e.cleanups().iter().all(|c| c.items.is_empty()));
    assert!(e.empty(&out.id).is_err(), "and nothing of it is deleted");
}

#[test]
fn a_folder_deleted_for_good_is_not_called_put_back_when_its_app_makes_a_new_one() {
    let w = world();
    let cache = w.disk.join("Cache");
    old(&cache.join("a"), "12345");
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let out = e.remove(&[item(cache.clone())], |_, _| {});
    let ops = Trouble {
        in_use: Some("Cache"),
        ..Trouble::default()
    };
    let busy = Engine::new(w.data.clone(), &w.places, &AllowAll, &ops);
    assert_eq!(busy.restore(&out.id, None).problems.len(), 1);
    assert_eq!(e.empty(&out.id), Ok(5));
    old(&cache.join("a"), "made again by its app");
    assert_eq!(e.cleanups()[0].items[0].state, State::Emptied);
}

/// A prepared USB stick could link any of these to a server, and Rhizome lists what was removed
/// when it opens: links are not followed even for looking (D163).
#[test]
fn a_link_anywhere_in_the_holding_folder_is_not_followed() {
    for part in ["", "id", "items", "slot"] {
        let w = world();
        old(&w.disk.join("a"), "12345");
        let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
        let out = e.remove(&[item(w.disk.join("a"))], |_, _| {});
        assert_eq!(e.cleanups()[0].held_bytes(), 5);
        let id = w.places.0.join(&out.id);
        let at = match part {
            "" => w.places.0.clone(),
            "id" => id,
            "items" => id.join("items"),
            _ => id.join("items").join("1"),
        };
        let away = w.disk.join("away");
        RealOps.rename(&at, &away).unwrap();
        let inside = || std::fs::read_dir(&away).unwrap().count();
        let before = inside();
        RealOps.make_link(&at, &away).unwrap();
        assert!(e.cleanups().is_empty(), "linked: {part:?}");
        assert_eq!(e.missing_roots().len(), usize::from(part.is_empty()));
        let refused = e.empty(&out.id).unwrap_err();
        let back = e.restore(&out.id, None);
        assert!(back.back.is_empty());
        // Not listed, but not silent either: it says what stands in the way (D166).
        if matches!(part, "id" | "items") {
            assert!(refused.contains("is a link"), "{refused}");
            assert!(back.problems[0].why.contains("is a link"));
        }
        assert_eq!(
            inside(),
            before,
            "nothing behind the link changed: {part:?}"
        );
    }
}

/// The same for the place something would go back to.
#[test]
fn a_place_behind_a_link_is_not_looked_at() {
    let w = world();
    let folder = w.disk.join("folder");
    old(&folder.join("a"), "12345");
    let e = Engine::new(w.data.clone(), &w.places, &AllowAll, &RealOps);
    let out = e.remove(&[item(folder.join("a"))], |_, _| {});
    let away = w.disk.join("away");
    RealOps.rename(&folder, &away).unwrap();
    RealOps.make_link(&folder, &away).unwrap();
    let list = e.cleanups();
    assert_eq!(list[0].held_bytes(), 5);
    assert!(list[0].never_expires);
    let back = e.restore(&out.id, None);
    assert!(back.problems[0].why.contains("link"), "{:?}", back.problems);
    assert_eq!(std::fs::read_dir(&away).unwrap().count(), 0);
}
