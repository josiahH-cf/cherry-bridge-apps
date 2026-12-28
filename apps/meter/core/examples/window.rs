//! Plays the part of the app's window for the tests: it hands each line to the same [`Meter`] that
//! the real window asks, and prints the answer. The clock, the folders and the way out are made up.
//!
//! The first argument is a JSON object with `data`, `home`, `downloads`, `now` and more.

use std::{
    fs,
    io::{self, BufRead, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use cherry_core::update::Source;
use jiff::ZonedDateTime;
use meter_core::{Meter, World, places::Linux};
use meter_reader::find::Chosen;
use serde_json::{Value, json};

fn main() {
    let given: Value = std::env::args()
        .nth(1)
        .and_then(|text| serde_json::from_str(&text).ok())
        .expect("a JSON object with the made-up computer");
    let folder = |name: &str| PathBuf::from(given[name].as_str().unwrap_or_default());
    let text = |name: &str| given[name].as_str().unwrap_or_default().to_owned();
    let now: ZonedDateTime = text("now").parse().expect("a time with its zone");
    let now = Arc::new(Mutex::new(now));
    let opened: Arc<Mutex<Vec<String>>> = Arc::default();

    let linux: Vec<Linux> = given["linux"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|system| Linux {
            name: system["name"].as_str().unwrap().into(),
            root: system["root"].as_str().unwrap_or("/").into(),
            people: system["people"].as_str().unwrap().into(),
            shell: ["/bin/sh", "-c"].map(String::from).to_vec(),
        })
        .collect();
    let helper = given["helper"].as_str().map(|path| fs::read(path).unwrap());
    let clock = now.clone();
    let (addresses, files) = (opened.clone(), opened.clone());
    let meter = Meter::open(World {
        data: folder("data"),
        home: folder("home"),
        downloads: folder("downloads"),
        chosen: Chosen::default(),
        version: "1.0.0".into(),
        system: given["system"].as_str().unwrap_or("Test system 1").into(),
        here: "this computer".into(),
        key: text("key"),
        helper: helper.unwrap_or_default(),
        now: Box::new(move || clock.lock().unwrap().clone()),
        linux: Box::new(move || linux.clone()),
        open: Box::new(move |address: &str| {
            if address.contains("refuse") {
                return Err(io::Error::from(io::ErrorKind::NotFound));
            }
            addresses.lock().unwrap().push(address.into());
            Ok(())
        }),
        show: Box::new(move |file: &Path| {
            files.lock().unwrap().push(file.display().to_string());
            Ok(())
        }),
    });
    if let Ok(address) = text("address").parse() {
        let source = Source {
            address,
            app: "cherry-meter".into(),
            key: text("key"),
        };
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let _ = runtime.block_on(source.newest());
        runtime.block_on(meter.refresh_prices(&source));
    }

    let mut out = io::stdout();
    for line in io::stdin().lock().lines() {
        let ask: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let answer = if let Some(time) = ask["clock"].as_str() {
            *now.lock().unwrap() = time.parse().unwrap();
            Ok(Value::Null)
        } else if ask["opened"] == true {
            Ok(json!(*opened.lock().unwrap()))
        } else {
            meter.answer(ask)
        };
        let answer = match answer {
            Ok(answer) => json!({ "answer": answer }),
            Err(problem) => json!({ "problem": problem }),
        };
        writeln!(out, "{answer}").unwrap();
        out.flush().unwrap();
    }
}
