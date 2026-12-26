//! "Older than N days" findings (D157): only the old files may move, whatever else is in the
//! folder. Generated folders in a temporary directory only, never real data.
#![cfg(feature = "destructive-actions")]
#![allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, missing_docs)]

use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use dc_quarantine::{Engine, Group, Guard, Item, Ops, Places, RealOps, State};

const HOUR: u64 = 3_600;
const DAY: u64 = 24 * HOUR;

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
    temp: PathBuf,
    holding: PathBuf,
    data: PathBuf,
}

/// Write a file that was last changed `age` seconds ago.
fn write_aged(path: &Path, text: &str, age: u64) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
    set_age(path, age);
}

/// Make a file last changed, and put there, `age` seconds ago (only Windows lets a test set the second).
fn set_age(path: &Path, age: u64) {
    let then = SystemTime::now() - Duration::from_secs(age);
    let times = std::fs::FileTimes::new().set_modified(then);
    #[cfg(windows)]
    let times = std::os::windows::fs::FileTimesExt::set_created(times, then);
    let file = std::fs::File::options().write(true).open(path).unwrap();
    file.set_times(times).unwrap();
}

/// A Temp folder with old files, today's files, and files just on either side of 7 days.
fn world() -> World {
    let dir = tempfile::Builder::new()
        .prefix("dc-age-limit")
        .tempdir_in(env!("CARGO_TARGET_TMPDIR"))
        .unwrap();
    let base = std::fs::canonicalize(dir.path()).unwrap();
    let temp = base.join("disk").join("Temp");
    write_aged(&temp.join("a-old.tmp"), "old", 30 * DAY);
    write_aged(&temp.join("open-attachment.docx"), "today's work", 0);
    write_aged(
        &temp.join("sub").join("just-over.tmp"),
        "8888",
        7 * DAY + HOUR,
    );
    write_aged(
        &temp.join("sub").join("just-under.tmp"),
        "keep me",
        7 * DAY - HOUR,
    );
    World {
        holding: base.join("holding"),
        data: base.join("data"),
        temp,
        _dir: dir,
    }
}

fn older_than(path: PathBuf, days: u32) -> Item {
    Item {
        path,
        group: Group::Safe,
        title: "Temporary files, older than 7 days".into(),
        reason: "temp_files".into(),
        newest_at_scan: 0,
        older_than_days: Some(days),
        keep: Vec::new(),
    }
}

/// Every file in `root` with its text, sorted.
fn files(root: &Path) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                let rel = p.strip_prefix(root).unwrap().to_string_lossy();
                out.push((rel.replace('\\', "/"), std::fs::read_to_string(&p).unwrap()));
            }
        }
    }
    out.sort();
    out
}

fn names(root: &Path) -> Vec<String> {
    files(root).into_iter().map(|(n, _)| n).collect()
}

#[test]
fn only_files_past_the_age_limit_move_and_they_can_be_put_back() {
    let w = world();
    let before = files(&w.temp);
    let places = Here(w.holding.clone());
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &RealOps);

    let out = e.remove(&[older_than(w.temp.clone(), 7)], |_, _| {});

    assert_eq!(
        names(&w.temp),
        ["open-attachment.docx", "sub/just-under.tmp"],
        "files newer than 7 days stay where they are"
    );
    assert!(out.skipped.is_empty(), "{:?}", out.skipped);
    assert_eq!(out.held.len(), 1);
    // The size and count told to the person are those of the old files only ("old" + "8888").
    assert_eq!(out.held[0].record.bytes, 7);
    assert_eq!(out.held[0].record.files, 2);

    // The Removed tab reads the same back from the journal.
    let list = e.cleanups();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].held_bytes(), 7);
    assert_eq!(list[0].items[0].record.files, 2);

    let back = e.restore(&out.id, None);
    assert!(back.problems.is_empty(), "{:?}", back.problems);
    assert_eq!(files(&w.temp), before);
}

#[test]
fn deleting_for_good_never_reaches_the_newer_files() {
    let w = world();
    let places = Here(w.holding.clone());
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &RealOps);
    let out = e.remove(&[older_than(w.temp.clone(), 7)], |_, _| {});
    assert_eq!(e.empty(&out.id).unwrap(), 7);
    assert_eq!(e.cleanups()[0].items[0].state, State::Emptied);
    assert_eq!(
        files(&w.temp),
        [
            ("open-attachment.docx".to_owned(), "today's work".to_owned()),
            ("sub/just-under.tmp".to_owned(), "keep me".to_owned()),
        ]
    );
}

