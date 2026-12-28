//! What usage would cost at the makers' list prices. A price that nobody knows is never guessed.

use std::{collections::HashMap, fs, io, path::Path};

use cherry_core::{
    signature::genuine,
    update::{Problem, Source},
};
use jiff::{Timestamp, civil::Date, tz::TimeZone};
use meter_reader::Tokens;
use serde::Deserialize;

/// The list that this version brought along.
const BUILT_IN: &str = include_str!("../../prices.json");
const FORMAT: u32 = 1;
const FILE: &str = "prices.json";
const SIGNATURE: &str = "prices.json.sig";

#[derive(Debug, Clone, Deserialize)]
pub struct Prices {
    format: u32,
    /// When somebody last compared it with the makers' pages.
    pub checked: Date,
    models: HashMap<String, Model>,
}

#[derive(Debug, Clone, Deserialize)]
struct Model {
    maker: String,
    /// False once the maker sends people to a newer one.
    #[serde(default = "yes")]
    current: bool,
    prices: Vec<Price>,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
struct Price {
    from: Date,
    #[serde(flatten)]
    rates: Rates,
    /// The prices of a faster service, by its name.
    #[serde(default)]
    speeds: HashMap<String, Rates>,
    /// What a promised region multiplies them with, by its name.
    #[serde(default)]
    regions: HashMap<String, f64>,
}

/// US dollars for a million tokens of each kind. A kind without a price has none here.
#[derive(Debug, Clone, Deserialize)]
struct Rates {
    input: Option<f64>,
    output: Option<f64>,
    cache_read: Option<f64>,
    cache_write_5m: Option<f64>,
    cache_write_1h: Option<f64>,
    cache_write_30m: Option<f64>,
    long_context: Option<LongContext>,
}

/// Above so many tokens in one question, all of its tokens cost more.
#[derive(Debug, Clone, Deserialize)]
struct LongContext {
    over: u64,
    input_times: f64,
    output_times: f64,
}

/// What some usage would cost.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Cost {
    pub dollars: f64,
    /// Tokens that have no price yet. They aren't in `dollars`.
    pub unpriced: u64,
}

impl Prices {
    pub fn built_in() -> Self {
        serde_json::from_str(BUILT_IN).expect("the tests read this list too")
    }

    fn read(bytes: &[u8]) -> Result<Self, Problem> {
        serde_json::from_slice(bytes).map_err(|_| Problem::NotGenuine)
    }

    /// The newest list on this computer: the one from our address, or the one in the app.
    pub fn newest(folder: &Path, key: &str) -> Self {
        let saved = || -> io::Result<Self> {
            let file = fs::read(folder.join(FILE))?;
            let signature = fs::read_to_string(folder.join(SIGNATURE))?;
            if !genuine(&file, &signature, key) {
                return Err(io::Error::other("not what we signed"));
            }
            serde_json::from_slice(&file).map_err(io::Error::from)
        };
        let ours = Self::built_in();
        match saved() {
            Ok(saved) if saved.format <= FORMAT && saved.checked >= ours.checked => saved,
            _ => ours,
        }
    }

    /// Ask our address for a newer list and keep it. A wrong one is ignored, and the last good one
    /// stays. True means that there is one only for a newer version of this app.
    pub async fn refresh(folder: &Path, source: &Source) -> Result<bool, Problem> {
        let Some((file, signature)) = source.signed(FILE).await? else {
            return Ok(false);
        };
        #[derive(Deserialize)]
        struct Format {
            format: u32,
        }
        let Format { format } = serde_json::from_slice(&file).map_err(|_| Problem::NotGenuine)?;
        if format > FORMAT {
            return Ok(true);
        }
        Self::read(&file)?;
        let keep = || {
            fs::create_dir_all(folder)?;
            // The signature last: until it fits, the list in the app is used.
            fs::write(folder.join(FILE), &file)?;
            fs::write(folder.join(SIGNATURE), &signature)
        };
        keep().map(|()| false).map_err(|_| Problem::NotInstalled)
    }

