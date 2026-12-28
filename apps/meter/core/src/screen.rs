//! Puts together what the window shows.

use std::{collections::HashMap, sync::Arc};

use jiff::ZonedDateTime;
use meter_reader::{Tool, find::Source};
use serde::Serialize;
use serde_json::{Value, json};

use crate::{
    Meter, Problem,
    advice::{self, Advice, Rule, limits},
    months::{self, Month, Range},
    places::Found,
    prices::Prices,
    sheet::{self, MonthView},
    store::{self, Store},
    view::{self, View},
};

/// What the first look at the window is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Stage {
    /// Nothing was read yet.
    Start,
    /// The folders are found, and the person decides.
    Found,
    /// The last 30 days aren't complete.
    Reading,
    Ready,
}

#[derive(Debug, Serialize)]
struct Span {
    #[serde(flatten)]
    source: Source,
    system: String,
    first: Option<String>,
    last: Option<String>,
}

#[derive(Debug, Serialize)]
struct NotRead {
    tool: Tool,
    version: String,
    files: u32,
}

#[derive(Debug, Serialize)]
struct Screen {
    stage: Stage,
    /// What to call this computer.
    here: String,
    found: Option<Vec<Found>>,
    /// Files read, and all files.
    read: (usize, usize),
    /// The same for older months, while they are still being read.
    older: Option<(usize, usize)>,
    slow: bool,
    /// The month on the screen, or `None` for the last 30 days.
    month: Option<String>,
    from: String,
    to: String,
    /// The month isn't over yet.
    so_far: bool,
    /// Every month with usage, the newest first.
    months: Vec<String>,
    this_month: String,
    view: View,
    not_read: Vec<NotRead>,
    question: Option<Question>,
    advice: Option<Advice>,
    /// The suggestion was set aside until this day.
    set_aside: Option<String>,
    sources: Vec<Span>,
    prices_checked: String,
    newer_prices: bool,
}

/// The monthly question about the costliest projects of the month that just ended.
#[derive(Debug, Serialize)]
struct Question {
    month: String,
    /// The first day that was seen, when that isn't the first one of the month.
    seen_from: Option<String>,
    /// The most expensive first, with the amounts of that month.
    projects: Vec<view::ProjectView>,
}

/// Where the database keeps which projects one month's question is about, or that it was skipped.
pub fn asked(month: Month) -> String {
    format!("asked: {month}")
}

fn payments(store: &Store, month: Month) -> store::Result<HashMap<Tool, u64>> {
    let mut found = HashMap::new();
    for tool in Tool::ALL {
        if let Some(cents) = store.payment(tool, month)? {
            found.insert(tool, cents);
        }
    }
    Ok(found)
}

/// One whole calendar month, with the answers of the person about it.
fn month_view(
    store: &Store,
    prices: &Arc<Prices>,
    month: Month,
    now: &ZonedDateTime,
    exact: bool,
) -> store::Result<View> {
    let counted = view::count(store, prices, month.range(now.time_zone()), exact)?;
    let mut view = view::view(store, &counted, &payments(store, month)?, true)?;
    let mut verdicts = store.verdicts()?;
    for project in &mut view.projects {
        let said = verdicts.remove(&project.project.id).unwrap_or_default();
        project.verdict = said
            .into_iter()
            .find(|said| said.month == month.to_string());
    }
    Ok(view)
}

/// The last 30 days carry one monthly payment: the one of today.
fn days_view(
    store: &Store,
    prices: &Arc<Prices>,
    now: &ZonedDateTime,
    complete: bool,
) -> store::Result<View> {
    let counted = view::count(store, prices, months::last_days(now), complete)?;
    let payments = payments(store, Month::of(now.date()))?;
    let mut view = view::view(store, &counted, &payments, complete)?;
    let mut verdicts = store.verdicts()?;
    for project in &mut view.projects {
        // The newest answer stands beside the cost from then on.
        let said = verdicts.remove(&project.project.id).unwrap_or_default();
        project.verdict = said.into_iter().next();
    }
    Ok(view)
}

