//! Which code project a folder belongs to.
//!
//! All working copies belong to their main one, and clones with the same origin belong together.
//! The folders can be on another system: a Linux system inside Windows, seen from Windows. So the
//! paths stay text here, and only looking at a file turns one into a real path.

use std::{
    fs,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::Code;

/// Tools put working copies here, below the main one: `<main>/.claude/worktrees/<name>`.
const COPIES: [&str; 2] = ["/.claude/worktrees/", "/.worktrees/"];

/// How sure this is. A better answer from earlier stays when a folder is gone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Known {
    /// The folder is gone, and its name says nothing.
    Gone,
    /// The folder is gone, and its name follows a known pattern.
    Pattern,
    /// The folder is there.
    Seen,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folder {
    /// Where the person worked.
    pub path: String,
    /// The working copy that it lies in, or itself.
    pub copy: String,
    /// The main copy that this one belongs to, or itself.
    pub main: String,
    /// Where the code came from. A one-way code, because an address can hold a password.
    pub origin: Option<Code>,
    pub known: Known,
}

/// The computer that the folders are on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    /// The name of a Linux system inside Windows. Empty for this computer itself.
    pub name: String,
    /// Where its files begin when they are looked at from outside.
    pub root: Option<PathBuf>,
    /// People's own folders. They are no projects of the folders in them.
    pub homes: Vec<String>,
}

impl Place {
    pub fn real(&self, path: &str) -> PathBuf {
        match &self.root {
            Some(root) => root.join(path.trim_start_matches('/')),
            None => PathBuf::from(path),
        }
    }

    /// The path as this computer itself calls it. The opposite of `real`.
    pub fn text(&self, path: &Path) -> String {
        let inside = self
            .root
            .as_ref()
            .and_then(|root| path.strip_prefix(root).ok());
        match inside {
            Some(inside) => format!("/{}", inside.to_string_lossy().replace('\\', "/")),
            None => path.to_string_lossy().into_owned(),
        }
    }

    /// `origin` is what the tool itself wrote down about the code's origin.
    pub fn look_at(&self, path: &str, origin: Option<Code>) -> Folder {
        let path = clean(path);
        let there = self.real(&path).is_dir();
        if !there && let Some((main, copy)) = by_pattern(&path) {
            return Folder {
                origin: self.origin(&join(&main, ".git")).or(origin),
                path,
                copy,
                main,
                known: Known::Pattern,
            };
        }
        let mut above = Some(path.as_str());
        while let Some(folder) = above {
            // Some people keep their settings in a repository right in their own folder. The
            // projects below it are no part of that.
            if (folder == path || !self.homes.iter().any(|home| home == folder))
                && let Some((main, settings)) = self.repository(folder)
            {
                return Folder {
                    copy: folder.into(),
                    origin: self.origin(&settings).or(origin),
                    main,
                    known: if there { Known::Seen } else { Known::Pattern },
                    path: path.clone(),
                };
            }
            above = parent(folder);
        }
        Folder {
            copy: path.clone(),
            main: path.clone(),
            origin,
            known: if there { Known::Seen } else { Known::Gone },
            path,
        }
    }

    /// The main copy of the repository in this folder, and the folder with its settings.
    fn repository(&self, folder: &str) -> Option<(String, String)> {
        let git = join(folder, ".git");
        let real = self.real(&git);
        if real.is_dir() {
            // An empty folder with this name is no repository.
            return real.join("HEAD").is_file().then(|| (folder.into(), git));
        }
        let text = fs::read_to_string(real).ok()?;
        let target = text.trim().strip_prefix("gitdir:")?.trim();
        let target = resolve(folder, target);
        let slashed = target.replace('\\', "/");
        let Some(place) = slashed.rfind("/worktrees/") else {
            return Some((folder.into(), target)); // a part of another project with its own origin
        };
        let shared = &target[..place];
        let main = match last(shared) {
            ".git" => parent(shared)?,
            _ => shared,
        };
        Some((main.into(), shared.into()))
    }

    fn origin(&self, settings: &str) -> Option<Code> {
        let text = fs::read_to_string(self.real(&join(settings, "config"))).ok()?;
        let mut inside = false;
        for line in text.lines().map(str::trim) {
            if line.starts_with('[') {
                inside = line.replace(' ', "").to_lowercase() == "[remote\"origin\"]";
            } else if inside
                && let Some((name, value)) = line.split_once('=')
                && name.trim().eq_ignore_ascii_case("url")
            {
                return origin_code(value);
            }
        }
        None
    }
}

/// `git@example.com:team/site.git` and `https://name:word@example.com/team/site` are the same place.
pub fn origin_code(address: &str) -> Option<Code> {
    let address = address.trim().trim_matches('"').replace('\\', "/");
    let rest = match address.split_once("://") {
        Some((_, rest)) => rest.to_owned(),
        // The short form of an address for SSH. A single letter before the colon is a Windows disk.
        None => match address.split_once(':') {
            Some((host, path)) if host.len() > 1 && !host.contains('/') => {
                format!("{host}/{}", path.trim_start_matches('/'))
            }
            _ => address.clone(),
        },
    };
    let (host, path) = rest.split_once('/').unwrap_or((&rest, ""));
    let host = host.rsplit('@').next()?;
    let (name, port) = host.split_once(':').unwrap_or((host, ""));
    let host = if ["", "22", "80", "443"].contains(&port) {
        name
    } else {
        host
    };
    let path = path.trim_end_matches('/');
    let path = path
        .strip_suffix(".git")
        .unwrap_or(path)
        .trim_end_matches('/');
    let place = format!("{host}/{path}").to_lowercase();
    (place.len() > 1).then(|| Code::of(&["origin", &place]))
}

fn by_pattern(path: &str) -> Option<(String, String)> {
    let slashed = path.replace('\\', "/");
    COPIES.iter().find_map(|pattern| {
        let place = slashed.find(pattern)?;
        let name = place + pattern.len();
        let end = slashed[name..]
            .find('/')
            .map_or(slashed.len(), |end| name + end);
        (place > 0 && end > name).then(|| (path[..place].into(), path[..end].into()))
    })
}

/// Without a slash at the end, unless it is the very top.
fn clean(path: &str) -> String {
    let short = path.trim_end_matches(['/', '\\']);
    if short.is_empty() || short.ends_with(':') {
        path.into()
    } else {
        short.into()
    }
}

fn parent(path: &str) -> Option<&str> {
    let place = path.rfind(['/', '\\'])?;
    let above = &path[..place];
    if above.is_empty() || above.ends_with(':') {
        let top = &path[..=place];
        return (top != path).then_some(top);
    }
    (!above.ends_with(['/', '\\'])).then_some(above)
}

/// The last name in a path.
pub fn last(path: &str) -> &str {
    path.trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(path)
}

fn join(folder: &str, name: &str) -> String {
    let slash = if folder.contains('\\') { '\\' } else { '/' };
    if folder.ends_with(['/', '\\']) {
        format!("{folder}{name}")
    } else {
        format!("{folder}{slash}{name}")
    }
}

/// `target` as seen from `folder`. It can be a whole path already.
fn resolve(folder: &str, target: &str) -> String {
    let whole = target.starts_with(['/', '\\'])
        || target.as_bytes().get(1) == Some(&b':')
        || Path::new(target).is_absolute();
    if whole {
        return clean(target);
    }
    let mut at = folder.to_owned();
    for name in target.split(['/', '\\']) {
        match name {
            "" | "." => {}
            ".." => at = parent(&at).unwrap_or(&at).to_owned(),
            name => at = join(&at, name),
        }
    }
    at
}