#[test]
fn a_folder_with_nothing_old_in_it_is_left_alone() {
    let w = world();
    let before = files(&w.temp);
    let places = Here(w.holding.clone());
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &RealOps);
    let out = e.remove(&[older_than(w.temp.clone(), 60)], |_, _| {});
    assert!(out.held.is_empty());
    assert!(out.id.is_empty());
    assert!(
        out.skipped[0].why.contains("60 days"),
        "{:?}",
        out.skipped[0]
    );
    assert_eq!(files(&w.temp), before);
}

/// Picking a file, or a folder inside, instead of the whole Temp folder changes nothing.
#[test]
fn a_file_or_folder_picked_inside_follows_the_same_limit() {
    let w = world();
    let places = Here(w.holding.clone());
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &RealOps);
    let out = e.remove(
        &[
            older_than(w.temp.join("open-attachment.docx"), 7),
            older_than(w.temp.join("a-old.tmp"), 7),
            older_than(w.temp.join("sub"), 7),
        ],
        |_, _| {},
    );
    assert_eq!(
        names(&w.temp),
        ["open-attachment.docx", "sub/just-under.tmp"]
    );
    assert_eq!(out.held.len(), 2, "{:?}", out.held);
    assert_eq!(out.skipped.len(), 1, "{:?}", out.skipped);
    assert_eq!(out.skipped[0].path, w.temp.join("open-attachment.docx"));
    assert!(
        out.skipped[0].why.contains("7 days"),
        "{}",
        out.skipped[0].why
    );
}

/// The real disk, except that a program saves `file` again just before the first move, and
/// `locked` cannot be moved (in use).
struct Busy {
    file: PathBuf,
    done: AtomicBool,
    locked: &'static str,
}
impl Ops for Busy {
    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        if !self.done.swap(true, Ordering::SeqCst) {
            set_age(&self.file, 0);
        }
        if from.ends_with(self.locked) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "in use"));
        }
        RealOps.rename(from, to)
    }
    fn create_dir_all(&self, path: &Path) -> io::Result<()> {
        RealOps.create_dir_all(path)
    }
    fn append_line(&self, path: &Path, line: &str) -> io::Result<()> {
        RealOps.append_line(path, line)
    }
    fn remove_tree(&self, path: &Path) -> io::Result<()> {
        RealOps.remove_tree(path)
    }
    fn protect_dir(&self, path: &Path) -> io::Result<()> {
        RealOps.protect_dir(path)
    }
}

#[test]
fn a_file_saved_again_while_removing_stays() {
    let w = world();
    let places = Here(w.holding.clone());
    let ops = Busy {
        file: w.temp.join("sub").join("just-over.tmp"),
        done: AtomicBool::new(false),
        locked: "nothing",
    };
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &ops);
    let out = e.remove(&[older_than(w.temp.clone(), 7)], |_, _| {});
    assert_eq!(
        names(&w.temp),
        [
            "open-attachment.docx",
            "sub/just-over.tmp",
            "sub/just-under.tmp"
        ]
    );
    assert_eq!(out.held[0].record.files, 1);
    assert_eq!(out.held[0].record.bytes, 3);
}

#[test]
fn an_old_file_in_use_stays_and_is_reported_but_newer_files_are_not() {
    let w = world();
    let places = Here(w.holding.clone());
    let ops = Busy {
        file: w.temp.join("open-attachment.docx"),
        done: AtomicBool::new(false),
        locked: "just-over.tmp",
    };
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &ops);
    let out = e.remove(&[older_than(w.temp.clone(), 7)], |_, _| {});
    assert_eq!(
        names(&w.temp),
        [
            "open-attachment.docx",
            "sub/just-over.tmp",
            "sub/just-under.tmp"
        ]
    );
    assert_eq!(out.held[0].record.files, 1);
    assert_eq!(out.skipped.len(), 1, "{:?}", out.skipped);
    assert!(
        out.skipped[0].why.starts_with("1 file "),
        "{}",
        out.skipped[0].why
    );
}

