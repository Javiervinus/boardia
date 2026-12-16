//! The window of the board. Everything else lives in the web app and in the server.

mod backup;
mod device;
mod files;
mod float;
mod host;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

/// The window starts hidden and shows itself with its first frame, so it is never an empty white page.
static SHOWN: AtomicBool = AtomicBool::new(false);
const SHOW_FALLBACK: Duration = Duration::from_secs(3);

pub(crate) fn show_main(app: &tauri::AppHandle) {
    show(app, true);
}

fn show(app: &tauri::AppHandle, focus: bool) {
    if focus {
        wake(app);
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        if focus {
            let _ = window.set_focus();
        }
    }
}

fn first_show(app: &tauri::AppHandle) {
    if !SHOWN.swap(true, Ordering::SeqCst) {
        show(app, std::env::var_os("TASKBOARD_BACKGROUND").is_none());
    }
}

/// The page of the board said it started. One that does not is loaded again, and again, less often each time:
/// a Mac that starts the app with its screen locked can leave the page empty, with nothing running in it.
static ALIVE: AtomicBool = AtomicBool::new(false);
static BORN: OnceLock<Instant> = OnceLock::new();
static WAKING: AtomicBool = AtomicBool::new(false);
const ALIVE_WAIT: Duration = Duration::from_secs(10);
const ALIVE_WAIT_MOST: Duration = Duration::from_secs(60);

fn load_again(window: &tauri::WebviewWindow) {
    if tauri::is_dev() {
        let _ = window.reload();
        return;
    }
    // A new load and not a reload: a page that never loaded has nothing to reload.
    let home = if cfg!(windows) { "http://tauri.localhost/" } else { "tauri://localhost/" };
    if let Ok(url) = home.parse() {
        let _ = window.navigate(url);
    }
}

fn watch_page(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        let mut wait = ALIVE_WAIT;
        loop {
            std::thread::sleep(wait);
            if ALIVE.load(Ordering::SeqCst) {
                return;
            }
            let Some(window) = app.get_webview_window("main") else { return };
            load_again(&window);
            wait = (wait * 2).min(ALIVE_WAIT_MOST);
        }
    });
}

/// He came to the window and the page is still empty: the app starts again, as it does when he opens it himself.
fn wake(app: &tauri::AppHandle) {
    let young = BORN.get().is_none_or(|born| born.elapsed() < ALIVE_WAIT);
    if ALIVE.load(Ordering::SeqCst) || young || WAKING.swap(true, Ordering::SeqCst) {
        return;
    }
    app.request_restart();
}

/// The colour behind the page: `win` in packages/tokens.
fn paint(window: &tauri::WebviewWindow, dark: bool) {
    use tauri::window::Color;
    let _ = window.set_background_color(Some(if dark { Color(0x1b, 0x1d, 0x1a, 0xff) } else { Color(0xec, 0xed, 0xea, 0xff) }));
}

/// A `tablero://` link that opened the app, kept until the board asks for it: it may come before the page is there.
static LINK: Mutex<Option<String>> = Mutex::new(None);
const SCHEME: &str = "tablero://";

fn link(app: &tauri::AppHandle, url: &str) {
    if !url.starts_with(SCHEME) {
        return;
    }
    *LINK.lock().unwrap() = Some(url.to_string());
    show(app, true);
    let _ = app.emit_to("main", "menu", "link");
}

/// The link that opened the app, once.
#[tauri::command]
fn take_link() -> Option<String> {
    LINK.lock().unwrap().take()
}

/// The page drew its first frame, or changed its theme. `choice` is the look chosen in the app: on the Mac the
/// whole app takes it, so the menus the system draws (as «…») have that look and not the one of the system.
#[tauri::command]
fn app_ready(window: tauri::WebviewWindow, dark: bool, choice: Option<String>) {
    // The box over other apps is transparent, and only the shortcut shows it.
    if window.label() == float::LABEL || window.label() == float::LINE {
        return;
    }
    paint(&window, dark);
    #[cfg(target_os = "macos")]
    if let Some(choice) = choice {
        window.app_handle().set_theme(match choice.as_str() {
            "light" => Some(tauri::Theme::Light),
            "dark" => Some(tauri::Theme::Dark),
            _ => None,
        });
    }
    #[cfg(windows)]
    win_menu::choose(choice.as_deref());
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = choice;
    if window.label() == "main" {
        ALIVE.store(true, Ordering::SeqCst);
        first_show(window.app_handle());
    } else if !window.is_visible().unwrap_or(false) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// One row of a menu, to know its width before it opens: its words, and whether it opens another menu.
#[derive(serde::Deserialize)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct MenuRow {
    text: String,
    sub: bool,
}

