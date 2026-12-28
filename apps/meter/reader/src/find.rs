//! Finds the folders of Claude Code and Codex. It asks only whether a folder is there, and opens no
//! file.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{Tool, folder::Place};

/// Where one tool keeps what it writes down.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Source {
    pub tool: Tool,
    /// As the computer that they are on calls them.
    pub folders: Vec<String>,
}

/// The places that a person chose for the tools themselves, instead of the usual ones.
#[derive(Debug, Clone, Default)]
pub struct Chosen {
    pub claude: Option<PathBuf>,
    pub codex: Option<PathBuf>,
}

impl Chosen {
    pub fn from_environment() -> Self {
        let folder = |name| {
            std::env::var_os(name)
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        };
        Self {
            claude: folder("CLAUDE_CONFIG_DIR"),
            codex: folder("CODEX_HOME"),
        }
    }
}

pub fn find(place: &Place, home: &Path, chosen: &Chosen) -> Vec<Source> {
    let claude = chosen
        .claude
        .clone()
        .unwrap_or_else(|| home.join(".claude"));
    let codex = chosen.codex.clone().unwrap_or_else(|| home.join(".codex"));
    let places = [
        (Tool::Claude, vec![claude.join("projects")]),
        (
            Tool::Codex,
            vec![codex.join("sessions"), codex.join("archived_sessions")],
        ),
    ];
    let there = places.into_iter().map(|(tool, folders)| Source {
        tool,
        folders: folders
            .iter()
            .filter(|folder| folder.is_dir())
            .map(|folder| place.text(folder))
            .collect(),
    });
    there.filter(|source| !source.folders.is_empty()).collect()
}