impl Meter {
    pub(crate) fn screen(self: &Arc<Self>, month: Option<&str>) -> Result<Value, Problem> {
        let month = self.month(month)?;
        let now = (self.world.now)();
        let prices = self.prices.lock().unwrap().clone();
        let (found, recent, done, read, older, slow, set_aside, newer_prices) = {
            let state = self.now();
            let reading = &state.reading;
            (
                state.found.clone(),
                reading.recent_done(),
                reading.done(),
                reading.count(true),
                reading.count(false),
                reading.slow(),
                state.set_aside.clone(),
                state.newer_prices,
            )
        };
        let screen = self.with(|store| {
            let places = store.places()?;
            let stage = match (&found, places.is_empty(), recent) {
                (Some(_), ..) => Stage::Found,
                (None, true, _) => Stage::Start,
                (None, false, false) => Stage::Reading,
                (None, false, true) => Stage::Ready,
            };
            let zone = now.time_zone();
            let this = Month::of(now.date());
            let range = month.map_or_else(|| months::last_days(&now), |month| month.range(zone));
            let view = match month {
                Some(month) => month_view(store, &prices, month, &now, done)?,
                None => days_view(store, &prices, &now, recent)?,
            };
            let ready = stage == Stage::Ready;
            let question = if ready && done {
                question(store, &prices, this.before(), &now)?
            } else {
                None
            };
            let advice = if ready && done && month.is_none() && set_aside.is_none() {
                advise(store, &prices, &view, &now)?
            } else {
                None
            };
            Ok(Screen {
                stage,
                here: self.world.here.clone(),
                found,
                read,
                older: (!done).then_some(older),
                slow,
                month: month.map(|month| month.to_string()),
                from: months::day(range.from, zone).to_string(),
                to: months::day(range.to - 1, zone).min(now.date()).to_string(),
                so_far: month == Some(this),
                months: all_months(store, &now)?
                    .iter()
                    .map(Month::to_string)
                    .collect(),
                this_month: this.to_string(),
                view,
                not_read: not_read(store, range)?,
                question,
                advice,
                set_aside,
                sources: spans(store, places, &now)?,
                prices_checked: prices.checked.to_string(),
                newer_prices,
            })
        })?;
        Ok(json!(screen))
    }

    /// Every project in every month, also in the one that isn't over yet.
    pub(crate) fn save_sheet(&self) -> Result<Value, Problem> {
        if !self.now().reading.done() {
            return Err(Problem::StillReading);
        }
        let now = (self.world.now)();
        let prices = self.prices.lock().unwrap().clone();
        let this = Month::of(now.date());
        let (months, not_read) = self.with(|store| {
            let months = all_months(store, &now)?.into_iter().map(|month| {
                Ok(MonthView {
                    month,
                    so_far: month == this,
                    view: month_view(store, &prices, month, &now, true)?,
                })
            });
            let months = months.collect::<store::Result<Vec<_>>>()?;
            Ok((months, store.not_read(0)?))
        })?;
        let not_read: Vec<String> = not_read.into_iter().map(crate::not_read).collect();
        let name = format!("Cherry Meter {}", now.date());
        let bytes = sheet::write(&months, &not_read).map_err(|_| Problem::NotSaved)?;
        let path =
            sheet::save(&self.world.downloads, &name, &bytes).map_err(|_| Problem::NotSaved)?;
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned());
        self.now().sheet = Some(path);
        Ok(json!({ "name": name }))
    }
}

/// From this month back to the first one with usage.
fn all_months(store: &Store, now: &ZonedDateTime) -> store::Result<Vec<Month>> {
    let Some(first) = store.first_answer(None)? else {
        return Ok(Vec::new());
    };
    let first = Month::of(months::day(first, now.time_zone()));
    let mut month = Month::of(now.date());
    let mut found = Vec::new();
    while month >= first && found.len() < 1200 {
        found.push(month);
        month = month.before();
    }
    Ok(found)
}