/// How the system draws a menu with these rows (`None` is a line): its width, and the space above its first row.
#[derive(serde::Serialize, Default)]
struct MenuBox {
    width: f64,
    inset: f64,
}

/// Measures a menu before it opens, so it can open with its right edge on the right edge of its button and its frame,
/// not its first row, just below it. Zeros where it is not known: the menu opens from the left edge, as before.
/// On Windows nothing can be measured before it opens: the menu takes the appearance chosen in the app, and with a
/// `right` edge (in the window, like the point it opens at) the system menu moves itself there as it appears.
#[tauri::command]
fn menu_box(app: tauri::AppHandle, window: tauri::WebviewWindow, rows: Vec<Option<MenuRow>>, right: Option<f64>) -> MenuBox {
    #[cfg(windows)]
    {
        let _ = rows;
        let edge = right.and_then(|right| {
            let origin = window.inner_position().ok()?;
            Some(origin.x + (right * window.scale_factor().ok()?).round() as i32)
        });
        let _ = app.run_on_main_thread(move || win_menu::arm(edge));
        MenuBox::default()
    }
    #[cfg(target_os = "macos")]
    {
        let _ = (window, right);
        if let Some(mtm) = objc2::MainThreadMarker::new() {
            return mac_menu_box(mtm, &rows);
        }
        let (tx, rx) = std::sync::mpsc::channel();
        let _ = app.run_on_main_thread(move || {
            let _ = tx.send(objc2::MainThreadMarker::new().map(|mtm| mac_menu_box(mtm, &rows)).unwrap_or_default());
        });
        rx.recv_timeout(Duration::from_secs(1)).unwrap_or_default()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = (app, window, rows, right);
        MenuBox::default()
    }
}

/// A twin of the menu that opens, never shown: the system measures it with the same words, lines and arrows.
/// AppKit puts the first row, not the frame, at the point it is given; the padding above that row is what a menu of
/// one row has beyond the height of a row, split between top and bottom.
#[cfg(target_os = "macos")]
fn mac_menu_box(mtm: objc2::MainThreadMarker, rows: &[Option<MenuRow>]) -> MenuBox {
    use objc2_app_kit::{NSMenu, NSMenuItem};
    use objc2_foundation::NSString;
    let twin = |rows: &[Option<MenuRow>]| {
        let menu = NSMenu::new(mtm);
        for row in rows {
            let item = match row {
                None => NSMenuItem::separatorItem(mtm),
                Some(row) => {
                    let item = NSMenuItem::new(mtm);
                    item.setTitle(&NSString::from_str(&row.text));
                    if row.sub {
                        item.setSubmenu(Some(&NSMenu::new(mtm)));
                    }
                    item
                }
            };
            menu.addItem(&item);
        }
        menu.size()
    };
    let row = || Some(MenuRow { text: "M".into(), sub: false });
    let (one, two) = (twin(&[row()]).height, twin(&[row(), row()]).height);
    MenuBox { width: twin(rows).width, inset: ((2.0 * one - two) / 2.0).max(0.0) }
}

