//! Days and months in the person's own time zone.

use std::fmt;

use jiff::{ToSpan, ZonedDateTime, civil::Date, tz::TimeZone};

/// The first view has this many days, because Claude Code keeps no more unless somebody asks it to.
pub const DAYS: i64 = 30;

/// A calendar month. As text it is `2026-12`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Month(Date);

impl Month {
    pub fn of(day: Date) -> Self {
        Self(day.first_of_month())
    }

    pub fn read(text: &str) -> Option<Self> {
        format!("{text}-01").parse().ok().map(Self)
    }

    pub fn before(self) -> Self {
        Self(self.0.saturating_sub(1.month()))
    }

    pub fn after(self) -> Self {
        Self(self.0.saturating_add(1.month()))
    }

    pub fn first_day(self) -> Date {
        self.0
    }

    pub fn range(self, zone: &TimeZone) -> Range {
        Range {
            from: start(self.0, zone),
            to: start(self.after().0, zone),
        }
    }
}

impl fmt::Display for Month {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0.strftime("%Y-%m"))
    }
}

/// From a moment on, and before another one, in milliseconds since 1970.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Range {
    pub from: i64,
    pub to: i64,
}

/// Today and the 29 days before it.
pub fn last_days(now: &ZonedDateTime) -> Range {
    let first = now.date().saturating_sub((DAYS - 1).days());
    Range {
        from: start(first, now.time_zone()),
        to: start(now.date().saturating_add(1.day()), now.time_zone()),
    }
}

/// The day of a moment.
pub fn day(at: i64, zone: &TimeZone) -> Date {
    let time = jiff::Timestamp::from_millisecond(at).unwrap_or_default();
    time.to_zoned_datetime(zone.clone()).date()
}

fn start(day: Date, zone: &TimeZone) -> i64 {
    day.to_zoned_datetime(zone.clone())
        .map_or(0, |time| time.timestamp().as_millisecond())
}
