//! Everything that Cherry Meter knows and decides. The window asks, and shows the answers.
//!
//! It builds and runs on any computer. What only Windows or a Mac has comes in through [`World`].

pub mod advice;
pub mod months;
pub mod places;
pub mod prices;
mod projects;
mod reading;
pub mod report;
mod screen;
mod sheet;
mod split;
pub mod store;
pub mod view;

use std::{
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
};

use jiff::ZonedDateTime;
use meter_reader::{Tool, find::Chosen};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use advice::{Rule, hidden_until};
use months::Month;
use places::{Found, Linux};
use prices::Prices;
use reading::Reading;
use store::Store;

/// The page about our help with this.
pub const HELP: &str = "https://cherrybridge.ai/services/ai-integration";
/// No plan costs more than this in a month. A larger number is a slip of the finger.
const MOST_CENTS: u64 = 100_000_000;

type Act<T> = Box<dyn Fn(&T) -> io::Result<()> + Send + Sync>;

/// What the computer around the app gives to it. The tests give it something else.
pub struct World {
    /// Where the app saves.
    pub data: PathBuf,
    /// The person's own folder.
    pub home: PathBuf,
    pub downloads: PathBuf,
    /// Other places that the person chose for the tools.
    pub chosen: Chosen,
    pub version: String,
    /// Such as "Windows 11, build 26100".
    pub system: String,
    /// "this PC" or "this Mac".
    pub here: String,
    /// The public half of the key for our lists.
    pub key: String,
    /// Our program for the Linux systems inside Windows. Empty where there are none.
    pub helper: Vec<u8>,
    pub now: Box<dyn Fn() -> ZonedDateTime + Send + Sync>,
    pub linux: Box<dyn Fn() -> Vec<Linux> + Send + Sync>,
    /// Opens an address of ours, or the person's email program.
    pub open: Act<str>,
    /// Shows a file in its folder.
    pub show: Act<Path>,
}

/// Everything that the window can ask.
#[derive(Debug, Deserialize)]
#[serde(tag = "ask", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Ask {
    /// What stands on the screen now: the last 30 days, or one month.
    Screen {
        #[serde(default)]
        month: Option<String>,
    },
    /// "Find my AI tools".
    Find,
    /// "Read these".
    Read,
    /// What the person pays for one tool. `None` or nothing says that they don't pay for it.
    Pay {
        tool: Tool,
        #[serde(default)]
        month: Option<String>,
        cents: Option<u64>,
    },
    Rename {
        project: i64,
        name: String,
    },
    Combine {
        project: i64,
        into: i64,
    },
    Separate {
        project: i64,
        copies: Vec<i64>,
    },
    Hide {
        project: i64,
        hidden: bool,
    },
    /// Was it worth it? `None` takes the answer back.
    Judge {
        project: i64,
        month: String,
        answer: Option<Judgment>,
        #[serde(default)]
        reason: String,
    },
    /// Not this month.
    Skip {
        month: String,
    },
    NotNow {
        rule: Rule,
    },
    Guide {
        rule: Rule,
    },
    Help,
    /// The email about a problem, before the person changes it.
    Report,
    /// Open it in the person's email program.
    Email {
        subject: String,
        text: String,
    },
    SaveSheet,
    ShowSheet,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Judgment {
    WorthIt,
    NotWorthIt,
    TooEarly,
}

impl Judgment {
    fn word(self) -> &'static str {
        match self {
            Self::WorthIt => "worth-it",
            Self::NotWorthIt => "not-worth-it",
            Self::TooEarly => "too-early",
        }
    }
}

/// Why something didn't work. The screen has the words for each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Problem {
    /// The saved data is from a newer version of this app.
    NewerData,
    /// The saved data can't be opened or changed.
    NoData,
    /// The question made no sense.
    NotUnderstood,
    /// No program opened the page or the email.
    NotOpened,
    /// The spreadsheet couldn't be saved.
    NotSaved,
    /// It needs every month, and some are still being read.
    StillReading,
}

impl Problem {
    /// For the report. It names no file, project or amount.
    fn words(self) -> &'static str {
        match self {
            Self::NewerData => "The saved data is from a newer version of the app.",
            Self::NoData => "The saved data couldn't be opened or changed.",
            Self::NotUnderstood => "The app asked itself something that it didn't understand.",
            Self::NotOpened => "No program opened the page or the email.",
            Self::NotSaved => "The spreadsheet couldn't be saved.",
            Self::StillReading => "The spreadsheet had to wait for the older months.",
        }
    }
}

impl From<rusqlite::Error> for Problem {
    fn from(_: rusqlite::Error) -> Self {
        Self::NoData
    }
}

/// What is only true while the app is open.
#[derive(Default)]
struct Now {
    found: Option<Vec<Found>>,
    reading: Reading,
    /// After "Not now" the next suggestion waits for the next opening.
    set_aside: Option<String>,
    problem: Option<(Problem, String)>,
    sheet: Option<PathBuf>,
    newer_prices: bool,
}

/// Files that couldn't be read, in words.
fn not_read((tool, version, count): (Tool, String, u32)) -> String {
    let files = if count == 1 { "file" } else { "files" };
    let name = format!("{} {version}", tool.name());
    format!("Couldn't read {count} {files} from {}.", name.trim_end())
}

pub struct Meter {
    world: World,
    store: Mutex<Result<Store, Problem>>,
    prices: Mutex<Arc<Prices>>,
    now: Mutex<Now>,
}