/// Windows draws its menus itself, and only from the left edge of a point; these two changes keep its menu and add
/// nothing of their own. The appearance: uxtheme's preferred mode for the app (ordinal 135, Windows 10 1903 and
/// later, the one the window library already sets), then its menu themes are reloaded (136). The place: a hook sees
/// the next menu window (`#32768`) as it is created on this thread, and every time it is placed, its left edge moves so
/// its right edge lands on `edge`, never past the left of the screen.
#[cfg(windows)]
mod win_menu {
    use std::sync::atomic::{AtomicI32, AtomicPtr, AtomicU8, Ordering};
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTONEAREST};
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetClassNameW, GetWindowRect, SetWindowsHookExW, UnhookWindowsHookEx, HCBT_CREATEWND, SWP_NOMOVE,
        SWP_NOSIZE, WH_CBT, WINDOWPOS, WM_NCDESTROY, WM_WINDOWPOSCHANGING,
    };

    /// 1 the system, 2 dark, 3 light: the values of uxtheme's `PreferredAppMode` (AllowDark, ForceDark, ForceLight).
    static MODE: AtomicU8 = AtomicU8::new(1);
    static EDGE: AtomicI32 = AtomicI32::new(0);
    static HOOK: AtomicPtr<core::ffi::c_void> = AtomicPtr::new(std::ptr::null_mut());
    /// A menu that did not open does not move the next one, from the tray or the title bar.
    static ARMED: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
    const SUBCLASS: usize = 0x7462;

    pub fn choose(choice: Option<&str>) {
        MODE.store(match choice { Some("dark") => 2, Some("light") => 3, _ => 1 }, Ordering::Relaxed);
    }

    /// Before a menu opens, on the thread that opens it.
    pub fn arm(edge: Option<i32>) {
        unsafe {
            theme(MODE.load(Ordering::Relaxed));
            let old = HOOK.swap(std::ptr::null_mut(), Ordering::SeqCst);
            if !old.is_null() {
                UnhookWindowsHookEx(old);
            }
            if let Some(edge) = edge {
                EDGE.store(edge, Ordering::SeqCst);
                *ARMED.lock().unwrap_or_else(|e| e.into_inner()) = Some(std::time::Instant::now());
                HOOK.store(SetWindowsHookExW(WH_CBT, Some(created), std::ptr::null_mut(), GetCurrentThreadId()), Ordering::SeqCst);
            }
        }
    }

    unsafe fn theme(mode: u8) {
        let name: Vec<u16> = "uxtheme.dll\0".encode_utf16().collect();
        let module = unsafe { LoadLibraryW(name.as_ptr()) };
        if module.is_null() {
            return;
        }
        let (set, flush) = unsafe { (GetProcAddress(module, 135usize as *const u8), GetProcAddress(module, 136usize as *const u8)) };
        if let (Some(set), Some(flush)) = (set, flush) {
            let set: unsafe extern "system" fn(i32) -> i32 = unsafe { std::mem::transmute(set) };
            let flush: unsafe extern "system" fn() = unsafe { std::mem::transmute(flush) };
            unsafe {
                set(mode as i32);
                flush();
            }
        }
    }

    unsafe extern "system" fn created(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code == HCBT_CREATEWND as i32 {
            let hwnd = wparam as HWND;
            let mut class = [0u16; 8];
            let len = unsafe { GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32) } as usize;
            if String::from_utf16_lossy(&class[..len]) == "#32768" {
                let hook = HOOK.swap(std::ptr::null_mut(), Ordering::SeqCst);
                let edge = EDGE.load(Ordering::SeqCst);
                let fresh = ARMED.lock().unwrap_or_else(|e| e.into_inner()).take().is_some_and(|at| at.elapsed().as_secs() < 2);
                if fresh {
                    unsafe { SetWindowSubclass(hwnd, Some(placed), SUBCLASS, edge as isize as usize) };
                }
                if !hook.is_null() {
                    let next = unsafe { CallNextHookEx(hook, code, wparam, lparam) };
                    unsafe { UnhookWindowsHookEx(hook) };
                    return next;
                }
            }
        }
        unsafe { CallNextHookEx(HOOK.load(Ordering::SeqCst), code, wparam, lparam) }
    }

    unsafe extern "system" fn placed(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM, id: usize, edge: usize) -> LRESULT {
        if msg == WM_WINDOWPOSCHANGING {
            let pos = unsafe { &mut *(lparam as *mut WINDOWPOS) };
            if pos.flags & SWP_NOMOVE == 0 {
                // The system sizes the menu first and then moves it without a size: then its width is the one it has.
                let width = if pos.flags & SWP_NOSIZE == 0 && pos.cx > 0 {
                    pos.cx
                } else {
                    let mut now: RECT = unsafe { std::mem::zeroed() };
                    unsafe { GetWindowRect(hwnd, &mut now) };
                    now.right - now.left
                };
                if width > 0 {
                    pos.x = left(edge as isize as i32, width, pos.y);
                }
            }
        } else if msg == WM_NCDESTROY {
            unsafe { RemoveWindowSubclass(hwnd, Some(placed), id) };
        }
        unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
    }

    /// The left edge that puts the right edge on `edge`, inside the screen of that point.
    fn left(edge: i32, width: i32, top: i32) -> i32 {
        let mut info: MONITORINFO = unsafe { std::mem::zeroed() };
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        let screen = unsafe { MonitorFromPoint(POINT { x: edge - 1, y: top }, MONITOR_DEFAULTTONEAREST) };
        let floor = if unsafe { GetMonitorInfoW(screen, &mut info) } != 0 { info.rcWork.left } else { i32::MIN };
        (edge - width).max(floor)
    }
}

