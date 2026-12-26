//! Remove (move into holding), restore, empty. See the crate documentation for the rules.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::json;

use crate::check::{self, inside, look, same_key};
use crate::journal::{self, Line, Record};
use crate::ops::{self, Ops};
use crate::places::{drive_of, Guard, Places};

const DAY: i64 = 86_400;
/// Seconds of slack when comparing change times (file systems round them).
const TIME_SLACK: i64 = 2;

/// Which group an item is in, and the person's consent for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Group {
    /// A finding DiskCleaner marks Safe.
    Safe,
    /// A finding marked Probably safe; `checked` is the person's tick for this item.
    ProbablySafe {
        /// Ticked "I checked this".
        checked: bool,
    },
    /// Something the person picked themselves; `understood` is "I understand these are my own
    /// files".
    YourCall {
        /// Confirmed.
        understood: bool,
    },
}

impl Group {
    fn id(self) -> &'static str {
        match self {
            Group::Safe => "safe",
            Group::ProbablySafe { .. } => "probably_safe",
            Group::YourCall { .. } => "your_call",
        }
    }
}

/// Something to remove.
#[derive(Debug, Clone)]
pub struct Item {
    /// Full path, as the scan saw it.
    pub path: PathBuf,
    /// Group and consent.
    pub group: Group,
    /// Short title (for the record and the log).
    pub title: String,
    /// Reason id.
    pub reason: String,
    /// Its latest change when it was scanned (Unix seconds; 0 unknown). For "your call" items,
    /// anything newer means it changed since the scan, and it is skipped.
    pub newest_at_scan: i64,
    /// Set for a finding of an "older than N days" rule: only files last changed at least this
    /// many days ago move, judged on the disk right before each one moves. Newer files, and files
    /// whose time cannot be read, stay where they are (D157).
    pub older_than_days: Option<u32>,
    /// Files (or folders) inside that must stay where they are, whatever their age: a rule says
    /// not to touch them. The rest moves file by file around them.
    pub keep: Vec<PathBuf>,
}

/// Which files of an item go and which stay: too new for its rule, or not to be touched.
struct Goes {
    /// Files changed after this (Unix seconds) stay.
    limit: Option<i64>,
    /// Paths (as [`same_key`]) that stay, with everything in them.
    keep: Vec<String>,
}

impl Goes {
    fn of(item: &Item) -> Self {
        Self {
            limit: item.older_than_days.map(age_limit),
            keep: item.keep.iter().map(|p| same_key(p)).collect(),
        }
    }

    /// Does all of it go, whatever is inside?
    fn all(&self) -> bool {
        self.limit.is_none() && self.keep.is_empty()
    }

    /// Is it one of the things that stay, or inside one?
    fn keeps(&self, path: &Path) -> bool {
        if self.keep.is_empty() {
            return false;
        }
        let key = same_key(path);
        self.keep.iter().any(|k| {
            key.strip_prefix(k.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '\\']))
        })
    }

    /// The size of this file if it goes, read from the disk now.
    fn size(&self, file: &Path) -> Option<u64> {
        if self.keeps(file) {
            return None;
        }
        match self.limit {
            Some(limit) => check::old_file(file, limit),
            None => std::fs::symlink_metadata(file).ok().map(|m| m.len()),
        }
    }
}

/// Something that was not removed (or not completely), and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Skipped {
    /// The item.
    pub path: PathBuf,
    /// Plain-language reason.
    pub why: String,
}

/// Where a held item stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum State {
    /// In the holding folder; can be restored.
    Held,
    /// Moved back.
    Restored {
        /// Where it went (the original place, or "... (restored)").
        to: PathBuf,
    },
    /// Deleted for good.
    Emptied,
}

/// An item of a cleanup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HeldItem {
    /// The holding folder it is in.
    pub root: PathBuf,
    /// Its number in the cleanup (per holding folder).
    pub n: u32,
    /// What it was.
    #[serde(flatten)]
    pub record: Record,
    /// Where it stands.
    #[serde(flatten)]
    pub state: State,
    /// Moved file by file because some files were in use: the files that moved (relative).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub only_files: Option<Vec<String>>,
    /// Deleting it for good stopped part-way: some of it is gone, this is what is left.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub partly_deleted: bool,
}

/// One cleanup: everything removed in one go.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Cleanup {
    /// Id (also the folder name in each holding folder).
    pub id: String,
    /// When it was made (Unix seconds). 0 when its journal lost the start record: such a
    /// cleanup is never emptied automatically.
    pub created: i64,
    /// How many days the person was told it is kept (none: an older removal).
    pub keep_days: Option<u32>,
    /// It holds something Rhizome cannot put back itself (its place is protected since, or its
    /// drive has another letter), so it is never deleted automatically (D163).
    pub never_expires: bool,
    /// Its items.
    pub items: Vec<HeldItem>,
}

impl Cleanup {
    /// Bytes still held.
    #[must_use]
    pub fn held_bytes(&self) -> u64 {
        self.items
            .iter()
            .filter(|i| i.state == State::Held)
            .map(|i| i.record.bytes)
            .sum()
    }
}

/// The result of removing.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Outcome {
    /// The cleanup id (empty if nothing moved).
    pub id: String,
    /// What is now held.
    pub held: Vec<HeldItem>,
    /// What was not moved, or not completely.
    pub skipped: Vec<Skipped>,
}

/// The result of restoring.
#[derive(Debug, Clone, Default, Serialize)]
pub struct Restored {
    /// (original place, where it went).
    pub back: Vec<(PathBuf, PathBuf)>,
    /// (its old place, where it is now) of each item, or file of an item that was moved file by
    /// file, that came back under another name because something newer has the old one.
    pub renamed: Vec<(PathBuf, PathBuf)>,
    /// What could not be restored, and notes.
    pub problems: Vec<Skipped>,
}

/// The engine. Everything that changes the disk goes through `ops`.
pub struct Engine<'a> {
    data_dir: PathBuf,
    places: &'a dyn Places,
    guard: &'a dyn Guard,
    ops: &'a dyn Ops,
}

/// Removals started by this process so far (part of each cleanup's name).
static REMOVALS_MADE: AtomicU32 = AtomicU32::new(0);

pub(crate) fn now() -> (i64, u32) {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or((0, 0), |d| {
            (i64::try_from(d.as_secs()).unwrap_or(0), d.subsec_millis())
        })
}

pub(crate) fn plain(e: &io::Error) -> String {
    match e.raw_os_error() {
        // Windows: access denied, sharing violation, lock violation.
        Some(5) if cfg!(windows) => {
            "access denied: it needs administrator rights, or something in it is in use".to_owned()
        }
        Some(32 | 33) if cfg!(windows) => "it is in use by a program".to_owned(),
        // Windows ERROR_NOT_SAME_DEVICE, Unix EXDEV.
        Some(17) if cfg!(windows) => "it is on another drive than its holding folder".to_owned(),
        Some(18) if !cfg!(windows) => "it is on another drive than its holding folder".to_owned(),
        Some(112 | 39) if cfg!(windows) => "the drive is full".to_owned(),
        _ => match e.kind() {
            io::ErrorKind::PermissionDenied => {
                "access denied: it needs administrator rights, or it is in use".to_owned()
            }
            io::ErrorKind::NotFound => "it is not there any more".to_owned(),
            io::ErrorKind::StorageFull => "the drive is full".to_owned(),
            _ => format!("it could not be moved ({e})"),
        },
    }
}

