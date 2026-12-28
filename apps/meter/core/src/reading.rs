//! Reads in the background, one thread for each system, and remembers how far it is.

use std::{collections::BTreeMap, sync::Arc, thread};

use meter_reader::{
    find::Source,
    folder::Place as Computer,
    read::{self, Event, Task},
};

use crate::{
    Meter, Problem, months, places,
    store::{Place, Store},
};

/// How far the reading of one system is.
#[derive(Debug, Clone, Default)]
pub struct Progress {
    /// Files with something new of the last 30 days, and how many of them are read.
    pub recent: (usize, usize),
    pub older: (usize, usize),
    pub recent_done: bool,
    pub done: bool,
    /// The helper couldn't start, so this one takes longer.
    pub slow: bool,
}

/// All systems by their name. Empty while nothing was ever read.
#[derive(Debug, Default)]
pub struct Reading(BTreeMap<String, Progress>);

impl Reading {
    pub fn recent_done(&self) -> bool {
        self.0.values().all(|progress| progress.recent_done)
    }

    pub fn done(&self) -> bool {
        self.0.values().all(|progress| progress.done)
    }

    pub fn slow(&self) -> bool {
        self.0.values().any(|p| p.slow && !p.recent_done)
    }

    /// Files read and all files: of the last 30 days, or of everything older.
    pub fn count(&self, recent: bool) -> (usize, usize) {
        let counts = self
            .0
            .values()
            .map(|p| if recent { p.recent } else { p.older });
        counts.fold((0, 0), |sum, (all, read)| (sum.0 + read, sum.1 + all))
    }
}

impl Meter {
    /// Read what is new in every place that the person agreed to.
    pub(crate) fn read_again(self: &Arc<Self>) {
        let start = |store: &mut Store| {
            store.begin_reading()?;
            store.places()
        };
        let places = {
            let mut store = self.store.lock().unwrap();
            match &mut *store {
                Ok(store) => start(store).unwrap_or_default(),
                Err(_) => return,
            }
        };
        let mut systems: BTreeMap<String, Vec<Place>> = BTreeMap::new();
        for place in places {
            systems.entry(place.system.clone()).or_default().push(place);
        }
        let mut now = self.now();
        if !now.reading.done() {
            return; // it is on its way already
        }
        now.reading = Reading(
            systems
                .keys()
                .map(|name| (name.clone(), Progress::default()))
                .collect(),
        );
        drop(now);
        for (name, places) in systems {
            let meter = self.clone();
            thread::spawn(move || {
                let read = meter.read_system(&name, &places);
                meter.progress(&name, |progress| {
                    progress.recent_done = true;
                    progress.done = true;
                });
                if let Err(problem) = read {
                    let time = (meter.world.now)().strftime("%Y-%m-%d %H:%M").to_string();
                    meter.now().problem = Some((problem, time));
                }
            });
        }
    }

    fn progress(&self, system: &str, change: impl FnOnce(&mut Progress)) {
        change(self.now().reading.0.entry(system.into()).or_default());
    }

    fn read_system(&self, name: &str, places: &[Place]) -> Result<(), Problem> {
        let task = |root| -> Result<Task, Problem> {
            let mut known = std::collections::HashMap::new();
            for place in places {
                known.extend(self.with(|store| store.positions(place.id))?);
            }
            Ok(Task {
                place: Computer {
                    name: name.into(),
                    root,
                    homes: places.iter().map(|place| place.home.clone()).collect(),
                },
                sources: places
                    .iter()
                    .map(|place| Source {
                        tool: place.tool,
                        folders: place.folders.clone(),
                    })
                    .collect(),
                since: months::last_days(&(self.world.now)()).from,
                known,
            })
        };
        let mut problem = None;
        let mut tell = |event| match self.hear(name, places, event) {
            Ok(()) => true,
            Err(found) => {
                problem = Some(found);
                false
            }
        };
        if name.is_empty() {
            read::read(&task(None)?, &mut tell);
            return problem.map_or(Ok(()), Err);
        }
        let systems = (self.world.linux)();
        let Some(linux) = systems.iter().find(|linux| linux.name == name) else {
            return Ok(()); // it was removed. What it said before stays
        };
        let inside = places::read_inside(linux, &self.world.helper, &task(None)?, &mut tell);
        if inside.is_err() && problem.is_none() {
            self.progress(name, |progress| {
                *progress = Progress {
                    slow: true,
                    ..Progress::default()
                }
            });
            let mut tell = |event| match self.hear(name, places, event) {
                Ok(()) => true,
                Err(found) => {
                    problem = Some(found);
                    false
                }
            };
            places::read_outside(linux, task(None)?, &mut tell);
        }
        problem.map_or(Ok(()), Err)
    }

    fn hear(&self, name: &str, places: &[Place], event: Event) -> Result<(), Problem> {
        match event {
            Event::Files(recent, older) => self.progress(name, |progress| {
                progress.recent.0 = recent;
                progress.older.0 = older;
            }),
            Event::Folder(folder) => self.with(|store| {
                store.learn(name, &folder)?;
                store.settle()
            })?,
            Event::File(told) => {
                let place = places.get(told.source).ok_or(Problem::NotUnderstood)?;
                let mut store = self.store.lock().unwrap();
                let store = store.as_mut().map_err(|problem| *problem)?;
                store.take(place, &told)?;
                self.progress(name, |progress| {
                    let part = if progress.recent_done {
                        &mut progress.older
                    } else {
                        &mut progress.recent
                    };
                    part.1 += 1;
                });
            }
            Event::Recent => self.progress(name, |progress| progress.recent_done = true),
            Event::Done => {}
        }
        Ok(())
    }
}