/// The settings have a small window of their own. `at` is a tab, or a tab and the row to look at. Empty: the first one, or where they were.
#[tauri::command]
async fn open_settings(app: tauri::AppHandle, at: String) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window("settings") {
        if !at.is_empty() {
            window.emit_to("settings", "menu", format!("tab:{at}"))?;
        }
        // A window that never said it was ready shows now instead of staying hidden.
        if !window.is_visible().unwrap_or(true) {
            window.show()?;
        }
        return window.set_focus();
    }
    let builder = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App(format!("index.html#settings={at}").into()))
        .title("Ajustes")
        .inner_size(620.0, 640.0)
        .resizable(false)
        .maximizable(false)
        .center()
        .visible(false)
        .disable_drag_drop_handler()
        .on_download(files::on_download);
    #[cfg(target_os = "macos")]
    let builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true).traffic_light_position(tauri::LogicalPosition::new(14.0, 20.0));
    #[cfg(not(target_os = "macos"))]
    let builder = builder.decorations(false);
    // WebView2 refuses a second window whose scroll bars are not the ones of the first.
    #[cfg(windows)]
    let builder = builder.scroll_bar_style(tauri::webview::ScrollBarStyle::FluentOverlay);
    let window = builder.build()?;
    // As with the board: if the page never says it is ready, the window shows anyway.
    std::thread::spawn(move || {
        std::thread::sleep(SHOW_FALLBACK);
        if !window.is_visible().unwrap_or(true) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    });
    Ok(())
}

/// This device changed its address: the board starts again with the new one.
#[tauri::command]
fn restart(app: tauri::AppHandle) {
    let _ = app.emit_to("main", "menu", "restart");
}

/// The look chosen in the settings: every window takes it, as from the menu bar.
#[tauri::command]
fn set_theme(app: tauri::AppHandle, choice: String) {
    if ["system", "light", "dark"].contains(&choice.as_str()) {
        command(&app, &format!("theme:{choice}"));
    }
}

/// Quitting stops the board of this computer too, gently, before the app goes.
fn quit(app: &tauri::AppHandle) {
    app.state::<host::Host>().stop();
    app.exit(0);
}

/// What the icon by the clock says, and what quitting asks. The page writes both: it knows who sees the board.
#[derive(Default)]
struct Status {
    item: Mutex<Option<tauri::menu::MenuItem<tauri::Wry>>>,
    /// «Anotar una tarea…», with the shortcut beside it while it is ours.
    note: Mutex<Option<tauri::menu::MenuItem<tauri::Wry>>>,
    text: Mutex<String>,
    /// Who would stop seeing the board, said for the question when he quits. Empty: nobody, and it does not ask.
    ask: Mutex<String>,
    /// The icon was made for the computer that keeps the board (with who sees it), or for another one.
    hosted: Mutex<Option<bool>>,
}

/// The page answered the first close: it tells him itself, and then sends the window away.
static HEARD: AtomicBool = AtomicBool::new(false);
static ASKING: AtomicBool = AtomicBool::new(false);
const HEAR_WAIT: Duration = Duration::from_millis(1500);

fn asks(app: &tauri::AppHandle) -> Option<String> {
    let text = app.state::<Status>().ask.lock().unwrap().clone();
    (host::hosting(app) && !text.is_empty()).then_some(text)
}

