//! Reads the files of one computer: the newest first, and the last 30 days before everything older.

use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    thread,
};

use serde::{Deserialize, Serialize};

use crate::{
    Answer, Code, Tool, claude,
    codex::Rollout,
    find::Source,
    folder::{Folder, Place},
    lines::{self, LONGEST_LINE, Line},
};

/// More at the same time makes no disk faster.
const MOST_THREADS: usize = 8;

/// What to read, and what is known already.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Task {
    pub place: Place,
    pub sources: Vec<Source>,
    /// The first moment of the last 30 days. Files that changed since then come first.
    pub since: i64,
    pub known: HashMap<Code, Position>,
}

/// How far a file was read the last time.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Position {
    pub size: u64,
    /// When it changed, in milliseconds since 1970.
    pub changed: i64,
    pub read: u64,
    /// A one-way code of what stands right before that place.
    pub tail: Code,
    pub version: String,
    /// Rows that hold usage and that nobody can read.
    pub odd: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rollout: Option<Rollout>,
}

/// What one file said.
#[derive(Debug, Serialize, Deserialize)]
pub struct Told {
    pub file: Code,
    /// The number of its source in the task.
    pub source: usize,
    /// `None` when it couldn't be opened. The next opening tries again.
    pub position: Option<Position>,
    /// New answers of Claude Code. Those of Codex are in its position.
    pub answers: Vec<Answer>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Event {
    /// So many files have something new: of the last 30 days, and older ones.
    Files(usize, usize),
    /// A folder comes before the first answer from it.
    Folder(Folder),
    File(Box<Told>),
    /// The last 30 days are complete.
    Recent,
    /// Everything is read.
    Done,
}

struct Waiting {
    source: usize,
    tool: Tool,
    path: PathBuf,
    code: Code,
    size: u64,
    changed: i64,
}

/// Read everything that is new. `tell` hears it one after the other, and ends it with `false`.
pub fn read(task: &Task, tell: &mut dyn FnMut(Event) -> bool) {
    let mut files = Vec::new();
    for (place, source) in task.sources.iter().enumerate() {
        list_all(&task.place, place, source, &mut files);
    }
    files.retain(|file| {
        let known = task.known.get(&file.code);
        known.is_none_or(|known| (known.size, known.changed) != (file.size, file.changed))
    });
    files.sort_by(|a, b| b.changed.cmp(&a.changed).then_with(|| a.path.cmp(&b.path)));
    let recent = files.partition_point(|file| file.changed >= task.since);
    let (recent, older) = files.split_at(recent);

    let folders = Mutex::new(HashSet::new());
    // Each part starts only when the one before it was heard to its end.
    let _ = tell(Event::Files(recent.len(), older.len()))
        && all(task, recent, &folders, tell)
        && tell(Event::Recent)
        && all(task, older, &folders, tell)
        && tell(Event::Done);
}

fn list_all(place: &Place, number: usize, source: &Source, found: &mut Vec<Waiting>) {
    for folder in &source.folders {
        list(place, (number, source.tool), &place.real(folder), found);
    }
}

/// Every `.jsonl` file below a folder. Links aren't followed, because they can go in circles.
fn list(place: &Place, from: (usize, Tool), folder: &Path, found: &mut Vec<Waiting>) {
    let (source, tool) = from;
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() {
            list(place, from, &path, found);
        } else if kind.is_file() && path.extension().is_some_and(|ending| ending == "jsonl") {
            let about = entry.metadata().ok();
            let changed = about.as_ref().and_then(|about| about.modified().ok());
            let changed = changed.and_then(|time| jiff::Timestamp::try_from(time).ok());
            found.push(Waiting {
                source,
                tool,
                code: Code::of(&[tool.word(), &place.name, &place.text(&path)]),
                path,
                size: about.map_or(0, |about| about.len()),
                changed: changed.map_or(0, |time| time.as_millisecond()),
            });
        }
    }
}

fn all(
    task: &Task,
    files: &[Waiting],
    folders: &Mutex<HashSet<(String, Option<Code>)>>,
    tell: &mut dyn FnMut(Event) -> bool,
) -> bool {
    let next = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    let threads = thread::available_parallelism().map_or(2, |count| count.get());
    let (send, receive) = mpsc::sync_channel(64);
    thread::scope(|scope| {
        for _ in 0..threads.min(MOST_THREADS).min(files.len()) {
            let (send, next, stop) = (send.clone(), &next, &stop);
            scope.spawn(move || {
                while !stop.load(Ordering::Relaxed)
                    && let Some(file) = files.get(next.fetch_add(1, Ordering::Relaxed))
                {
                    let (told, origin) = one(file, task.known.get(&file.code), LONGEST_LINE);
                    let mut events = new_folders(&task.place, &told, origin, folders);
                    events.push(Event::File(Box::new(told)));
                    if send.send(events).is_err() {
                        return;
                    }
                }
            });
        }
        drop(send);
        for event in receive.iter().flatten() {
            if !tell(event) {
                stop.store(true, Ordering::Relaxed);
                drop(receive);
                return false;
            }
        }
        true
    })
}

