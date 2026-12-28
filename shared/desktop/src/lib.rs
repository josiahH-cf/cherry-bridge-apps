//! What every app's window can ask for: which copy this is, a newer version, and removal.
//!
//! An app adds [`plugin`] to its builder and the commands here to its own. The plugin reads
//! `plugins.cherry` in the app's `tauri.conf.json`.

mod about;
mod open;
mod remove;
mod update;

use std::path::PathBuf;

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, TauriPlugin},
};

pub use about::*;
pub use open::*;
pub use remove::*;
pub use update::*;

/// How this copy came onto the computer. It decides who updates it and who removes its data.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Copy {
    /// Our installer for Windows.
    Windows,
    /// The Microsoft Store.
    Store,
    /// The Applications folder of a Mac.
    Mac,
    /// A Mac's disk image. It has to be moved to the Applications folder first.
    MacNotInstalled,
    /// A developer's own build.
    Loose,
}

impl Copy {
    fn this() -> Self {
        if cfg!(windows) {
            return if from_store() {
                Self::Store
            } else {
                Self::Windows
            };
        }
        let Ok(program) = std::env::current_exe() else {
            return Self::Loose;
        };
        if !cfg!(target_os = "macos") {
            Self::Loose
        } else if cherry_core::removal::mac_not_installed(&program) {
            Self::MacNotInstalled
        } else if cherry_core::removal::mac_bundle(&program).is_some() {
            Self::Mac
        } else {
            Self::Loose
        }
    }
}

/// Windows gives every program from a package a name, and no other program has one.
#[cfg(windows)]
fn from_store() -> bool {
    use windows_sys::Win32::{
        Foundation::APPMODEL_ERROR_NO_PACKAGE, Storage::Packaging::Appx::GetCurrentPackageFullName,
    };
    let mut length = 0;
    // SAFETY: with a length of 0 it only says how long the name is, and writes nothing.
    let answer = unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) };
    answer != APPMODEL_ERROR_NO_PACKAGE
}

#[cfg(not(windows))]
fn from_store() -> bool {
    false
}

#[derive(Debug, Clone, Deserialize)]
struct Config {
    /// The app's ID in our addresses.
    app: String,
    /// The address of all apps.
    address: url::Url,
}

/// What the commands here share.
pub struct Shared {
    config: Config,
    copy: Copy,
    found: Found,
}

/// Gives the window what the commands here need.
pub fn plugin<R: Runtime>() -> TauriPlugin<R, impl DeserializeOwned> {
    // Downloads need it, and nothing else sets it. A second call changes nothing. Tauri's updater
    // brings this one, so the app carries only one.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    Builder::<R, Config>::new("cherry")
        .setup(|app, api| {
            app.manage(Shared {
                config: api.config().clone(),
                copy: Copy::this(),
                found: Found::default(),
            });
            clear_old_installers(app.package_info().name.clone());
            Ok(())
        })
        .build()
}

/// Our address for lists and updates, and whose signature counts there.
pub fn source<R: Runtime>(app: &AppHandle<R>) -> cherry_core::update::Source {
    update::source(app, &app.state::<Shared>())
}

/// The folder for everything that this app saves.
pub fn data_folder<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<PathBuf> {
    app.path().app_data_dir()
}
