//! The spreadsheet opens in another program's reader, and its sums match the screen.

mod made_up;

use std::collections::BTreeMap;

use calamine::{Data, Reader, Xlsx, open_workbook};
use made_up::Computer;
use serde_json::{Value, json};

fn number(cell: Option<&Data>) -> f64 {
    match cell {
        Some(Data::Float(number)) => *number,
        Some(Data::Int(number)) => *number as f64,
        _ => 0.0,
    }
}

#[test]
fn every_project_and_month_is_in_it_and_the_sums_match_the_screen() {
    let computer = Computer::new();
    let today = jiff::ZonedDateTime::now();
    let days = |ago: i64| {
        today
            .date()
            .saturating_sub(jiff::Span::new().days(ago))
            .to_string()
    };
    let rows: Vec<Value> = [(0, "Website", 7_500_000), (1, "Quotes", 2_500_000), (40, "Website", 333_333), (40, "Quotes", 666_667), (75, "Old", 5_000)]
        .iter()
        .enumerate()
        .map(|(number, (ago, project, output))| {
            json!({"type": "assistant", "timestamp": format!("{}T12:00:00Z", days(*ago)), "requestId": number.to_string(),
                "sessionId": project, "cwd": format!("/work/{project}"), "version": "2.4.1",
                "message": {"id": number.to_string(), "model": "claude-opus-5-5", "usage": {"input_tokens": 0, "output_tokens": output}}})
        })
        .chain([json!({"type": "assistant", "timestamp": format!("{}T12:00:00Z", days(40)), "requestId": "x", "sessionId": "x",
            "cwd": "/work/Quotes", "version": "2.4.1", "message": {"id": "x", "model": "claude-new-9", "usage": {"input_tokens": 0, "output_tokens": 1000}}})])
        .collect();
    computer.claude_file("p/a.jsonl", &rows.iter().collect::<Vec<_>>(), 1);
    computer.read();
    let meter = computer.open();
    let ask = |what: Value| meter.answer(what).unwrap();
    let screen = |month: &Value| ask(json!({"ask": "screen", "month": month}));

    while !screen(&Value::Null)["older"].is_null() {}
    let months = screen(&Value::Null)["months"].as_array().unwrap().clone();
    assert!(months.len() >= 3);
    for month in &months {
        ask(json!({"ask": "pay", "tool": "claude", "month": month, "cents": 9_999}));
    }
    let hidden = &screen(&Value::Null)["view"]["projects"][1];
    ask(
        json!({"ask": "judge", "project": hidden["id"], "month": months[1], "answer": "too-early", "reason": "=1+1"}),
    );
    ask(json!({"ask": "hide", "project": hidden["id"], "hidden": true}));

    let name = ask(json!({"ask": "save-sheet"}))["name"]
        .as_str()
        .unwrap()
        .to_owned();
    let path = computer.home().parent().unwrap().join(name);
    let mut book: Xlsx<_> = open_workbook(path).unwrap();
    let sheet = book.worksheet_range("Projects").unwrap();
    let mut found: BTreeMap<String, (usize, f64, f64, f64)> = BTreeMap::new();
    for row in sheet.rows().skip(1) {
        let month = row[0].to_string();
        let sum = found.entry(month[..7].to_owned()).or_default();
        sum.0 += 1;
        sum.1 += number(row.get(4));
        sum.2 += number(row.get(7));
        sum.3 += number(row.get(8));
    }
    assert_eq!(
        found.len(),
        months
            .iter()
            .filter(|month| screen(month)["view"]["tokens"] != 0)
            .count()
    );
    for (month, (rows, paid, estimate, tokens)) in &found {
        let screen = screen(&json!(month));
        assert_eq!(
            *rows,
            screen["view"]["projects"].as_array().unwrap().len(),
            "{month}"
        );
        assert_eq!(*paid, screen["view"]["paid"].as_f64().unwrap(), "{month}");
        assert_eq!(*paid, 100.0);
        assert!(
            (estimate - screen["view"]["estimate"].as_f64().unwrap()).abs() < 0.005,
            "{month}"
        );
        assert_eq!(
            *tokens,
            screen["view"]["tokens"].as_f64().unwrap(),
            "{month}"
        );
    }
    // The month that isn't over says so, a hidden project is there, and a reason stays text.
    assert!(
        sheet
            .rows()
            .any(|row| row[0].to_string().ends_with("(so far)"))
    );
    assert!(sheet.rows().any(|row| row[12] == "yes"));
    if let Some(row) = sheet.rows().find(|row| row[10] == "Too early") {
        assert_eq!(row[11].to_string(), "=1+1");
    }
}

/// Nothing in it looks more certain than it is: no $0 without a price, the exact payments, and a word
/// about files that couldn't be read.
#[test]
fn it_says_what_it_does_not_know() {
    let computer = Computer::new();
    let time = jiff::Timestamp::now().to_string();
    let row = |id: &str, message: Value| {
        json!({"type": "assistant", "timestamp": time, "requestId": id, "sessionId": id, "cwd": "/work/Trial",
            "version": "2.4.1", "message": message})
    };
    let new = row(
        "a",
        json!({"id": "a", "model": "claude-new-9", "usage": {"input_tokens": 0, "output_tokens": 1000}}),
    );
    let strange = row(
        "b",
        json!({"id": "b", "model": "claude-opus-5-5", "usage": {"tokens": {"in": 1}}}),
    );
    computer.claude_file("p/a.jsonl", &[&new], 1);
    computer.claude_file("p/b.jsonl", &[&strange], 1);
    computer.read();
    let meter = computer.open();
    let ask = |what: Value| meter.answer(what).unwrap();
    while !ask(json!({"ask": "screen"}))["older"].is_null() {}
    ask(json!({"ask": "pay", "tool": "claude", "cents": 10_049}));
    ask(json!({"ask": "pay", "tool": "codex", "cents": 2_002}));

    let name = ask(json!({"ask": "save-sheet"}))["name"].clone();
    let path = computer
        .home()
        .parent()
        .unwrap()
        .join(name.as_str().unwrap());
    let mut book: Xlsx<_> = open_workbook(path).unwrap();
    let months = book.worksheet_range("Months").unwrap();
    let month = months.rows().nth(1).unwrap();
    assert_eq!(
        [&month[1], &month[2], &month[3]].map(|cell| number(Some(cell))),
        [100.49, 20.02, 120.51]
    );
    assert_eq!(month[4], "no price yet");
    let projects = book.worksheet_range("Projects").unwrap();
    assert_eq!(projects.rows().nth(1).unwrap()[7], "no price yet");
    let about = book.worksheet_range("What this is").unwrap();
    assert!(about.rows().any(|row| {
        row[0] == "Couldn't read 1 file from Claude Code 2.4. So the numbers are incomplete."
    }));
}
