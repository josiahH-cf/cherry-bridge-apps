//! Looks for an update at a real address on this computer, with files that a real key signed.
//! Only the public half of that key was kept.

use std::collections::HashMap;

use cherry_core::update::{Problem, Source};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
use url::Url;

const FILE: &[u8] = include_bytes!("signed/update.json");
const SIGNATURE: &[u8] = include_bytes!("signed/update.json.sig");
const OTHER_APP: &[u8] = include_bytes!("signed/other.json");
const OTHER_SIGNATURE: &[u8] = include_bytes!("signed/other.json.sig");
const KEY: &str = include_str!("signed/key.pub");

/// Answers with these files. Anything else is "404 Not Found".
async fn serve(files: Vec<(&'static str, Vec<u8>)>) -> Source {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}/apps/", listener.local_addr().unwrap());
    let files: HashMap<_, _> = files.into_iter().collect();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut request = vec![0; 4096];
            let length = socket.read(&mut request).await.unwrap();
            let request = String::from_utf8_lossy(&request[..length]).into_owned();
            let path = request.split(' ').nth(1).unwrap().to_owned();
            let answer = match files.get(path.as_str()) {
                Some(body) if body.starts_with(b"HTTP/1.1") => body.clone(),
                Some(body) => {
                    let head = format!("HTTP/1.1 200 OK\r\ncontent-length: {}\r\n", body.len());
                    [head.as_bytes(), b"connection: close\r\n\r\n", body].concat()
                }
                None => b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                    .to_vec(),
            };
            socket.write_all(&answer).await.unwrap();
        }
    });
    source(&address)
}

fn source(address: &str) -> Source {
    Source {
        address: Url::parse(address).unwrap(),
        app: "testapp".into(),
        key: KEY.into(),
    }
}

const PLACE: &str = "/apps/testapp/update.json";
const BESIDE: &str = "/apps/testapp/update.json.sig";

#[tokio::test]
async fn hands_on_a_file_that_we_signed() {
    let source = serve(vec![(PLACE, FILE.into()), (BESIDE, SIGNATURE.into())]).await;
    let found = source.newest().await.unwrap().unwrap();
    assert_eq!(found["version"], "0.1.1");
}

#[tokio::test]
async fn nothing_published_is_no_problem() {
    assert_eq!(serve(vec![]).await.newest().await, Ok(None));
}

#[tokio::test]
async fn refuses_every_changed_byte() {
    for place in 0..FILE.len() {
        let mut changed = FILE.to_vec();
        changed[place] ^= 1;
        assert!(!cherry_core::signature::genuine(
            &changed,
            std::str::from_utf8(SIGNATURE).unwrap(),
            KEY
        ));
    }
    let mut changed = FILE.to_vec();
    changed[2] ^= 1;
    let source = serve(vec![(PLACE, changed), (BESIDE, SIGNATURE.into())]).await;
    assert_eq!(source.newest().await, Err(Problem::NotGenuine));
}

#[tokio::test]
async fn refuses_a_changed_or_missing_signature() {
    let mut changed = SIGNATURE.to_vec();
    let middle = changed.len() / 2;
    changed[middle] = if changed[middle] == b'A' { b'B' } else { b'A' };
    let source = serve(vec![(PLACE, FILE.into()), (BESIDE, changed)]).await;
    assert_eq!(source.newest().await, Err(Problem::NotGenuine));

    let source = serve(vec![(PLACE, FILE.into())]).await;
    assert_eq!(source.newest().await, Err(Problem::NotGenuine));
}

#[tokio::test]
async fn refuses_the_signed_file_of_another_app() {
    let source = serve(vec![
        (PLACE, OTHER_APP.into()),
        (BESIDE, OTHER_SIGNATURE.into()),
    ])
    .await;
    assert_eq!(source.newest().await, Err(Problem::NotGenuine));
}

#[tokio::test]
async fn refuses_everything_without_a_key() {
    let mut source = serve(vec![(PLACE, FILE.into()), (BESIDE, SIGNATURE.into())]).await;
    source.key = String::new();
    assert_eq!(source.newest().await, Err(Problem::NotGenuine));
}

#[tokio::test]
async fn a_lost_connection_is_no_changed_update() {
    let half = b"HTTP/1.1 200 OK\r\ncontent-length: 5000\r\n\r\n{\"app\":".to_vec();
    let source = serve(vec![(PLACE, half), (BESIDE, SIGNATURE.into())]).await;
    assert_eq!(source.newest().await, Err(Problem::NoAnswer));

    // Nobody listens there.
    let source = self::source("http://127.0.0.1:9/apps/");
    assert_eq!(source.newest().await, Err(Problem::NoAnswer));
}

#[tokio::test]
async fn never_follows_a_forward_to_a_stranger() {
    let away = b"HTTP/1.1 302 Found\r\nlocation: https://example.com/update.json\r\n\
                 content-length: 0\r\nconnection: close\r\n\r\n";
    let source = serve(vec![(PLACE, away.to_vec())]).await;
    assert_eq!(source.newest().await, Err(Problem::NotGenuine));
}

#[test]
fn trusts_our_address_and_github_alone() {
    let source = source("https://cherrybridge.ai/apps/");
    for (url, expected) in [
        ("https://cherrybridge.ai/apps/testapp/update.json", true),
        ("https://github.com/a/b/releases/download/v1/app.exe", true),
        ("https://release-assets.githubusercontent.com/a", true),
        ("http://github.com/a", false),
        ("https://github.com.example.com/a", false),
        ("https://evilgithubusercontent.com/a", false),
        ("https://cherrybridge.ai:8443/apps/", false),
        ("https://example.com/a", false),
        ("file:///etc/passwd", false),
    ] {
        assert_eq!(source.trusts(&Url::parse(url).unwrap()), expected, "{url}");
    }
    // An app that was built for tests on this computer stays on this computer.
    let local = self::source("http://127.0.0.1:41873/apps/");
    assert!(!local.trusts(&Url::parse("https://github.com/a").unwrap()));
}
