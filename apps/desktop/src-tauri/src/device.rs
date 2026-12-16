//! The address of the server and the key of this device, in the keychain of the system.

use serde::{Deserialize, Serialize};
#[cfg(target_os = "linux")]
use tauri::Manager;

#[derive(Serialize, Deserialize, Clone)]
pub struct Device {
    url: String,
    token: String,
}

fn entry(app: &tauri::AppHandle) -> Result<keyring::Entry, String> {
    keyring::Entry::new(&app.config().identifier, "device").map_err(|e| e.to_string())
}

/// Some Linux sessions have no keychain. There, and only there, the key goes to a file that only its owner can read.
#[cfg(target_os = "linux")]
fn file(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("device.json"))
}

#[cfg(target_os = "linux")]
fn save_file(app: &tauri::AppHandle, text: &str) -> Result<(), String> {
    use std::{fs, io::Write, os::unix::fs::OpenOptionsExt};
    let path = file(app)?;
    fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&path);
    let mut out = fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(path).map_err(|e| e.to_string())?;
    out.write_all(text.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn read_device(app: tauri::AppHandle) -> Result<Option<Device>, String> {
    let saved = match entry(&app).map(|e| e.get_password()) {
        Ok(Ok(text)) => Some(text),
        Ok(Err(keyring::Error::NoEntry)) if !cfg!(target_os = "linux") => None,
        #[cfg(target_os = "linux")]
        _ => std::fs::read_to_string(file(&app)?).ok(),
        #[cfg(not(target_os = "linux"))]
        Ok(Err(e)) => return Err(e.to_string()),
        #[cfg(not(target_os = "linux"))]
        Err(e) => return Err(e),
    };
    Ok(saved.and_then(|text| serde_json::from_str(&text).ok()))
}

#[tauri::command]
pub async fn write_device(app: tauri::AppHandle, device: Option<Device>) -> Result<(), String> {
    let Some(device) = device else {
        #[cfg(target_os = "linux")]
        let _ = std::fs::remove_file(file(&app)?);
        return match entry(&app)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) if cfg!(target_os = "linux") => Ok(()),
            Err(e) => Err(e.to_string()),
        };
    };
    let text = serde_json::to_string(&device).map_err(|e| e.to_string())?;
    let saved = entry(&app).and_then(|e| e.set_password(&text).map_err(|e| e.to_string()));
    #[cfg(target_os = "linux")]
    if saved.is_err() {
        return save_file(&app, &text);
    }
    saved
}

/// What this copy starts with: an address, from the environment or from the build, and a code to connect by itself when it was opened with one.
/// When this computer keeps the board, the address is its own, and it answers only once the server does.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstRun {
    url: String,
    code: String,
    host: bool,
    can_host: bool,
    /// Why the board of this computer did not start.
    error: String,
}

#[tauri::command]
pub async fn first_run(app: tauri::AppHandle) -> FirstRun {
    let url = std::env::var("TASKBOARD_URL").ok().or(option_env!("TASKBOARD_DEFAULT_URL").map(str::to_string));
    let code = std::env::var("TASKBOARD_CODE").unwrap_or_default();
    let can_host = crate::host::can_host(&app);
    if let Some(settings) = crate::host::settings(&app).filter(crate::host::Settings::on) {
        let local = crate::host::url(&settings);
        let started = tauri::async_runtime::spawn_blocking(move || {
            use tauri::Manager;
            app.state::<crate::host::Host>().start(&app)
        });
        let error = started.await.map_err(|e| e.to_string()).and_then(|r| r).err().unwrap_or_default();
        return FirstRun { url: local, code: String::new(), host: true, can_host, error };
    }
    FirstRun { url: url.unwrap_or_default(), code, host: false, can_host, error: String::new() }
}
