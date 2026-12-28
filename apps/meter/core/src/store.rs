//! The database on the person's own computer. It holds the tool, the time, the model, the counts, the
//! project and a one-way code of each answer. No word of a conversation is in it.

use std::{cell::RefCell, collections::HashMap, fs, io, path::Path, time::Duration};

use meter_reader::{
    Answer, COUNTED_BY, Code, Tokens, Tool,
    claude::newer,
    codex::{self, Rollout},
    find::Source,
    folder::{Folder, Known},
    read::{Position, Told},
};
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::{
    months::{Month, Range},
    view::Kept,
};

pub type Result<T> = rusqlite::Result<T>;

/// The format that this version writes. A newer version may have saved a higher one.
const FORMAT: u32 = 1;
const FILE: &str = "meter.db";

const TABLES: &str = "
CREATE TABLE source(
  id INTEGER PRIMARY KEY, tool TEXT NOT NULL, system TEXT NOT NULL, home TEXT NOT NULL,
  folders TEXT NOT NULL, UNIQUE(tool, system, home));
CREATE TABLE file(
  code BLOB PRIMARY KEY, source INTEGER NOT NULL, position TEXT NOT NULL, changed INTEGER NOT NULL,
  version TEXT NOT NULL, odd INTEGER NOT NULL, thread BLOB) WITHOUT ROWID;
CREATE INDEX file_thread ON file(thread) WHERE thread IS NOT NULL;
CREATE TABLE project(id INTEGER PRIMARY KEY, name TEXT, hidden INTEGER NOT NULL DEFAULT 0);
CREATE TABLE copy(
  id INTEGER PRIMARY KEY, code BLOB NOT NULL UNIQUE, main BLOB NOT NULL, origin BLOB,
  path TEXT NOT NULL, main_path TEXT NOT NULL, system TEXT NOT NULL,
  project INTEGER, by_person INTEGER NOT NULL DEFAULT 0);
CREATE TABLE folder(
  id INTEGER PRIMARY KEY, system TEXT NOT NULL, path TEXT NOT NULL, copy INTEGER NOT NULL,
  known INTEGER NOT NULL, UNIQUE(system, path));
CREATE TABLE answer(
  code BLOB PRIMARY KEY, source INTEGER NOT NULL, folder INTEGER NOT NULL, at INTEGER NOT NULL,
  began INTEGER, model TEXT NOT NULL, extra TEXT NOT NULL, input INTEGER NOT NULL,
  output INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write_5m INTEGER NOT NULL,
  cache_write_1h INTEGER NOT NULL, cache_write_30m INTEGER NOT NULL, chat BLOB NOT NULL,
  thread BLOB) WITHOUT ROWID;
CREATE INDEX answer_at ON answer(source, at);
CREATE INDEX answer_thread ON answer(thread) WHERE thread IS NOT NULL;
-- `kind` leaves room for the bill of a company account. Until then every row is a 'plan'.
CREATE TABLE payment(
  tool TEXT NOT NULL, month TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'plan', cents INTEGER,
  PRIMARY KEY(tool, month, kind)) WITHOUT ROWID;
CREATE TABLE verdict(
  project INTEGER NOT NULL, month TEXT NOT NULL, answer TEXT NOT NULL, reason TEXT NOT NULL,
  PRIMARY KEY(project, month)) WITHOUT ROWID;
CREATE TABLE setting(name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
";

pub struct Store {
    pub db: Connection,
    /// What was counted before, until an answer in that time changes.
    pub kept: RefCell<Vec<Kept>>,
}

/// One place where a tool writes, on one system.
#[derive(Debug, Clone)]
pub struct Place {
    pub id: i64,
    pub tool: Tool,
    pub system: String,
    pub home: String,
    pub folders: Vec<String>,
}

/// One answer, with the folder that it was given in.
pub struct Usage<'a> {
    pub tool: Tool,
    pub folder: i64,
    pub at: i64,
    /// A running total began before the time that was asked for. Nobody knows how much of it came
    /// later, so it doesn't count there.
    pub crosses: bool,
    pub model: &'a str,
    pub extra: &'a str,
    pub tokens: Tokens,
    pub chat: Code,
}

