//! Uses a window like a person does, through what the system offers to screen readers.
//!
//! ```text
//! ui-driver see <window>             what is in it, as JSON
//! ui-driver press <window> <name>    press a button or choose an option
//! ui-driver type <window> <text> [<name>]
//!                                    replace the text in its first text field, or in the named one
//! ui-driver show <window> <text>     scroll until this text is in sight
//! ui-driver sign-in <window> <name>  answer a Mac that asks for its owner, with UI_SECRET
//! ui-driver close <window>           close it
//! ui-driver list                     the names of all windows
//!
//! On Windows some windows have no name. `*<words>` stands for the one that says these words.
//! ```
//!
//! On Windows `<window>` is the title of a window. On a Mac it is the name of a program.

#[cfg(target_os = "macos")]
#[path = "mac.rs"]
mod system;
#[cfg(windows)]
#[path = "windows.rs"]
mod system;
#[cfg(not(any(windows, target_os = "macos")))]
mod system {
    use super::{Answer, Seen};

    const NOT_HERE: &str = "this works only on Windows and on a Mac";
    pub fn see(_: &str) -> Answer<Option<Vec<Seen>>> {
        Err(NOT_HERE.into())
    }
    pub fn press(_: &str, _: &str) -> Answer<()> {
        Err(NOT_HERE.into())
    }
    pub fn type_text(_: &str, _: &str, _: Option<&str>) -> Answer<()> {
        Err(NOT_HERE.into())
    }
    pub fn show(_: &str, _: &str) -> Answer<()> {
        Err(NOT_HERE.into())
    }
    pub fn sign_in(_: &str, _: &str, _: &str) -> Answer<String> {
        Err(NOT_HERE.into())
    }
    pub fn close(_: &str) -> Answer<()> {
        Err(NOT_HERE.into())
    }
    pub fn list() -> Answer<Vec<String>> {
        Err(NOT_HERE.into())
    }
}

pub type Answer<T> = Result<T, Box<dyn std::error::Error>>;

/// One thing in a window.
#[derive(serde::Serialize)]
pub struct Seen {
    /// The system's own word for what it is.
    pub role: String,
    pub name: String,
    /// The text inside a text field, or `None` for everything else.
    pub value: Option<String>,
    pub enabled: bool,
}

fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let words: Vec<&str> = arguments.iter().map(String::as_str).collect();
    let done = match words[..] {
        ["see", window] => system::see(window).map(|seen| println!("{}", serde_json::json!(seen))),
        ["press", window, name] => system::press(window, name),
        ["type", window, text] => system::type_text(window, text, None),
        ["type", window, text, name] => system::type_text(window, text, Some(name)),
        ["show", window, text] => system::show(window, text),
        ["sign-in", window, name] => std::env::var("UI_SECRET")
            .map_err(Into::into)
            .and_then(|secret| system::sign_in(window, name, &secret))
            .map(|seen| println!("{seen}")),
        ["close", window] => system::close(window),
        ["list"] => system::list().map(|names| println!("{}", serde_json::json!(names))),
        _ => Err("see, press, type, show, sign-in, close or list".into()),
    };
    if let Err(problem) = done {
        eprintln!("ui-driver: {problem}");
        std::process::exit(1);
    }
}
