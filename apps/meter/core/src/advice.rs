//! At most one next step, with the numbers behind it. When nothing fits, it says so.

use std::collections::HashMap;

use jiff::{ToSpan, civil::Date};
use meter_reader::Tool;
use serde::{Deserialize, Serialize};

use crate::{
    months::{DAYS, Month},
    prices::Prices,
    view::{Chat, State, View},
};

/// First guesses. Change them here, and nowhere else.
pub mod limits {
    /// The monthly question is about so many projects.
    pub const COSTLIEST: usize = 3;
    /// The monthly question leaves out projects below this, in dollars.
    pub const SMALLEST_QUESTION: f64 = 5.0;
    /// A subscription is barely used when the estimate is under this part of what the person pays.
    pub const BARELY_USED: f64 = 0.25;
    /// So many short conversations have to be there before they say something.
    pub const SHORT_CHATS: usize = 20;
    /// A conversation is short below so many tokens of output.
    pub const SHORT_OUTPUT: u64 = 2_000;
    /// More than this part of them has to use a model that costs at least twice as much as another.
    pub const EXPENSIVE_PART: f64 = 0.6;
    /// "Not now" hides a rule for so many days.
    pub const NOT_NOW_DAYS: i64 = 30;
}
use limits::*;

/// The three rules, in the order in which they are checked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Rule {
    NotWorthIt,
    BarelyUsed,
    SmallJobs,
}

impl Rule {
    /// The guide on our site that belongs to it.
    pub fn guide(self) -> &'static str {
        match self {
            Self::NotWorthIt => {
                "https://cherrybridge.ai/resources/when-an-ai-project-costs-too-much"
            }
            Self::BarelyUsed => {
                "https://cherrybridge.ai/resources/is-your-ai-subscription-worth-it"
            }
            Self::SmallJobs => "https://cherrybridge.ai/resources/smaller-model-for-small-jobs",
        }
    }

    pub fn setting(self) -> &'static str {
        match self {
            Self::NotWorthIt => "not now: not worth it",
            Self::BarelyUsed => "not now: barely used",
            Self::SmallJobs => "not now: small jobs",
        }
    }
}

/// One suggestion with its numbers.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "rule", rename_all = "kebab-case")]
pub enum Advice {
    NotWorthIt {
        project: String,
        month: String,
        paid: Option<u64>,
        not_entered: f64,
        /// All payments of that month.
        all: Option<u64>,
    },
    BarelyUsed {
        tool: Tool,
        cents: u64,
        estimate: f64,
    },
    SmallJobs {
        tool: Tool,
        short: usize,
        expensive: usize,
        model: String,
        cheaper: String,
    },
}

impl Advice {
    pub fn rule(&self) -> Rule {
        match self {
            Self::NotWorthIt { .. } => Rule::NotWorthIt,
            Self::BarelyUsed { .. } => Rule::BarelyUsed,
            Self::SmallJobs { .. } => Rule::SmallJobs,
        }
    }
}

/// Until when "Not now" hides a rule.
pub fn hidden_until(today: Date) -> Date {
    today.saturating_add(NOT_NOW_DAYS.days())
}

/// The costliest projects of a month that the person can see, the most expensive first.
pub fn costliest(view: &View) -> impl Iterator<Item = &crate::view::ProjectView> {
    view.projects
        .iter()
        .filter(|project| !project.project.hidden && project.shown() > 0.0)
        .take(COSTLIEST)
}

/// It was among the costliest of the month that just ended, and the person said it wasn't worth it.
pub fn not_worth_it(month: Month, view: &View) -> Option<Advice> {
    let project = costliest(view).find(|project| {
        let verdict = project.verdict.as_ref();
        verdict.is_some_and(|v| v.month == month.to_string() && v.answer == "not-worth-it")
    })?;
    Some(Advice::NotWorthIt {
        project: project.project.name.clone(),
        month: month.to_string(),
        paid: project.paid,
        not_entered: project.not_entered,
        all: view.paid,
    })
}

/// The person pays for a tool and hardly uses it. `first` holds the first day of each tool.
///
/// Usage without a price or files that nobody could read would make the estimate too small, and
/// then this says nothing.
pub fn barely_used(
    view: &View,
    first: &HashMap<Tool, Date>,
    today: Date,
    incomplete: impl Fn(Tool) -> bool,
) -> Option<Advice> {
    view.tools.iter().find_map(|tool| {
        let cents = tool.cents.filter(|cents| *cents > 0)?;
        let since = first.get(&tool.tool)?;
        let full = *since <= today.saturating_sub(DAYS.days());
        let used = matches!(tool.state, State::Split | State::NotUsed);
        let little = tool.sum.estimate < cents as f64 / 100.0 * BARELY_USED;
        let sure = tool.sum.unpriced == 0 && !view.crosses && !incomplete(tool.tool);
        (full && used && little && sure).then_some(Advice::BarelyUsed {
            tool: tool.tool,
            cents,
            estimate: tool.sum.estimate,
        })
    })
}

/// Many short conversations used a model that costs at least twice as much as another one of the
/// same maker.
pub fn small_jobs<K>(
    chats: &HashMap<(Tool, K), Chat>,
    prices: &Prices,
    now: i64,
) -> Option<Advice> {
    Tool::ALL.into_iter().find_map(|tool| {
        let short = chats
            .iter()
            .filter(|((of, _), chat)| *of == tool && chat.output < SHORT_OUTPUT);
        let mut count = 0;
        let mut expensive: HashMap<&str, usize> = HashMap::new();
        for (_, chat) in short {
            count += 1;
            // The model that wrote the most in it. On a tie the name decides, so it stays the same.
            let main = chat
                .models
                .iter()
                .max_by_key(|(name, output)| (**output, *name));
            if let Some((model, _)) = main
                && prices.at_half(model, now).is_some()
            {
                *expensive.entry(model).or_default() += 1;
            }
        }
        let all: usize = expensive.values().sum();
        if count < SHORT_CHATS || all as f64 <= count as f64 * EXPENSIVE_PART {
            return None;
        }
        let most = expensive
            .iter()
            .max_by_key(|(name, count)| (**count, **name));
        let (model, _) = most?;
        Some(Advice::SmallJobs {
            tool,
            short: count,
            expensive: all,
            model: (*model).into(),
            cheaper: prices.at_half(model, now)?.into(),
        })
    })
}