/// Is this path on a drive of this PC? A journal is only trusted to name such places: just looking
/// at a network path makes Windows sign in to that server (D163).
fn on_a_drive(path: &Path) -> bool {
    if cfg!(windows) {
        drive_of(path).is_some()
    } else {
        path.is_absolute()
    }
}

/// Does this path from a journal stay inside the item it belongs to (no `..`, no full path)?
fn stays_inside(rel: &str) -> bool {
    !rel.is_empty()
        && Path::new(rel)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

/// What moving a folder's files one by one did.
#[derive(Default)]
struct Moved {
    /// The files that moved (relative to the folder).
    files: Vec<String>,
    /// Their bytes.
    bytes: u64,
    /// How many should have moved but could not.
    left: usize,
    /// Why, when it was the journal and not the files (a full drive, for example).
    why: Option<String>,
}

/// How many files of a folder are announced in the journal at once when they move one by one.
const SPLIT_BATCH: usize = 256;

/// Files last changed at this time (Unix seconds) or before are at least `days` old now.
fn age_limit(days: u32) -> i64 {
    now().0.saturating_sub(i64::from(days).saturating_mul(DAY))
}

/// Errors after which moving the files one by one may still work (something inside is in use).
fn worth_splitting(e: &io::Error) -> bool {
    matches!(e.raw_os_error(), Some(5 | 32 | 33) if cfg!(windows))
        || e.kind() == io::ErrorKind::PermissionDenied
        || e.kind() == io::ErrorKind::ResourceBusy
}

/// A free name next to `wanted`: itself, or "name (restored).ext", "name (restored 2).ext", ...
fn free_name(wanted: &Path) -> PathBuf {
    if std::fs::symlink_metadata(wanted).is_err() {
        return wanted.to_path_buf();
    }
    let parent = wanted.parent().unwrap_or_else(|| Path::new(""));
    let name = wanted
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (stem, ext) = match name.rfind('.') {
        Some(dot) if dot > 0 => (name[..dot].to_owned(), name[dot..].to_owned()),
        _ => (name.clone(), String::new()),
    };
    for k in 1..10_000 {
        let label = if k == 1 {
            "restored".to_owned()
        } else {
            format!("restored {k}")
        };
        let candidate = parent.join(format!("{stem} ({label}){ext}"));
        if std::fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
    }
    parent.join(format!("{stem} (restored {}){ext}", now().0))
}

/// One cleanup's part in one holding folder, read back.
struct Part {
    /// When it started (0 unknown).
    created: i64,
    /// How many days the person was told it is kept.
    keep_days: Option<u32>,
    /// Items that were held (in any state since).
    items: Vec<HeldItem>,
    /// Every item number the journal announced (held or not): the only slots `items\<n>` that
    /// may exist in the holding folder.
    known: BTreeSet<u32>,
}

/// The link that stands where a cleanup's own folder, its journal or its `items` folder should be,
/// if there is one. Looks at those names only, outermost first, never at what is behind a link.
fn link_in_part(root: &Path, id: &str) -> Option<PathBuf> {
    let dir = root.join(id);
    if check::link_above(&dir) {
        return None; // the holding folder itself: `missing_roots` reports that one
    }
    let (journal, items) = (dir.join("journal.jsonl"), dir.join("items"));
    [dir, journal, items]
        .into_iter()
        .find(|p| std::fs::symlink_metadata(p).is_ok_and(|m| check::is_link(&m)))
}

/// Is a cleanup that started at `created` past its time at `now_secs`? Never before the time the
/// person was told, and never when the start is unknown (0) or later than now (a wrong clock).
fn time_is_over(created: i64, keep_days: Option<u32>, days: u32, now_secs: i64) -> bool {
    created > 0
        && created <= now_secs
        && created <= now_secs - i64::from(keep_days.unwrap_or(0).max(days)) * DAY
}

/// One cleanup's part in one holding folder, read from its journal (and, for steps the journal
/// does not finish, from the disk).
fn read_part(root: &Path, id: &str) -> Option<Part> {
    let dir = root.join(id);
    let journal_path = dir.join("journal.jsonl");
    // Links are not followed, not even for looking (D163).
    if check::link_above(&journal_path) || link_in_part(root, id).is_some() {
        return None;
    }
    let lines = journal::read(&journal_path);
    if lines.is_empty() {
        return None;
    }
    let mut created = 0;
    let mut keep = None;
    let mut records: BTreeMap<u32, Record> = BTreeMap::new();
    let mut whole: BTreeMap<u32, bool> = BTreeMap::new(); // n -> moved in one step (true) / failed (false)
    let mut split: BTreeMap<u32, (Vec<String>, Vec<String>)> = BTreeMap::new(); // moved files, pending files
    let mut sizes: BTreeMap<u32, Option<u64>> = BTreeMap::new(); // their sizes together (None: not all known)
    let mut restore: BTreeMap<u32, (PathBuf, bool)> = BTreeMap::new(); // target, done
    let mut files_back: BTreeMap<u32, BTreeSet<String>> = BTreeMap::new();
    let mut empty: Option<bool> = None; // started, finished
    for line in lines {
        match line {
            Line::Start { time, keep_days } => {
                created = time;
                keep = keep_days;
            }
            Line::Hold { n, mut record } => {
                // Held things are only ever in their own numbered place in this holding folder,
                // under their own name, whatever the journal says: someone else may have written
                // it (D163).
                let name = record.original.file_name().map(ToOwned::to_owned);
                if let Some(name) = name.filter(|_| on_a_drive(&record.original)) {
                    record.held = dir.join("items").join(n.to_string()).join(name);
                    records.insert(n, record);
                }
            }
            Line::Held { n } => {
                whole.insert(n, true);
            }
            Line::Failed { n, .. } => {
                whole.entry(n).or_insert(false);
            }
            Line::Split { n } => {
                split.entry(n).or_default();
            }
            Line::File { n, rel } if stays_inside(&rel) => {
                split.entry(n).or_default().1.push(rel);
            }
            Line::FileHeld { n, rel, bytes } if stays_inside(&rel) => {
                let sum = sizes.entry(n).or_insert(Some(0));
                *sum = sum.zip(bytes).map(|(a, b)| a + b);
                let s = split.entry(n).or_default();
                s.1.retain(|p| *p != rel);
                s.0.push(rel);
            }
            Line::File { .. } | Line::FileHeld { .. } => {}
            Line::Restore { n, to } if on_a_drive(&to) => {
                restore.insert(n, (to, false));
            }
            Line::FileRestored { n, rel } => {
                files_back.entry(n).or_default().insert(rel);
            }
            Line::Restored { n, to } if on_a_drive(&to) => {
                restore.insert(n, (to, true));
            }
            Line::Restore { .. } | Line::Restored { .. } => {}
            Line::Empty { .. } => {
                if empty != Some(true) {
                    empty = Some(false);
                }
            }
            Line::Emptied { .. } => empty = Some(true),
        }
    }
    let exists = check::is_there;
    let emptied = match empty {
        Some(true) => true,
        Some(false) => !exists(&dir.join("items")),
        None => false,
    };
    let known: BTreeSet<u32> = records.keys().copied().collect();
    let mut items = Vec::new();
    for (n, mut record) in records {
        if check::link_above(&record.held) {
            continue; // its numbered place is a link now: whatever is there is not ours
        }
        let (held, mut only_files) = if let Some((mut files, pending)) = split.remove(&n) {
            // A file announced but not marked moved (a crash, a lost line) is judged by the disk.
            let mut sum = sizes.remove(&n).unwrap_or(Some(0));
            for rel in pending {
                let file = record.held.join(&rel);
                if exists(&file) {
                    sum = sum.map(|s| s + check::size_now(&file).0);
                    files.push(rel);
                }
            }
            // What moved, not what was meant to move (some may have been in use and stayed).
            if let Some(sum) = sum {
                record.bytes = sum;
                record.files = files.len() as u64;
            }
            (!files.is_empty(), Some(files))
        } else {
            match whole.get(&n) {
                Some(true) => (true, None),
                Some(false) => (false, None),
                // Announced but not finished: where is it now? (A rename is all or nothing.)
                None => (exists(&record.held), None),
            }
        };
        if !held {
            continue;
        }
        let mut partly_deleted = false;
        let state = match (restore.get(&n), only_files.as_mut()) {
            (Some((to, true)), _) => State::Restored { to: to.clone() },
            // A split item part-way back. The files not marked back are still held, or back (a
            // crash came before the mark), or gone (deleted for good, or lost): the disk says.
            (Some((to, false)), Some(files)) => {
                let marked = files_back.get(&n);
                files.retain(|rel| !marked.is_some_and(|b| b.contains(rel)));
                let not_held = |rel: &String| !exists(&record.held.join(rel));
                let deleting = emptied || empty.is_some();
                let nothing_held = files.iter().all(not_held);
                if nothing_held && !files.is_empty() && deleting {
                    // Some came back earlier; the rest was deleted for good.
                    State::Emptied
                } else {
                    partly_deleted = deleting && files.iter().any(not_held);
                    files.retain(|rel| !not_held(rel) || !exists(&to.join(rel)));
                    (record.bytes, record.files) = check::size_now(&record.held);
                    if files.is_empty() && record.files == 0 {
                        State::Restored { to: to.clone() }
                    } else {
                        State::Held
                    }
                }
            }
            // Once deleting for good has started, a folder at its old place proves nothing: its
            // app may have made a new one.
            (Some((to, false)), None) if empty.is_none() && exists(to) && !exists(&record.held) => {
                State::Restored { to: to.clone() }
            }
            _ if emptied => State::Emptied,
            // Emptying started but stopped part-way: what is gone is gone.
            _ if empty.is_some() && !exists(&record.held) => State::Emptied,
            _ => State::Held,
        };
        // Emptying stopped part-way: count what is still there.
        if state == State::Held && empty.is_some() {
            let now = check::size_now(&record.held);
            partly_deleted |= now != (record.bytes, record.files);
            (record.bytes, record.files) = now;
            if let Some(files) = only_files.as_mut() {
                files.retain(|rel| exists(&record.held.join(rel)));
            }
        }
        items.push(HeldItem {
            root: root.to_path_buf(),
            n,
            record,
            state,
            only_files,
            partly_deleted,
        });
    }
    Some(Part {
        created,
        keep_days: keep,
        items,
        known,
    })
}

/// Items with the outer ones first, so an item inside one that already moved is moved with it
/// (and not on its own, which would split it in two on restore).
fn outer_first(items: &[Item]) -> Vec<&Item> {
    let mut v: Vec<&Item> = items.iter().collect();
    v.sort_by_key(|i| i.path.components().count());
    v
}

const BUSY: &str = "another removal, restore or emptying is running; try again when it is done";
/// The folder an item would go back into is not where it says (restore side).
const PLACE_MOVED: &str =
    "its folder is now a link or cannot be found; restore it by hand from the holding folder";
/// The holding folder (or a slot in it) is not where it says (remove side).
const HOLDING_MOVED: &str =
    "its holding folder is a link or is not where it should be; nothing was moved";

/// Someone else on this PC could change what is in the holding folder.
const HOLDING_NOT_PRIVATE: &str =
    "its holding folder cannot be made private to you; nothing was moved";

/// Is `path` a real folder (not a link) whose real location is the path itself?
pub(crate) fn is_real_dir(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !check::is_link(&m))
        && std::fs::canonicalize(path).is_ok_and(|real| same_key(&real) == same_key(path))
}

