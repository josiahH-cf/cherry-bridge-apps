// No black window behind the app on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;

use cherry_core::data;
use tauri::{AppHandle, Manager};

fn note_file(app: &AppHandle) -> Result<PathBuf, String> {
    let folder = cherry_desktop::data_folder(app).map_err(|problem| problem.to_string())?;
    Ok(folder.join("note.json"))
}

#[tauri::command]
fn note(app: AppHandle) -> Result<String, String> {
    let saved = data::read(&note_file(&app)?).map_err(|problem| problem.to_string())?;
    Ok(saved.unwrap_or_default())
}

#[tauri::command]
fn save_note(app: AppHandle, text: String) -> Result<(), String> {
    data::write(&note_file(&app)?, &text).map_err(|problem| problem.to_string())
}

/// Shows if this copy may read the person's own files. A Store package might not.
#[tauri::command]
fn home_file(app: AppHandle) -> Result<String, String> {
    let home = app
        .path()
        .home_dir()
        .map_err(|problem| problem.to_string())?;
    std::fs::read_to_string(home.join("cherry-bridge-test.txt"))
        .map_err(|problem| problem.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(cherry_desktop::plugin())
        .invoke_handler(tauri::generate_handler![
            cherry_desktop::about,
            cherry_desktop::find_update,
            cherry_desktop::install_update,
            cherry_desktop::remove_app,
            note,
            save_note,
            home_file,
        ])
        .run(tauri::generate_context!())
        .expect("the window can't open");
}
