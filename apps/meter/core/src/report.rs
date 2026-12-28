//! "Report a problem": an email that the person sees, changes and sends themselves.

use serde::Serialize;

pub const ADDRESS: &str = "info@cherrybridge.ai";
/// Our inbox tells these apart from new customers by the start of the subject.
const SUBJECT: &str = "Problem report · Cherry Meter";
/// Some email programs cut an address that is longer than this.
const LONGEST: usize = 1_800;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Letter {
    pub to: &'static str,
    pub subject: String,
    pub text: String,
}

/// `problems` are our own sentences. They never hold a name, a folder or an amount.
pub fn letter(version: &str, system: &str, problems: &[String]) -> Letter {
    let problems = match problems {
        [] => "No error was noticed.".to_owned(),
        some => some.join("\n"),
    };
    Letter {
        to: ADDRESS,
        subject: format!("{SUBJECT} {version}"),
        text: format!(
            "What did you do, and what happened?\n\n\n\nApp: Cherry Meter {version}\nSystem: {system}\nError: {problems}\n"
        ),
    }
}

/// The address that opens the person's own email program.
pub fn address(subject: &str, text: &str) -> String {
    let short = |text: &str, most: usize| -> String {
        let mut left = most;
        let fits = |c: &char| {
            let size = encode(&c.to_string()).len();
            left = left.saturating_sub(size);
            left > 0
        };
        encode(&text.chars().take_while(fits).collect::<String>())
    };
    format!(
        "mailto:{ADDRESS}?subject={}&body={}",
        short(subject, 300),
        short(
            &text.replace("\r\n", "\n").replace('\n', "\r\n"),
            LONGEST - 300
        )
    )
}

fn encode(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            out.push(byte.into());
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_holds_every_letter() {
        let address = address("Problem report · Cherry Meter", "a b&c=d\nü?");
        assert_eq!(
            address,
            "mailto:info@cherrybridge.ai?subject=Problem%20report%20%C2%B7%20Cherry%20Meter&body=a%20b%26c%3Dd%0D%0A%C3%BC%3F"
        );
    }

    #[test]
    fn a_very_long_text_is_cut_and_not_lost_as_a_whole() {
        let address = address("s", &"ü".repeat(5_000));
        assert!(address.len() < 2_000 && address.len() > 1_000);
    }
}
