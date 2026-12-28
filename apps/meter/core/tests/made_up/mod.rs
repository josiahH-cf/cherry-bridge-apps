//! A made-up computer with a person's folder on it. Each test uses a part of this.
#![allow(dead_code)]

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    thread::sleep,
    time::{Duration, SystemTime},
};

use meter_core::{Meter, World, store::Store};
use meter_reader::find::Chosen;
use serde_json::{Value, json};
use tempfile::TempDir;

pub struct Computer(TempDir);

impl Computer {
    pub fn new() -> Self {
        Self(tempfile::tempdir().unwrap())
    }

    pub fn home(&self) -> PathBuf {
        self.0.path().join("home")
    }

    fn data(&self) -> PathBuf {
        self.0.path().join("data")
    }

    /// Changed so many minutes ago.
    fn file(&self, path: &Path, text: &str, minutes: u64) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
        let time = SystemTime::now() - Duration::from_secs(60 * minutes);
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(time)
            .unwrap();
    }

    pub fn codex_file(&self, name: &str, text: &str, minutes: u64) {
        let path = self.home().join(".codex/sessions/2026/12").join(name);
        self.file(&path, text, minutes);
    }

    pub fn claude_file(&self, name: &str, rows: &[&Value], minutes: u64) {
        let text: String = rows.iter().map(|row| format!("{row}\n")).collect();
        self.file(
            &self.home().join(".claude/projects").join(name),
            &text,
            minutes,
        );
    }

    pub fn open(&self) -> Arc<Meter> {
        Meter::open(World {
            data: self.data(),
            home: self.home(),
            downloads: self.0.path().into(),
            chosen: Chosen::default(),
            version: "1.0.0".into(),
            system: "Test system 1".into(),
            here: "this computer".into(),
            key: String::new(),
            helper: Vec::new(),
            now: Box::new(jiff::ZonedDateTime::now),
            linux: Box::new(Vec::new),
            open: Box::new(|_: &str| Ok(())),
            show: Box::new(|_: &Path| Ok(())),
        })
    }

    /// Open the app, press both buttons, and wait until everything is read.
    pub fn read(&self) {
        let meter = self.open();
        let screen = || meter.answer(json!({"ask": "screen"})).unwrap();
        if screen()["stage"] == "start" {
            meter.answer(json!({"ask": "find"})).unwrap();
            meter.answer(json!({"ask": "read"})).unwrap();
        }
        for _ in 0..3000 {
            if screen()["stage"] == "ready" && screen()["older"].is_null() {
                return;
            }
            sleep(Duration::from_millis(5));
        }
        panic!("It never ended");
    }

    pub fn store(&self) -> Store {
        Store::open(&self.data()).unwrap()
    }
}
