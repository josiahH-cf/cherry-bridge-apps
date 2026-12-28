//! What some days or a month looked like: what the person paid, split across their projects.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::Arc,
    time::{Duration, Instant},
};

use meter_reader::{Code, Tool};
use serde::Serialize;

use crate::{
    months::Range,
    prices::Prices,
    projects::Project,
    split::{dollars, split},
    store::{Result, Store, Verdict},
};

/// A sum of usage.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
pub struct Sum {
    /// The estimate at list prices.
    pub estimate: f64,
    pub tokens: u64,
    /// Tokens without a price. They are in `tokens`, but not in `estimate`.
    pub unpriced: u64,
}

impl Sum {
    fn add(&mut self, other: Sum) {
        self.estimate += other.estimate;
        self.tokens += other.tokens;
        self.unpriced += other.unpriced;
    }

    pub fn no_price(&self) -> NoPrice {
        match self.unpriced {
            0 => NoPrice::Never,
            all if all == self.tokens => NoPrice::All,
            _ => NoPrice::Part,
        }
    }
}

/// Is a part of the usage without a price?
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum NoPrice {
    Never,
    Part,
    All,
}

/// What happened to the payment for one tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    /// The person didn't say what they pay.
    NotEntered,
    /// The last 30 days aren't complete, so nothing is split.
    StillReading,
    NotUsed,
    /// None of its usage has a price.
    NotSplit,
    Split,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolView {
    pub tool: Tool,
    pub state: State,
    /// What the person entered, in cents.
    pub cents: Option<u64>,
    /// Its part of all payments in whole dollars. The projects add up to it.
    pub paid: Option<u64>,
    /// The person left its field empty, because they don't pay for it.
    pub left_empty: bool,
    #[serde(flatten)]
    pub sum: Sum,
}

