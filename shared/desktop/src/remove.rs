use std::{io, process::Command};

use tauri::{AppHandle, Runtime, State};

use crate::{Copy, Shared};

/// Remove this app. It closes, and then it is gone. An error leaves everything as it is.
#[tauri::command]
pub fn remove_app<R: Runtime>(
    app: AppHandle<R>,
    shared: State<'_, Shared>,
    keep_data: bool,
) -> Result<(), String> {
    match shared.copy {
        Copy::Windows => with_uninstaller(keep_data),
        Copy::Mac => from_mac(&app, keep_data),
        // The system or the person removes these.
        Copy::Store | Copy::MacNotInstalled | Copy::Loose => {
            Err(io::Error::from(io::ErrorKind::Unsupported))
        }
    }
    .map_err(|problem| problem.to_string())?;
    app.exit(0);
    Ok(())
}

/// The same uninstaller that Windows starts from its settings. The question was asked already.
fn with_uninstaller(keep_data: bool) -> io::Result<()> {
    let mut uninstaller = Command::new(std::env::current_exe()?.with_file_name("uninstall.exe"));
    uninstaller.arg("/P"); // it only shows how far it is
    if !keep_data {
        uninstaller.arg("/DELETEAPPDATA");
    }
    uninstaller.spawn().map(drop)
}

/// First the app leaves its place, and that can still fail. The rest goes after it has closed,
/// because a Mac writes some of it at the very end.
fn from_mac<R: Runtime>(app: &AppHandle<R>, keep_data: bool) -> io::Result<()> {
    use tauri::Manager;

    let program = std::env::current_exe()?;
    let bundle = cherry_core::removal::mac_bundle(&program)
        .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
    let home = app.path().home_dir().map_err(io::Error::other)?;
    let id = &app.config().identifier;
    let away = std::env::temp_dir().join(format!("{id}-removed-{}", std::process::id()));
    std::fs::rename(&bundle, &away)?;

    let started = Command::new("/bin/sh")
        .args(["-c", cherry_core::removal::MAC_AFTER_CLOSING, "sh"])
        .args([&std::process::id().to_string(), id])
        .arg(&away)
        .args(cherry_core::removal::mac_places(&home, id, keep_data))
        .spawn();
    if let Err(problem) = started {
        std::fs::rename(&away, &bundle)?;
        return Err(problem);
    }
    Ok(())
}
