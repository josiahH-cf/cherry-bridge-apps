//! What Codex writes down: one file for each conversation, with a running total after each answer.
//!
//! The totals become differences here. A total that got smaller starts again. An answer that only
//! made the conversation shorter counts once. Copies of a conversation count once, and when two
//! copies disagree about one moment, that moment doesn't count.

use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    sync::LazyLock,
};

use memchr::memmem::{self, Finder};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Answer, Code, Tokens, folder::origin_code, model_name, short_version, time};

/// A continued conversation starts with a copy of the old one, and all of it is written at once. No
/// model answers this fast.
const COPIED_WITHIN: i64 = 1000;

/// Numbers as Codex writes them. The cache and the reasoning are parts of the input and output.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Counts {
    #[serde(rename = "i")]
    pub input: u64,
    #[serde(rename = "c", default)]
    pub cached: u64,
    #[serde(rename = "w", default)]
    pub written: u64,
    #[serde(rename = "o")]
    pub output: u64,
    #[serde(rename = "r", default)]
    pub reasoning: u64,
}

impl Counts {
    /// `None` when these can't be the numbers of an answer.
    fn read(value: &Value) -> Option<Self> {
        let fields = value.as_object()?;
        let number = |name: &str| fields.get(name).map_or(Some(0), Value::as_u64);
        let counts = Self {
            input: number("input_tokens")?,
            cached: number("cached_input_tokens")?,
            written: match number("cache_write_input_tokens")? {
                0 => number("cache_write_tokens")?,
                written => written,
            },
            output: number("output_tokens")?,
            reasoning: number("reasoning_output_tokens")?,
        };
        let total = match fields.get("total_tokens") {
            Some(total) => total.as_u64()?,
            None => counts.total(),
        };
        (total == counts.total() && counts.fits()).then_some(counts)
    }

    fn fits(&self) -> bool {
        self.cached <= self.input && self.reasoning <= self.output
    }

    fn total(&self) -> u64 {
        self.input + self.output
    }

    /// What came after `before`, or `None` when a part of it got smaller.
    fn since(&self, before: &Self) -> Option<Self> {
        let counts = Self {
            input: self.input.checked_sub(before.input)?,
            cached: self.cached.checked_sub(before.cached)?,
            written: self.written.checked_sub(before.written)?,
            output: self.output.checked_sub(before.output)?,
            reasoning: self.reasoning.checked_sub(before.reasoning)?,
        };
        counts.fits().then_some(counts)
    }

    /// The same numbers, with every token in one place only.
    fn tokens(&self) -> Tokens {
        let fresh = self.input - self.cached;
        let written = self.written.min(fresh);
        Tokens {
            input: fresh - written,
            output: self.output,
            cache_read: self.cached,
            cache_write_30m: written,
            ..Tokens::default()
        }
    }
}

/// One running total, as it stood in the file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Counter {
    at: i64,
    total: Counts,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last: Option<Counts>,
    model: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    extra: String,
}

/// The usage of an answer that a summary may point to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Response {
    code: Code,
    at: i64,
    counts: Counts,
    model: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    extra: String,
}

/// Everything that one file has said so far. It is kept, so the next opening reads only new lines.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rollout {
    /// The conversation. A file without its first row stands for itself.
    pub thread: Option<Code>,
    /// The same for a conversation and its helpers.
    chat: Option<Code>,
    /// When a file that continues another conversation was made.
    forked: Option<i64>,
    pub folder: String,
    /// Where the code came from, as a one-way code.
    pub origin: Option<Code>,
    pub version: String,
    model: String,
    extra: String,
    counters: Vec<Counter>,
    responses: Vec<Response>,
    summaries: Vec<Code>,
    /// Rows that hold usage and that nobody can read.
    pub odd: u32,
}

/// Only rows with one of these words are looked at. In a conversation their quotation marks would
/// have a backslash.
static MARKS: LazyLock<[Finder; 6]> = LazyLock::new(|| {
    [
        "\"token_count\"",
        "\"token_usage_record\"",
        "\"turn_context\"",
        "\"session_meta\"",
        "\"compacted\"",
        "\"thread_settings_applied\"",
    ]
    .map(Finder::new)
});
/// The kind of a row stands near its start. What follows can be a whole conversation.
const LONG_ROW: usize = 1 << 16;

impl Rollout {
    pub fn add(&mut self, line: &[u8]) {
        if line.first() != Some(&b'{') || line.last() != Some(&b'}') {
            self.odd += u32::from(!line.trim_ascii().is_empty());
            return;
        }
        let start = &line[..line.len().min(LONG_ROW)];
        if !MARKS.iter().any(|mark| mark.find(start).is_some()) {
            return;
        }
        match serde_json::from_slice::<Value>(line) {
            Ok(row) => self.take(&row),
            Err(_) => self.odd += 1,
        }
    }