#[derive(Debug, Clone, Serialize)]
pub struct Part {
    pub tool: Tool,
    /// This project's share of the payment.
    pub paid: Option<u64>,
    #[serde(flatten)]
    pub sum: Sum,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProjectView {
    #[serde(flatten)]
    pub project: Project,
    /// The shares of all payments. `None` when no payment was split here.
    pub paid: Option<u64>,
    /// The estimate for the tools whose payment nobody entered.
    pub not_entered: f64,
    pub no_price: NoPrice,
    #[serde(flatten)]
    pub sum: Sum,
    pub parts: Vec<Part>,
    pub verdict: Option<Verdict>,
}

impl ProjectView {
    /// The amount that stands beside it on the screen, for the order and for the monthly question.
    pub fn shown(&self) -> f64 {
        self.paid.unwrap_or(0) as f64 + self.not_entered
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct View {
    pub tools: Vec<ToolView>,
    /// The most expensive first. Hidden ones are here too, and say so.
    pub projects: Vec<ProjectView>,
    /// All payments together in whole dollars, or `None` when nobody entered one.
    pub paid: Option<u64>,
    #[serde(flatten)]
    pub sum: Sum,
    /// The models without a price.
    pub without_price: BTreeSet<String>,
    /// A running total began before this time, so a part of it is left out.
    pub crosses: bool,
}

/// One conversation, for the suggestion about small jobs.
#[derive(Debug, Default)]
pub struct Chat {
    pub output: u64,
    /// The output of each model in it.
    pub models: HashMap<String, u64>,
}

/// Everything about some time that only the answers and the prices decide. What the person does with
/// their projects and payments doesn't change it.
#[derive(Debug, Default)]
pub struct Counted {
    /// The usage in each folder.
    sums: HashMap<(i64, Tool), Sum>,
    without_price: BTreeSet<String>,
    crosses: bool,
    /// The conversations of each tool.
    pub chats: HashMap<(Tool, Code), Chat>,
}

/// Something counted before. A month can have hundreds of thousands of answers, and every press of a
/// button shows the month again.
pub struct Kept {
    pub range: Range,
    /// An answer in this time changed since then.
    pub stale: bool,
    prices: Arc<Prices>,
    at: Instant,
    took: Duration,
    counted: Arc<Counted>,
}

/// While files are being read, counting gets one part in so many of the time.
const WHILE_READING: u32 = 10;

/// Count the answers in some time. `exact` is false while they are still being read, and then the
/// result can be a moment old.
pub fn count(
    store: &Store,
    prices: &Arc<Prices>,
    range: Range,
    exact: bool,
) -> Result<Arc<Counted>> {
    let mut all = store.kept.borrow_mut();
    let fits = |kept: &Kept| kept.range == range && Arc::ptr_eq(&kept.prices, prices);
    if let Some(kept) = all.iter().find(|kept| fits(kept))
        && (!kept.stale || !exact && kept.at.elapsed() < kept.took * WHILE_READING)
    {
        return Ok(kept.counted.clone());
    }
    let at = Instant::now();
    let counted = Arc::new(count_again(store, prices, range)?);
    all.retain(|kept| kept.range != range && Arc::ptr_eq(&kept.prices, prices));
    all.push(Kept {
        range,
        stale: false,
        prices: prices.clone(),
        at,
        took: at.elapsed(),
        counted: counted.clone(),
    });
    Ok(counted)
}

fn count_again(store: &Store, prices: &Prices, range: Range) -> Result<Counted> {
    let mut counted = Counted::default();
    store.usage(range, |usage| {
        if usage.crosses {
            counted.crosses = true;
            return;
        }
        let cost = prices.cost(usage.model, usage.extra, &usage.tokens, usage.at);
        if cost.unpriced > 0 && !counted.without_price.contains(usage.model) {
            counted.without_price.insert(usage.model.into());
        }
        let sum = counted.sums.entry((usage.folder, usage.tool)).or_default();
        sum.add(Sum {
            estimate: cost.dollars,
            tokens: usage.tokens.total(),
            unpriced: cost.unpriced,
        });
        let chat = counted.chats.entry((usage.tool, usage.chat)).or_default();
        chat.output += usage.tokens.output;
        match chat.models.get_mut(usage.model) {
            Some(output) => *output += usage.tokens.output,
            None => {
                chat.models.insert(usage.model.into(), usage.tokens.output);
            }
        }
    })?;
    Ok(counted)
}

/// `payments` holds what the person entered for each tool. `complete` is false while the time is
/// still being read, and then nothing is split.
pub fn view(
    store: &Store,
    counted: &Counted,
    payments: &HashMap<Tool, u64>,
    complete: bool,
) -> Result<View> {
    let mut projects = store.projects()?;
    let folders = store.projects_of_folders()?;
    let mut sums: BTreeMap<(i64, Tool), Sum> = BTreeMap::new();
    for ((folder, tool), sum) in &counted.sums {
        if let Some(&project) = folders.get(folder) {
            sums.entry((project, *tool)).or_default().add(*sum);
        }
    }
    let mut all = Sum::default();
    let mut found: BTreeMap<i64, ProjectView> = BTreeMap::new();
    for ((id, tool), sum) in sums {
        let Some(project) = found
            .get(&id)
            .map(|p| p.project.clone())
            .or_else(|| projects.remove(&id))
        else {
            continue; // the next look has it
        };
        all.add(sum);
        let entry = found.entry(id).or_insert_with(|| ProjectView {
            project,
            paid: None,
            not_entered: 0.0,
            no_price: NoPrice::Never,
            sum: Sum::default(),
            parts: Vec::new(),
            verdict: None,
        });
        entry.sum.add(sum);
        entry.no_price = entry.sum.no_price();
        entry.parts.push(Part {
            tool,
            paid: None,
            sum,
        });
    }

    // All payments are rounded once, together. Rounding each of them could miss their sum by a dollar.
    let entered = Tool::ALL.map(|tool| payments.get(&tool).copied());
    let sum: u64 = entered.iter().flatten().sum();
    let whole = split(
        dollars(sum),
        &entered.map(|cents| cents.unwrap_or(0) as f64),
    );
    let mut tools = Vec::new();
    for ((tool, cents), whole) in Tool::ALL.into_iter().zip(entered).zip(whole) {
        let mut parts: Vec<(&mut Option<u64>, &mut f64, &mut Part)> = found
            .values_mut()
            .flat_map(|project| {
                let ProjectView {
                    paid,
                    not_entered,
                    parts,
                    ..
                } = project;
                let part = parts.iter_mut().find(|part| part.tool == tool);
                part.map(|part| (paid, not_entered, part))
            })
            .collect();
        let mut sum = Sum::default();
        parts.iter().for_each(|(_, _, part)| sum.add(part.sum));
        let state = match cents {
            None => State::NotEntered,
            Some(_) if !complete => State::StillReading,
            Some(_) if sum.tokens == 0 => State::NotUsed,
            Some(_) if sum.estimate <= 0.0 => State::NotSplit,
            Some(_) => State::Split,
        };
        if state == State::NotEntered || state == State::StillReading {
            for (_, not_entered, part) in &mut parts {
                **not_entered += part.sum.estimate;
            }
        }
        if state == State::Split {
            let estimates: Vec<f64> = parts.iter().map(|(_, _, part)| part.sum.estimate).collect();
            for ((paid, _, part), share) in parts.iter_mut().zip(split(whole, &estimates)) {
                // Usage without any price has no share, and that isn't the same as nothing.
                if part.sum.estimate > 0.0 {
                    part.paid = Some(share);
                    **paid = Some(paid.unwrap_or(0) + share);
                }
            }
        }
        tools.push(ToolView {
            tool,
            state,
            cents,
            paid: cents.map(|_| whole),
            left_empty: store.left_empty(tool)?,
            sum,
        });
    }

    let mut projects: Vec<ProjectView> = found.into_values().collect();
    projects.sort_by(|a, b| {
        let order = b.shown().total_cmp(&a.shown());
        order
            .then(b.sum.estimate.total_cmp(&a.sum.estimate))
            .then(b.sum.tokens.cmp(&a.sum.tokens))
            .then_with(|| a.project.name.cmp(&b.project.name))
    });
    Ok(View {
        paid: tools
            .iter()
            .filter_map(|tool| tool.paid)
            .reduce(|a, b| a + b),
        tools,
        projects,
        sum: all,
        without_price: counted.without_price.clone(),
        crosses: counted.crosses,
    })
}
