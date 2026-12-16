//! Files of the board that go to this computer: to the downloads folder, or to a temporary one to open them.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use tauri::Emitter;
use tauri::webview::DownloadEvent;

/// What opens with one touch. These only show something. Anything that could run is downloaded, and its owner decides.
const DOCUMENTS: [&str; 37] = [
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "pages", "numbers", "key", "rtf", "csv", "tsv", "txt", "md", "json", "png", "jpg", "jpeg", "gif", "webp", "heic", "avif", "bmp", "tif", "tiff", "psd", "mp4", "mov",
    "webm", "mkv", "mp3", "m4a", "wav",
];

fn document(name: &Path) -> Option<String> {
    let kind = name.extension()?.to_str()?.to_lowercase();
    DOCUMENTS.contains(&kind.as_str()).then_some(kind)
}

/// Where each file to open is going. The Mac does not say it at the end.
static OPENING: LazyLock<Mutex<HashMap<String, PathBuf>>> = LazyLock::new(Default::default);

/// The file with the whole board. Its address starts with `/copy/`, and this is where it was saved.
static COPY: LazyLock<Mutex<Option<PathBuf>>> = LazyLock::new(Default::default);

fn own_folder() -> std::io::Result<PathBuf> {
    let time = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    let folder = std::env::temp_dir().join(format!("boardia-{time}"));
    std::fs::create_dir(&folder)?;
    Ok(folder)
}

pub fn on_download<R: tauri::Runtime>(webview: tauri::Webview<R>, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            if url.path().starts_with("/copy/") {
                *COPY.lock().unwrap() = Some(destination.clone());
            }
            if url.query_pairs().any(|(key, value)| key == "open" && value == "1") && document(destination).is_some() {
                if let (Ok(folder), Some(name)) = (own_folder(), destination.file_name()) {
                    let path = folder.join(name);
                    OPENING.lock().unwrap().insert(url.to_string(), path.clone());
                    *destination = path;
                }
            }
        }
        DownloadEvent::Finished { url, success, .. } => {
            if url.path().starts_with("/copy/") {
                let _ = webview.emit_to(webview.label(), "copy-saved", success);
            }
            let path = OPENING.lock().unwrap().remove(url.as_str());
            if let Some(path) = path.filter(|_| success) {
                let _ = tauri_plugin_opener::open_path(path, None::<&str>);
            }
        }
        _ => (),
    }
    true
}

/// Shows the file with the whole board in its folder.
#[tauri::command]
pub async fn reveal_copy() -> Result<(), String> {
    let path = COPY.lock().unwrap().clone().ok_or("no copy")?;
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// The name of the program that opens a file like this one, to say it on the button.
#[tauri::command]
pub async fn opener_of(name: String) -> Option<String> {
    program(&document(Path::new(&name))?)
}

#[cfg(target_os = "macos")]
fn program(kind: &str) -> Option<String> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    // The system answers about files that exist.
    let folder = own_folder().ok()?;
    let sample = folder.join(format!("a.{kind}"));
    std::fs::write(&sample, "").ok()?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(sample.to_str()?));
    let app = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&url);
    let _ = std::fs::remove_dir_all(folder);
    let name = NSFileManager::defaultManager().displayNameAtPath(&*app?.path()?).to_string();
    Some(name.trim_end_matches(".app").to_string())
}

#[cfg(windows)]
fn program(kind: &str) -> Option<String> {
    use windows_sys::Win32::UI::Shell::{ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_FRIENDLYAPPNAME, AssocQueryStringW};
    let dotted: Vec<u16> = format!(".{kind}\0").encode_utf16().collect();
    let mut text = [0u16; 260];
    let mut size = text.len() as u32;
    let answer = unsafe { AssocQueryStringW(ASSOCF_INIT_IGNOREUNKNOWN, ASSOCSTR_FRIENDLYAPPNAME, dotted.as_ptr(), std::ptr::null(), text.as_mut_ptr(), &mut size) };
    (answer == 0 && size > 1).then(|| String::from_utf16_lossy(&text[..size as usize - 1]))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn program(_: &str) -> Option<String> {
    None
}
