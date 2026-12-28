//! What Claude Code writes down: one file for each conversation, with a row for each part of an
//! answer. The rows of one answer repeat its usage, and a continued conversation repeats old rows.

use std::{borrow::Cow, collections::HashMap, sync::LazyLock};

use memchr::memmem::Finder;
use serde::{Deserialize, de::IgnoredAny};
use serde_json::Value;

use crate::{Answer, Code, Tokens, model_name, short_version, time};

static USAGE: LazyLock<Finder> = LazyLock::new(|| Finder::new("\"usage\""));
static ANSWER: LazyLock<Finder> = LazyLock::new(|| Finder::new("\"type\":\"assistant\""));

#[derive(Deserialize)]
struct Row<'a> {
    #[serde(default, borrow, rename = "type")]
    kind: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    timestamp: Option<Cow<'a, str>>,
    #[serde(default, borrow, rename = "requestId")]
    request: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    uuid: Option<Cow<'a, str>>,
    #[serde(default, borrow, rename = "sessionId")]
    session: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    cwd: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    version: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    message: Option<Message<'a>>,
}

#[derive(Deserialize)]
struct Message<'a> {
    #[serde(default, borrow)]
    id: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    model: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    usage: Option<Usage<'a>>,
}

/// The usage of an answer, or of one part of it.
#[derive(Deserialize)]
struct Usage<'a> {
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    cache_read_input_tokens: Option<u64>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u64>,
    #[serde(default)]
    cache_creation: Option<Writes>,
    #[serde(default, borrow)]
    speed: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    service_tier: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    inference_geo: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    iterations: Option<Vec<Usage<'a>>>,
    /// Only a part says what it is, and which model it used.
    #[serde(default, borrow, rename = "type")]
    kind: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    model: Option<Cow<'a, str>>,
}

#[derive(Deserialize)]
struct Writes {
    #[serde(default)]
    ephemeral_1h_input_tokens: Option<u64>,
}

impl Usage<'_> {
    fn tokens(&self) -> Option<Tokens> {
        let written = self.cache_creation_input_tokens.unwrap_or(0);
        let long = self
            .cache_creation
            .as_ref()
            .and_then(|writes| writes.ephemeral_1h_input_tokens)
            .unwrap_or(0)
            .min(written);
        Some(Tokens {
            input: self.input_tokens?,
            output: self.output_tokens?,
            cache_read: self.cache_read_input_tokens.unwrap_or(0),
            // Older versions didn't say how long. They only knew 5 minutes.
            cache_write_5m: written - long,
            cache_write_1h: long,
            cache_write_30m: 0,
        })
    }
}

/// What one file of Claude Code says from some place on.
#[derive(Default)]
pub struct Rows {
    answers: HashMap<Code, Answer>,
    pub version: String,
    /// Rows that hold usage, or should, and that nobody can read.
    pub odd: u32,
}

impl Rows {
    /// Go on after an earlier reading of the same file.
    pub fn after(version: String, odd: u32) -> Self {
        Self {
            version,
            odd,
            ..Self::default()
        }
    }

    pub fn add(&mut self, line: &[u8]) {
        if line.first() != Some(&b'{') || line.last() != Some(&b'}') {
            self.odd += u32::from(!line.trim_ascii().is_empty());
            return;
        }
        // Only an answer has usage. Everything else isn't even looked at.
        if USAGE.find(line).is_none() && ANSWER.find(line).is_none() {
            return;
        }
        match serde_json::from_slice::<Row>(line) {
            Ok(row) => self.take(row),
            Err(_) => {
                let row: Result<Value, _> = serde_json::from_slice(line);
                self.odd += u32::from(row.map_or(true, |row| row["type"] == "assistant"));
            }
        }
    }

