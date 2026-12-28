//! The helper of Cherry Meter. It reads where the files are, inside a Linux system on Windows, and
//! hands on only counts.
//!
//! ```text
//! cherry-meter-helper read --task-at <place>   read, with the task behind that place in this file
//! cherry-meter-helper read --task <file>       the same, with the task in a file
//! cherry-meter-helper --check-format           counts and unknown field names, nothing else
//! ```

use std::{
    env, fs,
    io::{self, Read, Seek, SeekFrom, Write},
    path::PathBuf,
    process::ExitCode,
};

use meter_reader::{find, folder::Place, read};

fn main() -> ExitCode {
    let words: Vec<String> = env::args().skip(1).collect();
    let words: Vec<&str> = words.iter().map(String::as_str).collect();
    let done = match words[..] {
        ["read", "--task-at", place] => own_task(place).and_then(|task| read_all(&task)),
        ["read", "--task", file] => fs::read(file).and_then(|task| read_all(&task)),
        ["--check-format"] => check_format(),
        _ => Err(io::Error::other("read or --check-format")),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(problem) => {
            eprintln!("cherry-meter-helper: {problem}");
            ExitCode::FAILURE
        }
    }
}

/// Windows sends this program and its task as one piece, so that nothing else has to be found.
fn own_task(place: &str) -> io::Result<Vec<u8>> {
    let mut file = fs::File::open(env::current_exe()?)?;
    file.seek(SeekFrom::Start(place.parse().map_err(io::Error::other)?))?;
    let mut task = Vec::new();
    file.read_to_end(&mut task)?;
    Ok(task)
}

fn read_all(task: &[u8]) -> io::Result<()> {
    let task: read::Task = serde_json::from_slice(task)?;
    let mut out = io::BufWriter::with_capacity(1 << 16, io::stdout().lock());
    let mut ended = Ok(());
    read::read(&task, &mut |event| {
        ended = serde_json::to_writer(&mut out, &event)
            .map_err(io::Error::from)
            .and_then(|()| out.write_all(b"\n"))
            .and_then(|()| out.flush());
        ended.is_ok()
    });
    ended
}

fn check_format() -> io::Result<()> {
    let home = env::var_os("HOME").map(PathBuf::from).unwrap_or_default();
    let sources = find::find(&Place::default(), &home, &find::Chosen::from_environment());
    let formats = read::check_format(&sources);
    println!("{}", serde_json::to_string_pretty(&formats)?);
    Ok(())
}