fn not_read(store: &Store, range: Range) -> store::Result<Vec<NotRead>> {
    let rows = store.not_read(range.from)?.into_iter();
    Ok(rows
        .map(|(tool, version, files)| NotRead {
            tool,
            version,
            files,
        })
        .collect())
}

fn spans(
    store: &Store,
    places: Vec<store::Place>,
    now: &ZonedDateTime,
) -> store::Result<Vec<Span>> {
    let mut spans = store.spans()?;
    let day = |at| months::day(at, now.time_zone()).to_string();
    Ok(places
        .into_iter()
        .map(|place| {
            let span = spans.remove(&place.id);
            Span {
                source: Source {
                    tool: place.tool,
                    folders: place.folders,
                },
                system: place.system,
                first: span.map(|(first, _)| day(first)),
                last: span.map(|(_, last)| day(last)),
            }
        })
        .collect())
}

/// Ask about the month that just ended, once.
fn question(
    store: &Store,
    prices: &Arc<Prices>,
    month: Month,
    now: &ZonedDateTime,
) -> store::Result<Option<Question>> {
    let before = store.setting(&asked(month))?;
    if before.as_deref() == Some("skipped") {
        return Ok(None);
    }
    let first = store.first_answer(None)?;
    let first = first.map(|first| months::day(first, now.time_zone()));
    let seen_from = first.filter(|first| *first > month.first_day());
    let view = month_view(store, prices, month, now, true)?;
    // The first time decides which projects it is about. A new payment later doesn't change that.
    let chosen: Vec<i64> = match before.and_then(|text| serde_json::from_str(&text).ok()) {
        Some(chosen) => chosen,
        None => {
            let large = advice::costliest(&view)
                .filter(|project| project.shown() >= limits::SMALLEST_QUESTION);
            let chosen: Vec<i64> = large.map(|project| project.project.id).collect();
            if chosen.is_empty() {
                return Ok(None);
            }
            store.set(&asked(month), &json!(chosen).to_string())?;
            chosen
        }
    };
    let projects: Vec<_> = view
        .projects
        .into_iter()
        .filter(|project| chosen.contains(&project.project.id) && !project.project.hidden)
        .collect();
    let open = projects.iter().any(|project| project.verdict.is_none());
    Ok(open.then(|| Question {
        month: month.to_string(),
        seen_from: seen_from.map(|day| day.to_string()),
        projects,
    }))
}

/// The first rule that fits and that the person didn't set aside.
fn advise(
    store: &Store,
    prices: &Arc<Prices>,
    view: &View,
    now: &ZonedDateTime,
) -> store::Result<Option<Advice>> {
    let today = now.date();
    let shown = |rule: Rule| -> store::Result<bool> {
        let until = store.setting(rule.setting())?;
        Ok(until.is_none_or(|until| until.parse().is_ok_and(|until| today >= until)))
    };
    if shown(Rule::NotWorthIt)? {
        let ended = Month::of(today).before();
        let last = month_view(store, prices, ended, now, true)?;
        if let Some(advice) = advice::not_worth_it(ended, &last) {
            return Ok(Some(advice));
        }
    }
    if shown(Rule::BarelyUsed)? {
        let mut first = HashMap::new();
        for tool in Tool::ALL {
            if let Some(at) = store.first_answer(Some(tool))? {
                first.insert(tool, months::day(at, now.time_zone()));
            }
        }
        let range = months::last_days(now);
        let gaps = store.not_read(range.from)?;
        let incomplete = |tool| gaps.iter().any(|(of, ..)| *of == tool);
        if let Some(advice) = advice::barely_used(view, &first, today, incomplete) {
            return Ok(Some(advice));
        }
    }
    if shown(Rule::SmallJobs)? {
        let counted = view::count(store, prices, months::last_days(now), true)?;
        let at = now.timestamp().as_millisecond();
        if let Some(advice) = advice::small_jobs(&counted.chats, prices, at) {
            return Ok(Some(advice));
        }
    }
    Ok(None)
}
