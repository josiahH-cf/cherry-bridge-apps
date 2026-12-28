//! Counting: the cases of the two older readers with the totals that those gave, and the ways in
//! which Claude Code repeats itself.

mod made_up;

use made_up::Computer;
use meter_core::months::Range;
use serde_json::{Value, json};

/// All tokens from a moment on, in one folder or in all of them.
fn tokens(computer: &Computer, from: i64, folder: Option<&str>) -> u64 {
    let store = computer.store();
    let projects = store.projects().unwrap();
    let folders = store.projects_of_folders().unwrap();
    let range = Range { from, to: i64::MAX };
    let mut sum = 0;
    let inside = |id: i64| {
        let copies = &projects[&folders[&id]].copies;
        folder.is_none_or(|folder| copies.iter().any(|copy| copy.path == folder))
    };
    store
        .usage(range, |usage| {
            if !usage.crosses && inside(usage.folder) {
                sum += usage.tokens.total();
            }
        })
        .unwrap();
    sum
}

#[test]
fn the_old_readers_cases_give_the_same_totals() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("old-reader.json")).unwrap();
    assert!(cases.len() >= 27);
    for case in &cases {
        let files: Vec<Vec<String>> = serde_json::from_value(case["files"].clone()).unwrap();
        // The order in which the files are read must not matter, so each case runs both ways.
        for turned in [false, true] {
            let computer = Computer::new();
            for (number, lines) in files.iter().enumerate() {
                let age = if turned { files.len() - number } else { number };
                computer.codex_file(&format!("{number}.jsonl"), &lines.concat(), age as u64);
            }
            computer.read();
            assert_eq!(
                tokens(
                    &computer,
                    case["from"].as_i64().unwrap(),
                    case["folder"].as_str()
                ),
                case["tokens"].as_u64().unwrap(),
                "{} (turned: {turned})",
                case["case"],
            );
        }
    }
}

/// Wherever the last reading stopped, the next one gives the same as reading everything at once.
#[test]
fn stopping_anywhere_changes_nothing() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("old-reader.json")).unwrap();
    for name in [
        "combined_native_accounting",
        "legacy_delta_and_reset_counters",
    ] {
        let case = cases.iter().find(|case| case["case"] == name).unwrap();
        let lines: Vec<String> = serde_json::from_value(case["files"][0].clone()).unwrap();
        let whole = lines.concat();
        for stop in 1..lines.len() {
            let computer = Computer::new();
            // The next line is only half written.
            let first = lines[..stop].concat() + &lines[stop][..13];
            computer.codex_file("a.jsonl", &first, 9);
            computer.read();
            computer.codex_file("a.jsonl", &whole, 5);
            computer.read();
            assert_eq!(
                tokens(&computer, 0, None),
                case["tokens"].as_u64().unwrap(),
                "{name} {stop}"
            );
        }
    }
}

#[test]
fn a_fork_doesnt_count_its_parents_answers_again() {
    let computer = Computer::new();
    let counter = |time: &str, total: u64, last: u64| {
        json!({"timestamp": time, "type": "event_msg", "payload": {"type": "token_count", "info": {
            "total_token_usage": {"input_tokens": total, "output_tokens": 0},
            "last_token_usage": {"input_tokens": last, "output_tokens": 0}}}})
    };
    let parent = [
        json!({"timestamp": "2026-12-20T10:00:00.000Z", "type": "session_meta", "payload": {"id": "p", "cwd": "/w"}}),
        json!({"timestamp": "2026-12-20T10:00:00.100Z", "type": "turn_context", "payload": {"model": "m"}}),
        counter("2026-12-20T10:01:00.000Z", 100, 100),
        counter("2026-12-20T10:02:00.000Z", 250, 150),
    ];
    let child = [
        json!({"timestamp": "2026-12-20T11:00:00.000Z", "type": "session_meta", "payload": {"id": "c", "forked_from_id": "p", "cwd": "/w"}}),
        json!({"timestamp": "2026-12-20T11:00:00.001Z", "type": "session_meta", "payload": {"id": "p", "cwd": "/w"}}),
        json!({"timestamp": "2026-12-20T11:00:00.001Z", "type": "turn_context", "payload": {"model": "m"}}),
        counter("2026-12-20T11:00:00.002Z", 100, 100),
        counter("2026-12-20T11:00:00.002Z", 250, 150),
        counter("2026-12-20T11:00:09.000Z", 257, 7),
    ];
    let text = |rows: &[Value]| {
        rows.iter()
            .map(|row| format!("{row}\n"))
            .collect::<String>()
    };
    computer.codex_file("child.jsonl", &text(&child), 1);
    computer.codex_file("parent.jsonl", &text(&parent), 2);
    computer.read();
    assert_eq!(tokens(&computer, 0, None), 257);
}