    /// The price of one answer on its day.
    pub fn cost(&self, model: &str, extra: &str, tokens: &Tokens, at: i64) -> Cost {
        let nothing = Cost {
            dollars: 0.0,
            unpriced: tokens.total(),
        };
        let Some((rates, times)) = self.rates(model, extra, at) else {
            return nothing;
        };
        let (mut input_times, mut output_times) = (times, times);
        match &rates.long_context {
            Some(long) if tokens.prompt() > long.over => {
                input_times *= long.input_times;
                output_times *= long.output_times;
            }
            _ => {}
        }
        let kinds = [
            (tokens.input, rates.input, input_times),
            (tokens.cache_read, rates.cache_read, input_times),
            (tokens.cache_write_5m, rates.cache_write_5m, input_times),
            (tokens.cache_write_1h, rates.cache_write_1h, input_times),
            (tokens.cache_write_30m, rates.cache_write_30m, input_times),
            (tokens.output, rates.output, output_times),
        ];
        let mut cost = Cost::default();
        for (count, price, times) in kinds {
            match price {
                Some(price) => cost.dollars += count as f64 * price * times / 1_000_000.0,
                None => cost.unpriced += count,
            }
        }
        cost
    }

    fn on(&self, model: &str, at: i64) -> Option<&Price> {
        let prices = &self.models.get(model)?.prices;
        let day = Timestamp::from_millisecond(at).ok()?;
        let day = day.to_zoned_datetime(TimeZone::UTC).date();
        // Usage from before the first known day takes the first price.
        let began = prices.iter().filter(|price| price.from <= day);
        began
            .max_by_key(|price| price.from)
            .or_else(|| prices.iter().min_by_key(|price| price.from))
    }

    /// Everything that changes the price needs a price of its own.
    fn rates(&self, model: &str, extra: &str, at: i64) -> Option<(&Rates, f64)> {
        let price = self.on(model, at)?;
        let mut rates = &price.rates;
        let mut times = 1.0;
        for word in extra.split(',').filter(|word| !word.is_empty()) {
            match word.strip_prefix("region:") {
                Some(region) => times *= price.regions.get(region)?,
                None => rates = price.speeds.get(word)?,
            }
        }
        Some((rates, times))
    }