/// Quitting asks only when someone would stop seeing the board. Return stays; only «Salir» quits.
fn leave(app: &tauri::AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
    let Some(text) = asks(app) else { return quit(app) };
    if ASKING.swap(true, Ordering::SeqCst) {
        return;
    }
    let name = app.package_info().name.clone();
    let mut dialog = app
        .dialog()
        .message(text)
        .title(format!("¿Salir de {name}?"))
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom("Dejar encendido".into(), "Salir".into()));
    if let Some(window) = app.get_webview_window("main").filter(|w| w.is_visible().unwrap_or(false)) {
        dialog = dialog.parent(&window);
    }
    let app = app.clone();
    dialog.show_with_result(move |answer| {
        ASKING.store(false, Ordering::SeqCst);
        if answer == MessageDialogResult::Custom("Salir".into()) {
            quit(&app);
        }
    });
}

/// The page says what the icon shows, and who would stop seeing the board if he quits.
#[tauri::command]
fn tray_status(app: tauri::AppHandle, text: String, ask: String) {
    let status = app.state::<Status>();
    let text: String = text.chars().take(80).collect();
    if let Some(item) = status.item.lock().unwrap().as_ref() {
        let _ = item.set_text(&text);
    }
    *status.text.lock().unwrap() = text;
    *status.ask.lock().unwrap() = ask.chars().take(240).collect();
}

/// The page got the first close and is telling him.
#[tauri::command]
fn close_heard() {
    HEARD.store(true, Ordering::SeqCst);
}

/// The window goes to the tray. `told`: he read that the board stays on, and it is not said again.
#[tauri::command]
fn window_away(app: tauri::AppHandle, told: bool) -> Result<(), String> {
    let saved = if told { host::tell(&app) } else { Ok(()) };
    if let Some(window) = app.get_webview_window("main") {
        window.hide().map_err(|e| e.to_string())?;
    }
    saved
}

/// The app stays in the tray with the window closed: the board of this computer keeps working, and elsewhere the shortcut does.
/// Only the computer that keeps the board says who sees it. Becoming that computer makes the icon again.
pub(crate) fn tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItemBuilder};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let hosting = host::hosting(app);
    let status = app.state::<Status>();
    if app.tray_by_id("host").is_some() {
        if *status.hosted.lock().unwrap() == Some(hosting) {
            return Ok(());
        }
        app.remove_tray_by_id("host");
    }
    *status.hosted.lock().unwrap() = Some(hosting);
    let name = app.package_info().name.clone();
    let said = status.text.lock().unwrap().clone();
    let item = if hosting {
        Some(MenuItemBuilder::with_id("tray:status", if said.is_empty() { "Encendido".into() } else { said }).enabled(false).build(app)?)
    } else {
        None
    };
    *status.item.lock().unwrap() = item.clone();
    let hotkey = float::state(app);
    let mut note = MenuItemBuilder::with_id("tray:note", if cfg!(windows) { "Anotar una tarea" } else { "Anotar una tarea…" });
    if !hotkey.taken {
        note = note.accelerator(hotkey.keys);
    }
    let note = note.build(app)?;
    *status.note.lock().unwrap() = Some(note.clone());
    let menu = match &item {
        Some(item) => MenuBuilder::new(app).item(item).separator(),
        None => MenuBuilder::new(app),
    };
    let menu = menu
        .item(&note)
        .item(&MenuItemBuilder::with_id("tray:open", format!("Abrir {name}")).build(app)?)
        .item(&MenuItemBuilder::with_id("tray:settings", if cfg!(windows) { "Ajustes" } else { "Ajustes…" }).build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("tray:quit", format!("Salir de {name}")).build(app)?)
        .build()?;
    let mut builder = TrayIconBuilder::with_id("host").tooltip(&name).menu(&menu).show_menu_on_left_click(cfg!(target_os = "macos"));
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray:note" => float::toggle(app),
            "tray:open" => show(app, true),
            "tray:settings" => {
                let app = app.clone();
                let at = if host::hosting(&app) { "move:reach" } else { "devices" };
                tauri::async_runtime::spawn(async move { open_settings(app, at.into()).await });
            }
            "tray:quit" => leave(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show(tray.app_handle(), true);
            }
        })
        .build(app)
        .map(|_| ())
}