fn row(id: &str, session: &str, time: &str, output: u64) -> Value {
    json!({
        "type": "assistant", "timestamp": time, "sessionId": session, "requestId": format!("r-{id}"),
        "cwd": "/work/site", "version": "2.4.7", "uuid": format!("{time}{session}"),
        "message": {"id": id, "model": "claude-opus-5-6", "role": "assistant",
            "content": [{"type": "text", "text": "SECRET SENTENCE"}],
            "usage": {"input_tokens": 2, "output_tokens": output, "cache_read_input_tokens": 7,
                "cache_creation_input_tokens": 17,
                "cache_creation": {"ephemeral_1h_input_tokens": 13, "ephemeral_5m_input_tokens": 4},
                "speed": "standard", "service_tier": "standard", "inference_geo": "global"}}
    })
}

#[test]
fn an_answer_counts_once_and_its_newest_row_wins() {
    let early = row("a", "one", "2026-12-20T10:00:00Z", 5);
    let late = row("a", "one", "2026-12-20T10:00:09Z", 23);
    let copied = row("a", "two", "2026-12-20T10:00:09Z", 23);
    let other = row("b", "two", "2026-12-20T10:05:00Z", 100);
    for turned in [false, true] {
        let computer = Computer::new();
        // A continued conversation repeats old rows, and a helper has a file of its own.
        computer.claude_file("p/one.jsonl", &[&late, &early], if turned { 1 } else { 3 });
        computer.claude_file("p/two.jsonl", &[&early, &copied, &other], 2);
        computer.claude_file("p/one/subagents/agent-1.jsonl", &[&late], 4);
        computer.read();
        assert_eq!(
            tokens(&computer, 0, None),
            (2 + 7 + 17 + 23) + (2 + 7 + 17 + 100)
        );
        let store = computer.store();
        let mut kinds = Vec::new();
        let range = Range {
            from: 0,
            to: i64::MAX,
        };
        store
            .usage(range, |usage| kinds.push(usage.tokens))
            .unwrap();
        assert!(
            kinds
                .iter()
                .all(|t| (t.cache_write_5m, t.cache_write_1h) == (4, 13))
        );
        assert_eq!(store.not_read(0).unwrap(), []);
    }
}

#[test]
fn rows_that_no_model_wrote_are_skipped_and_other_models_count_for_themselves() {
    let mut own = row("a", "one", "2026-12-20T10:00:00Z", 5);
    own["message"]["model"] = "<synthetic>".into();
    let mut advised = row("b", "one", "2026-12-20T10:01:00Z", 5);
    advised["message"]["usage"]["iterations"] = json!([
        {"type": "message", "input_tokens": 2, "output_tokens": 5},
        {"type": "advisor_message", "model": "claude-fable-5-2", "input_tokens": 800, "output_tokens": 100},
        {"type": "compaction", "input_tokens": 1000, "output_tokens": 10}
    ]);
    advised["message"]["usage"]["speed"] = "fast".into();
    let computer = Computer::new();
    computer.claude_file("p/one.jsonl", &[&own, &advised], 1);
    computer.read();
    let mut found = Vec::new();
    let range = Range {
        from: 0,
        to: i64::MAX,
    };
    let mut add =
        |model: &str, extra: &str, tokens: u64| found.push(format!("{model} {extra} {tokens}"));
    computer
        .store()
        .usage(range, |usage| {
            add(usage.model, usage.extra, usage.tokens.total())
        })
        .unwrap();
    found.sort();
    assert_eq!(
        found,
        [
            "claude-fable-5-2 fast 900",
            "claude-opus-5-6 fast 1010",
            "claude-opus-5-6 fast 31"
        ]
    );
}