impl<'a> Engine<'a> {
    /// An engine keeping its list of holding folders and its log in `data_dir`.
    #[must_use]
    pub fn new(
        data_dir: PathBuf,
        places: &'a dyn Places,
        guard: &'a dyn Guard,
        ops: &'a dyn Ops,
    ) -> Self {
        Self {
            data_dir,
            places,
            guard,
            ops,
        }
    }

    /// Rhizome's data folder.
    pub(crate) fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// Where held items go.
    pub(crate) fn places(&self) -> &dyn Places {
        self.places
    }

    /// The protected list.
    pub(crate) fn guard(&self) -> &dyn Guard {
        self.guard
    }

    pub(crate) fn roots_file(&self) -> PathBuf {
        self.data_dir.join("holding-roots.txt")
    }

    /// Only one removal, restore or emptying at a time, also across two DiskCleaner windows.
    pub(crate) fn lock(&self) -> Result<File, String> {
        self.ops
            .create_dir_all(&self.data_dir)
            .map_err(|e| format!("Rhizome's data folder cannot be used: {}", plain(&e)))?;
        match ops::try_lock(&self.data_dir.join("cleaning.lock")) {
            Ok(Some(f)) => Ok(f),
            Ok(None) => Err(BUSY.to_owned()),
            Err(e) => Err(format!("the lock file cannot be used: {}", plain(&e))),
        }
    }