/// A person's answer about one project in one month.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Verdict {
    pub month: String,
    pub answer: String,
    pub reason: String,
}

impl Store {
    /// Open what was saved, or begin. Data from a newer version is an error and stays as it is.
    pub fn open(folder: &Path) -> io::Result<Self> {
        fs::create_dir_all(folder)?;
        let open = || -> Result<Option<Self>> {
            let db = Connection::open(folder.join(FILE))?;
            db.busy_timeout(Duration::from_secs(10))?;
            let format: u32 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
            if format > FORMAT {
                return Ok(None);
            }
            db.pragma_update(None, "journal_mode", "wal")?;
            db.pragma_update(None, "synchronous", "normal")?;
            if format == 0 {
                db.execute_batch(&format!(
                    "BEGIN IMMEDIATE; {TABLES} PRAGMA user_version = {FORMAT}; COMMIT;"
                ))?;
            }
            Ok(Some(Self {
                db,
                kept: RefCell::default(),
            }))
        };
        open()
            .map_err(io::Error::other)?
            .ok_or_else(|| io::Error::from(io::ErrorKind::Unsupported))
    }

    // ---- where the tools write

    pub fn places(&self) -> Result<Vec<Place>> {
        let mut ask = self
            .db
            .prepare_cached("SELECT id, tool, system, home, folders FROM source ORDER BY id")?;
        ask.query_map([], |row| {
            Ok(Place {
                id: row.get(0)?,
                tool: tool(row, 1)?,
                system: row.get(2)?,
                home: row.get(3)?,
                folders: serde_json::from_str(&row.get::<_, String>(4)?).unwrap_or_default(),
            })
        })?
        .collect()
    }

    pub fn add_place(&self, system: &str, home: &str, source: &Source) -> Result<()> {
        self.db.execute(
            "INSERT INTO source(tool, system, home, folders) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT DO UPDATE SET folders = ?4",
            params![
                source.tool.word(),
                system,
                home,
                serde_json::json!(source.folders).to_string()
            ],
        )?;
        Ok(())
    }

    /// Forget what has to be read again: files that couldn't be opened, and everything that an
    /// older version counted in another way. The answers themselves stay.
    pub fn begin_reading(&self) -> Result<()> {
        self.db
            .execute("DELETE FROM file WHERE position = ''", [])?;
        let version = COUNTED_BY.to_string();
        if self.setting("counted by")?.as_ref() != Some(&version) {
            self.db.execute("DELETE FROM file", [])?;
            self.set("counted by", &version)?;
        }
        Ok(())
    }

    /// How far each file of a place was read.
    pub fn positions(&self, source: i64) -> Result<Vec<(Code, Position)>> {
        let mut ask = self
            .db
            .prepare_cached("SELECT code, position FROM file WHERE source = ?1")?;
        let rows = ask.query_map([source], |row| {
            Ok((code(row, 0)?, row.get::<_, String>(1)?))
        })?;
        rows.filter_map(|row| match row {
            Ok((code, position)) => serde_json::from_str(&position).ok().map(|p| Ok((code, p))),
            Err(problem) => Some(Err(problem)),
        })
        .collect()
    }

    // ---- what the reader tells

