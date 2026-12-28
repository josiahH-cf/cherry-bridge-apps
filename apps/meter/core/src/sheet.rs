//! "Save as spreadsheet": every project in every month.

use std::{
    fs::File,
    io::{self, Write},
    path::{Path, PathBuf},
};

use meter_reader::Tool;
use rust_xlsxwriter::{Format, Workbook, XlsxError};

use crate::{
    months::Month,
    view::{NoPrice, View},
};

pub struct MonthView {
    pub month: Month,
    /// The month isn't over yet.
    pub so_far: bool,
    pub view: View,
}

/// The columns, in the order of the tools: what was paid, and the estimate.
const PROJECTS: [&str; 13] = [
    "Month",
    "Project",
    "Claude: your payment, split",
    "ChatGPT: your payment, split",
    "Together",
    "Claude Code: estimate at list prices",
    "Codex: estimate at list prices",
    "Estimate together",
    "Tokens",
    "Tokens with no price yet",
    "Was it worth it?",
    "Why",
    "Hidden in the app",
];
const MONTHS: [&str; 7] = [
    "Month",
    "You paid for Claude",
    "You paid for ChatGPT",
    "Together",
    "Estimate at list prices",
    "Tokens",
    "Tokens with no price yet",
];

/// `not_read` says in words which files are missing in it.
pub fn write(months: &[MonthView], not_read: &[String]) -> Result<Vec<u8>, XlsxError> {
    let mut book = Workbook::new();
    let head = Format::new().set_bold().set_text_wrap();
    let whole = Format::new().set_num_format("$#,##0");
    let exact = Format::new().set_num_format("$#,##0.00");
    let count = Format::new().set_num_format("#,##0");

    let sheet = book.add_worksheet().set_name("Projects")?;
    for (column, name) in (0..).zip(PROJECTS) {
        sheet.write_with_format(0, column, name, &head)?;
        sheet.set_column_width(column, if column == 1 { 28 } else { 16 })?;
    }
    sheet.set_freeze_panes(1, 2)?;
    let mut row = 0;
    for month in months {
        for project in &month.view.projects {
            row += 1;
            sheet.write(row, 0, name(month))?;
            sheet.write(row, 1, &project.project.name)?;
            for (place, tool) in (0..).zip(Tool::ALL) {
                let Some(part) = project.parts.iter().find(|part| part.tool == tool) else {
                    continue;
                };
                if let Some(paid) = part.paid {
                    sheet.write_with_format(row, 2 + place, paid as f64, &whole)?;
                }
                if part.sum.unpriced < part.sum.tokens {
                    sheet.write_with_format(row, 5 + place, part.sum.estimate, &exact)?;
                }
            }
            if let Some(paid) = project.paid {
                sheet.write_with_format(row, 4, paid as f64, &whole)?;
            }
            if project.no_price == NoPrice::All {
                sheet.write(row, 7, "no price yet")?;
            } else {
                sheet.write_with_format(row, 7, project.sum.estimate, &exact)?;
            }
            sheet.write_with_format(row, 8, project.sum.tokens as f64, &count)?;
            sheet.write_with_format(row, 9, project.sum.unpriced as f64, &count)?;
            if let Some(verdict) = &project.verdict {
                sheet.write(row, 10, words(&verdict.answer))?;
                sheet.write(row, 11, &verdict.reason)?;
            }
            sheet.write(row, 12, if project.project.hidden { "yes" } else { "" })?;
        }
    }
    sheet.autofilter(0, 0, row, PROJECTS.len() as u16 - 1)?;

    let sheet = book.add_worksheet().set_name("Months")?;
    for (column, name) in (0..).zip(MONTHS) {
        sheet.write_with_format(0, column, name, &head)?;
        sheet.set_column_width(column, 18)?;
    }
    for (row, month) in (1..).zip(months) {
        sheet.write(row, 0, name(month))?;
        for (column, tool) in (1..).zip(&month.view.tools) {
            if let Some(cents) = tool.cents {
                sheet.write_with_format(row, column, cents as f64 / 100.0, &exact)?;
            }
        }
        // The exact sum, because the exact payments stand beside it.
        if month.view.paid.is_some() {
            let cents: u64 = month.view.tools.iter().filter_map(|tool| tool.cents).sum();
            sheet.write_with_format(row, 3, cents as f64 / 100.0, &exact)?;
        }
        if month.view.sum.no_price() == NoPrice::All {
            sheet.write(row, 4, "no price yet")?;
        } else {
            sheet.write_with_format(row, 4, month.view.sum.estimate, &exact)?;
        }
        sheet.write_with_format(row, 5, month.view.sum.tokens as f64, &count)?;
        sheet.write_with_format(row, 6, month.view.sum.unpriced as f64, &count)?;
    }

    let sheet = book.add_worksheet().set_name("What this is")?;
    sheet.set_column_width(0, 100)?;
    let lines = [
        "Your payment is what you entered, split across your projects by how much each one used. The shares are whole dollars.",
        "An estimate says what the same usage would cost at the makers' list prices. Nobody billed it. Fees for web search aren't in it.",
        "Usage with no price yet isn't in the estimates. Months follow your computer's time zone.",
    ];
    let missing = not_read
        .iter()
        .map(|files| format!("{files} So the numbers are incomplete."));
    for (row, line) in (0..).zip(lines.map(String::from).into_iter().chain(missing)) {
        sheet.write(row, 0, line)?;
    }
    book.save_to_buffer()
}

fn name(month: &MonthView) -> String {
    let so_far = if month.so_far { " (so far)" } else { "" };
    format!("{}{so_far}", month.month)
}

pub fn words(answer: &str) -> &'static str {
    match answer {
        "worth-it" => "Worth it",
        "not-worth-it" => "Not worth it",
        _ => "Too early",
    }
}

/// Save it under a name that is still free. No file of the person is ever replaced.
pub fn save(folder: &Path, name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    for number in 1..1000 {
        let more = if number == 1 {
            String::new()
        } else {
            format!(" ({number})")
        };
        let path = folder.join(format!("{name}{more}.xlsx"));
        match File::create_new(&path) {
            Ok(mut file) => return file.write_all(bytes).map(|()| path),
            Err(problem) if problem.kind() == io::ErrorKind::AlreadyExists => {}
            Err(problem) => return Err(problem),
        }
    }
    Err(io::Error::from(io::ErrorKind::AlreadyExists))
}