    /// The holding folders used so far.
    #[must_use]
    pub fn roots(&self) -> Vec<PathBuf> {
        let text = std::fs::read_to_string(self.roots_file()).unwrap_or_default();
        let mut seen: Vec<PathBuf> = Vec::new();
        for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
            let p = PathBuf::from(line);
            if !seen.iter().any(|s| same_key(s) == same_key(&p)) {
                seen.push(p);
            }
        }
        seen
    }

    pub(crate) fn log(&self, action: &str, path: &Path, bytes: u64, why: &str) {
        let _ = self.ops.create_dir_all(&self.data_dir);
        let line =
            json!({ "time": now().0, "action": action, "path": path, "bytes": bytes, "why": why });
        let _ = self
            .ops
            .append_line(&self.data_dir.join("cleaning-log.jsonl"), &line.to_string());
    }

    /// Is `path` (or something inside it) a holding folder or DiskCleaner's data folder?
    pub(crate) fn touches_our_folders(&self, path: &Path, root: Option<&Path>) -> bool {
        let mut ours: Vec<PathBuf> = self.roots();
        ours.push(self.data_dir.clone());
        if let Some(r) = root {
            ours.push(r.to_path_buf());
        }
        ours.iter().any(|o| inside(path, o) || inside(o, path))
    }

    /// Make `dir` (and missing folders above it) only after checking that the nearest folder
    /// that exists is where it says it is: nothing is ever made inside a link's target. `why`
    /// is the reason given when the folder is not where it says.
    pub(crate) fn safe_dir(&self, dir: &Path, why: &str) -> Result<(), String> {
        let mut probe = dir.to_path_buf();
        loop {
            match std::fs::symlink_metadata(&probe) {
                Ok(m) if check::is_link(&m) || !m.is_dir() => return Err(why.into()),
                Ok(_) => break,
                Err(_) => {
                    if !probe.pop() {
                        return Err(why.into());
                    }
                }
            }
        }
        if !is_real_dir(&probe) {
            return Err(why.into());
        }
        self.ops
            .create_dir_all(dir)
            .map_err(|e| format!("its folder could not be made: {}", plain(&e)))?;
        if !is_real_dir(dir) {
            return Err(why.into());
        }
        Ok(())
    }

    /// Why an item may not move now (consent, protection, links, changes, age), or its facts,
    /// which count only the files that go.
    fn vet(&self, item: &Item, goes: &Goes) -> Result<(check::Facts, PathBuf), String> {
        match item.group {
            Group::ProbablySafe { checked: false } => {
                return Err("it is Probably safe and was not ticked as checked".into())
            }
            Group::YourCall { understood: false } => {
                return Err("removing your own files was not confirmed".into())
            }
            _ => {}
        }
        if let Some(why) = self.guard.refuse(&item.path) {
            return Err(why);
        }
        if let Group::YourCall { .. } = item.group {
            if let Some(why) = self.guard.refuse_own(&item.path) {
                return Err(why);
            }
        }
        let root = self.places.holding_root(&item.path).ok_or(
            "there is no holding folder for this drive (network drives are not used for removing)",
        )?;
        if self.touches_our_folders(&item.path, Some(&root)) {
            return Err("it is (or holds) Rhizome's own holding or data folder".into());
        }
        // What stays where it is does not stop the rest (it is not taken along).
        let mut facts = check::look_guarded(&item.path, &|p| {
            (!goes.keeps(p))
                .then(|| self.guard.refuse_inside(p))
                .flatten()
        })?;
        // Your own files must be as you saw them. Leftovers of an app must not have been used
        // since the scan (the app may have been installed again). Caches change all the time;
        // their rule is what counts.
        let your_call = matches!(item.group, Group::YourCall { .. });
        if (your_call || item.reason.starts_with("leftover_"))
            && item.newest_at_scan > 0
            && facts.newest > item.newest_at_scan + TIME_SLACK
        {
            return Err(if your_call {
                "it changed after the scan; scan again and check it".into()
            } else {
                "it changed after the scan (its app may be in use again); scan again and check it"
                    .into()
            });
        }
        if !goes.all() {
            let going: Vec<u64> = if facts.is_dir {
                check::files_inside(&item.path)
                    .iter()
                    .filter_map(|rel| goes.size(&item.path.join(rel)))
                    .collect()
            } else {
                goes.size(&item.path).into_iter().collect()
            };
            if going.is_empty() {
                return Err(match item.older_than_days {
                    Some(days) if facts.is_dir => {
                        format!("nothing in it is older than {days} days now")
                    }
                    Some(days) => format!(
                        "it is not older than {days} days; only older files are removed here"
                    ),
                    None => "what is in it must stay".to_owned(),
                });
            }
            facts.files = going.len() as u64;
            facts.bytes = going.iter().sum();
        }
        Ok((facts, root))
    }

    /// Remove `items`: each is checked again, then moved into the holding folder of its drive.
    /// Items inside another item are moved with it. `progress` is called after each item with
    /// (done, total).
    pub fn remove(&self, items: &[Item], progress: impl FnMut(usize, usize)) -> Outcome {
        self.remove_for(items, None, progress)
    }

    /// [`Engine::remove`], recording how many days the person was told it is kept: it is never
    /// emptied automatically before that, even if the setting is lowered later.
    pub fn remove_for(
        &self,
        items: &[Item],
        keep_days: Option<u32>,
        mut progress: impl FnMut(usize, usize),
    ) -> Outcome {
        let mut out = Outcome::default();
        let _lock = match self.lock() {
            Ok(l) => l,
            Err(why) => {
                out.skipped = items
                    .iter()
                    .map(|i| Skipped {
                        path: i.path.clone(),
                        why: why.clone(),
                    })
                    .collect();
                return out;
            }
        };
        let order: std::collections::HashMap<&Path, usize> = items
            .iter()
            .enumerate()
            .rev()
            .map(|(k, i)| (i.path.as_path(), k))
            .collect();
        let items = outer_first(items);
        let (secs, millis) = now();
        // Unique even for two windows in the same millisecond (the process number), and for two
        // removals by one window in the same millisecond (its count of removals): a cleanup never
        // shares its holding folder or its journal with another one (D154).
        let made = REMOVALS_MADE.fetch_add(1, Ordering::Relaxed);
        let id = format!("{secs:012}-{millis:03}-{made:04}-{}", std::process::id());
        let mut started: Vec<PathBuf> = Vec::new();
        let mut next: BTreeMap<String, u32> = BTreeMap::new();
        for (k, item) in items.iter().enumerate() {
            progress(k, items.len());
            let skip = |out: &mut Outcome, why: String| {
                self.log("skipped", &item.path, 0, &why);
                out.skipped.push(Skipped {
                    path: item.path.clone(),
                    why,
                });
            };
            if let Some(outer) = out
                .held
                .iter()
                .find(|h| inside(&item.path, &h.record.original))
            {
                // Moved with the item it is in. If that one moved only partly (files in use)
                // and this one is still here, say so rather than report nothing.
                let still_here = || match std::fs::symlink_metadata(&item.path) {
                    Ok(m) if m.is_dir() => !check::files_inside(&item.path).is_empty(),
                    Ok(_) => true,
                    Err(_) => false,
                };
                if outer.only_files.is_some() && still_here() {
                    let why = format!(
                        "it is inside {}, which moved only partly (files in use, or too new); scan again",
                        outer.record.original.display()
                    );
                    skip(&mut out, why);
                }
                continue;
            }
            let goes = Goes::of(item);
            let (facts, root) = match self.vet(item, &goes) {
                Ok(v) => v,
                Err(why) => {
                    skip(&mut out, why);
                    continue;
                }
            };
            let dir = root.join(&id);
            let journal_path = dir.join("journal.jsonl");
            if !started.iter().any(|r| same_key(r) == same_key(&root)) {
                let prepare = |e: io::Error| {
                    format!("its holding folder could not be prepared: {}", plain(&e))
                };
                // The holding folder and everything down to the slot must be real folders where
                // they say they are: nothing is ever moved into a link's target.
                let begun = self
                    .safe_dir(&root, HOLDING_MOVED)
                    .and_then(|()| {
                        // Hidden and owner-only, every time: an existing holding folder may have
                        // been made by someone else, who could then swap what is held. If it
                        // cannot be made private, nothing goes into it (D163).
                        self.ops
                            .protect_dir(&root)
                            .map_err(|e| format!("{HOLDING_NOT_PRIVATE} ({e})"))
                    })
                    .and_then(|()| self.safe_dir(&dir.join("items"), HOLDING_MOVED))
                    .and_then(|()| {
                        self.ops
                            .append_line(
                                &journal_path,
                                &journal::text(&Line::Start {
                                    time: secs,
                                    keep_days,
                                }),
                            )
                            .map_err(prepare)
                    })
                    .and_then(|()| self.ops.create_dir_all(&self.data_dir).map_err(prepare))
                    .and_then(|()| {
                        self.ops
                            .append_line(&self.roots_file(), &root.to_string_lossy())
                            .map_err(prepare)
                    });
                if let Err(why) = begun {
                    skip(&mut out, why);
                    continue;
                }
                started.push(root.clone());
            }
            let n = {
                let c = next.entry(same_key(&root)).or_insert(0);
                *c += 1;
                *c
            };
            let name = item
                .path
                .file_name()
                .map(|s| s.to_os_string())
                .unwrap_or_default();
            let slot = dir.join("items").join(n.to_string());
            let held = slot.join(&name);
            let record = Record {
                original: item.path.clone(),
                held: held.clone(),
                is_dir: facts.is_dir,
                bytes: facts.bytes,
                files: facts.files,
                group: item.group.id().to_owned(),
                title: item.title.clone(),
                reason: item.reason.clone(),
            };
            let announce = self.safe_dir(&slot, HOLDING_MOVED).and_then(|()| {
                self.ops
                    .append_line(
                        &journal_path,
                        &journal::text(&Line::Hold {
                            n,
                            record: record.clone(),
                        }),
                    )
                    .map_err(|e| format!("the journal could not be written: {}", plain(&e)))
            });
            if let Err(why) = announce {
                // Nothing moved: without its journal line, the move is not attempted.
                skip(&mut out, why);
                continue;
            }
            // The slot is checked once more right before the move (it was made a moment ago;
            // someone may have swapped it for a link since).
            if !is_real_dir(&slot) {
                let _ = self.ops.append_line(
                    &journal_path,
                    &journal::text(&Line::Failed {
                        n,
                        why: HOLDING_MOVED.to_owned(),
                    }),
                );
                skip(&mut out, HOLDING_MOVED.to_owned());
                continue;
            }
            // A single file's age is read once more right before its move: it may have been saved
            // again while the holding folder and the journal were prepared.
            if let (Some(days), false) = (item.older_than_days, facts.is_dir) {
                if goes.size(&item.path).is_none() {
                    let why = format!("it changed just now, so it is not older than {days} days");
                    let _ = self.ops.append_line(
                        &journal_path,
                        &journal::text(&Line::Failed {
                            n,
                            why: why.clone(),
                        }),
                    );
                    skip(&mut out, why);
                    continue;
                }
            }
            // A folder where some files stay never moves in one piece: that would take them along
            // (D157). The files that go move one by one instead (`None`: not tried).
            let whole = if facts.is_dir && !goes.all() {
                Err(None)
            } else {
                self.ops.rename(&item.path, &held).map_err(Some)
            };
            let why_not = |e: Option<&io::Error>| {
                e.map_or_else(|| "its files are in use or locked".to_owned(), plain)
            };
            // If a line after a move cannot be written, the move is read back from the disk.
            match whole {
                Ok(()) => {
                    let _ = self
                        .ops
                        .append_line(&journal_path, &journal::text(&Line::Held { n }));
                    self.log("removed", &item.path, facts.bytes, "");
                    out.held.push(HeldItem {
                        root: root.clone(),
                        n,
                        record,
                        state: State::Held,
                        only_files: None,
                        partly_deleted: false,
                    });
                }
                Err(e) if facts.is_dir && e.as_ref().is_none_or(worth_splitting) => {
                    let Moved {
                        files: moved,
                        bytes,
                        left,
                        why: trouble,
                    } = self.split(&journal_path, n, &item.path, &held, &goes);
                    if moved.is_empty() {
                        let why = trouble.unwrap_or_else(|| why_not(e.as_ref()));
                        let _ = self.ops.append_line(
                            &journal_path,
                            &journal::text(&Line::Failed {
                                n,
                                why: why.clone(),
                            }),
                        );
                        skip(&mut out, why);
                    } else {
                        let mut record = record;
                        record.bytes = bytes;
                        record.files = moved.len() as u64;
                        if left > 0 {
                            skip(&mut out, match (trouble, item.older_than_days) {
                                (Some(why), _) => format!("{left} files inside stayed: {why}; the rest was removed"),
                                (None, None) => format!("{left} files inside were in use or locked and stayed; the rest was removed"),
                                (None, Some(days)) => format!(
                                    "{left} {} older than {days} days {} in use or locked and stayed; the other old files were removed",
                                    if left == 1 { "file" } else { "files" },
                                    if left == 1 { "was" } else { "were" },
                                ),
                            });
                        }
                        self.log(
                            "removed",
                            &item.path,
                            bytes,
                            if left > 0 {
                                "partly: files in use stayed"
                            } else {
                                ""
                            },
                        );
                        out.held.push(HeldItem {
                            root: root.clone(),
                            n,
                            record,
                            state: State::Held,
                            only_files: Some(moved),
                            partly_deleted: false,
                        });
                    }
                }
                Err(e) => {
                    let why = why_not(e.as_ref());
                    let _ = self.ops.append_line(
                        &journal_path,
                        &journal::text(&Line::Failed {
                            n,
                            why: why.clone(),
                        }),
                    );
                    skip(&mut out, why);
                }
            }
        }
        progress(items.len(), items.len());
        // Results in the order the items were given.
        let at = |p: &Path| order.get(p).copied().unwrap_or(usize::MAX);
        out.skipped.sort_by_key(|s| at(&s.path));
        out.held.sort_by_key(|h| at(&h.record.original));
        if !out.held.is_empty() {
            out.id = id;
        }
        out
    }

    /// Move a folder's files one by one (some are in use, or some must stay). Whether a file goes
    /// is read again right before it moves; those that stay are not counted.
    fn split(&self, journal_path: &Path, n: u32, from: &Path, to: &Path, goes: &Goes) -> Moved {
        let mut out = Moved::default();
        let no_journal =
            |e: io::Error| Some(format!("the journal could not be written: {}", plain(&e)));
        if let Err(e) = self
            .ops
            .append_line(journal_path, &journal::text(&Line::Split { n }))
        {
            out.why = no_journal(e);
            return out;
        }
        let size = |rel: &Path| {
            if goes.all() {
                // Nothing stays: a file that cannot be read is tried, and reported if it fails.
                Some(std::fs::symlink_metadata(from.join(rel)).map_or(0, |m| m.len()))
            } else {
                goes.size(&from.join(rel))
            }
        };
        let going: Vec<PathBuf> = check::files_inside(from)
            .into_iter()
            .filter(|rel| size(rel).is_some())
            .collect();
        // Each journal write waits for the disk, so files are announced and marked moved in
        // batches: one by one, a Temp folder of some thousand files takes minutes. After a crash
        // the files of the last batch are judged by the disk (`read_part`).
        for batch in going.chunks(SPLIT_BATCH) {
            let mut ready = Vec::with_capacity(batch.len());
            for rel in batch {
                // A name that is not text cannot be written down, so it could not be found again
                // to put it back: it stays.
                let Some(rel_text) = rel.to_str() else {
                    out.left += 1;
                    continue;
                };
                let target = to.join(rel);
                match target
                    .parent()
                    .map_or(Ok(()), |p| self.ops.create_dir_all(p))
                {
                    Ok(()) => ready.push((rel, rel_text.to_owned(), target)),
                    Err(_) => out.left += 1,
                }
            }
            let announce: Vec<String> = ready
                .iter()
                .map(|(_, rel, _)| {
                    journal::text(&Line::File {
                        n,
                        rel: rel.clone(),
                    })
                })
                .collect();
            if announce.is_empty() {
                continue;
            }
            if let Err(e) = self.ops.append_line(journal_path, &announce.join("\n")) {
                // Without its journal line, no file is moved.
                out.left += ready.len();
                out.why = no_journal(e);
                continue;
            }
            let mut done = Vec::with_capacity(ready.len());
            for (rel, rel_text, target) in ready {
                // Read once more right before the move: it may have been saved since.
                let Some(bytes) = size(rel) else {
                    continue;
                };
                match self.ops.rename(&from.join(rel), &target) {
                    Ok(()) => {
                        done.push(journal::text(&Line::FileHeld {
                            n,
                            rel: rel_text.clone(),
                            bytes: Some(bytes),
                        }));
                        out.files.push(rel_text);
                        out.bytes += bytes;
                    }
                    Err(_) => out.left += 1,
                }
            }
            if !done.is_empty() {
                let _ = self.ops.append_line(journal_path, &done.join("\n"));
            }
        }
        out
    }

    /// Holding folders used before that cannot be found or opened now (a drive that is not
    /// connected or whose letter changed, or a folder made while running as administrator). Their
    /// cleanups are not listed until they are back.
    #[must_use]
    pub fn missing_roots(&self) -> Vec<PathBuf> {
        self.roots()
            .into_iter()
            .filter(|r| check::link_above(r) || !is_real_dir(r) || std::fs::read_dir(r).is_err())
            .collect()
    }

    /// Every cleanup, newest first.
    #[must_use]
    pub fn cleanups(&self) -> Vec<Cleanup> {
        let mut by_id: BTreeMap<String, Cleanup> = BTreeMap::new();
        for root in self.roots() {
            if check::link_above(&root)
                || std::fs::symlink_metadata(&root).map_or(true, |m| check::is_link(&m))
            {
                continue;
            }
            let Ok(reader) = std::fs::read_dir(&root) else {
                continue;
            };
            for entry in reader.flatten() {
                let id = entry.file_name().to_string_lossy().into_owned();
                if let Some(part) = read_part(&root, &id) {
                    let c = by_id.entry(id.clone()).or_insert(Cleanup {
                        id,
                        created: part.created,
                        keep_days: part.keep_days,
                        never_expires: false,
                        items: Vec::new(),
                    });
                    c.keep_days = c.keep_days.max(part.keep_days);
                    c.created = c.created.max(part.created);
                    c.items.extend(part.items);
                }
            }
        }
        let mut list: Vec<Cleanup> = by_id
            .into_values()
            .filter(|c| !c.items.is_empty())
            .collect();
        for c in &mut list {
            c.never_expires = c
                .items
                .iter()
                .any(|i| i.state == State::Held && self.restore_refusal(i).is_some());
        }
        list.sort_by(|a, b| b.created.cmp(&a.created).then(b.id.cmp(&a.id)));
        list
    }

    /// Why a cleanup is not in [`Engine::cleanups`]: a link stands in its place, or there is none.
    fn not_listed(&self, id: &str) -> String {
        self.roots()
            .iter()
            .filter(|_| !id.is_empty() && !id.contains(['/', '\\', '.']))
            .find_map(|root| link_in_part(root, id))
            .map_or_else(
                || "there is no such cleanup".to_owned(),
                |link| format!("{} is a link now; nothing was changed", link.display()),
            )
    }

    /// Cleanups past their time whose `items` folder was swapped for a link: (its folder, why).
    /// They are not listed, so [`Engine::empty_expired`] would pass over them without a word.
    fn expired_but_swapped(&self, days: u32, now_secs: i64) -> Vec<(PathBuf, String)> {
        let mut out = Vec::new();
        for root in self.roots() {
            if check::link_above(&root)
                || std::fs::symlink_metadata(&root).map_or(true, |m| check::is_link(&m))
            {
                continue;
            }
            let Ok(reader) = std::fs::read_dir(&root) else {
                continue;
            };
            for entry in reader.flatten() {
                let id = entry.file_name().to_string_lossy().into_owned();
                let dir = root.join(&id);
                let items = dir.join("items");
                // Only then is the journal itself where it should be, so it can be read.
                if link_in_part(&root, &id).as_ref() != Some(&items) {
                    continue;
                }
                let lines = journal::read(&dir.join("journal.jsonl"));
                let over = lines.iter().any(|l| {
                    matches!(l, Line::Start { time, keep_days }
                        if time_is_over(*time, *keep_days, days, now_secs))
                });
                if over && !lines.iter().any(|l| matches!(l, Line::Emptied { .. })) {
                    let why = format!("{} is a link now; nothing was deleted", items.display());
                    out.push((dir, why));
                }
            }
        }
        out
    }

    /// Why an item may not be put back at its original place by DiskCleaner (it can always be
    /// moved back by hand from the holding folder).
    fn restore_refusal(&self, item: &HeldItem) -> Option<String> {
        let original = &item.record.original;
        if let (Some(a), Some(b)) = (drive_of(original), drive_of(&item.root)) {
            if a != b {
                return Some(format!(
                    "its drive is now {b}: (it was {a}:); restore it by hand from the holding folder"
                ));
            }
        }
        // Before anything looks through it: the place, or a folder above it, is a link now.
        if check::link_above(original)
            || std::fs::symlink_metadata(original).is_ok_and(|m| check::is_link(&m))
        {
            return Some(PLACE_MOVED.to_owned());
        }
        if let Some(why) = self.guard.refuse(original) {
            return Some(format!(
                "its place is protected now ({why}); restore it by hand"
            ));
        }
        if self.touches_our_folders(original, Some(&item.root)) {
            return Some("its place is inside Rhizome's own folders; restore it by hand".into());
        }
        None
    }

    /// Put held items of a cleanup back (all of them, or those `(root, n)` listed). An item whose
    /// place is taken comes back as "name (restored)"; nothing is ever replaced.
    pub fn restore(&self, id: &str, only: Option<&[(PathBuf, u32)]>) -> Restored {
        let mut out = Restored::default();
        let _lock = match self.lock() {
            Ok(l) => l,
            Err(why) => {
                out.problems.push(Skipped {
                    path: PathBuf::from(id),
                    why,
                });
                return out;
            }
        };
        let Some(cleanup) = self.cleanups().into_iter().find(|c| c.id == id) else {
            out.problems.push(Skipped {
                path: PathBuf::from(id),
                why: self.not_listed(id),
            });
            return out;
        };
        for item in cleanup.items {
            if item.state != State::Held {
                continue;
            }
            if let Some(list) = only {
                if !list
                    .iter()
                    .any(|(r, n)| *n == item.n && same_key(r) == same_key(&item.root))
                {
                    continue;
                }
            }
            let journal_path = item.root.join(id).join("journal.jsonl");
            let original = &item.record.original;
            let problem = |out: &mut Restored, why: String| {
                out.problems.push(Skipped {
                    path: original.clone(),
                    why,
                });
            };
            if let Some(why) = self.restore_refusal(&item) {
                problem(&mut out, why);
                continue;
            }
            if item.partly_deleted {
                problem(
                    &mut out,
                    "part of it was already deleted for good; only what was left can be put back"
                        .into(),
                );
            }
            if let Some(files) = &item.only_files {
                // Split items: each file goes back to its place inside the original folder.
                // Each step is recorded, so a restore that stops part-way can be finished.
                let begun_before = journal::read(&journal_path)
                    .iter()
                    .any(|l| matches!(l, Line::Restore { n, .. } if *n == item.n));
                if self
                    .ops
                    .append_line(
                        &journal_path,
                        &journal::text(&Line::Restore {
                            n: item.n,
                            to: original.clone(),
                        }),
                    )
                    .is_err()
                {
                    problem(&mut out, "the journal could not be written".into());
                    continue;
                }
                let mut left = 0usize;
                // Marked back in batches, as they were moved (`split`): a file that is back but
                // not marked is told by the disk.
                let mut back = Vec::new();
                let mark = |lines: &mut Vec<String>| {
                    if !lines.is_empty() {
                        let _ = self.ops.append_line(&journal_path, &lines.join("\n"));
                        lines.clear();
                    }
                };
                let mut here = 0usize;
                let mut lost: Vec<&String> = Vec::new();
                for rel in files {
                    let from = item.record.held.join(rel);
                    let wanted = original.join(rel);
                    if !check::is_there(&from) {
                        // Back already (an earlier try stopped before the mark), or gone. On a
                        // first try a file with its name is a new one, not this one.
                        if begun_before && check::is_there(&wanted) {
                            here += 1;
                        } else {
                            lost.push(rel);
                        }
                        continue;
                    }
                    if let Err(why) =
                        self.safe_dir(wanted.parent().unwrap_or(original), PLACE_MOVED)
                    {
                        problem(&mut out, format!("{rel}: {why}"));
                        left += 1;
                        continue;
                    }
                    let to = free_name(&wanted);
                    match self.ops.rename(&from, &to) {
                        Ok(()) => {
                            here += 1;
                            if to != wanted {
                                out.renamed.push((wanted, to));
                            }
                            back.push(journal::text(&Line::FileRestored {
                                n: item.n,
                                rel: rel.clone(),
                            }));
                            if back.len() >= SPLIT_BATCH {
                                mark(&mut back);
                            }
                        }
                        Err(e) => {
                            left += 1;
                            problem(
                                &mut out,
                                format!("{rel} could not be restored: {}", plain(&e)),
                            );
                        }
                    }
                }
                mark(&mut back);
                if let Some(first) = lost.first() {
                    problem(
                        &mut out,
                        format!(
                            "{} {} not in the holding folder any more and could not be put back ({first}{}); an antivirus or another program may have removed {}",
                            lost.len(),
                            if lost.len() == 1 { "file is" } else { "files are" },
                            if lost.len() == 1 { "" } else { ", ..." },
                            if lost.len() == 1 { "it" } else { "them" },
                        ),
                    );
                }
                // Files there that the journal does not name: an older version wrote names that
                // are not text wrongly. They must not be forgotten.
                let unnamed = check::size_now(&item.record.held).1;
                if left == 0 && unnamed > 0 {
                    problem(
                        &mut out,
                        format!(
                            "{unnamed} more in the holding folder could not be put back because of their names; move them by hand from {}",
                            item.record.held.display()
                        ),
                    );
                    continue;
                }
                if left == 0 && here > 0 {
                    let _ = self.ops.append_line(
                        &journal_path,
                        &journal::text(&Line::Restored {
                            n: item.n,
                            to: original.clone(),
                        }),
                    );
                    self.log("restored", original, item.record.bytes, "");
                    out.back.push((original.clone(), original.clone()));
                }
                continue;
            }
            match look(&item.record.held) {
                Ok(f) if f.files != item.record.files || f.bytes != item.record.bytes => problem(
                    &mut out,
                    "it changed while it was held (restored anyway)".into(),
                ),
                Ok(_) => {}
                Err(why) => {
                    problem(&mut out, format!("the held copy cannot be used: {why}"));
                    continue;
                }
            }
            // The folder it goes back into must be where it was (not a link to somewhere else);
            // checked before anything is made.
            if let Err(why) = self.safe_dir(
                original.parent().unwrap_or_else(|| Path::new("")),
                PLACE_MOVED,
            ) {
                problem(&mut out, why);
                continue;
            }
            let to = free_name(original);
            if self
                .ops
                .append_line(
                    &journal_path,
                    &journal::text(&Line::Restore {
                        n: item.n,
                        to: to.clone(),
                    }),
                )
                .is_err()
            {
                problem(&mut out, "the journal could not be written".into());
                continue;
            }
            match self.ops.rename(&item.record.held, &to) {
                Ok(()) => {
                    let _ = self.ops.append_line(
                        &journal_path,
                        &journal::text(&Line::Restored {
                            n: item.n,
                            to: to.clone(),
                        }),
                    );
                    self.log("restored", &to, item.record.bytes, "");
                    if to != *original {
                        out.renamed.push((original.clone(), to.clone()));
                    }
                    out.back.push((original.clone(), to));
                }
                Err(e) => problem(&mut out, plain(&e)),
            }
        }
        out
    }

    /// Delete a cleanup's held items for good. Only ever inside a holding folder, and only what
    /// its journal describes. Returns the bytes really freed; when some items could not be deleted
    /// (in use), the others still are, and those left stay listed. An error means nothing went.
    pub fn empty(&self, id: &str) -> Result<u64, String> {
        let _lock = self.lock()?;
        self.empty_locked(id)
    }

    fn empty_locked(&self, id: &str) -> Result<u64, String> {
        if id.is_empty() || id.contains(['/', '\\', '.']) {
            return Err("not a cleanup id".into());
        }
        let Some(cleanup) = self.cleanups().into_iter().find(|c| c.id == id) else {
            return Err(self.not_listed(id));
        };
        let mut roots: Vec<PathBuf> = cleanup.items.iter().map(|i| i.root.clone()).collect();
        roots.sort();
        roots.dedup();
        // Each drive's part on its own: trouble with one neither stops the others nor hides what
        // they freed.
        let mut freed = 0;
        let mut failed: Option<String> = None;
        for root in roots {
            let (gone, trouble) = match self.empty_part(id, &cleanup, &root) {
                Ok(done) => done,
                Err(why) => (0, Some(why)),
            };
            freed += gone;
            if gone > 0 || trouble.is_none() {
                let why = trouble.as_deref().unwrap_or("");
                self.log("emptied", &root.join(id), gone, why);
            } else if let Some(why) = &trouble {
                self.log("empty-failed", &root.join(id), 0, why);
            }
            if let Some(why) = trouble {
                failed.get_or_insert(why);
            }
        }
        match failed {
            Some(why) if freed == 0 => Err(why),
            _ => Ok(freed),
        }
    }

    /// Delete the part of a cleanup in one holding folder. Returns the bytes really freed, and
    /// what could not be deleted; an error means nothing of this part was touched.
    fn empty_part(
        &self,
        id: &str,
        cleanup: &Cleanup,
        root: &Path,
    ) -> Result<(u64, Option<String>), String> {
        let held_now = || -> u64 {
            cleanup
                .items
                .iter()
                .filter(|i| i.state == State::Held && same_key(&i.root) == same_key(root))
                .map(|i| check::size_now(&i.record.held).0)
                .sum()
        };
        let dir = root.join(id);
        let items = dir.join("items");
        // Never follow a link, never delete outside the holding folder.
        for p in [root, &dir, &items] {
            match std::fs::symlink_metadata(p) {
                Ok(m) if check::is_link(&m) => {
                    return Err(format!("{} is a link; nothing was deleted", p.display()))
                }
                Ok(_) => {}
                Err(_) if p == items => break,
                Err(e) => return Err(format!("{} cannot be read ({e})", p.display())),
            }
        }
        if std::fs::symlink_metadata(&items).is_err() {
            return Ok((0, None));
        }
        let real = |p: &Path| std::fs::canonicalize(p).ok();
        let (Some(real_root), Some(real_items)) = (real(root), real(&items)) else {
            return Err("the holding folder cannot be found; nothing was deleted".into());
        };
        if !inside(&real_items, &real_root) || same_key(&real_items) == same_key(&real_root) {
            return Err("the items are not inside the holding folder; nothing was deleted".into());
        }
        // Only slots the journal announced may be in there; anything else was never shown
        // to the person, so nothing is deleted.
        let known = read_part(root, id).map(|p| p.known).unwrap_or_default();
        let mut slots: Vec<PathBuf> = Vec::new();
        let reader = std::fs::read_dir(&items)
            .map_err(|e| format!("{} cannot be read ({e})", items.display()))?;
        for entry in reader {
            let entry = entry.map_err(|e| format!("{} cannot be read ({e})", items.display()))?;
            let path = entry.path();
            let recorded = entry
                .file_name()
                .to_str()
                .and_then(|n| n.parse::<u32>().ok())
                .is_some_and(|n| known.contains(&n));
            if !recorded {
                // An empty place holds nothing: its journal line could not be written (a full
                // drive), so nothing was moved there.
                if is_real_dir(&path)
                    && std::fs::read_dir(&path).is_ok_and(|mut d| d.next().is_none())
                {
                    continue;
                }
                return Err(format!(
                        "{} is in the holding folder but not in Rhizome's record; nothing was deleted. Look at it and move it out by hand if you need it",
                        path.display()
                    ));
            }
            slots.push(path);
        }
        let journal_path = dir.join("journal.jsonl");
        let time = now().0;
        let before = held_now();
        // A full drive must not keep the person from freeing it: the line is then written
        // once there is room again. Any other trouble with the journal stops here.
        let started = self
            .ops
            .append_line(&journal_path, &journal::text(&Line::Empty { time }));
        let written = match &started {
            Ok(()) => true,
            Err(e) if e.kind() == io::ErrorKind::StorageFull => false,
            Err(e) => {
                return Err(format!("the journal could not be written: {}", plain(e)));
            }
        };
        let mut trouble: Option<String> = None;
        let delete = |slot: &Path| -> Result<(), String> {
            // Checked again right before each deletion, on its real path.
            let m = std::fs::symlink_metadata(slot)
                .map_err(|e| format!("{} cannot be read ({e})", slot.display()))?;
            if check::is_link(&m) {
                return Err(format!("{} is a link; it was not deleted", slot.display()));
            }
            let real_slot = real(slot).ok_or("a held item cannot be found; it was not deleted")?;
            let items_now = real(&items).ok_or("the holding folder cannot be found")?;
            if same_key(&items_now) != same_key(&real_items)
                || !inside(&real_slot, &real_items)
                || same_key(&real_slot) == same_key(&real_items)
            {
                return Err(
                    "the holding folder changed while emptying; the rest was not deleted".into(),
                );
            }
            self.ops
                .remove_tree(&real_slot)
                .map_err(|e| format!("some held items could not be deleted: {}", plain(&e)))
        };
        // One item that cannot be deleted (in use) does not keep the others.
        for slot in slots {
            if let Err(why) = delete(&slot) {
                trouble.get_or_insert(why);
            }
        }
        if trouble.is_none() {
            trouble = self
                .ops
                .remove_tree(&real_items)
                .err()
                .map(|e| format!("some held items could not be deleted: {}", plain(&e)));
        }
        if !written {
            let _ = self
                .ops
                .append_line(&journal_path, &journal::text(&Line::Empty { time }));
        }
        let gone = before.saturating_sub(held_now());
        if trouble.is_none() {
            let _ = self
                .ops
                .append_line(&journal_path, &journal::text(&Line::Emptied { time }));
        }
        Ok((gone, trouble))
    }

    /// Cleanups whose retention time is over at `now_secs` and that still hold something. A
    /// cleanup with an unknown start (0) or a start after `now_secs` (the clock went back or was
    /// wrong) is never in this list, and neither is one that has not been kept for as long as the
    /// person was told when it was removed, or one with something Rhizome cannot put back itself
    /// (its place is protected since, or its drive has another letter): that is for the person.
    #[must_use]
    pub fn expired(&self, days: u32, now_secs: i64) -> Vec<Cleanup> {
        self.cleanups()
            .into_iter()
            .filter(|c| {
                time_is_over(c.created, c.keep_days, days, now_secs)
                    && c.items.iter().any(|i| i.state == State::Held)
                    && !c.never_expires
            })
            .collect()
    }

    /// Empty every cleanup in [`Engine::expired`]. Returns (id, bytes freed) for each one emptied.
    pub fn empty_expired(&self, days: u32, now_secs: i64) -> Vec<(String, u64)> {
        let Ok(_lock) = self.lock() else {
            return Vec::new();
        };
        for (folder, why) in self.expired_but_swapped(days, now_secs) {
            self.log("empty-failed", &folder, 0, &why);
        }
        self.expired(days, now_secs)
            .into_iter()
            .filter_map(|c| match self.empty_locked(&c.id) {
                Ok(bytes) => Some((c.id, bytes)),
                Err(why) => {
                    // Not shown on screen (the command returns only what was emptied), but
                    // never silent: the log says which cleanup could not be emptied and why.
                    self.log("empty-failed", Path::new(&c.id), 0, &why);
                    None
                }
            })
            .collect()
    }
}