    /// What one file said. Either all of it is saved, or nothing.
    pub fn take(&mut self, place: &Place, told: &Told) -> Result<()> {
        let change = self.db.transaction()?;
        let Some(position) = &told.position else {
            // It couldn't be opened. Without a size the next opening tries again.
            change.execute(
                "INSERT INTO file(code, source, position, changed, version, odd)
                 VALUES (?1, ?2, '', ?3, '', 1) ON CONFLICT DO UPDATE SET odd = 1, changed = ?3",
                params![told.file.0, place.id, i64::MAX],
            )?;
            return change.commit();
        };
        let rollout = position.rollout.as_ref();
        let thread = rollout.and_then(|rollout| rollout.thread);
        change.execute(
            "INSERT OR REPLACE INTO file(code, source, position, changed, version, odd, thread)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                told.file.0,
                place.id,
                serde_json::to_string(position).expect("a position is plain data"),
                position.changed,
                position.version,
                position.odd,
                thread.map(|thread| thread.0),
            ],
        )?;
        let mut folders = Folders::new(&change, &place.system);
        let mut touched = Vec::new();
        for answer in &told.answers {
            let known = saved(&change, answer.code)?;
            if known.as_ref().is_none_or(|known| newer(answer, known)) {
                touched.extend(known.map(|known| known.at));
                touched.push(answer.at);
                keep(&change, place.id, folders.id(&answer.folder)?, None, answer)?;
            }
        }
        if let Some(thread) = thread {
            let copies = rollouts(&change, thread)?;
            let (answers, left_out) = codex::answers(&copies);
            let before = "SELECT min(at), max(at) FROM answer WHERE thread = ?1";
            let (first, last): (Option<i64>, Option<i64>) =
                change.query_row(before, [thread.0], |row| Ok((row.get(0)?, row.get(1)?)))?;
            touched.extend(first.into_iter().chain(last));
            change.execute("DELETE FROM answer WHERE thread = ?1", [thread.0])?;
            for answer in &answers {
                touched.push(answer.at);
                let folder = folders.id(&answer.folder)?;
                keep(&change, place.id, folder, Some(thread), answer)?;
            }
            if left_out {
                change.execute(
                    "UPDATE file SET odd = max(odd, 1) WHERE code = ?1",
                    [told.file.0],
                )?;
            }
        }
        let new = folders.new;
        change.commit()?;
        if new {
            self.settle()?;
        }
        if let (Some(first), Some(last)) = (touched.iter().min(), touched.iter().max()) {
            for kept in self.kept.get_mut() {
                kept.stale |= *first < kept.range.to && *last >= kept.range.from;
            }
        }
        Ok(())
    }

    /// Where a folder belongs. What was known about a folder stays when it is gone.
    pub fn learn(&self, system: &str, folder: &Folder) -> Result<()> {
        let known: Option<u8> = self
            .db
            .query_row(
                "SELECT known FROM folder WHERE system = ?1 AND path = ?2",
                params![system, folder.path],
                |row| row.get(0),
            )
            .optional()?;
        if known.is_some_and(|known| known > sure(folder.known)) {
            return Ok(());
        }
        let (copy_system, copy) = shared(system, &folder.copy);
        let (main_system, main) = shared(system, &folder.main);
        let copy_code = path_code(&copy_system, &copy);
        self.db.execute(
            "INSERT INTO copy(code, main, origin, path, main_path, system)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT DO UPDATE SET main = ?2, origin = coalesce(?3, origin), main_path = ?5",
            params![
                copy_code.0,
                path_code(&main_system, &main).0,
                folder.origin.map(|origin| origin.0),
                copy,
                main,
                copy_system,
            ],
        )?;
        self.db.execute(
            "INSERT INTO folder(system, path, copy, known)
             VALUES (?1, ?2, (SELECT id FROM copy WHERE code = ?3), ?4)
             ON CONFLICT DO UPDATE SET copy = excluded.copy, known = ?4",
            params![system, folder.path, copy_code.0, sure(folder.known)],
        )?;
        Ok(())
    }

    // ---- questions

    /// Every answer in some time.
    pub fn usage(&self, range: Range, mut each: impl FnMut(Usage)) -> Result<()> {
        let mut ask = self.db.prepare_cached(
            "SELECT s.tool, a.folder, a.at, a.model, a.extra, a.input, a.output, a.cache_read,
                    a.cache_write_5m, a.cache_write_1h, a.cache_write_30m, a.chat,
                    coalesce(a.began < ?1, 0)
             FROM source s CROSS JOIN answer a ON a.source = s.id AND a.at >= ?1 AND a.at < ?2",
        )?;
        let mut rows = ask.query([range.from, range.to])?;
        while let Some(row) = rows.next()? {
            each(Usage {
                tool: tool(row, 0)?,
                folder: row.get(1)?,
                at: row.get(2)?,
                model: row.get_ref(3)?.as_str()?,
                extra: row.get_ref(4)?.as_str()?,
                tokens: tokens(row, 5)?,
                chat: code(row, 11)?,
                crosses: row.get(12)?,
            });
        }
        Ok(())
    }

    /// The project that each folder counts for.
    pub fn projects_of_folders(&self) -> Result<HashMap<i64, i64>> {
        let mut ask = self.db.prepare_cached(
            "SELECT f.id, c.project FROM folder f JOIN copy c ON c.id = f.copy
             WHERE c.project IS NOT NULL",
        )?;
        ask.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect()
    }

    /// The first and the last answer of each place.
    pub fn spans(&self) -> Result<HashMap<i64, (i64, i64)>> {
        let mut ask = self.db.prepare_cached(
            "SELECT id, (SELECT min(at) FROM answer WHERE source = id),
                    (SELECT max(at) FROM answer WHERE source = id) FROM source",
        )?;
        let rows = ask.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        let mut found = HashMap::new();
        for row in rows {
            if let (id, Some(first), Some(last)) = row? {
                found.insert(id, (first, last));
            }
        }
        Ok(found)
    }

    pub fn first_answer(&self, of: Option<Tool>) -> Result<Option<i64>> {
        self.db.query_row(
            "SELECT min((SELECT min(at) FROM answer WHERE source = id)) FROM source
             WHERE ?1 IS NULL OR tool = ?1",
            [of.map(Tool::word)],
            |row| row.get(0),
        )
    }

    /// Files that couldn't be read, or not as a whole: the tool, its version and how many. Only
    /// those that changed in this time or later can be missing in it.
    pub fn not_read(&self, since: i64) -> Result<Vec<(Tool, String, u32)>> {
        let mut ask = self.db.prepare_cached(
            "SELECT s.tool, f.version, count(*) FROM file f JOIN source s ON s.id = f.source
             WHERE f.odd > 0 AND f.changed >= ?1 GROUP BY 1, 2 ORDER BY 1, 2",
        )?;
        ask.query_map([since], |row| Ok((tool(row, 0)?, row.get(1)?, row.get(2)?)))?
            .collect()
    }

    // ---- what the person said

    /// What is paid for a tool in a month, in cents. It goes on until the person changes it.
    pub fn payment(&self, tool: Tool, month: Month) -> Result<Option<u64>> {
        let cents = self
            .db
            .query_row(
                "SELECT cents FROM payment WHERE tool = ?1 AND kind = 'plan' AND month <= ?2
                 ORDER BY month DESC LIMIT 1",
                params![tool.word(), month.to_string()],
                |row| row.get::<_, Option<i64>>(0),
            )
            .optional()?;
        Ok(cents.flatten().and_then(|cents| cents.try_into().ok()))
    }

    /// Save the payment of one month. `None` takes it back.
    ///
    /// A new payment for this month also counts for the ones that come. One for a month that is
    /// over changes only that month.
    pub fn pay(&self, tool: Tool, month: Month, this: Month, cents: Option<u64>) -> Result<()> {
        let change = self.db.unchecked_transaction()?;
        let put = |month: Month, cents: Option<u64>, replace: bool| {
            let how = if replace { "REPLACE" } else { "IGNORE" };
            change.execute(
                &format!("INSERT OR {how} INTO payment(tool, month, cents) VALUES (?1, ?2, ?3)"),
                params![
                    tool.word(),
                    month.to_string(),
                    cents.map(|cents| cents.min(i64::MAX as u64) as i64)
                ],
            )
        };
        if month < this {
            put(month.after(), self.payment(tool, month.after())?, false)?;
        }
        put(month, cents, true)?;
        change.commit()
    }

    /// Did the person leave the field of this tool empty? Then nobody asks for its payment again.
    pub fn left_empty(&self, tool: Tool) -> Result<bool> {
        let said = self.setting(&format!("left empty: {}", tool.word()))?;
        Ok(said.as_deref() == Some("yes"))
    }

    pub fn leave_empty(&self, tool: Tool, empty: bool) -> Result<()> {
        let said = if empty { "yes" } else { "no" };
        self.set(&format!("left empty: {}", tool.word()), said)
    }

    pub fn verdicts(&self) -> Result<HashMap<i64, Vec<Verdict>>> {
        let mut ask = self.db.prepare_cached(
            "SELECT project, month, answer, reason FROM verdict ORDER BY month DESC",
        )?;
        let mut found: HashMap<i64, Vec<Verdict>> = HashMap::new();
        let mut rows = ask.query([])?;
        while let Some(row) = rows.next()? {
            found.entry(row.get(0)?).or_default().push(Verdict {
                month: row.get(1)?,
                answer: row.get(2)?,
                reason: row.get(3)?,
            });
        }
        Ok(found)
    }

    pub fn judge(&self, project: i64, month: Month, said: Option<(&str, &str)>) -> Result<()> {
        let month = month.to_string();
        match said {
            Some((answer, reason)) => self.db.execute(
                "INSERT OR REPLACE INTO verdict(project, month, answer, reason)
                 VALUES (?1, ?2, ?3, ?4)",
                params![project, month, answer, reason],
            )?,
            None => self.db.execute(
                "DELETE FROM verdict WHERE project = ?1 AND month = ?2",
                params![project, month],
            )?,
        };
        Ok(())
    }

    pub fn setting(&self, name: &str) -> Result<Option<String>> {
        self.db
            .query_row("SELECT value FROM setting WHERE name = ?1", [name], |row| {
                row.get(0)
            })
            .optional()
    }

    pub fn set(&self, name: &str, value: &str) -> Result<()> {
        self.db.execute(
            "INSERT OR REPLACE INTO setting(name, value) VALUES (?1, ?2)",
            [name, value],
        )?;
        Ok(())
    }
}

