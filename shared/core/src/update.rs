//! Finding a newer version. An app reads one signed file, `update.json`, and hands it on only when
//! the signature beside it is right.

use std::time::Duration;

use reqwest::{Client, ClientBuilder, StatusCode, redirect};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;

use crate::signature::genuine;

/// No update file or signature is anywhere near this big.
const MOST_BYTES: usize = 1_000_000;

/// Why there is no update. The screen has the words for each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Problem {
    /// The internet or the server didn't answer, or the connection broke off.
    NoAnswer,
    /// Something isn't what we signed.
    NotGenuine,
    /// The computer didn't let us install it.
    NotInstalled,
}

impl From<reqwest::Error> for Problem {
    /// A forward to a stranger is refused by our own rule, and that is no missing answer.
    fn from(problem: reqwest::Error) -> Self {
        if problem.is_redirect() {
            Self::NotGenuine
        } else {
            Self::NoAnswer
        }
    }
}

/// Where one app looks, and whose signature it believes.
#[derive(Debug, Clone)]
pub struct Source {
    /// The address of all apps, with a slash at its end.
    pub address: Url,
    /// The app's ID, as in the address of its update file.
    pub app: String,
    /// The public half of the key.
    pub key: String,
}

impl Source {
    /// May the app load something from there? Only from its own address, GitHub, and GitHub's
    /// download hosts.
    pub fn trusts(&self, url: &Url) -> bool {
        trusted(&self.address, url)
    }

    /// The same rule for every forward on the way, and an end to waiting for a dead connection.
    pub fn careful(&self, client: ClientBuilder) -> ClientBuilder {
        let address = self.address.clone();
        client
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .redirect(redirect::Policy::custom(move |attempt| {
                if attempt.previous().len() > 5 {
                    attempt.error("too many forwards")
                } else if trusted(&address, attempt.url()) {
                    attempt.follow()
                } else {
                    attempt.error("forwarded to a stranger")
                }
            }))
    }

    /// The newest version's update file. `None` means that nothing is offered.
    pub async fn newest(&self) -> Result<Option<Value>, Problem> {
        let name = format!("{}/update.json", self.app);
        let Some((file, _)) = self.signed(&name).await? else {
            return Ok(None);
        };
        // One key signs for every app, so the file also has to be about this one.
        #[derive(Deserialize)]
        struct About {
            app: String,
        }
        let about: About = serde_json::from_slice(&file).map_err(|_| Problem::NotGenuine)?;
        if about.app != self.app {
            return Err(Problem::NotGenuine);
        }
        serde_json::from_slice(&file)
            .map(Some)
            .map_err(|_| Problem::NotGenuine)
    }

    /// A small file below the address and its signature, when it is exactly what we signed. `None`
    /// means that there is no such file.
    pub async fn signed(&self, name: &str) -> Result<Option<(Vec<u8>, String)>, Problem> {
        let client = self.careful(Client::builder()).build()?;
        let place = |name: &str| self.address.join(name).map_err(|_| Problem::NoAnswer);
        let Some(file) = load(&client, place(name)?).await? else {
            return Ok(None);
        };
        let signature = load(&client, place(&format!("{name}.sig"))?)
            .await?
            .ok_or(Problem::NotGenuine)?;
        let signature = String::from_utf8(signature).map_err(|_| Problem::NotGenuine)?;
        if !genuine(&file, &signature, &self.key) {
            return Err(Problem::NotGenuine);
        }
        Ok(Some((file, signature)))
    }
}

fn trusted(address: &Url, url: &Url) -> bool {
    if url.origin() == address.origin() {
        return true;
    }
    let host = url.host_str().unwrap_or_default();
    address.scheme() == "https"
        && url.scheme() == "https"
        && url.port().is_none()
        && (host == "github.com" || host.ends_with(".githubusercontent.com"))
}

/// The bytes of a small file, or `None` when there is no such file.
async fn load(client: &Client, url: Url) -> Result<Option<Vec<u8>>, Problem> {
    let mut answer = client.get(url).send().await?;
    if answer.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !answer.status().is_success() {
        return Err(Problem::NoAnswer);
    }
    let mut bytes = Vec::new();
    while let Some(piece) = answer.chunk().await? {
        bytes.extend_from_slice(&piece);
        if bytes.len() > MOST_BYTES {
            return Err(Problem::NotGenuine);
        }
    }
    Ok(Some(bytes))
}