    fn take(&mut self, row: &Value) {
        let at = row["timestamp"].as_str().and_then(time);
        let payload = &row["payload"];
        let word = |name: &str| payload[name].as_str().filter(|word| !word.is_empty());
        match row["type"].as_str().unwrap_or_default() {
            // Only the first one is about this file. A continued conversation copies the old one's.
            "session_meta" if self.thread.is_none() => {
                let Some(id) = word("id") else {
                    self.odd += 1;
                    return;
                };
                self.thread = Some(thread_code(id));
                self.chat = Some(thread_code(word("session_id").unwrap_or(id)));
                self.forked = word("forked_from_id").and(at);
                self.folder = word("cwd").unwrap_or_default().into();
                self.origin = payload["git"]["repository_url"]
                    .as_str()
                    .and_then(origin_code);
                self.version = short_version(word("cli_version").unwrap_or_default());
            }
            "turn_context" => {
                if let Some(model) = word("model") {
                    self.model = model_name(model);
                }
            }
            "token_usage_record" => {
                let (Some(id), Some(at), Some(counts)) =
                    (word("response_id"), at, Counts::read(&payload["usage"]))
                else {
                    return; // a summary that needs it says so
                };
                if word("thread_id").map(thread_code) == self.thread && self.thread.is_some() {
                    self.responses.push(Response {
                        code: self.response_code(id),
                        at,
                        counts,
                        model: self.model(),
                        extra: self.extra.clone(),
                    });
                }
            }
            "compacted" => {
                if let Some(id) = word("compaction_response_id") {
                    let code = self.response_code(id);
                    if !self.summaries.contains(&code) {
                        self.summaries.push(code);
                    }
                }
            }
            "event_msg" => match word("type") {
                Some("token_count") => self.count(at, &payload["info"]),
                Some("thread_settings_applied") => {
                    let tier = payload["thread_settings"]["service_tier"].as_str();
                    self.extra = match tier.unwrap_or("default") {
                        "default" | "standard" | "auto" | "" => String::new(),
                        "priority" => "fast".into(), // its old name
                        tier => model_name(tier),
                    };
                }
                _ => {}
            },
            _ => {}
        }
    }

    fn count(&mut self, at: Option<i64>, info: &Value) {
        if info.as_object().is_none_or(|info| info.is_empty()) {
            return; // it only says how much of the plan is left
        }
        let (Some(at), Some(total)) = (at, Counts::read(&info["total_token_usage"])) else {
            self.odd += 1;
            return;
        };
        if self
            .forked
            .is_some_and(|made| at.saturating_sub(made) < COPIED_WITHIN)
        {
            return;
        }
        let counter = Counter {
            at,
            total,
            last: Counts::read(&info["last_token_usage"]),
            model: self.model(),
            extra: self.extra.clone(),
        };
        if self.counters.last() != Some(&counter) {
            self.counters.push(counter);
        }
    }

    fn model(&self) -> String {
        if self.model.is_empty() {
            "unknown".into()
        } else {
            self.model.clone()
        }
    }

    fn response_code(&self, id: &str) -> Code {
        let thread = self.thread.unwrap_or_default().to_string();
        Code::of(&["codex", &thread, "response", id])
    }

    /// Only summaries need their answers later. The others are in the running totals already.
    pub fn tidy(&mut self) {
        let waiting: HashSet<Code> = self.summaries.iter().copied().collect();
        let newest = self.responses.last().map(|response| response.at);
        self.responses.retain(|response| {
            // The summary comes right after its answer, but perhaps not in the same reading.
            waiting.contains(&response.code) || Some(response.at) == newest
        });
    }