/// The number that a folder has in the database, or a new one.
struct Folders<'a> {
    db: &'a Connection,
    system: &'a str,
    known: HashMap<String, i64>,
    /// One of them is new and has no project yet.
    new: bool,
}

impl<'a> Folders<'a> {
    fn new(db: &'a Connection, system: &'a str) -> Self {
        Self {
            db,
            system,
            known: HashMap::new(),
            new: false,
        }
    }

    fn id(&mut self, path: &str) -> Result<i64> {
        if let Some(id) = self.known.get(path) {
            return Ok(*id);
        }
        // The reader looks at every folder first. Only an answer without a folder is new here.
        let ask = "SELECT id FROM folder WHERE system = ?1 AND path = ?2";
        let find = || {
            self.db
                .query_row(ask, [self.system, path], |row| row.get(0))
        };
        let id = match find().optional()? {
            Some(id) => id,
            None => {
                self.new = true;
                let code = path_code(self.system, path).0;
                self.db.execute(
                    "INSERT OR IGNORE INTO copy(code, main, path, main_path, system)
                     VALUES (?1, ?1, ?2, ?2, ?3)",
                    params![code, path, self.system],
                )?;
                self.db.execute(
                    "INSERT INTO folder(system, path, copy, known)
                     VALUES (?1, ?2, (SELECT id FROM copy WHERE code = ?3), 0)",
                    params![self.system, path, code],
                )?;
                find()?
            }
        };
        self.known.insert(path.into(), id);
        Ok(id)
    }
}