/// The shortcut beside «Anotar una tarea…», or nothing while another app has it.
pub(crate) fn tray_hotkey(app: &tauri::AppHandle, hotkey: &float::HotkeyState) {
    if let Some(note) = app.state::<Status>().note.lock().unwrap().as_ref() {
        let _ = note.set_accelerator(if hotkey.taken { None } else { Some(hotkey.keys.as_str()) });
    }
}

/// An order of the menu bar. The look is for all the windows, undo for the one in use, and the rest for the board.
fn command(app: &tauri::AppHandle, id: &str) {
    if id.starts_with("theme:") {
        let _ = app.emit("menu", id);
        return;
    }
    let focused = |label: &str| app.get_webview_window(label).is_some_and(|w| w.is_focused().unwrap_or(false));
    let other = ["settings", float::LABEL].into_iter().find(|label| focused(label));
    let undo = id == "undo" || id == "redo";
    if other.is_some() && !undo && id != "settings" {
        show(app, true);
    }
    let _ = app.emit_to(if undo { other.unwrap_or("main") } else { "main" }, "menu", id);
}

#[cfg(feature = "lab")]
#[tauri::command]
fn lab_config() -> Option<String> {
    std::env::var("TASKBOARD_LAB").ok()
}

#[cfg(feature = "lab")]
#[tauri::command]
fn lab_done(app: tauri::AppHandle) {
    app.exit(0);
}

/// The menu bar of the Mac. Items of our own send `menu` to the page with their id; elsewhere the page has the same shortcuts.
#[cfg(target_os = "macos")]
fn menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder, PredefinedMenuItem as System, SubmenuBuilder};
    let name = app.package_info().name.clone();
    let item = |id: &str, text: &str, keys: &str| MenuItemBuilder::with_id(id, text).accelerator(keys).build(app);
    let own = SubmenuBuilder::new(app, &name)
        .item(&System::about(app, Some(&format!("Acerca de {name}")), None)?)
        .separator()
        .item(&item("settings", "Ajustes…", "Cmd+,")?)
        .separator()
        .item(&System::hide(app, Some(&format!("Ocultar {name}")))?)
        .item(&System::hide_others(app, Some("Ocultar otros"))?)
        .separator()
        .item(&item("quit", &format!("Salir de {name}"), "Cmd+Q")?)
        .build()?;
    let file = SubmenuBuilder::new(app, "Archivo")
        .item(&item("new", "Nueva tarea", "Cmd+N")?)
        .item(&item("new-project", "Proyecto nuevo", "Cmd+Shift+N")?)
        .item(&MenuItemBuilder::with_id("new-folder", "Carpeta nueva").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("history", "Ver historial").build(app)?)
        .separator()
        .item(&System::close_window(app, Some("Cerrar ventana"))?)
        .build()?;
    // Undo is ours: while writing it belongs to the text, and the rest of the time to the board.
    let edit = SubmenuBuilder::new(app, "Edición")
        .item(&item("undo", "Deshacer", "Cmd+Z")?)
        .item(&item("redo", "Rehacer", "Cmd+Shift+Z")?)
        .separator()
        .item(&System::cut(app, Some("Cortar"))?)
        .item(&System::copy(app, Some("Copiar"))?)
        .item(&System::paste(app, Some("Pegar"))?)
        .item(&System::select_all(app, Some("Seleccionar todo"))?)
        .separator()
        .item(&item("goto", "Buscar…", "Cmd+K")?)
        .build()?;
    // The Jira block of the board: the page names them and says when they do something.
    let lane = LaneBar {
        full: CheckMenuItemBuilder::with_id("lane-full", "Jira completo").enabled(false).checked(false).build(app)?,
        top: CheckMenuItemBuilder::with_id("lane-top", "Jira arriba").enabled(false).checked(false).build(app)?,
    };
    // The page names it «Ocultar Vida» or «Mostrar Vida» and turns it off where nothing is personal.
    let life = LifeBar(item("life-hide", "Ocultar Vida", "Cmd+Shift+Period")?);
    life.0.set_enabled(false)?;
    let view = SubmenuBuilder::new(app, "Visualización")
        .item(&item("home", "Cómo va", "Cmd+1")?)
        .item(&item("board", "Tablero", "Cmd+2")?)
        .separator()
        .item(&item("back", "Volver", "Cmd+[")?)
        .separator()
        .item(&lane.full)
        .item(&lane.top)
        .separator()
        .item(&life.0)
        .separator()
        .item(&item("theme:system", "Apariencia del sistema", "Cmd+Alt+0")?)
        .item(&item("theme:light", "Apariencia clara", "Cmd+Alt+1")?)
        .item(&item("theme:dark", "Apariencia oscura", "Cmd+Alt+2")?)
        .separator()
        .item(&System::fullscreen(app, Some("Pantalla completa"))?)
        .build()?;
    let window = SubmenuBuilder::new(app, "Ventana")
        .item(&System::minimize(app, Some("Minimizar"))?)
        .item(&System::maximize(app, Some("Zoom"))?)
        .build()?;
    app.manage(lane);
    app.manage(life);
    MenuBuilder::new(app).items(&[&own, &file, &edit, &view, &window]).build()
}

