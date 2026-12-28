//! Which copies make one project. What the person decided always wins.

use std::collections::{BTreeMap, HashMap};

use meter_reader::folder::last;
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use crate::store::{Result, Store};

/// The copy that gives a project its name: the main one with the most working copies, and then the
/// one with the shortest path. It never depends on which one was read first.
fn lead(copies: &[Row]) -> Option<&Row> {
    let members = |main: &Row| copies.iter().filter(|copy| copy.main == main.code).count();
    copies.iter().min_by_key(|copy| {
        let members = if copy.is_main() { members(copy) } else { 0 };
        (std::cmp::Reverse(members), copy.path.len(), &copy.path)
    })
}

/// One folder of a project, as the person sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Copy {
    pub id: i64,
    pub path: String,
    /// The Linux system inside Windows that it is on, or empty.
    pub system: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Project {
    pub id: i64,
    pub name: String,
    /// The name is the person's own.
    pub renamed: bool,
    pub hidden: bool,
    pub copies: Vec<Copy>,
}

struct Row {
    id: i64,
    code: Vec<u8>,
    main: Vec<u8>,
    origin: Option<Vec<u8>>,
    path: String,
    main_path: String,
    system: String,
    project: Option<i64>,
    by_person: bool,
}

impl Row {
    fn is_main(&self) -> bool {
        self.code == self.main
    }
}

impl Store {
    fn copies(&self) -> Result<Vec<Row>> {
        let mut ask = self.db.prepare_cached(
            "SELECT id, code, main, origin, path, main_path, system, project, by_person
             FROM copy ORDER BY id",
        )?;
        ask.query_map([], |row| {
            Ok(Row {
                id: row.get(0)?,
                code: row.get(1)?,
                main: row.get(2)?,
                origin: row.get(3)?,
                path: row.get(4)?,
                main_path: row.get(5)?,
                system: row.get(6)?,
                project: row.get(7)?,
                by_person: row.get(8)?,
            })
        })?
        .collect()
    }

    /// Give every new copy its project, and bring those together that belong together.
    pub fn settle(&self) -> Result<()> {
        let copies = self.copies()?;
        // Copies with the same main one or the same origin are one family, over any number of steps.
        let mut family: Vec<usize> = (0..copies.len()).collect();
        fn head(family: &mut [usize], mut one: usize) -> usize {
            while family[one] != one {
                family[one] = family[family[one]];
                one = family[one];
            }
            one
        }
        let mut first: HashMap<(bool, &[u8]), usize> = HashMap::new();
        for (place, copy) in copies.iter().enumerate() {
            let marks = [
                Some((false, &copy.main)),
                copy.origin.as_ref().map(|o| (true, o)),
            ];
            for (kind, mark) in marks.into_iter().flatten() {
                let other = *first.entry((kind, mark)).or_insert(place);
                let (a, b) = (head(&mut family, place), head(&mut family, other));
                family[a.max(b)] = a.min(b);
            }
        }
        let mut families: BTreeMap<usize, Vec<&Row>> = BTreeMap::new();
        for (place, copy) in copies.iter().enumerate() {
            families
                .entry(head(&mut family, place))
                .or_default()
                .push(copy);
        }

        let change = self.db.unchecked_transaction()?;
        for members in families.values() {
            let (fixed, loose): (Vec<&Row>, Vec<&Row>) =
                members.iter().partition(|copy| copy.by_person);
            if loose.is_empty() {
                continue;
            }
            // A new copy follows the others. When the person moved those, it follows their main one.
            let lead = loose
                .iter()
                .find_map(|copy| copy.project)
                .or_else(|| {
                    fixed
                        .iter()
                        .find(|copy| copy.is_main())
                        .and_then(|c| c.project)
                })
                .or_else(|| fixed.iter().find_map(|copy| copy.project));
            let project = match lead {
                Some(project) => project,
                None => {
                    change.execute("INSERT INTO project DEFAULT VALUES", [])?;
                    change.last_insert_rowid()
                }
            };
            for copy in loose {
                if copy.project == Some(project) {
                    continue;
                }
                change.execute(
                    "UPDATE copy SET project = ?1 WHERE id = ?2",
                    [project, copy.id],
                )?;
                if let Some(old) = copy.project {
                    self.hand_over(old, project)?;
                }
            }
        }
        change.commit()
    }