#[test]
fn a_file_with_an_unknown_shape_is_named_and_the_others_still_count() {
    let good = row("a", "one", "2026-12-20T10:00:00Z", 5);
    let mut strange = row("b", "two", "2026-12-20T10:00:00Z", 5);
    strange["message"]["usage"] = json!({"tokens": {"in": 1}});
    let mut without = row("c", "three", "2026-12-20T10:00:00Z", 5);
    without["message"].as_object_mut().unwrap().remove("usage");
    without["version"] = "2.4.9".into();
    let computer = Computer::new();
    computer.claude_file("p/one.jsonl", &[&good], 1);
    computer.claude_file("p/two.jsonl", &[&strange], 1);
    computer.claude_file("p/three.jsonl", &[&without], 1);
    computer.claude_file("p/journal.jsonl", &[&json!({"type": "started"})], 1);
    computer.read();
    assert_eq!(tokens(&computer, 0, None), 31);
    let not_read: u32 = computer
        .store()
        .not_read(0)
        .unwrap()
        .iter()
        .map(|row| row.2)
        .sum();
    assert_eq!(not_read, 2);
}

#[test]
fn the_next_reading_starts_where_the_last_one_ended() {
    let computer = Computer::new();
    let rows: Vec<Value> = (0..3)
        .map(|n| row(&n.to_string(), "one", &format!("2026-12-20T10:0{n}:00Z"), 1))
        .collect();
    computer.claude_file("p/one.jsonl", &[&rows[0], &rows[1]], 9);
    computer.read();
    assert_eq!(tokens(&computer, 0, None), 27 * 2);
    // The rows from before are damaged now. Whoever read them again would notice.
    let path = computer.home().join(".claude/projects/p/one.jsonl");
    let old = std::fs::read_to_string(&path).unwrap();
    let place = old.len() - 256;
    let damaged = format!("{}{}", "x".repeat(place), &old[place..]);
    std::fs::write(&path, damaged + &format!("{}\n", rows[2])).unwrap();
    computer.read();
    assert_eq!(tokens(&computer, 0, None), 27 * 3);
    assert_eq!(computer.store().not_read(0).unwrap(), []);
    // A file that somebody replaced is a new one.
    computer.claude_file(
        "p/one.jsonl",
        &[&row("new", "one", "2026-12-20T11:00:00Z", 1)],
        1,
    );
    computer.read();
    assert_eq!(tokens(&computer, 0, None), 27 * 4);
}

/// The screen keeps what it counted. Looking all the time while files are read must end with the
/// same numbers as looking once afterwards.
#[test]
fn looking_while_it_reads_changes_nothing() {
    let computer = Computer::new();
    let now = jiff::Timestamp::now();
    for number in 0..400_i64 {
        let hours = number * 6 + 1; // over 100 days
        let time = (now - jiff::SignedDuration::from_hours(hours)).to_string();
        let rows = [0, 1].map(|n| row(&format!("{number}-{n}"), "one", &time, 10 + number as u64));
        let name = format!("p/{number}.jsonl");
        computer.claude_file(&name, &[&rows[0], &rows[1]], hours as u64 * 60);
    }
    let meter = computer.open();
    meter.answer(json!({"ask": "find"})).unwrap();
    meter.answer(json!({"ask": "read"})).unwrap();
    let this = meter_core::months::Month::of(jiff::ZonedDateTime::now().date());
    let months = std::iter::successors(Some(this), |month| Some(month.before()));
    let months: Vec<String> = months.take(4).map(|month| month.to_string()).collect();
    let look = |meter: &std::sync::Arc<meter_core::Meter>| -> Vec<Value> {
        let asks = months
            .iter()
            .map(|month| json!({"ask": "screen", "month": month}));
        asks.chain([json!({"ask": "screen"})])
            .map(|ask| meter.answer(ask).unwrap())
            .collect()
    };
    let mut looks = 0;
    let seen = loop {
        let seen = look(&meter);
        looks += 1;
        // The last one was asked for when all of it was read.
        if seen
            .iter()
            .all(|screen| screen["stage"] == "ready" && screen["older"].is_null())
        {
            break seen;
        }
        assert!(looks < 100_000);
    };
    assert!(looks > 1, "it was read before the first look");
    let fresh = computer.open();
    while !look(&fresh)[4]["older"].is_null() {}
    let fresh = look(&fresh);
    let of = |screens: &[Value]| -> Vec<Value> {
        screens
            .iter()
            .map(|screen| screen["view"].clone())
            .collect()
    };
    assert_eq!(of(&seen), of(&fresh));
    let answers: u64 = (0..400).map(|number| 2 * (2 + 7 + 17 + 10 + number)).sum();
    assert_eq!(tokens(&computer, 0, None), answers);
}