fn sure(known: Known) -> u8 {
    match known {
        Known::Gone => 0,
        Known::Pattern => 1,
        Known::Seen => 2,
    }
}

/// Windows' own disks can be used from a Linux system too: `/mnt/c/site` is `C:\site`.
fn shared(system: &str, path: &str) -> (String, String) {
    let disk = path.strip_prefix("/mnt/").filter(|_| !system.is_empty());
    match disk.map(|rest| rest.split_once('/').unwrap_or((rest, ""))) {
        Some((letter, rest)) if letter.len() == 1 => (
            String::new(),
            format!("{}:\\{}", letter.to_uppercase(), rest.replace('/', "\\")),
        ),
        _ => (system.into(), path.into()),
    }
}

/// Windows doesn't care about large and small letters in a path.
fn path_code(system: &str, path: &str) -> Code {
    if path.as_bytes().get(1) == Some(&b':') {
        let path = path.replace('/', "\\").to_lowercase();
        Code::of(&["path", system, &path])
    } else {
        Code::of(&["path", system, path])
    }
}

fn rollouts(db: &Connection, thread: Code) -> Result<Vec<Rollout>> {
    let mut ask = db.prepare_cached("SELECT position FROM file WHERE thread = ?1")?;
    let rows = ask.query_map([thread.0], |row| row.get::<_, String>(0))?;
    let mut found = Vec::new();
    for row in rows {
        let position: Option<Position> = serde_json::from_str(&row?).ok();
        found.extend(position.and_then(|position| position.rollout));
    }
    Ok(found)
}

