//! Moving an app to another drive (B11): every step, every refusal, injected failures and
//! crashes, on temporary folders only. "Drives" are two folders `c` and `d` in a temp folder.
#![cfg(feature = "destructive-actions")]
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::type_complexity
)]

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use dc_quarantine::{Guard, MoveOps, MoveRequest, Mover, Ops, Places, RealOps, Volume};

/// Each "drive" keeps its holding folder at `<drive>/.hold`.
struct Drives(PathBuf);
impl Drives {
    fn drive_of(&self, p: &Path) -> Option<PathBuf> {
        let rest = p.strip_prefix(&self.0).ok()?;
        let first = rest.components().next()?;
        Some(self.0.join(first.as_os_str()))
    }
}
impl Places for Drives {
    fn holding_root(&self, item: &Path) -> Option<PathBuf> {
        self.drive_of(item).map(|d| d.join(".hold"))
    }
}

struct NoGuard;
impl Guard for NoGuard {
    fn refuse(&self, path: &Path) -> Option<String> {
        path.to_string_lossy()
            .contains("Windows")
            .then(|| "it is protected".to_owned())
    }
    fn refuse_own(&self, _path: &Path) -> Option<String> {
        None
    }
}

/// Real disk operations with injected trouble.
#[derive(Default)]
struct T {
    root: PathBuf,
    copies: Mutex<usize>,
    renames: Mutex<usize>,
    /// Fail the n-th file copy.
    fail_copy: Option<usize>,
    /// Corrupt the n-th file copy (write different bytes).
    corrupt_copy: Option<usize>,
    /// Fail the n-th rename.
    fail_rename: Option<usize>,
    /// Panic right after the n-th rename (a crash).
    crash_after_rename: Option<usize>,
    /// Panic right after making the link (a crash before the journal says so).
    crash_after_link: bool,
    fail_link: bool,
    /// Panic during the n-th file copy.
    crash_on_copy: Option<usize>,
    /// Panic right after removing the link (moving back).
    crash_after_unlink: bool,
    /// Files with this name are "in use".
    busy: Option<&'static str>,
    filesystem: Option<&'static str>,
    free: Option<u64>,
    removable: bool,
    /// Only an administrator may move the folder (Program Files).
    admin_only: bool,
    /// Panic right before the n-th rename (a crash).
    crash_before_rename: Option<usize>,
    /// Panic right before removing the link (moving back).
    crash_before_unlink: bool,
    /// Right before the n-th rename, write `(file, bytes)` (another program writing).
    write_before_rename: Option<(usize, PathBuf, &'static [u8])>,
    /// Journal lines containing this text cannot be written (a full drive).
    fail_append_with: Option<&'static str>,
}

fn count(m: &Mutex<usize>) -> usize {
    let mut c = m.lock().unwrap();
    *c += 1;
    *c
}

impl Ops for T {
    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        let k = count(&self.renames);
        if self.crash_before_rename == Some(k) {
            panic!("simulated crash");
        }
        if let Some((n, f, b)) = &self.write_before_rename {
            if *n == k {
                fs::write(f, b).unwrap();
            }
        }
        if self.fail_rename == Some(k) {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "injected"));
        }
        RealOps.rename(from, to)?;
        if self.crash_after_rename == Some(k) {
            panic!("simulated crash");
        }
        Ok(())
    }
    fn create_dir_all(&self, path: &Path) -> io::Result<()> {
        RealOps.create_dir_all(path)
    }
    fn append_line(&self, path: &Path, line: &str) -> io::Result<()> {
        if self.fail_append_with.is_some_and(|t| line.contains(t)) {
            return Err(io::Error::other("disk full"));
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

impl MoveOps for T {
    fn copy_file(&self, from: &Path, to: &Path) -> io::Result<()> {
        let k = count(&self.copies);
        if self.crash_on_copy == Some(k) {
            panic!("simulated crash");
        }
        if self.fail_copy == Some(k) {
            return Err(io::Error::other("disk full"));
        }
        RealOps.copy_file(from, to)?;
        if self.corrupt_copy == Some(k) {
            fs::write(to, b"different bytes, same story").unwrap();
        }
        Ok(())
    }
    fn create_dir(&self, path: &Path) -> io::Result<()> {
        RealOps.create_dir(path)
    }
    fn make_link(&self, link: &Path, target: &Path) -> io::Result<()> {
        if self.fail_link {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "injected"));
        }
        RealOps.make_link(link, target)?;
        if self.crash_after_link {
            panic!("simulated crash");
        }
        Ok(())
    }
    fn read_link(&self, link: &Path) -> io::Result<Option<PathBuf>> {
        RealOps.read_link(link)
    }
    fn remove_link(&self, link: &Path) -> io::Result<()> {
        if self.crash_before_unlink {
            panic!("simulated crash");
        }
        RealOps.remove_link(link)?;
        if self.crash_after_unlink {
            panic!("simulated crash");
        }
        Ok(())
    }
    fn remove_empty_dir(&self, path: &Path) -> io::Result<()> {
        RealOps.remove_empty_dir(path)
    }
    fn open_alone(&self, file: &Path) -> io::Result<()> {
        if self
            .busy
            .is_some_and(|b| file.file_name().is_some_and(|n| n == b))
        {
            return Err(io::Error::new(io::ErrorKind::ResourceBusy, "in use"));
        }
        RealOps.open_alone(file)
    }
    fn may_move(&self, _path: &Path) -> io::Result<()> {
        if self.admin_only {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "access denied",
            ));
        }
        Ok(())
    }
    fn volume(&self, _path: &Path) -> io::Result<Volume> {
        Ok(Volume {
            filesystem: self.filesystem.unwrap_or("NTFS").to_owned(),
            free: self.free.unwrap_or(1 << 40),
            total: 1 << 41,
            removable: self.removable,
            network: false,
        })
    }
    fn drive(&self, path: &Path) -> Option<String> {
        Drives(self.root.clone())
            .drive_of(path)
            .map(|d| d.to_string_lossy().into_owned())
    }
}