/// Look at each folder once, and only when somebody worked there.
fn new_folders(
    place: &Place,
    told: &Told,
    origin: Option<Code>,
    folders: &Mutex<HashSet<(String, Option<Code>)>>,
) -> Vec<Event> {
    let from_codex = told.position.iter().filter_map(|p| p.rollout.as_ref());
    let paths: HashSet<&str> = told
        .answers
        .iter()
        .map(|answer| answer.folder.as_str())
        .chain(from_codex.map(|rollout| rollout.folder.as_str()))
        .collect();
    let mut events = Vec::new();
    for path in paths {
        // Codex says where the code came from, and that helps when the folder is gone.
        let new = folders.lock().unwrap().insert((path.to_owned(), origin));
        if !path.is_empty() && new {
            events.push(Event::Folder(place.look_at(path, origin)));
        }
    }
    events
}

fn one(file: &Waiting, known: Option<&Position>, longest: usize) -> (Told, Option<Code>) {
    let read = position(file, known, longest);
    let (position, answers) = read.map_or((None, Vec::new()), |(p, a)| (Some(p), a));
    let rollout = position.as_ref().and_then(|p| p.rollout.as_ref());
    let origin = rollout.and_then(|rollout| rollout.origin);
    let told = Told {
        file: file.code,
        source: file.source,
        position,
        answers,
    };
    (told, origin)
}

/// Read what is new in one file.
fn position(
    waiting: &Waiting,
    known: Option<&Position>,
    longest: usize,
) -> io::Result<(Position, Vec<Answer>)> {
    let mut file = File::open(&waiting.path)?;
    let mut known = known.cloned().unwrap_or_default();
    // Somebody can replace a file or make it shorter. Then it is a new one.
    let grew = known.read > 0
        && file.metadata()?.len() >= known.read
        && lines::tail(&mut file, known.read)? == known.tail;
    if !grew {
        known = Position::default();
    }
    known.size = waiting.size;
    known.changed = waiting.changed;

    let mut answers = Vec::new();
    match waiting.tool {
        Tool::Claude => {
            let mut rows = claude::Rows::after(known.version, known.odd);
            known.read = lines::read(&mut file, known.read, longest, |line| match line {
                Line::Whole(line) => rows.add(line),
                Line::TooLong => rows.odd += 1,
            })?;
            known.version = rows.version.clone();
            known.odd = rows.odd;
            answers = rows.answers();
        }
        Tool::Codex => {
            let mut rollout = known.rollout.take().unwrap_or_default();
            known.read = lines::read(&mut file, known.read, longest, |line| match line {
                Line::Whole(line) => rollout.add(line),
                Line::TooLong => rollout.odd += 1,
            })?;
            rollout.tidy();
            known.version = rollout.version.clone();
            known.odd = rollout.odd;
            if rollout.thread.is_none() && known.read > 0 {
                // Without its first row it stands for itself, and that is worth a note.
                rollout.thread = Some(waiting.code);
                known.odd += 1;
            }
            known.rollout = Some(rollout);
        }
    }
    known.tail = lines::tail(&mut file, known.read)?;
    Ok((known, answers))
}

/// How the files of today look, in numbers and field names only. See the helper's `--check-format`.
#[derive(Debug, Default, Serialize)]
pub struct Format {
    pub files: usize,
    pub answers: usize,
    pub files_not_read: usize,
    pub rows_not_understood: u32,
    /// How often each unknown name stands beside the numbers.
    pub unknown_names: std::collections::BTreeMap<String, usize>,
}

pub fn check_format(sources: &[Source]) -> std::collections::BTreeMap<&'static str, Format> {
    let mut formats = std::collections::BTreeMap::new();
    let here = Place::default();
    for source in sources {
        let format: &mut Format = formats.entry(source.tool.name()).or_default();
        let mut files = Vec::new();
        list_all(&here, 0, source, &mut files);
        for file in &files {
            format.files += 1;
            let Ok((position, answers)) = position(file, None, LONGEST_LINE) else {
                format.files_not_read += 1;
                continue;
            };
            format.rows_not_understood += position.odd;
            format.answers += match &position.rollout {
                Some(rollout) => crate::codex::answers(std::slice::from_ref(rollout)).0.len(),
                None => answers.len(),
            };
            let Ok(mut open) = File::open(&file.path) else {
                continue;
            };
            let _ = lines::read(&mut open, 0, LONGEST_LINE, |line| {
                let Line::Whole(line) = line else { return };
                let names = match source.tool {
                    Tool::Claude => claude::unknown_names(line),
                    Tool::Codex => crate::codex::unknown_names(line),
                };
                for name in names {
                    *format.unknown_names.entry(name).or_default() += 1;
                }
            });
        }
    }
    formats
}
