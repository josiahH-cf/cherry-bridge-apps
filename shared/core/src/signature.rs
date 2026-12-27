//! One key signs the update files, the lists and the installers. Tauri checks the installers.
//! This checks the files.

use base64::{Engine, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};

/// Is this exactly the file that the owner of the key signed?
///
/// `signature` is what `tauri signer sign` wrote beside the file, and `key` is the public half.
pub fn genuine(file: &[u8], signature: &str, key: &str) -> bool {
    let read = |text: &str| -> Option<String> {
        String::from_utf8(STANDARD.decode(text.trim()).ok()?).ok()
    };
    let Some(key) = read(key).and_then(|text| PublicKey::decode(&text).ok()) else {
        return false;
    };
    let Some(signature) = read(signature).and_then(|text| Signature::decode(&text).ok()) else {
        return false;
    };
    key.verify(file, &signature, false).is_ok()
}