struct World {
    _tmp: tempfile::TempDir,
    root: PathBuf,
    app: PathBuf,
    dest: PathBuf,
    data: PathBuf,
}

fn world() -> World {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = root.join("c").join("Programs").join("Tool");
    fs::create_dir_all(app.join("bin")).unwrap();
    fs::write(app.join("tool.exe"), vec![7u8; 300_000]).unwrap();
    fs::write(app.join("bin").join("lib.dll"), b"library").unwrap();
    fs::write(app.join("readme.txt"), b"hello").unwrap();
    fs::create_dir_all(app.join("empty")).unwrap();
    fs::create_dir_all(root.join("d")).unwrap();
    let dest = root.join("d").join("Apps").join("Tool");
    let data = root.join("c").join("data");
    World {
        _tmp: tmp,
        root,
        app,
        dest,
        data,
    }
}

fn snapshot(dir: &Path) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).unwrap().flatten() {
            let rel = e
                .path()
                .strip_prefix(dir)
                .unwrap()
                .to_string_lossy()
                .into_owned();
            if e.file_type().unwrap().is_symlink() {
                out.push((rel + " (link)", Vec::new()));
            } else if e.file_type().unwrap().is_dir() {
                out.push((rel + "/", Vec::new()));
                stack.push(e.path());
            } else {
                out.push((rel, fs::read(e.path()).unwrap()));
            }
        }
    }
    out.sort();
    out
}

fn req(w: &World, link: bool) -> MoveRequest {
    MoveRequest {
        app: "Tool".into(),
        source: w.app.clone(),
        dest: w.dest.clone(),
        link,
    }
}

fn mover<'a>(w: &World, places: &'a Drives, ops: &'a T) -> Mover<'a> {
    Mover::new(w.data.clone(), places, &NoGuard, ops)
}

fn ops(w: &World) -> T {
    T {
        root: w.root.clone(),
        ..T::default()
    }
}

fn is_link(p: &Path) -> bool {
    fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink())
}

fn crash_with(w: &World, ops: T, link: bool) {
    let places = Drives(w.root.clone());
    let r = req(w, link);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let m = Mover::new(w.data.clone(), &places, &NoGuard, &ops);
        let _ = m.start(&r, |_, _, _| {});
    }));
    assert!(result.is_err(), "the crash happened");
}

/// BUG 1: recovery of a move back treats *anything* at the old path as "the app is back",
/// then after_back deletes the copy on the other drive AND the whole move-<id> holding folder,
/// which still holds the original.
#[test]
fn bug1_recover_back_never_deletes_the_held_original() {
    let w = world();
    let before = snapshot(&w.app);
    let places = Drives(w.root.clone());
    let id = {
        let o = ops(&w);
        mover(&w, &places, &o)
            .start(&req(&w, true), |_, _, _| {})
            .unwrap()
            .id
    };
    // Move back crashes after the link is removed, before the original is renamed back.
    let crashing = T {
        crash_after_unlink: true,
        ..ops(&w)
    };
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let m = Mover::new(w.data.clone(), &places, &NoGuard, &crashing);
        let _ = m.move_back(&id, |_, _, _| {});
    }));
    // Before "Finish safely", the person reinstalls the app (or anything recreates the folder).
    fs::create_dir_all(&w.app).unwrap();
    fs::write(w.app.join("tool.exe"), b"fresh install").unwrap();
    let o = ops(&w);
    let m = mover(&w, &places, &o);
    let held = m.info(&id).unwrap().held;
    let said = m.recover(&id);
    eprintln!("recover said: {said:?}");
    let original_somewhere = (held.exists() && snapshot(&held) == before)
        || (w.dest.exists() && snapshot(&w.dest) == before);
    assert!(
        original_somewhere,
        "both the held original and the copy on D: were deleted"
    );
}

