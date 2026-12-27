use serde::Serialize;
use tauri::{AppHandle, Runtime, State};

use crate::{Copy, Shared};

/// What the screens say about this copy.
#[derive(Serialize)]
pub struct About {
    name: String,
    version: String,
    copy: Copy,
}

#[tauri::command]
pub fn about<R: Runtime>(app: AppHandle<R>, shared: State<'_, Shared>) -> About {
    let info = app.package_info();
    About {
        name: info.name.clone(),
        version: info.version.to_string(),
        copy: shared.copy,
    }
}
