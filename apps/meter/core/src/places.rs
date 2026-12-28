//! The computers that hold the tools' files: this one, and the Linux systems inside Windows.
//!
//! Reading a Linux system through Windows is slow. So a small helper of ours runs inside of it and
//! hands back only the counts. When it can't start, the slow way still works.

use std::{
    fs,
    io::{self, BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

use meter_reader::{
    find::{self, Chosen, Source},
    folder::Place,
    read::{self, Event, Task},
};
use serde::Serialize;

/// Only programs live in these, and nobody works there.
const NOT_FOR_PEOPLE: [&str; 3] = ["docker-desktop", "rancher-desktop", "podman-"];

/// Puts the helper into a new folder, runs it, and takes the folder away again. The task stands
/// right behind the program in the same stream. No quotation marks, because Windows and Linux
/// don't agree about them.
const RUN_HELPER: &str = "d=$(mktemp -d) && cat > $d/helper && chmod 700 $d/helper && $d/helper read --task-at SIZE; e=$?; rm -rf $d; exit $e";

/// A Linux system inside Windows.
#[derive(Debug, Clone)]
pub struct Linux {
    pub name: String,
    /// Its files, seen from Windows.
    pub root: PathBuf,
    /// The folder that holds everyone's own folder.
    pub people: PathBuf,
    /// The program and its first words that run a line of shell inside of it.
    pub shell: Vec<String>,
}

/// What was found in one person's folder on one system.
#[derive(Debug, Clone, Serialize)]
pub struct Found {
    /// The name of the Linux system, or empty for this computer.
    pub system: String,
    #[serde(skip)]
    pub home: String,
    #[serde(flatten)]
    pub source: Source,
}

impl Linux {
    fn place(&self) -> Place {
        Place {
            name: self.name.clone(),
            root: Some(self.root.clone()),
            homes: Vec::new(),
        }
    }

    /// Everyone's own folder.
    fn homes(&self) -> Vec<PathBuf> {
        let people = fs::read_dir(&self.people);
        let people = people
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path());
        let mut homes: Vec<_> = people.collect();
        homes.sort();
        homes.push(self.root.join("root"));
        homes
    }
}

/// Look for the folders of the tools. It asks only whether a folder is there.
pub fn find_all(home: &Path, chosen: &Chosen, linux: &[Linux]) -> Vec<Found> {
    let mut found = Vec::new();
    let mut add = |place: &Place, home: &Path, chosen: &Chosen| {
        for source in find::find(place, home, chosen) {
            found.push(Found {
                system: place.name.clone(),
                home: place.text(home),
                source,
            });
        }
    };
    add(&Place::default(), home, chosen);
    for system in linux {
        for home in system.homes() {
            add(&system.place(), &home, &Chosen::default());
        }
    }
    found
}

/// Read inside a Linux system with the helper. `Err` means that it didn't get to the end, and that
/// the slow way has to do the rest.
pub fn read_inside(
    linux: &Linux,
    helper: &[u8],
    task: &Task,
    tell: &mut dyn FnMut(Event) -> bool,
) -> io::Result<()> {
    if helper.is_empty() {
        return Err(io::Error::from(io::ErrorKind::NotFound));
    }
    let (program, words) = linux.shell.split_first().ok_or(io::ErrorKind::NotFound)?;
    let mut child = quiet(program)
        .args(words)
        .arg(RUN_HELPER.replace("SIZE", &helper.len().to_string()))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut send = child.stdin.take().ok_or(io::ErrorKind::BrokenPipe)?;
    let answer = child.stdout.take().ok_or(io::ErrorKind::BrokenPipe)?;
    let task = serde_json::to_vec(task)?;
    let mut ended = false;
    let told = std::thread::scope(|scope| -> io::Result<()> {
        scope.spawn(move || {
            // When this breaks off, the helper's silence says so.
            let _ = send.write_all(helper).and_then(|()| send.write_all(&task));
        });
        for line in BufReader::new(answer).lines() {
            let event: Event = serde_json::from_str(&line?)?;
            ended = matches!(event, Event::Done);
            if !tell(event) {
                return Ok(());
            }
        }
        Ok(())
    });
    if told.is_err() || !ended {
        let _ = child.kill();
    }
    let _ = child.wait();
    told?;
    if ended {
        Ok(())
    } else {
        Err(io::Error::from(io::ErrorKind::UnexpectedEof))
    }
}

/// Read through Windows' own view of the Linux system. It gives the same counts, only later.
pub fn read_outside(linux: &Linux, mut task: Task, tell: &mut dyn FnMut(Event) -> bool) {
    task.place.root = Some(linux.root.clone());
    read::read(&task, tell);
}

/// A program without a black window of its own.
fn quiet(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// The Linux systems that Windows has written down. Asking for them starts none of them.
#[cfg(windows)]
pub fn installed() -> Vec<Linux> {
    use winreg::{RegKey, enums::HKEY_CURRENT_USER};

    let list = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Lxss");
    let Ok(list) = list else {
        return Vec::new();
    };
    let names = list.enum_keys().flatten().filter_map(|key| {
        let about = list.open_subkey(key).ok()?;
        about.get_value::<String, _>("DistributionName").ok()
    });
    names.filter(|name| for_people(name)).map(system).collect()
}

#[cfg(not(windows))]
pub fn installed() -> Vec<Linux> {
    Vec::new()
}

#[cfg(windows)]
fn system(name: String) -> Linux {
    // The first is the newer address. Windows 10 may know only the other one.
    let roots =
        [r"\\wsl.localhost", r"\\wsl$"].map(|host| PathBuf::from(format!(r"{host}\{name}\")));
    let root = roots.iter().find(|root| root.is_dir()).unwrap_or(&roots[0]);
    let shell = ["wsl.exe", "-d", &name, "--exec", "/bin/sh", "-c"];
    Linux {
        root: root.clone(),
        people: root.join("home"),
        shell: shell.map(String::from).to_vec(),
        name,
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn for_people(name: &str) -> bool {
    let name = name.to_lowercase();
    !NOT_FOR_PEOPLE.iter().any(|start| name.starts_with(start))
}

#[cfg(test)]
mod tests {
    #[test]
    fn systems_that_only_hold_programs_are_left_out() {
        for (name, wanted) in [
            ("Ubuntu", true),
            ("docker-desktop-data", false),
            ("Debian", true),
        ] {
            assert_eq!(super::for_people(name), wanted, "{name}");
        }
    }
}