    fn events(&self) -> Events {
        let mut events = Events::default();
        let mut first: BTreeMap<i64, &Counter> = BTreeMap::new();
        let mut order = Vec::new();
        for counter in &self.counters {
            match first.get(&counter.at) {
                Some(known) if *known != counter => {
                    events.disputed.insert(Moment::Counter(counter.at));
                }
                Some(_) => {}
                None => {
                    first.insert(counter.at, counter);
                    order.push(counter);
                }
            }
        }
        let disputed: Vec<i64> = first
            .keys()
            .copied()
            .filter(|at| events.disputed.contains(&Moment::Counter(*at)))
            .collect();

        let mut before: Option<&Counter> = None;
        let mut latest: Option<i64> = None;
        let mut unsure = false; // the total before this one was disputed
        for counter in order {
            if disputed.contains(&counter.at) {
                // An old copy says nothing about a newer total.
                if latest.is_none_or(|latest| counter.at >= latest) {
                    before = None;
                    latest = Some(counter.at);
                    unsure = true;
                }
                continue;
            }
            if latest.is_some_and(|latest| counter.at < latest) {
                continue;
            }
            if before.is_some_and(|before| before.total.total() == counter.total.total()) {
                continue;
            }
            let again = before.is_some_and(|before| counter.total.total() < before.total.total());
            let crosses = latest
                .is_some_and(|latest| disputed.iter().any(|at| latest < *at && *at <= counter.at));
            let mut began = None;
            let counts = match (counter.last, before) {
                (Some(last), _) => Some(last),
                (None, _) if unsure || crosses => {
                    events.odd = true;
                    before = Some(counter);
                    latest = Some(counter.at);
                    unsure = false;
                    continue;
                }
                (None, Some(before)) if !again => {
                    began = Some(before.at);
                    counter.total.since(&before.total)
                }
                (None, _) => Some(counter.total),
            };
            match counts {
                Some(counts) => drop(events.found.insert(
                    Moment::Counter(counter.at),
                    Event {
                        at: counter.at,
                        began,
                        counts,
                        model: counter.model.clone(),
                        extra: counter.extra.clone(),
                    },
                )),
                None => events.odd = true,
            }
            before = Some(counter);
            latest = Some(counter.at);
            unsure = false;
        }

        for code in &self.summaries {
            let moment = Moment::Response(*code);
            let told = self.responses.iter().filter(|r| r.code == *code);
            for response in told {
                events.add(
                    moment,
                    Event {
                        at: response.at,
                        began: None,
                        counts: response.counts,
                        model: response.model.clone(),
                        extra: response.extra.clone(),
                    },
                );
            }
            events.odd |= !events.found.contains_key(&moment);
        }
        events
    }
}

fn thread_code(id: &str) -> Code {
    Code::of(&["codex", id])
}

/// What tells two answers of one conversation apart.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Moment {
    Counter(i64),
    Response(Code),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Event {
    at: i64,
    began: Option<i64>,
    counts: Counts,
    model: String,
    extra: String,
}

#[derive(Default)]
struct Events {
    found: BTreeMap<Moment, Event>,
    disputed: BTreeSet<Moment>,
    odd: bool,
}

impl Events {
    /// The same answer again changes nothing. A different one for the same moment is a dispute.
    fn add(&mut self, moment: Moment, event: Event) {
        let Some(known) = self.found.get_mut(&moment) else {
            self.found.insert(moment, event);
            return;
        };
        if matches!(moment, Moment::Response(_)) {
            // It can be written down twice, a little later. The first time counts.
            known.at = known.at.min(event.at);
        }
        let at = known.at;
        if *known != (Event { at, ..event }) {
            self.disputed.insert(moment);
        }
    }
}

/// The answers of one conversation, from all files that hold it. The order of the files changes
/// nothing. The second value is true when something had to be left out.
pub fn answers(copies: &[Rollout]) -> (Vec<Answer>, bool) {
    let mut all = Events::default();
    for copy in copies {
        let events = copy.events();
        all.odd |= events.odd;
        all.disputed.extend(events.disputed);
        for (moment, event) in events.found {
            all.add(moment, event);
        }
    }
    let disputed = all.disputed;
    all.found.retain(|moment, event| {
        let from = event.began.map(Moment::Counter);
        !disputed.contains(moment) && from.is_none_or(|from| !disputed.contains(&from))
    });

    let one = copies.iter().find(|copy| copy.thread.is_some());
    let thread = one.and_then(|copy| copy.thread).unwrap_or_default();
    let chat = one.and_then(|copy| copy.chat).unwrap_or(thread);
    let folder = copies.iter().map(|copy| copy.folder.as_str()).max();
    let answers = all.found.into_iter().map(|(moment, event)| Answer {
        code: match moment {
            Moment::Counter(at) => {
                Code::of(&["codex", &thread.to_string(), "total", &at.to_string()])
            }
            Moment::Response(code) => code,
        },
        at: event.at,
        began: event.began,
        model: event.model,
        extra: event.extra,
        tokens: event.counts.tokens(),
        chat,
        folder: folder.unwrap_or_default().into(),
    });
    (answers.collect(), all.odd || !disputed.is_empty())
}

/// The names beside the numbers of one row that this version doesn't know.
pub fn unknown_names(line: &[u8]) -> Vec<String> {
    const KNOWN: [&str; 7] = [
        "input_tokens",
        "cached_input_tokens",
        "cache_write_input_tokens",
        "cache_write_tokens",
        "output_tokens",
        "reasoning_output_tokens",
        "total_tokens",
    ];
    if memmem::find(line, b"\"token_count\"").is_none() {
        return Vec::new();
    }
    let row: Value = serde_json::from_slice(line).unwrap_or_default();
    let info = &row["payload"]["info"];
    let usage = [&info["total_token_usage"], &info["last_token_usage"]];
    let names = usage.iter().filter_map(|usage| usage.as_object());
    names
        .flat_map(|usage| usage.keys())
        .filter(|name| !KNOWN.contains(&name.as_str()))
        .cloned()
        .collect()
}
