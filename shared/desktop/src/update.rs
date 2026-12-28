use std::{sync::Mutex, thread, time::Duration};

use cherry_core::update::{Problem, Source};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::Shared;

/// The update file that was checked last. The person sees what it says, and then decides.
#[derive(Default)]
pub(crate) struct Found(Mutex<Option<Value>>);

/// A newer version, in the words of its update file.
#[derive(Serialize)]
pub struct Offer {
    version: String,
    new: String,
}

/// Is there a newer version? Nothing is installed here.
#[tauri::command]
pub async fn find_update<R: Runtime>(
    app: AppHandle<R>,
    shared: State<'_, Shared>,
) -> Result<Option<Offer>, Problem> {
    let source = source(&app, &shared);
    let Some(file) = source.newest().await? else {
        return Ok(None);
    };
    let Some(update) = newer(&app, &source, file.clone())? else {
        return Ok(None);
    };
    *shared.found.0.lock().unwrap() = Some(file);
    Ok(Some(Offer {
        version: update.version,
        new: update.body.unwrap_or_default(),
    }))
}

/// Install the version that was offered, and open it. This one closes.
#[tauri::command]
pub async fn install_update<R: Runtime>(
    app: AppHandle<R>,
    shared: State<'_, Shared>,
) -> Result<(), Problem> {
    let source = source(&app, &shared);
    let file = shared.found.0.lock().unwrap().clone();
    let update = newer(&app, &source, file.ok_or(Problem::NoAnswer)?)?.ok_or(Problem::NoAnswer)?;
    let installer = update.download(|_, _| {}, || {}).await.map_err(problem)?;
    // On Windows the installer closes this app and opens the new one.
    update.install(installer).map_err(problem)?;
    app.restart()
}

pub(crate) fn source<R: Runtime>(app: &AppHandle<R>, shared: &Shared) -> Source {
    // Tauri checks the installer with this same key.
    let key = &app.config().plugins.0["updater"]["pubkey"];
    Source {
        address: shared.config.address.clone(),
        app: shared.config.app.clone(),
        key: key.as_str().unwrap_or_default().into(),
    }
}

/// Tauri's own view of an update file that we checked. `None` when it isn't newer than this app.
fn newer<R: Runtime>(
    app: &AppHandle<R>,
    source: &Source,
    file: Value,
) -> Result<Option<Update>, Problem> {
    let careful = source.clone();
    let update = app
        .updater_builder()
        // It wants an address, but reads nothing from there: the file is here already.
        .endpoints(vec!["https://cherrybridge.ai/apps/".parse().unwrap()])
        .and_then(|b| b.configure_client(move |c| careful.careful(c)).build())
        .and_then(|updater| updater.restore_update(file))
        .map_err(problem)?;
    match update {
        Some(update) if !source.trusts(&update.download_url) => Err(Problem::NotGenuine),
        update => Ok(update),
    }
}

fn problem(problem: Error) -> Problem {
    match problem {
        Error::Reqwest(problem) => problem.into(),
        Error::Network(_) => Problem::NoAnswer,
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion
        | Error::InvalidUpdaterFormat
        | Error::Serialization(_)
        | Error::TargetNotFound(_)
        | Error::TargetsNotFound(_) => Problem::NotGenuine,
        _ => Problem::NotInstalled,
    }
}

/// After an update the installer is still open for a moment, so this tries again for a while.
pub(crate) fn clear_old_installers(app_name: String) {
    if cfg!(windows) {
        thread::spawn(move || {
            for _ in 0..30 {
                if cherry_core::removal::clear_old_installers(&std::env::temp_dir(), &app_name) {
                    break;
                }
                thread::sleep(Duration::from_secs(2));
            }
        });
    }
}