    /// Another current model of the same maker that costs at most half as much: the newest one, and
    /// of several new ones the most expensive.
    pub fn at_half(&self, model: &str, at: i64) -> Option<&str> {
        let maker = &self.models.get(model)?.maker;
        let usual = |model: &str| {
            let rates = &self.on(model, at)?.rates;
            Some((rates.input?, rates.output?))
        };
        let (input, output) = usual(model)?;
        let half = self.models.iter().filter(|(name, other)| {
            let cheap = usual(name).is_some_and(|(i, o)| i * 2.0 <= input && o * 2.0 <= output);
            cheap && other.current && other.maker == *maker
        });
        let order = |(name, other): &(&String, &Model)| {
            let since = other.prices.iter().map(|price| price.from).min();
            (since, usual(name).map(|(input, _)| (input * 1e6) as u64))
        };
        half.max_by(|a, b| order(a).cmp(&order(b)).then(a.0.cmp(b.0)))
            .map(|(name, _)| name.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(models: &str) -> Prices {
        let text =
            format!(r#"{{"format": 1, "checked": "2026-12-27", "later": 1, "models": {models}}}"#);
        serde_json::from_str(&text).unwrap()
    }

    fn at(day: &str) -> i64 {
        let time: Timestamp = format!("{day}T12:00:00Z").parse().unwrap();
        time.as_millisecond()
    }

    const MILLION: Tokens = Tokens {
        input: 1_000_000,
        output: 1_000_000,
        cache_read: 1_000_000,
        cache_write_5m: 1_000_000,
        cache_write_1h: 1_000_000,
        cache_write_30m: 0,
    };

    #[test]
    fn each_kind_has_its_price() {
        let prices = Prices::built_in();
        let day = at("2026-12-22");
        let cost = prices.cost("claude-opus-5-6", "", &MILLION, day);
        assert_eq!(
            cost,
            Cost {
                dollars: 4.0 + 20.0 + 0.2 + 5.0 + 8.0,
                unpriced: 0
            }
        );
        // The same model in the fast mode, and with a promised region.
        let cost = prices.cost("claude-opus-5-6", "fast", &MILLION, day);
        assert!((cost.dollars - (8.0 + 40.0 + 0.4 + 10.0 + 16.0)).abs() < 1e-9);
        let cost = prices.cost("claude-opus-5-6", "region:us", &MILLION, day);
        assert!((cost.dollars - 37.2 * 1.1).abs() < 1e-9);
        // OpenAI has one price for writing to the cache.
        let written = Tokens {
            cache_write_30m: 1_000_000,
            ..Tokens::default()
        };
        // A price from its own day on, and before its first day the first one.
        for (day, dollars) in [
            ("2026-07-01", 12.5),
            ("2026-08-21", 10.0),
            ("2026-12-01", 12.5),
        ] {
            assert_eq!(
                prices.cost("gpt-5.6-sol", "", &written, at(day)).dollars,
                dollars,
                "{day}"
            );
        }
    }

    #[test]
    fn a_long_question_costs_more_as_a_whole() {
        let prices = Prices::built_in();
        let day = at("2026-12-22");
        let cost = |input, read| {
            let tokens = Tokens {
                input,
                cache_read: read,
                output: 1_000,
                ..Tokens::default()
            };
            prices.cost("gpt-6.2-sol", "", &tokens, day).dollars
        };
        assert!((cost(272_000, 0) - (0.544 + 0.01)).abs() < 1e-9);
        assert!((cost(272_000, 1) - (1.088 + 0.0000002 + 0.015)).abs() < 1e-9);
    }

    #[test]
    fn nothing_is_guessed() {
        let prices = list(
            r#"{"known": {"maker": "a", "prices": [{"from": "2026-01-01", "input": 1.0, "output": 2.0}]}}"#,
        );
        let day = at("2026-12-22");
        let all = MILLION.total();
        for (model, extra) in [
            ("unknown", ""),
            ("known-2", ""),
            ("known", "fast"),
            ("known", "region:us"),
        ] {
            let cost = prices.cost(model, extra, &MILLION, day);
            assert_eq!(
                cost,
                Cost {
                    dollars: 0.0,
                    unpriced: all
                },
                "{model} {extra}"
            );
        }
        // Only the kinds without a price are left out.
        let cost = prices.cost("known", "", &MILLION, day);
        assert_eq!(
            cost,
            Cost {
                dollars: 3.0,
                unpriced: 3_000_000
            }
        );
    }

    #[test]
    fn finds_the_best_model_at_half_the_price() {
        let prices = Prices::built_in();
        let day = at("2026-12-22");
        assert_eq!(
            prices.at_half("claude-opus-5-6", day),
            Some("claude-sonnet-5-6")
        );
        assert_eq!(
            prices.at_half("claude-fable-5-2", day),
            Some("claude-opus-5-6")
        );
        assert_eq!(prices.at_half("gpt-6.3-astra", day), Some("gpt-6.2-sol"));
        assert_eq!(prices.at_half("claude-haiku-5-5", day), None);
        assert_eq!(prices.at_half("unknown", day), None);
        let close = |other: f64| {
            let one = |name: &str, price: f64| {
                format!(
                    r#""{name}": {{"maker": "a", "prices": [{{"from": "2026-01-01", "input": {price}, "output": {price}}}]}}"#
                )
            };
            list(&format!("{{{}, {}}}", one("big", 2.0), one("small", other)))
        };
        assert_eq!(close(1.0).at_half("big", day), Some("small"));
        assert_eq!(close(1.01).at_half("big", day), None);
    }

    #[test]
    fn the_list_in_the_app_is_whole() {
        let prices = Prices::built_in();
        assert_eq!(prices.format, FORMAT);
        for (name, model) in &prices.models {
            assert!(
                ["anthropic", "openai"].contains(&model.maker.as_str()),
                "{name}"
            );
            assert!(!model.prices.is_empty(), "{name}");
            for price in &model.prices {
                for rates in std::iter::once(&price.rates).chain(price.speeds.values()) {
                    assert!(
                        rates.input > rates.cache_read && rates.output > rates.input,
                        "{name}"
                    );
                }
            }
        }
    }
}
