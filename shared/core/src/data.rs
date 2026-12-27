//! A person's saved data: one file that is never half written.

use std::{fs, io, io::Write, path::Path};

use serde::{Deserialize, Serialize, de::DeserializeOwned};

/// The format that this version writes.
pub const FORMAT: u32 = 1;

#[derive(Serialize, Deserialize)]
struct File<T> {
    format: u32,
    data: T,
}

/// What was saved, or `None` when nothing was saved yet.
///
/// A file from a newer version is an error, so that an older one never overwrites it.
pub fn read<T: DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(problem) if problem.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(problem) => return Err(problem),
    };
    #[derive(Deserialize)]
    struct Format {
        format: u32,
    }
    if serde_json::from_slice::<Format>(&bytes)?.format > FORMAT {
        return Err(io::Error::other("a newer version saved this file"));
    }
    Ok(Some(serde_json::from_slice::<File<T>>(&bytes)?.data))
}

/// Save it. The old file stays whole until the new one is complete.
pub fn write<T: Serialize>(path: &Path, data: &T) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let next = path.with_extension("new");
    let mut file = fs::File::create(&next)?;
    file.write_all(&serde_json::to_vec(&File {
        format: FORMAT,
        data,
    })?)?;
    file.sync_all()?;
    fs::rename(&next, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_what_was_saved() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("deeper/note.json");
        assert_eq!(read::<String>(&path).unwrap(), None);
        write(&path, &"hello").unwrap();
        write(&path, &"hello again").unwrap();
        assert_eq!(
            read::<String>(&path).unwrap().as_deref(),
            Some("hello again")
        );
        assert_eq!(
            fs::read_dir(path.parent().unwrap()).unwrap().count(),
            1,
            "nothing else is left beside it"
        );
    }

    #[test]
    fn leaves_a_newer_file_alone() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("note.json");
        fs::write(&path, r#"{"format": 2, "data": {"text": "hello"}}"#).unwrap();
        assert!(read::<String>(&path).is_err());
    }
}