impl Meter {
    /// Open the app. It reads only what is new, and only when the person pressed "Read these" before.
    pub fn open(world: World) -> Arc<Self> {
        let store = Store::open(&world.data).map_err(|problem| match problem.kind() {
            io::ErrorKind::Unsupported => Problem::NewerData,
            _ => Problem::NoData,
        });
        let prices = Prices::newest(&world.data, &world.key);
        let meter = Arc::new(Self {
            store: Mutex::new(store),
            prices: Mutex::new(Arc::new(prices)),
            now: Mutex::default(),
            world,
        });
        meter.read_again();
        meter
    }

    /// Look for a newer price list. Without the internet the last good one stays.
    pub async fn refresh_prices(&self, source: &cherry_core::update::Source) {
        if let Ok(newer) = Prices::refresh(&self.world.data, source).await {
            self.now().newer_prices = newer;
            let prices = Prices::newest(&self.world.data, &self.world.key);
            *self.prices.lock().unwrap() = Arc::new(prices);
        }
    }

    /// Answer the window.
    pub fn answer(self: &Arc<Self>, ask: Value) -> Result<Value, Problem> {
        let answer = serde_json::from_value(ask)
            .map_err(|_| Problem::NotUnderstood)
            .and_then(|ask| self.act(ask));
        if let Err(problem) = answer {
            let time = (self.world.now)().strftime("%Y-%m-%d %H:%M").to_string();
            self.now().problem = Some((problem, time));
        }
        answer
    }

    fn act(self: &Arc<Self>, ask: Ask) -> Result<Value, Problem> {
        match ask {
            Ask::Screen { month } => return self.screen(month.as_deref()),
            Ask::Find => {
                let linux = (self.world.linux)();
                let found = places::find_all(&self.world.home, &self.world.chosen, &linux);
                self.now().found = Some(found);
            }
            Ask::Read => {
                let found = self.now().found.take().ok_or(Problem::NotUnderstood)?;
                self.with(|store| {
                    for found in &found {
                        store.add_place(&found.system, &found.home, &found.source)?;
                    }
                    Ok(())
                })?;
                self.read_again();
            }
            Ask::Pay { tool, month, cents } => {
                let this = Month::of((self.world.now)().date());
                let month = self.month(month.as_deref())?.unwrap_or(this);
                if month > this || cents.is_some_and(|cents| cents > MOST_CENTS) {
                    return Err(Problem::NotUnderstood);
                }
                let cents = cents.filter(|cents| *cents > 0);
                self.with(|store| {
                    store.pay(tool, month, this, cents)?;
                    store.leave_empty(tool, cents.is_none())
                })?;
            }
            Ask::Rename { project, name } => self.with(|store| store.rename(project, &name))?,
            Ask::Combine { project, into } => self.with(|store| store.combine(project, into))?,
            Ask::Separate { project, copies } => {
                let new = self.with(|store| store.separate(project, &copies))?;
                return Ok(json!(new));
            }
            Ask::Hide { project, hidden } => self.with(|store| store.hide(project, hidden))?,
            Ask::Judge {
                project,
                month,
                answer,
                reason,
            } => {
                let month = self.month(Some(&month))?.ok_or(Problem::NotUnderstood)?;
                let reason: String = reason.trim().chars().take(500).collect();
                let said = answer.map(|answer| (answer.word(), reason.as_str()));
                self.with(|store| store.judge(project, month, said))?;
            }
            Ask::Skip { month } => {
                let month = self.month(Some(&month))?.ok_or(Problem::NotUnderstood)?;
                self.with(|store| store.set(&screen::asked(month), "skipped"))?;
            }
            Ask::NotNow { rule } => {
                let until = hidden_until((self.world.now)().date()).to_string();
                self.with(|store| store.set(rule.setting(), &until))?;
                self.now().set_aside = Some(until);
            }
            Ask::Guide { rule } => self.go(rule.guide())?,
            Ask::Help => self.go(HELP)?,
            Ask::Report => return Ok(json!(self.letter())),
            Ask::Email { subject, text } => self.go(&report::address(&subject, &text))?,
            Ask::SaveSheet => return self.save_sheet(),
            Ask::ShowSheet => {
                let sheet = self.now().sheet.clone().ok_or(Problem::NotUnderstood)?;
                (self.world.show)(&sheet).map_err(|_| Problem::NotOpened)?;
            }
        }
        Ok(Value::Null)
    }

    fn go(&self, address: &str) -> Result<(), Problem> {
        (self.world.open)(address).map_err(|_| Problem::NotOpened)
    }

    fn month(&self, text: Option<&str>) -> Result<Option<Month>, Problem> {
        text.map(|text| Month::read(text).ok_or(Problem::NotUnderstood))
            .transpose()
    }

    fn letter(&self) -> report::Letter {
        let mut problems = Vec::new();
        if let Some((problem, time)) = &self.now().problem {
            problems.push(format!("{} ({time})", problem.words()));
        }
        let files = self.with(|store| store.not_read(0)).unwrap_or_default();
        problems.extend(files.into_iter().map(not_read));
        report::letter(&self.world.version, &self.world.system, &problems)
    }

    fn now(&self) -> MutexGuard<'_, Now> {
        self.now.lock().unwrap()
    }

    fn with<T>(&self, act: impl FnOnce(&Store) -> store::Result<T>) -> Result<T, Problem> {
        let store = self.store.lock().unwrap();
        act(store.as_ref().map_err(|problem| *problem)?).map_err(Problem::from)
    }
}