/// The real disk, except that `file` is saved again right after its item is announced, and the
/// line that says a file has moved is lost once (a full disk, an antivirus).
struct Unlucky {
    file: Option<PathBuf>,
    lose_one: AtomicBool,
}
impl Ops for Unlucky {
    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        RealOps.rename(from, to)
    }
    fn create_dir_all(&self, path: &Path) -> io::Result<()> {
        RealOps.create_dir_all(path)
    }
    fn append_line(&self, path: &Path, line: &str) -> io::Result<()> {
        if line.contains("file_held") && self.lose_one.swap(false, Ordering::SeqCst) {
            return Err(io::Error::other("no space"));
        }
        if line.contains("original") {
            if let Some(f) = &self.file {
                set_age(f, 0);
            }
        }
        RealOps.append_line(path, line)
    }
    fn remove_tree(&self, path: &Path) -> io::Result<()> {
        RealOps.remove_tree(path)
    }
    fn protect_dir(&self, path: &Path) -> io::Result<()> {
        RealOps.protect_dir(path)
    }
}

#[test]
fn a_single_file_saved_again_just_before_its_move_stays() {
    let w = world();
    let places = Here(w.holding.clone());
    let file = w.temp.join("a-old.tmp");
    let ops = Unlucky {
        file: Some(file.clone()),
        lose_one: AtomicBool::new(false),
    };
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &ops);
    let out = e.remove(&[older_than(file.clone(), 7)], |_, _| {});
    assert!(file.exists());
    assert!(out.held.is_empty());
    assert!(
        out.skipped[0].why.contains("7 days"),
        "{}",
        out.skipped[0].why
    );
    assert!(e.cleanups().is_empty(), "nothing is listed as removed");
}

/// Old files move one by one, so a lost journal line must not lose track of a file.
#[test]
fn a_lost_journal_line_never_loses_a_file() {
    let w = world();
    let before = files(&w.temp);
    let places = Here(w.holding.clone());
    let ops = Unlucky {
        file: None,
        lose_one: AtomicBool::new(true),
    };
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &ops);
    let out = e.remove(&[older_than(w.temp.clone(), 7)], |_, _| {});
    assert!(!ops.lose_one.load(Ordering::SeqCst), "a line was lost");
    assert_eq!(names(&w.temp).len(), 2);
    let back = e.restore(&out.id, None);
    assert!(back.problems.is_empty(), "{:?}", back.problems);
    assert_eq!(files(&w.temp), before, "both old files came back");
}

/// Unpacking or copying keeps a file's old "last changed" date. An installer's files made a minute
/// ago can say 2019, and must not go as "older than 7 days" (D165).
#[cfg(windows)]
#[test]
fn a_file_put_there_today_is_not_old_whatever_its_last_change_says() {
    let w = world();
    let unpacked = w.temp.join("setup").join("core.dll");
    std::fs::create_dir_all(unpacked.parent().unwrap()).unwrap();
    std::fs::write(&unpacked, "still installing").unwrap();
    std::fs::File::options()
        .write(true)
        .open(&unpacked)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(900 * DAY))
        .unwrap();
    let places = Here(w.holding.clone());
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &RealOps);

    let out = e.remove(
        &[
            older_than(w.temp.clone(), 7),
            older_than(unpacked.clone(), 7),
        ],
        |_, _| {},
    );

    assert_eq!(
        names(&w.temp),
        [
            "open-attachment.docx",
            "setup/core.dll",
            "sub/just-under.tmp"
        ]
    );
    assert_eq!(out.held.len(), 1, "{:?}", out.skipped);
}

/// Nothing is overwritten when it goes back, and the new name is told (D165).
#[test]
fn a_file_that_comes_back_under_another_name_is_told() {
    let w = world();
    let places = Here(w.holding.clone());
    let e = Engine::new(w.data.clone(), &places, &AllowAll, &RealOps);
    let out = e.remove(&[older_than(w.temp.clone(), 7)], |_, _| {});
    let taken = w.temp.join("a-old.tmp");
    std::fs::write(&taken, "newer").unwrap();

    let back = e.restore(&out.id, None);

    let now = w.temp.join("a-old (restored).tmp");
    assert_eq!(back.renamed, [(taken.clone(), now.clone())]);
    assert_eq!(std::fs::read_to_string(taken).unwrap(), "newer");
    assert_eq!(std::fs::read_to_string(now).unwrap(), "old");
    assert!(back.problems.is_empty(), "{:?}", back.problems);
}
