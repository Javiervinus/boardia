//! The password of the copies, in the keychain of the system. Each board has its own, apart from the key of this device.

fn service(app: &tauri::AppHandle) -> String {
    format!("{}.backup", app.config().identifier)
}

fn entry(app: &tauri::AppHandle, board: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(&service(app), board).map_err(|e| e.to_string())
}

/// Where another program left it before this app knew how: `service/account`. It is only read.
#[cfg(target_os = "macos")]
const OLDER: Option<&str> = option_env!("TASKBOARD_OLDER_PASSWORD");

/// The tool of the system says whether an entry exists without asking for permission, because it does not open it.
#[cfg(target_os = "macos")]
fn find(service: &str, account: &str, open: bool) -> Option<String> {
    let mut tool = std::process::Command::new("/usr/bin/security");
    tool.args(["find-generic-password", "-s", service, "-a", account]);
    if open {
        tool.arg("-w");
    }
    let answer = tool.stdin(std::process::Stdio::null()).output().ok().filter(|answer| answer.status.success())?;
    let text = String::from_utf8(answer.stdout).ok()?.trim_end_matches('\n').to_string();
    Some(if open { unhex(&text).unwrap_or(text) } else { String::new() })
}

/// A password with accents comes out as numbers.
#[cfg(target_os = "macos")]
fn unhex(text: &str) -> Option<String> {
    if text.len() % 2 != 0 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let bytes: Option<Vec<u8>> = (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok()).collect();
    String::from_utf8(bytes?).ok().filter(|plain| !plain.is_ascii())
}

#[cfg(target_os = "macos")]
fn older(open: bool) -> Option<String> {
    let (service, account) = OLDER?.split_once('/')?;
    find(service, account, open)
}

#[tauri::command]
pub async fn has_password(app: tauri::AppHandle, board: String) -> bool {
    #[cfg(target_os = "macos")]
    return find(&service(&app), &board, false).or_else(|| older(false)).is_some();
    #[cfg(not(target_os = "macos"))]
    return entry(&app, &board).is_ok_and(|e| e.get_password().is_ok());
}

#[tauri::command]
pub async fn read_password(app: tauri::AppHandle, board: String) -> Result<Option<String>, String> {
    match entry(&app, &board)?.get_password() {
        Ok(text) => Ok(Some(text)),
        #[cfg(target_os = "macos")]
        Err(keyring::Error::NoEntry) => Ok(older(true)),
        #[cfg(not(target_os = "macos"))]
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn write_password(app: tauri::AppHandle, board: String, password: String) -> Result<(), String> {
    entry(&app, &board)?.set_password(&password).map_err(|e| e.to_string())
}

/// Copies it without leaving it in the history of the clipboard.
#[tauri::command]
pub fn copy_password(app: tauri::AppHandle, password: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    use arboard::SetExtApple;
    #[cfg(windows)]
    use arboard::SetExtWindows;
    #[cfg(any(target_os = "macos", windows))]
    {
        let _ = app;
        let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
        let set = clipboard.set().exclude_from_history();
        #[cfg(windows)]
        let set = set.exclude_from_cloud();
        set.text(password).map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        use tauri_plugin_clipboard_manager::ClipboardExt;
        app.clipboard().write_text(password).map_err(|e| e.to_string())
    }
}

/// The page cannot open the print dialog of the Mac by itself.
#[tauri::command]
pub fn print_page(window: tauri::WebviewWindow) -> tauri::Result<()> {
    window.print()
}
