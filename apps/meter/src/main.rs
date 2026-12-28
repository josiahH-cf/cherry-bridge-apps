// No black window behind the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::Arc;

use meter_core::{Meter, Problem, World, places};
use meter_reader::find::Chosen;
use serde_json::Value;
use tauri::{
    AppHandle, Manager, State, Wry,
    plugin::{self, TauriPlugin},
};

/// Our program for the Linux systems inside Windows. Only the build for Windows brings it.
#[cfg(windows)]
const HELPER: &[u8] = include_bytes!(env!("METER_HELPER"));
#[cfg(not(windows))]
const HELPER: &[u8] = &[];

/// Everything that the window asks. It doesn't hold up the window while it looks for an answer.
#[tauri::command(async)]
fn meter(state: State<'_, Arc<Meter>>, ask: Value) -> Result<Value, Problem> {
    state.answer(ask)
}

fn world(app: &AppHandle) -> tauri::Result<World> {
    let paths = app.path();
    Ok(World {
        data: cherry_desktop::data_folder(app)?,
        home: paths.home_dir()?,
        downloads: paths.download_dir()?,
        chosen: Chosen::from_environment(),
        version: app.package_info().version.to_string(),
        system: cherry_desktop::system_name(),
        here: if cfg!(target_os = "macos") {
            "this Mac"
        } else {
            "this PC"
        }
        .into(),
        key: cherry_desktop::source(app).key,
        helper: HELPER.to_vec(),
        now: Box::new(jiff::ZonedDateTime::now),
        linux: Box::new(places::installed),
        open: Box::new(cherry_desktop::open_address),
        show: Box::new(cherry_desktop::show_file),
    })
}

/// Opens what was saved before the window can ask for it.
fn plugin() -> TauriPlugin<Wry> {
    plugin::Builder::new("meter")
        .setup(|app, _| {
            let meter = Meter::open(world(app)?);
            app.manage(meter.clone());
            let source = cherry_desktop::source(app);
            tauri::async_runtime::spawn(async move { meter.refresh_prices(&source).await });
            Ok(())
        })
        .build()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(cherry_desktop::plugin())
        .plugin(plugin())
        .invoke_handler(tauri::generate_handler![
            cherry_desktop::about,
            cherry_desktop::find_update,
            cherry_desktop::install_update,
            cherry_desktop::remove_app,
            meter,
        ])
        .run(tauri::generate_context!())
        .expect("the window can't open");
}
