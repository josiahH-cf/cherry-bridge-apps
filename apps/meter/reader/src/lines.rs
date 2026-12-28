//! Reads the lines of a growing file from a known place, without loading the file.

use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
};

use memchr::memchr;
use sha2::{Digest, Sha256};

use crate::Code;

const BLOCK: usize = 1 << 20;
/// A line with several pictures in it can be tens of megabytes. Nothing real is longer than this.
pub const LONGEST_LINE: usize = 1 << 28;
/// So much before a remembered place has to be the same, or somebody replaced the file.
const TAIL: u64 = 256;

pub enum Line<'a> {
    Whole(&'a [u8]),
    /// It was longer than any real line, so nobody looked at it.
    TooLong,
}

/// Call `each` for every finished line after `from`. Returns the place after the last one. A line
/// that is still being written stays for the next time.
pub fn read(
    file: &mut File,
    from: u64,
    longest: usize,
    mut each: impl FnMut(Line),
) -> io::Result<u64> {
    file.seek(SeekFrom::Start(from))?;
    let mut done = from;
    let mut held: Vec<u8> = Vec::with_capacity(BLOCK * 2);
    let mut searched = 0;
    let mut dropped = 0u64; // of a line that is too long
    loop {
        let start = held.len();
        held.resize(start + BLOCK, 0);
        let count = file.read(&mut held[start..])?;
        held.truncate(start + count);
        if count == 0 {
            return Ok(done);
        }
        let mut line = 0;
        while let Some(end) = memchr(b'\n', &held[searched..]) {
            let end = searched + end;
            if dropped > 0 || end - line > longest {
                each(Line::TooLong);
            } else {
                each(Line::Whole(&held[line..end]));
            }
            done += dropped + (end + 1 - line) as u64;
            dropped = 0;
            line = end + 1;
            searched = line;
        }
        held.drain(..line);
        if held.len() > longest {
            dropped += held.len() as u64;
            held.clear();
        }
        searched = held.len();
    }
}

/// A one-way code of what stands right before a place.
pub fn tail(file: &mut File, place: u64) -> io::Result<Code> {
    let length = place.min(TAIL);
    file.seek(SeekFrom::Start(place - length))?;
    let mut bytes = vec![0; length as usize];
    file.read_exact(&mut bytes)?;
    Ok(Code::cut(&Sha256::digest(&bytes)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn every_line_comes_once_wherever_the_blocks_end() {
        let mut file = tempfile::tempfile().unwrap();
        let sizes = [0, 1, BLOCK - 1, BLOCK, BLOCK + 1, 3 * BLOCK, 7];
        for size in sizes {
            file.write_all(&vec![b'x'; size]).unwrap();
            file.write_all(b"\n").unwrap();
        }
        file.write_all(b"not finished").unwrap();
        let whole: usize = sizes.iter().map(|size| size + 1).sum();

        let mut seen = Vec::new();
        let done = read(&mut file, 0, LONGEST_LINE, |line| match line {
            Line::Whole(line) => seen.push(line.len()),
            Line::TooLong => panic!(),
        });
        assert_eq!(done.unwrap(), whole as u64);
        assert_eq!(seen, sizes);

        let mut long = 0;
        let mut short = Vec::new();
        let done = read(&mut file, 1, BLOCK, |line| match line {
            Line::Whole(line) => short.push(line.len()),
            Line::TooLong => long += 1,
        });
        assert_eq!(done.unwrap(), whole as u64);
        assert_eq!((long, short), (2, vec![1, BLOCK - 1, BLOCK, 7]));
    }
}
