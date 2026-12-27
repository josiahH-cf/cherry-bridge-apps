//! Checks one signed file like every app does: `genuine <file> <signature> <public key>`.

fn main() {
    let files: Vec<Vec<u8>> = std::env::args()
        .skip(1)
        .map(|path| std::fs::read(&path).unwrap_or_else(|problem| panic!("{path}: {problem}")))
        .collect();
    let [file, signature, key] = &files[..] else {
        panic!("genuine <file> <signature> <public key>");
    };
    let text = |bytes| std::str::from_utf8(bytes).expect("a signature and a key are text");
    if !cherry_core::signature::genuine(file, text(signature), text(key)) {
        eprintln!("This isn't the file that the key signed.");
        std::process::exit(1);
    }
    println!("genuine");
}
