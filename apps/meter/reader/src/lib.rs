//! Counts what Claude Code and Codex write down on this computer.
//!
//! It takes numbers, dates, models and folders from their files, and nothing else. No sentence of a
//! conversation leaves this crate. It never changes, moves or deletes one of those files.

pub mod claude;
pub mod codex;
pub mod find;
pub mod folder;
mod lines;
pub mod read;

use std::{fmt, ops::AddAssign};

use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use sha2::{Digest, Sha256};

/// Files that an older version counted differently are read again from their start.
pub const COUNTED_BY: u32 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Claude,
    Codex,
}

impl Tool {
    pub const ALL: [Tool; 2] = [Tool::Claude, Tool::Codex];

    /// The word that stands for it in the database and between the programs.
    pub fn word(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Claude => "Claude Code",
            Self::Codex => "Codex",
        }
    }
}

/// What one answer used. Each kind has its own price, and no token stands in two of them: `input`
/// is only what came from no cache and went into none.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Tokens {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write_5m: u64,
    pub cache_write_1h: u64,
    pub cache_write_30m: u64,
}

impl Tokens {
    pub fn total(&self) -> u64 {
        self.prompt() + self.output
    }

    /// Everything that went in. Prices for long conversations look at this.
    pub fn prompt(&self) -> u64 {
        self.input
            + self.cache_read
            + self.cache_write_5m
            + self.cache_write_1h
            + self.cache_write_30m
    }
}

impl AddAssign for Tokens {
    fn add_assign(&mut self, other: Self) {
        self.input += other.input;
        self.output += other.output;
        self.cache_read += other.cache_read;
        self.cache_write_5m += other.cache_write_5m;
        self.cache_write_1h += other.cache_write_1h;
        self.cache_write_30m += other.cache_write_30m;
    }
}

/// A one-way code. It tells two things apart without saying what they are.
#[derive(Clone, Copy, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Code(pub [u8; 16]);

impl Code {
    pub fn of(parts: &[&str]) -> Self {
        let mut hash = Sha256::new();
        for part in parts {
            hash.update(part.as_bytes());
            hash.update([0]);
        }
        Self::cut(&hash.finalize())
    }

    fn cut(hash: &[u8]) -> Self {
        Self(hash[..16].try_into().expect("a hash is longer than that"))
    }
}

impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|byte| write!(f, "{byte:02x}"))
    }
}

impl fmt::Debug for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

impl Serialize for Code {
    fn serialize<S: Serializer>(&self, out: S) -> Result<S::Ok, S::Error> {
        out.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Code {
    fn deserialize<D: Deserializer<'de>>(from: D) -> Result<Self, D::Error> {
        let text = String::deserialize(from)?;
        let number = u128::from_str_radix(&text, 16).map_err(de::Error::custom)?;
        Ok(Self(number.to_be_bytes()))
    }
}

/// One answer of a model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Answer {
    /// The same answer has the same code in every file that holds it.
    pub code: Code,
    /// When it came, in milliseconds since 1970.
    pub at: i64,
    /// Only a running total was written down, so this usage began at some time after this.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub began: Option<i64>,
    pub model: String,
    /// What changes the price of this answer, such as `fast` or `region:us`. Mostly empty.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub extra: String,
    pub tokens: Tokens,
    /// The conversation that it belongs to.
    pub chat: Code,
    /// The folder where the person worked.
    pub folder: String,
}

/// A time in one of their files, in milliseconds since 1970.
pub(crate) fn time(text: &str) -> Option<i64> {
    text.parse::<jiff::Timestamp>()
        .ok()
        .map(|time| time.as_millisecond())
}

/// `2.4.17` as people say it: `2.4`.
pub(crate) fn short_version(text: &str) -> String {
    let short: Vec<&str> = text.split('.').take(2).collect();
    let fits = |c: char| c.is_ascii_alphanumeric() || ".-".contains(c);
    short
        .join(".")
        .chars()
        .filter(|c| fits(*c))
        .take(20)
        .collect()
}

/// The name of a model as a tool wrote it down, or `unknown`.
pub(crate) fn model_name(text: &str) -> String {
    if text.is_empty() || text.len() > 160 || text.chars().any(char::is_control) {
        "unknown".into()
    } else {
        text.into()
    }
}