/// The answer with this code, when it was saved before.
fn saved(db: &Connection, wanted: Code) -> Result<Option<Answer>> {
    let mut ask = db.prepare_cached(
        "SELECT a.at, a.began, a.model, a.extra, a.input, a.output, a.cache_read,
                a.cache_write_5m, a.cache_write_1h, a.cache_write_30m, a.chat, f.path
         FROM answer a JOIN folder f ON f.id = a.folder WHERE a.code = ?1",
    )?;
    ask.query_row([wanted.0], |row| {
        Ok(Answer {
            code: wanted,
            at: row.get(0)?,
            began: row.get(1)?,
            model: row.get(2)?,
            extra: row.get(3)?,
            tokens: tokens(row, 4)?,
            chat: code(row, 10)?,
            folder: row.get(11)?,
        })
    })
    .optional()
}

fn keep(
    db: &Connection,
    source: i64,
    folder: i64,
    thread: Option<Code>,
    answer: &Answer,
) -> Result<()> {
    let t = answer.tokens;
    let mut put = db.prepare_cached(
        "INSERT OR REPLACE INTO answer(code, source, folder, at, began, model, extra, input, output,
           cache_read, cache_write_5m, cache_write_1h, cache_write_30m, chat, thread)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
    )?;
    let count = |count: u64| i64::try_from(count).unwrap_or(i64::MAX);
    put.execute(params![
        answer.code.0,
        source,
        folder,
        answer.at,
        answer.began,
        answer.model,
        answer.extra,
        count(t.input),
        count(t.output),
        count(t.cache_read),
        count(t.cache_write_5m),
        count(t.cache_write_1h),
        count(t.cache_write_30m),
        answer.chat.0,
        thread.map(|thread| thread.0),
    ])?;
    Ok(())
}

fn tokens(row: &Row, first: usize) -> Result<Tokens> {
    let count =
        |place: usize| -> Result<u64> { Ok(row.get::<_, i64>(first + place)?.unsigned_abs()) };
    Ok(Tokens {
        input: count(0)?,
        output: count(1)?,
        cache_read: count(2)?,
        cache_write_5m: count(3)?,
        cache_write_1h: count(4)?,
        cache_write_30m: count(5)?,
    })
}

fn code(row: &Row, place: usize) -> Result<Code> {
    row.get(place).map(Code)
}

fn tool(row: &Row, place: usize) -> Result<Tool> {
    Ok(match row.get_ref(place)?.as_str()? {
        "codex" => Tool::Codex,
        _ => Tool::Claude,
    })
}