    /// When a project has no copy any more, its name and its answers go to the other one.
    fn hand_over(&self, old: i64, new: i64) -> Result<()> {
        let left: bool = self.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM copy WHERE project = ?1)",
            [old],
            |row| row.get(0),
        )?;
        if left {
            return Ok(());
        }
        self.db.execute(
            "UPDATE project SET name = coalesce(name, (SELECT name FROM project WHERE id = ?1))
             WHERE id = ?2",
            [old, new],
        )?;
        self.db.execute(
            "UPDATE OR IGNORE verdict SET project = ?2 WHERE project = ?1",
            [old, new],
        )?;
        self.db
            .execute("DELETE FROM verdict WHERE project = ?1", [old])?;
        self.db
            .execute("DELETE FROM project WHERE id = ?1", [old])?;
        Ok(())
    }

    /// Put all of one project into another one.
    pub fn combine(&self, project: i64, into: i64) -> Result<()> {
        if project == into || !self.has(into)? {
            return Ok(());
        }
        let change = self.db.unchecked_transaction()?;
        change.execute(
            "UPDATE copy SET project = ?2, by_person = 1 WHERE project = ?1",
            [project, into],
        )?;
        self.hand_over(project, into)?;
        change.commit()
    }

    /// Make these copies a project of their own. At least one has to stay behind.
    pub fn separate(&self, project: i64, copies: &[i64]) -> Result<Option<i64>> {
        let all = self.copies()?;
        let ours: Vec<i64> = all
            .iter()
            .filter(|copy| copy.project == Some(project))
            .map(|copy| copy.id)
            .collect();
        let go: Vec<i64> = ours
            .iter()
            .copied()
            .filter(|id| copies.contains(id))
            .collect();
        if go.is_empty() || go.len() == ours.len() {
            return Ok(None);
        }
        let change = self.db.unchecked_transaction()?;
        change.execute("INSERT INTO project DEFAULT VALUES", [])?;
        let new = change.last_insert_rowid();
        for id in go {
            change.execute(
                "UPDATE copy SET project = ?1, by_person = 1 WHERE id = ?2",
                [new, id],
            )?;
        }
        change.commit()?;
        Ok(Some(new))
    }

    /// An empty name brings the folder's own name back.
    pub fn rename(&self, project: i64, name: &str) -> Result<()> {
        let name: String = name.trim().chars().take(80).collect();
        self.db.execute(
            "UPDATE project SET name = ?2 WHERE id = ?1",
            params![project, (!name.is_empty()).then_some(name)],
        )?;
        Ok(())
    }

    pub fn hide(&self, project: i64, hidden: bool) -> Result<()> {
        self.db.execute(
            "UPDATE project SET hidden = ?2 WHERE id = ?1",
            params![project, hidden],
        )?;
        Ok(())
    }

    fn has(&self, project: i64) -> Result<bool> {
        let found = self
            .db
            .query_row("SELECT 1 FROM project WHERE id = ?1", [project], |_| Ok(()));
        Ok(found.optional()?.is_some())
    }

    /// All projects with the names that the person sees.
    pub fn projects(&self) -> Result<BTreeMap<i64, Project>> {
        let homes: Vec<(String, String)> = self
            .places()?
            .into_iter()
            .map(|place| (place.system, place.home))
            .collect();
        let mut copies: BTreeMap<i64, Vec<Row>> = BTreeMap::new();
        for copy in self.copies()? {
            if let Some(project) = copy.project {
                copies.entry(project).or_default().push(copy);
            }
        }
        let mut ask = self
            .db
            .prepare_cached("SELECT id, name, hidden FROM project")?;
        let mut rows = ask.query([])?;
        let mut projects = BTreeMap::new();
        let mut above = HashMap::new(); // the folder around each project without an own name
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let own: Option<String> = row.get(1)?;
            let copies = copies.remove(&id).unwrap_or_default();
            let lead = lead(&copies);
            // One copy can stand alone when the person separated it. Then its own folder says more.
            let path = lead.map_or("", |copy| match copies.len() {
                1 => copy.path.as_str(),
                _ => copy.main_path.as_str(),
            });
            let at_home = lead.is_some_and(|copy| {
                homes
                    .iter()
                    .any(|(system, home)| *system == copy.system && home == path)
            });
            let name = match last(path) {
                _ if at_home => "Home folder".into(),
                "" => "Without a folder".into(),
                name => name.strip_suffix(".git").unwrap_or(name).to_owned(),
            };
            if own.is_none() {
                let around = path.strip_suffix(last(path)).unwrap_or_default();
                above.insert(id, last(around).to_owned());
            }
            projects.insert(
                id,
                Project {
                    id,
                    renamed: own.is_some(),
                    name: own.unwrap_or(name),
                    hidden: row.get(2)?,
                    copies: copies
                        .into_iter()
                        .map(|copy| Copy {
                            id: copy.id,
                            path: copy.path,
                            system: copy.system,
                        })
                        .collect(),
                },
            );
        }
        // Two folders with the same name are told apart by the folder around them.
        let mut count: HashMap<String, usize> = HashMap::new();
        for project in projects.values() {
            *count.entry(project.name.to_lowercase()).or_default() += 1;
        }
        for (id, around) in above {
            if let Some(project) = projects.get_mut(&id)
                && count[&project.name.to_lowercase()] > 1
                && !around.is_empty()
            {
                project.name = format!("{} (in {around})", project.name);
            }
        }
        Ok(projects)
    }
}