/// The two checks of the Jira block in the menu bar of the Mac.
#[cfg(target_os = "macos")]
struct LaneBar {
    full: tauri::menu::CheckMenuItem<tauri::Wry>,
    top: tauri::menu::CheckMenuItem<tauri::Wry>,
}

/// What the page says of the Jira block: the words of each check, its mark and whether it does something there.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct LaneState {
    full: String,
    top: String,
    is_full: bool,
    is_top: bool,
    can_full: bool,
    can_top: bool,
}

#[tauri::command]
fn lane_bar(app: tauri::AppHandle, state: LaneState) {
    #[cfg(target_os = "macos")]
    if let Some(bar) = app.try_state::<LaneBar>() {
        for (item, text, on, can) in [(&bar.full, &state.full, state.is_full, state.can_full), (&bar.top, &state.top, state.is_top, state.can_top)] {
            let _ = item.set_text(text);
            let _ = item.set_checked(on);
            let _ = item.set_enabled(can);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, state);
}

/// The «Ocultar Vida» item in the menu bar of the Mac.
#[cfg(target_os = "macos")]
struct LifeBar(tauri::menu::MenuItem<tauri::Wry>);

/// What the page says of Vida: the words of the item and whether it does something there.
#[derive(serde::Deserialize)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct LifeState {
    text: String,
    enabled: bool,
}

#[tauri::command]
fn life_bar(app: tauri::AppHandle, state: LifeState) {
    #[cfg(target_os = "macos")]
    if let Some(bar) = app.try_state::<LifeBar>() {
        let _ = bar.0.set_text(&state.text);
        let _ = bar.0.set_enabled(state.enabled);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (app, state);
}

/// A reminder of Vida, shown by the system: the page decides when, this only shows it.
#[tauri::command]
fn life_notify(app: tauri::AppHandle, title: String, body: String) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    app.notification().builder().title(title).body(body).show().map_err(|e| e.to_string())
}