/// BUG 2: an empty folder at the old path (a junction whose reparse data never reached the disk,
/// or a folder recreated before recovery) passes `is_real_dir`, so recover_forward deletes the
/// copy and reports "left where it was" while the app's files sit hidden in the holding folder.
#[test]
fn bug2_an_empty_folder_at_the_old_path_is_not_the_app() {
    let w = world();
    let before = snapshot(&w.app);
    // Original moved aside (rename 2), then the crash: what CreateDirectoryW leaves behind
    // when power is lost before FSCTL_SET_REPARSE_POINT.
    crash_with(
        &w,
        T {
            crash_after_rename: Some(2),
            ..ops(&w)
        },
        true,
    );
    fs::create_dir(&w.app).unwrap();
    let (places, o) = (Drives(w.root.clone()), ops(&w));
    let m = mover(&w, &places, &o);
    let id = m.moves()[0].id.clone();
    let said = m.recover(&id);
    eprintln!(
        "recover said: {said:?}; state {:?}",
        m.info(&id).unwrap().state
    );
    let app_back = snapshot(&w.app) == before;
    let copy_kept = w.dest.exists();
    assert!(
        app_back || copy_kept,
        "app folder is empty and the copy on D: was deleted"
    );
}

/// BUG 3: recover_back removes the junction before checking that the copy back exists.
#[test]
// Someone else deletes a folder in this test (a temp folder only).
#[allow(clippy::disallowed_methods)]
fn bug3_recovery_keeps_the_link_when_there_is_nothing_to_put_back() {
    let w = world();
    let places = Drives(w.root.clone());
    let id = {
        let o = ops(&w);
        let m = mover(&w, &places, &o);
        let id = m.start(&req(&w, true), |_, _, _| {}).unwrap().id;
        m.confirm(&id).unwrap();
        id
    };
    // Move back from done: copy back verified, crash right before the link is removed.
    let crashing = T {
        crash_before_unlink: true,
        ..ops(&w)
    };
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let m = Mover::new(w.data.clone(), &places, &NoGuard, &crashing);
        let _ = m.move_back(&id, |_, _, _| {});
    }));
    // The visible ".rhizome-moving-<id>-back" folder is deleted (person, antivirus, cleanup tool).
    let back = w
        .app
        .parent()
        .unwrap()
        .join(format!(".rhizome-moving-{id}-back"));
    assert!(back.exists());
    fs::remove_dir_all(&back).unwrap();
    let o = ops(&w);
    let m = mover(&w, &places, &o);
    let said = m.recover(&id);
    eprintln!("recover said: {said:?}");
    assert!(
        is_link(&w.app),
        "the app's old path no longer reaches the app"
    );
}

/// BUG 4: a file changed after it was compared (an updater, the app started from its shortcut)
/// is not noticed; "It works" then deletes the only copy with the change.
#[test]
fn bug4_a_change_after_the_compare_is_not_lost() {
    let w = world();
    // Rename 1 names the copy: by then every byte was compared.
    let o = T {
        write_before_rename: Some((1, w.app.join("readme.txt"), b"saved settings")),
        ..ops(&w)
    };
    let places = Drives(w.root.clone());
    let m = mover(&w, &places, &o);
    match m.start(&req(&w, true), |_, _, _| {}) {
        Err(e) => eprintln!("refused (good): {e}"),
        Ok(info) => {
            m.confirm(&info.id).unwrap();
            assert_eq!(
                fs::read(w.dest.join("readme.txt")).unwrap(),
                b"saved settings",
                "the change made after the compare is gone"
            );
        }
    }
}

/// BUG 5: moving back from done, a file written in the new place after the compare is lost
/// for good when that copy is discarded (no "It works" step protects it).
#[test]
fn bug5_a_change_during_move_back_is_not_lost() {
    let w = world();
    let places = Drives(w.root.clone());
    let id = {
        let o = ops(&w);
        let m = mover(&w, &places, &o);
        let id = m.start(&req(&w, true), |_, _, _| {}).unwrap().id;
        m.confirm(&id).unwrap();
        id
    };
    // A fresh ops object counts from 0: rename 1 of the move back puts the copy back in place.
    let o = T {
        write_before_rename: Some((1, w.dest.join("save.dat"), b"progress")),
        ..ops(&w)
    };
    let m = mover(&w, &places, &o);
    match m.move_back(&id, |_, _, _| {}) {
        Err(e) => eprintln!("refused (good): {e}"),
        Ok(info) => {
            let at_old = fs::read(w.app.join("save.dat")).ok();
            let at_new = fs::read(w.dest.join("save.dat")).ok();
            assert!(
                at_old.as_deref() == Some(&b"progress"[..])
                    || at_new.as_deref() == Some(&b"progress"[..]),
                "save.dat was written to the app while moving back and is now deleted"
            );
            if at_new.is_some() {
                assert!(
                    info.notes.iter().any(|n| n.contains("changed")),
                    "{:?}",
                    info.notes
                );
            }
        }
    }
}

