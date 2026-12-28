//! Every file that is opened is written down by the system itself. Before "Read these" the list is
//! empty.
#![cfg(target_os = "linux")]

mod made_up;

use std::{
    ffi::CString,
    fs,
    io::Read,
    os::{fd::FromRawFd, unix::ffi::OsStrExt},
    path::Path,
    thread::sleep,
    time::Duration,
};

use made_up::Computer;
use serde_json::json;

/// Hears of every opened file below a folder, whoever opens it.
struct Witness(fs::File);

impl Witness {
    fn of(folder: &Path) -> Self {
        // SAFETY: the usual way to start it. The number is a new file of ours.
        let witness = unsafe {
            let number = libc::inotify_init1(libc::IN_NONBLOCK);
            assert!(number >= 0);
            Self(fs::File::from_raw_fd(number))
        };
        witness.watch(folder);
        witness
    }

    fn watch(&self, folder: &Path) {
        use std::os::fd::AsRawFd;
        let path = CString::new(folder.as_os_str().as_bytes()).unwrap();
        // SAFETY: the path ends with a zero, and the number belongs to an open file.
        let answer =
            unsafe { libc::inotify_add_watch(self.0.as_raw_fd(), path.as_ptr(), libc::IN_OPEN) };
        assert!(answer >= 0, "{folder:?}");
        for entry in fs::read_dir(folder).unwrap().flatten() {
            if entry.file_type().unwrap().is_dir() {
                self.watch(&entry.path());
            }
        }
    }

    /// The names of all files that were opened since the last question.
    fn opened(&mut self) -> Vec<String> {
        let mut bytes = Vec::new();
        let mut part = [0; 1 << 16];
        while let Ok(count) = self.0.read(&mut part) {
            bytes.extend_from_slice(&part[..count]);
        }
        let mut names = Vec::new();
        let mut rest = &bytes[..];
        while rest.len() >= 16 {
            let word = |at: usize| u32::from_ne_bytes(rest[at..at + 4].try_into().unwrap());
            let (kind, length) = (word(4), word(12) as usize);
            let name = String::from_utf8_lossy(&rest[16..16 + length]);
            if kind & libc::IN_ISDIR == 0 {
                names.push(name.trim_end_matches('\0').to_owned());
            }
            rest = &rest[16 + length..];
        }
        names
    }
}

#[test]
fn nothing_is_opened_before_the_person_says_read_these() {
    let computer = Computer::new();
    computer.claude_file(
        "p/one.jsonl",
        &[&json!({"type": "user", "message": {"content": "hello"}})],
        1,
    );
    computer.codex_file("two.jsonl", "{\"type\":\"session_meta\"}\n", 1);
    let mut witness = Witness::of(&computer.home());
    let opened = |witness: &mut Witness| {
        // Looking through the folders for this list opens them too, but no file.
        sleep(Duration::from_millis(200));
        witness.opened()
    };

    let meter = computer.open();
    let screen = || meter.answer(json!({"ask": "screen"})).unwrap();
    assert_eq!(screen()["stage"], "start");
    assert_eq!(opened(&mut witness), [""; 0]);
    meter.answer(json!({"ask": "find"})).unwrap();
    let found = screen();
    assert_eq!(found["stage"], "found");
    assert_eq!(found["found"].as_array().unwrap().len(), 2);
    assert_eq!(opened(&mut witness), [""; 0]);
    // Asking for anything else than reading changes nothing.
    meter.answer(json!({"ask": "report"})).unwrap();
    meter.answer(json!({"ask": "save-sheet"})).unwrap();
    assert_eq!(opened(&mut witness), [""; 0]);

    meter.answer(json!({"ask": "read"})).unwrap();
    let mut read = opened(&mut witness);
    read.sort();
    read.dedup();
    assert_eq!(read, ["one.jsonl", "two.jsonl"]);
}