    fn take(&mut self, row: Row) {
        let Some(message) = &row.message else { return };
        let Some(usage) = &message.usage else {
            self.odd += u32::from(row.kind.as_deref() == Some("assistant"));
            return;
        };
        let model = message.model.as_deref().unwrap_or_default();
        if model.starts_with('<') {
            return; // the tool wrote this itself, and no model answered
        }
        if let Some(version) = &row.version {
            self.version = short_version(version);
        }
        let id = message.id.as_deref().or(row.uuid.as_deref());
        let at = row.timestamp.as_deref().and_then(time);
        let (Some(id), Some(at), Some(tokens)) = (id, at, usage.tokens()) else {
            self.odd += 1;
            return;
        };
        let request = row.request.as_deref().unwrap_or_default();
        let answer = Answer {
            code: Code::of(&["claude", id, request]),
            at,
            began: None,
            model: model_name(model),
            extra: extra(usage),
            tokens,
            chat: Code::of(&["claude", row.session.as_deref().unwrap_or_default()]),
            folder: row.cwd.as_deref().unwrap_or_default().into(),
        };
        // The answer's own numbers leave these out: a second model that gave advice, and the
        // summary of a conversation that had become too long. Both cost money too.
        for (place, more) in usage.iterations.iter().flatten().enumerate() {
            let kind = more.kind.as_deref().unwrap_or_default();
            if !["advisor_message", "compaction"].contains(&kind) {
                continue;
            }
            let Some(tokens) = more.tokens() else {
                self.odd += 1;
                continue;
            };
            self.keep(Answer {
                code: Code::of(&["claude", id, request, &place.to_string()]),
                model: more
                    .model
                    .as_deref()
                    .map_or_else(|| answer.model.clone(), model_name),
                tokens,
                ..answer.clone()
            });
        }
        self.keep(answer);
    }

    fn keep(&mut self, answer: Answer) {
        match self.answers.get_mut(&answer.code) {
            Some(known) if !newer(&answer, known) => {}
            Some(known) => *known = answer,
            None => drop(self.answers.insert(answer.code, answer)),
        }
    }

    pub fn answers(self) -> Vec<Answer> {
        let mut answers: Vec<_> = self.answers.into_values().collect();
        answers.sort_by_key(|answer| (answer.at, answer.code));
        answers
    }
}

/// When an answer stands in several places, its newest row wins. Rows of the same moment have an
/// order too, so that it never matters which file was read first.
pub fn newer(one: &Answer, other: &Answer) -> bool {
    let order = |a: &Answer| {
        let t = a.tokens;
        (
            a.at,
            [
                t.output,
                t.input,
                t.cache_read,
                t.cache_write_5m,
                t.cache_write_1h,
            ],
            Code::of(&[&a.model, &a.extra, &a.folder]),
            a.chat,
        )
    };
    order(one) > order(other)
}

/// What changes the price, or an empty text for the usual price.
fn extra(usage: &Usage) -> String {
    let mut found = Vec::new();
    for word in [&usage.speed, &usage.service_tier].into_iter().flatten() {
        if word != "standard" {
            found.push(word.to_string());
        }
    }
    if let Some(place) = &usage.inference_geo
        && !["global", "not_available", ""].contains(&place.as_ref())
    {
        found.push(format!("region:{place}"));
    }
    found.join(",")
}

/// The names in the usage of one row that this version doesn't know. A new one could change a price.
pub fn unknown_names(line: &[u8]) -> Vec<String> {
    const KNOWN: [&str; 14] = [
        "cache_creation",
        "cache_creation_input_tokens",
        "cache_read_input_tokens",
        "fallback_credit",
        "inference_geo",
        "input_tokens",
        "iterations",
        "output_tokens",
        "output_tokens_details",
        "server_tool_use",
        "service_tier",
        "speed",
        "ephemeral_5m_input_tokens",
        "ephemeral_1h_input_tokens",
    ];
    #[derive(Deserialize)]
    struct Row {
        message: Message,
    }
    #[derive(Deserialize)]
    struct Message {
        usage: HashMap<String, IgnoredAny>,
    }
    if USAGE.find(line).is_none() {
        return Vec::new();
    }
    serde_json::from_slice::<Row>(line).map_or_else(
        |_| Vec::new(),
        |row| {
            let names = row.message.usage.into_keys();
            names
                .filter(|name| !KNOWN.contains(&name.as_str()))
                .collect()
        },
    )
}