/// RISK 6: the journal cannot be written right after the link was removed (moving back). The
/// link is made again, so the old path still reaches the app.
#[test]
fn a_journal_that_cannot_be_written_after_unlinking_keeps_the_app_reachable() {
    let w = world();
    let before = snapshot(&w.app);
    let places = Drives(w.root.clone());
    for confirm in [false, true] {
        let id = {
            let o = ops(&w);
            let m = mover(&w, &places, &o);
            let id = m.start(&req(&w, true), |_, _, _| {}).unwrap().id;
            if confirm {
                m.confirm(&id).unwrap();
            }
            id
        };
        let o = T {
            fail_append_with: Some("\"unlinked\""),
            ..ops(&w)
        };
        let m = mover(&w, &places, &o);
        let err = m.move_back(&id, |_, _, _| {}).unwrap_err();
        assert!(err.contains("still runs"), "{err}");
        assert!(is_link(&w.app), "the old path must reach the app again");
        assert_eq!(snapshot(&w.dest), before);
        // Tidy up for the second round: move it back for real.
        let o = ops(&w);
        let m = mover(&w, &places, &o);
        m.move_back(&id, |_, _, _| {}).unwrap();
        assert_eq!(snapshot(&w.app), before);
    }
}

/// RISK 7: the original cannot be put back after the link failed. The move is left stopped
/// (not "failed"), so Finish safely can put the original back later.
#[test]
fn an_undo_that_cannot_put_the_original_back_stays_finishable() {
    let w = world();
    let before = snapshot(&w.app);
    let places = Drives(w.root.clone());
    let o = T {
        fail_link: true,
        fail_rename: Some(3),
        ..ops(&w)
    };
    let m = mover(&w, &places, &o);
    let err = m.start(&req(&w, true), |_, _, _| {}).unwrap_err();
    assert!(err.contains("Finish safely"), "{err}");
    let id = m.moves()[0].id.clone();
    let info = m.info(&id).unwrap();
    assert!(
        !matches!(info.state, dc_quarantine::MoveState::Failed { .. }),
        "{:?}",
        info.state
    );
    assert_eq!(
        snapshot(&info.held),
        before,
        "the original waits, untouched"
    );
    assert_eq!(snapshot(&w.dest), before, "the copy is kept for now");
    let o = ops(&w);
    let m = mover(&w, &places, &o);
    m.recover(&id).unwrap();
    assert_eq!(snapshot(&w.app), before, "the original is back");
    assert!(!w.dest.exists(), "the copy goes only after that");
}

/// RISK 8: a read-only file in the app is copied and flushed (it cannot be opened for writing).
#[test]
fn an_app_with_a_read_only_file_still_moves() {
    let w = world();
    let f = w.app.join("readme.txt");
    let mut perm = fs::metadata(&f).unwrap().permissions();
    perm.set_readonly(true);
    fs::set_permissions(&f, perm).unwrap();
    let places = Drives(w.root.clone());
    let o = ops(&w);
    let m = mover(&w, &places, &o);
    let info = m.start(&req(&w, true), |_, _, _| {}).unwrap();
    assert_eq!(fs::read(w.dest.join("readme.txt")).unwrap(), b"hello");
    m.move_back(&info.id, |_, _, _| {}).unwrap();
    assert_eq!(fs::read(&f).unwrap(), b"hello");
}

/// RISK 10: recovery deletes the new place only if it still is Rhizome's copy.
#[test]
fn recovery_keeps_something_new_at_the_new_place() {
    let w = world();
    let before = snapshot(&w.app);
    crash_with(
        &w,
        T {
            crash_after_rename: Some(1),
            ..ops(&w)
        },
        true,
    );
    // The person installs the app again at the new place before Finish safely.
    fs::write(w.dest.join("settings.ini"), b"fresh install").unwrap();
    let (places, o) = (Drives(w.root.clone()), ops(&w));
    let m = mover(&w, &places, &o);
    let id = m.moves()[0].id.clone();
    let said = m.recover(&id).unwrap();
    assert!(said.contains("kept"), "{said}");
    assert_eq!(
        fs::read(w.dest.join("settings.ini")).unwrap(),
        b"fresh install"
    );
    assert_eq!(snapshot(&w.app), before);
}