const QUIT: &str = "--quit";

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(feature = "lab"))]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, args, _| {
            // `--quit`: the app that runs goes, with the board of this computer. For an update, which cannot replace a program in use.
            // A link opens in the app that runs: on Windows the system starts another one with it.
            if args.iter().any(|a| a == QUIT) {
                quit(app);
            } else if let Some(url) = args.iter().find(|a| a.starts_with(SCHEME)) {
                link(app, url);
            } else {
                show(app, true);
            }
        }))
        .plugin(
        tauri_plugin_window_state::Builder::default()
            .with_state_flags(tauri_plugin_window_state::StateFlags::all() - tauri_plugin_window_state::StateFlags::VISIBLE - tauri_plugin_window_state::StateFlags::DECORATIONS)
            .with_denylist(&["settings", float::LABEL, float::LINE])
            .build(),
    );
    builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(float::plugin())
        .manage(Status::default())
        .on_menu_event(|app, event| {
            // Items made by the page have their own handler there; these are the ones of the menu bar.
            let id = event.id().as_ref();
            if id == "quit" {
                return leave(app);
            }
            if ["new", "new-project", "new-folder", "undo", "redo", "find", "goto", "home", "board", "back", "settings", "history", "lane-full", "lane-top", "life-hide"].contains(&id) || id.starts_with("theme:") {
                command(app, id);
            }
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Focused(true)) {
                wake(window.app_handle());
            }
            // The app stays by the clock with the window closed: the board of this computer keeps working, and the shortcut opens the box on any.
            // The page says so once: on the computer that keeps the board, only when someone else sees it.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && window.label() == "main"
            {
                api.prevent_close();
                let app = window.app_handle();
                let quiet = host::told(app) || (host::hosting(app) && asks(app).is_none());
                if quiet || !window.is_visible().unwrap_or(false) {
                    let _ = window.hide();
                    return;
                }
                HEARD.store(false, Ordering::SeqCst);
                if app.emit_to("main", "menu", "first-close").is_err() {
                    let _ = window.hide();
                    return;
                }
                // A page that does not answer does not keep the window open.
                let window = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(HEAR_WAIT);
                    if !HEARD.load(Ordering::SeqCst) {
                        let _ = window.hide();
                    }
                });
                return;
            }
            // The settings and the box do not stay behind without the board: the app goes, as before.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                for label in ["settings", float::LABEL, float::LINE] {
                    if let Some(other) = window.app_handle().get_webview_window(label) {
                        let _ = other.close();
                    }
                }
            }
        })
        .setup(|app| {
            // With `--quit` and no app running, there is nothing to stop. A running app got the order from the single instance plugin.
            if std::env::args().any(|a| a == QUIT) {
                std::process::exit(0);
            }
            if let Some(url) = std::env::args().find(|a| a.starts_with(SCHEME)) {
                *LINK.lock().unwrap() = Some(url);
            }
            #[cfg(target_os = "macos")]
            app.set_menu(menu(app.handle())?)?;
            BORN.get_or_init(Instant::now);
            let window = WebviewWindowBuilder::from_config(app.handle(), &app.config().app.windows[0])?.on_download(files::on_download).build()?;
            // Only the Mac draws its own buttons over the page; elsewhere the page has them.
            #[cfg(not(target_os = "macos"))]
            let _ = window.set_decorations(false);
            paint(&window, matches!(window.theme(), Ok(tauri::Theme::Dark)));
            app.manage(host::Host::default());
            float::start(app.handle())?;
            tray(app.handle())?;
            if host::hosting(app.handle()) {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    let _ = handle.state::<host::Host>().start(&handle);
                });
            }
            host::Host::watch(app.handle().clone());
            watch_page(app.handle().clone());
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(SHOW_FALLBACK);
                first_show(&handle);
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            device::read_device,
            device::write_device,
            device::first_run,
            host::host_start,
            host::host_pair,
            host::host_wake,
            files::opener_of,
            files::reveal_copy,
            backup::has_password,
            backup::read_password,
            backup::write_password,
            backup::copy_password,
            backup::print_page,
            app_ready,
            menu_box,
            take_link,
            open_settings,
            restart,
            set_theme,
            tray_status,
            close_heard,
            window_away,
            lane_bar,
            life_bar,
            life_notify,
            float::float_hit,
            float::float_back,
            float::float_hide,
            float::float_glass,
            float::float_line,
            float::float_target,
            float::float_tell,
            float::hotkey_get,
            float::hotkey_set,
            #[cfg(feature = "lab")]
            lab_config,
            #[cfg(feature = "lab")]
            lab_done
        ])
        .build(tauri::generate_context!())
        .expect("the window could not start")
        .run(|app, event| match event {
            // Only «Salir» quits: with every window closed the app stays by the clock.
            tauri::RunEvent::ExitRequested { code: None, api, .. } => api.prevent_exit(),
            tauri::RunEvent::Exit => app.state::<host::Host>().stop(),
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => show(app, true),
            // The Mac hands its links to the app that runs, or starts it with them.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => {
                for url in urls {
                    link(app, url.as_str());
                }
            }
            _ => {}
        });
}
