//! Round 7: one shortcut for the whole system opens a small box over any app, to write a task and go on.
//! The box is a second window, made hidden when the app starts so it opens at once: no frame, transparent, above
//! everything, out of the taskbar, on the screen where the pointer is. It covers that screen, so the confirmation can
//! fly to the icon by the clock; outside the box and the confirmation the pointer goes through to the apps below.
//! Behind the box goes the material of the system. On Windows, where it is a window's acrylic, the box is a window of
//! its own size and the confirmation flies in the transparent one.
//! The shortcut is kept on this computer, in `hotkey.json`, not on the board.

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub const LABEL: &str = "float";
/// Windows only: the confirmation, once the box is gone. Elsewhere it shows in the window of the box.
pub const LINE: &str = "float-line";
/// ⌃⌥N on the Mac, Ctrl+Alt+N elsewhere. Written as the page writes it: `ctrl`, `alt`, `shift`, `meta` and the key's code.
const DEFAULT: &str = "ctrl+alt+KeyN";
const FILE: &str = "hotkey.json";
/// The width of the box, and its last height: on Windows the window takes them, in points.
#[cfg(windows)]
const BOX_W: f64 = 720.0;
#[cfg(windows)]
static BOX_H: AtomicU32 = AtomicU32::new(150);
/// The first build where window-vibrancy's acrylic is the system's own backdrop (DWMSBT_TRANSIENTWINDOW).
#[cfg(windows)]
const SYSTEM_ACRYLIC: u32 = 22523;
/// Each opening on Windows, so that a late check knows whether it is still the one.
#[cfg(windows)]
static OPENS: AtomicU32 = AtomicU32::new(0);

/// The shortcut in use, and whether the system refused it because another app has it.
#[derive(Default)]
pub struct Hotkey {
    keys: Mutex<String>,
    taken: AtomicBool,
}

#[derive(serde::Serialize, Clone)]
pub struct HotkeyState {
    pub(crate) keys: String,
    pub(crate) taken: bool,
}

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct Saved {
    keys: String,
}

/// `meta` is the key the system calls ⌘ or Win.
fn shortcut(keys: &str) -> Option<Shortcut> {
    let parts: Vec<&str> = keys.split('+').collect();
    let (code, mods) = parts.split_last()?;
    if mods.iter().any(|m| !["ctrl", "alt", "shift", "meta"].contains(m)) || code.is_empty() {
        return None;
    }
    let text: Vec<&str> = mods.iter().map(|m| if *m == "meta" { "super" } else { m }).chain([*code]).collect();
    text.join("+").parse().ok()
}

fn file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(FILE))
}

fn saved(app: &AppHandle) -> String {
    file(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<Saved>(&text).ok())
        .map(|s| s.keys)
        .filter(|keys| shortcut(keys).is_some())
        .unwrap_or_else(|| DEFAULT.into())
}

fn save(app: &AppHandle, keys: &str) -> Result<(), String> {
    let path = file(app).ok_or("no config folder")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, serde_json::to_vec(&Saved { keys: keys.into() }).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub fn state(app: &AppHandle) -> HotkeyState {
    let hotkey = app.state::<Hotkey>();
    HotkeyState { keys: hotkey.keys.lock().unwrap().clone(), taken: hotkey.taken.load(Ordering::SeqCst) }
}

/// The handler of every shortcut of the app: there is only this one.
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                toggle(app);
            }
        })
        .build()
}

/// At start: the box, hidden, and the shortcut. If another app has it, the page says so and offers another.
pub fn start(app: &AppHandle) -> tauri::Result<()> {
    app.manage(Hotkey::default());
    let keys = saved(app);
    let taken = shortcut(&keys).is_none_or(|s| app.global_shortcut().register(s).is_err());
    let hotkey = app.state::<Hotkey>();
    *hotkey.keys.lock().unwrap() = keys;
    hotkey.taken.store(taken, Ordering::SeqCst);
    window(app)
}

/// What both windows share: no frame, above everything, out of the taskbar, hidden until the shortcut.
fn base<'a>(app: &'a AppHandle, label: &str, url: &str) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title("Anotar una tarea")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .visible(false)
        .focused(false)
        .disable_drag_drop_handler()
        // «Ver» on the confirmation answers the first click, though the focus went back to the other app.
        .accept_first_mouse(true)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    #[cfg(windows)]
    let builder = builder.scroll_bar_style(tauri::webview::ScrollBarStyle::FluentOverlay);
    builder
}

/// On the Mac and Linux one window covers the screen: the box, its material behind it, and the confirmation.
#[cfg(not(windows))]
fn window(app: &AppHandle) -> tauri::Result<()> {
    let _window = base(app, LABEL, "index.html#float").inner_size(720.0, 400.0).shadow(false).build()?;
    #[cfg(target_os = "macos")]
    over_full_screen(&_window);
    Ok(())
}

/// On Windows the box has a window of its own size, with the acrylic, frame and corners of the system. The
/// confirmation goes in a second window, transparent over the screen, as the box does elsewhere: a window with
/// acrylic stutters when it moves or grows, so none of them does while it is shown.
#[cfg(windows)]
fn window(app: &AppHandle) -> tauri::Result<()> {
    use tauri::utils::config::WindowEffectsConfig;
    use tauri::window::Effect;
    let builder = base(app, LABEL, "index.html#float");
    // From Windows 11 22H2 the acrylic is the one of the system's menus: it brings its own tint and ignores ours, so
    // the page puts less on top. Windows 10 gets a plain acrylic, and the page tints it.
    let builder = if windows_version::OsVersion::current().build >= SYSTEM_ACRYLIC { builder.initialization_script("window.__boardiaSystemAcrylic = true;") } else { builder };
    builder
        .inner_size(BOX_W, BOX_H.load(Ordering::SeqCst) as f64)
        .shadow(true)
        .effects(WindowEffectsConfig { effects: vec![Effect::Acrylic], ..Default::default() })
        .build()?;
    base(app, LINE, "index.html#float-line").inner_size(720.0, 400.0).shadow(false).build()?;
    Ok(())
}

/// The Mac: the box is a panel that does not bring the app forward. Bringing it forward took him out of an app in
/// full screen, to the desktop of the board, and the box was not there (0.16.5). A panel takes the keys while the
/// other app stays in front, so it shows over that app's full screen too.
#[cfg(target_os = "macos")]
static PANEL: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "macos")]
mod panel {
    use objc2::define_class;
    use objc2::runtime::NSObject;
    use objc2_app_kit::{NSPanel, NSResponder, NSWindow};

    define_class!(
        #[unsafe(super(NSPanel, NSWindow, NSResponder, NSObject))]
        #[thread_kind = objc2::MainThreadOnly]
        #[name = "BoardiaFloatPanel"]
        pub struct FloatPanel;

        impl FloatPanel {
            /// A window without a frame takes no keys unless it says so.
            #[unsafe(method(canBecomeKeyWindow))]
            fn can_become_key_window(&self) -> bool {
                true
            }

            #[unsafe(method(canBecomeMainWindow))]
            fn can_become_main_window(&self) -> bool {
                false
            }
        }
    );
}

/// The window Tauri made becomes the panel by its class, the way tauri-nspanel does it: Tauri cannot make a panel.
/// Only when a panel is the same size in memory as a window, so that nothing of the panel lands on Tauri's data.
#[cfg(target_os = "macos")]
fn over_full_screen(window: &WebviewWindow) {
    use objc2::ClassType;
    use objc2_app_kit::{NSPanel, NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask};
    let Ok(ptr) = window.ns_window() else { return };
    // SAFETY: the window of this webview, alive while the app runs; this is the main thread (setup).
    let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
    ns.setCollectionBehavior(ns.collectionBehavior() | NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::FullScreenAuxiliary);
    if NSPanel::class().instance_size() != NSWindow::class().instance_size() {
        return;
    }
    // SAFETY: the new class is a panel, a kind of window, that adds no data of its own: the object keeps its memory
    // and Tauri's data where it was. Its two methods only answer.
    unsafe { objc2::ffi::object_setClass(ptr as *mut objc2::runtime::AnyObject, panel::FloatPanel::class()) };
    ns.setStyleMask(ns.styleMask() | NSWindowStyleMask::NonactivatingPanel);
    ns.setHidesOnDeactivate(false);
    PANEL.store(true, Ordering::SeqCst);
}

/// The shortcut: opens the box, or closes it if it is the one in use.
pub fn toggle(app: &AppHandle) {
    let Some(window) = app.get_webview_window(LABEL) else { return };
    if window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false) {
        let _ = app.emit_to(LABEL, "float", "toggle");
        return;
    }
    open(app, &window);
}

/// From the icon by the clock, or from the shortcut.
pub fn open(app: &AppHandle, window: &WebviewWindow) {
    remember(app);
    #[cfg(windows)]
    {
        // The confirmation of the last one goes. The box shows once the page has drawn it at its size (float_glass);
        // if it is still out, it only takes the focus again.
        if let Some(line) = app.get_webview_window(LINE) {
            hide_line(&line);
            let _ = app.emit_to(LINE, "float", "open");
        }
        if window.is_visible().unwrap_or(false) {
            let _ = window.set_focus();
        } else {
            place(app, window);
            // Should the page not answer, the box still shows.
            let me = OPENS.fetch_add(1, Ordering::SeqCst) + 1;
            let late = window.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(400));
                if OPENS.load(Ordering::SeqCst) == me && !late.is_visible().unwrap_or(true) {
                    let _ = late.show();
                    let _ = late.set_focus();
                }
            });
        }
    }
    #[cfg(not(windows))]
    {
        place(app, window);
        hit_all(window);
        let _ = window.show();
        // The panel takes the keys by showing; bringing the app forward would leave a full screen.
        #[cfg(target_os = "macos")]
        let focus = !PANEL.load(Ordering::SeqCst);
        #[cfg(not(target_os = "macos"))]
        let focus = true;
        if focus {
            let _ = window.set_focus();
        }
    }
    let _ = app.emit_to(LABEL, "float", "open");
}

/// The screen where the pointer is.
fn screen_here(app: &AppHandle) -> Option<tauri::Monitor> {
    app.cursor_position()
        .ok()
        .and_then(|at| app.monitor_from_point(at.x, at.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
}

/// The whole screen where the pointer is.
#[cfg(not(windows))]
fn place(app: &AppHandle, window: &WebviewWindow) {
    if let Some(screen) = screen_here(app) {
        cover(window, &screen);
    }
}

/// The box, centered on the screen where the pointer is, a fifth of the way down: where the page puts it elsewhere.
#[cfg(windows)]
fn place(app: &AppHandle, window: &WebviewWindow) {
    let Some(screen) = screen_here(app) else { return };
    let (at, size, scale) = (*screen.position(), *screen.size(), screen.scale_factor());
    let w = (BOX_W * scale).min(size.width as f64 - 48.0 * scale).max(0.0);
    let h = BOX_H.load(Ordering::SeqCst) as f64 * scale;
    let x = at.x + ((size.width as f64 - w) / 2.0).round() as i32;
    let y = at.y + (size.height as f64 * 0.21).round() as i32;
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    let _ = window.set_size(tauri::PhysicalSize::new(w.round() as u32, h.round() as u32));
}

/// The window takes the whole screen.
fn cover(window: &WebviewWindow, screen: &tauri::Monitor) {
    let (at, size) = (*screen.position(), *screen.size());
    // The Mac places windows in points, the same on every screen.
    #[cfg(target_os = "macos")]
    {
        let scale = screen.scale_factor();
        let _ = window.set_position(at.to_logical::<f64>(scale));
        let _ = window.set_size(size.to_logical::<f64>(scale));
    }
    // A window that covers the whole screen counts as full screen for Windows, and the taskbar would hide: one row less.
    #[cfg(not(target_os = "macos"))]
    {
        let top = if cfg!(windows) { 1 } else { 0 };
        let _ = window.set_position(tauri::PhysicalPosition::new(at.x, at.y + top as i32));
        let _ = window.set_size(tauri::PhysicalSize::new(size.width, size.height.saturating_sub(top)));
    }
}

// The app he was in, to give him back to it.

/// The window of the board was the one in use: the confirmation goes to its row.
static FRONT: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
static BEFORE: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(0);
#[cfg(windows)]
static BEFORE: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

fn remember(app: &AppHandle) {
    let main = app.get_webview_window("main");
    FRONT.store(main.as_ref().is_some_and(|w| w.is_focused().unwrap_or(false) && !w.is_minimized().unwrap_or(false)), Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::NSWorkspace;
        #[allow(unused_unsafe)]
        let pid = unsafe { NSWorkspace::sharedWorkspace().frontmostApplication().map(|a| a.processIdentifier()).unwrap_or(0) };
        BEFORE.store(pid, Ordering::SeqCst);
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        BEFORE.store(unsafe { GetForegroundWindow() } as isize, Ordering::SeqCst);
    }
}

/// Back to the app he was in.
fn give_back() {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
        let pid = BEFORE.swap(0, Ordering::SeqCst);
        if pid != 0 && pid != std::process::id() as i32 {
            #[allow(unused_unsafe, deprecated)]
            unsafe {
                if let Some(app) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
                    app.activateWithOptions(NSApplicationActivationOptions::empty());
                }
            }
        }
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::SetForegroundWindow;
        let before = BEFORE.swap(0, Ordering::SeqCst);
        if before != 0 {
            unsafe { SetForegroundWindow(before as windows_sys::Win32::Foundation::HWND) };
        }
    }
}

// Where the pointer goes: to the box, or through the window to the apps below.

/// A place in the window, in its points.
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy)]
pub struct Area {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

/// Each new area stops the watch of the one before.
static WATCH: AtomicU32 = AtomicU32::new(0);
const WATCH_EVERY: Duration = Duration::from_millis(40);

fn hit_all(window: &WebviewWindow) {
    WATCH.fetch_add(1, Ordering::SeqCst);
    let _ = window.set_ignore_cursor_events(false);
}

/// Only `area` takes the pointer: elsewhere it goes through, to the app below. None: the whole window takes it.
/// The system has no shape for that, so the pointer is watched and the window lets it through outside the area.
#[tauri::command]
pub fn float_hit(app: AppHandle, window: WebviewWindow, area: Option<Area>) {
    let Some(area) = area else { return hit_all(&window) };
    let me = WATCH.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        let mut through = None;
        while WATCH.load(Ordering::SeqCst) == me && window.is_visible().unwrap_or(false) {
            if let (Ok(at), Ok(origin), Ok(scale)) = (app.cursor_position(), window.inner_position(), window.scale_factor()) {
                let (x, y) = ((at.x - origin.x as f64) / scale, (at.y - origin.y as f64) / scale);
                let inside = x >= area.x && x <= area.x + area.w && y >= area.y && y <= area.y + area.h;
                if through != Some(!inside) {
                    through = Some(!inside);
                    let _ = window.set_ignore_cursor_events(!inside);
                }
            }
            std::thread::sleep(WATCH_EVERY);
        }
    });
}

/// The box closed and the confirmation is out: he goes back to what he was doing.
#[tauri::command]
pub fn float_back() {
    give_back();
}

/// Nothing left to show. `back`: closed without saving, he goes back to the app he was in.
#[tauri::command]
pub fn float_hide(window: WebviewWindow, back: bool) {
    hit_all(&window);
    #[cfg(windows)]
    {
        if window.label() == LINE {
            return hide_line(&window);
        }
        OPENS.fetch_add(1, Ordering::SeqCst);
    }
    #[cfg(target_os = "macos")]
    {
        let me = window.clone();
        let _ = window.app_handle().run_on_main_thread(move || glass::set(&me, None, None, false));
    }
    let _ = window.hide();
    if back {
        give_back();
    }
}

// The material of the system behind the box. Only behind the box: the confirmation keeps its own tint.

/// The box is at `area`, in the points of its window; `fade`: it appears (with an area) or goes (without one) in
/// that many milliseconds. On the Mac a view of the system's material sits behind the page, at the box's final
/// place, and its opacity follows the box; when the box changes height it follows at once. On Windows the window is
/// the box: it takes the height of the page and shows. Linux has none: the box is opaque.
#[tauri::command]
pub fn float_glass(app: AppHandle, window: WebviewWindow, area: Option<Area>, fade: Option<u32>, dark: bool) {
    #[cfg(target_os = "macos")]
    {
        let _ = app.run_on_main_thread(move || glass::set(&window, area, fade, dark));
    }
    #[cfg(windows)]
    {
        let _ = window.set_theme(Some(if dark { tauri::Theme::Dark } else { tauri::Theme::Light }));
        let Some(area) = area else { return };
        let h = area.h.ceil().max(1.0);
        BOX_H.store(h as u32, Ordering::SeqCst);
        let now = window.inner_size().ok().zip(window.scale_factor().ok()).map(|(size, scale)| size.to_logical::<f64>(scale));
        if now.is_none_or(|now| (now.height - h).abs() >= 1.0) {
            let w = now.map_or(BOX_W, |now| now.width);
            let _ = window.set_size(tauri::LogicalSize::new(w, h));
        }
        if fade.is_some() {
            // The page answered: no late check.
            OPENS.fetch_add(1, Ordering::SeqCst);
        }
        if fade.is_some() && !window.is_visible().unwrap_or(false) {
            let _ = window.show();
            let _ = window.set_focus();
        }
        let _ = app;
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (app, window, area, fade, dark);
}

/// Windows: the box is gone and the confirmation shows over the screen where it was, without taking the focus.
#[tauri::command]
pub fn float_line(app: AppHandle, saved: serde_json::Value) {
    #[cfg(windows)]
    {
        let Some(line) = app.get_webview_window(LINE) else { return };
        let screen = app.get_webview_window(LABEL).and_then(|w| w.current_monitor().ok().flatten()).or_else(|| screen_here(&app));
        if let Some(screen) = screen {
            cover(&line, &screen);
        }
        // Until the page says where the line is, the pointer goes through.
        WATCH.fetch_add(1, Ordering::SeqCst);
        let _ = line.set_ignore_cursor_events(true);
        let _ = app.emit_to(LINE, "line", saved);
        if let Ok(hwnd) = line.hwnd() {
            use windows_sys::Win32::UI::WindowsAndMessaging::{SW_SHOWNOACTIVATE, ShowWindow};
            unsafe { ShowWindow(hwnd.0 as _, SW_SHOWNOACTIVATE) };
        }
    }
    #[cfg(not(windows))]
    let _ = (app, saved);
}

/// The window of the confirmation shows and hides by the system's own call, never through Tauri, so that Tauri does
/// not bring it to the front: only the system knows whether it is out.
#[cfg(windows)]
fn hide_line(line: &WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SW_HIDE, ShowWindow};
    if let Ok(hwnd) = line.hwnd() {
        unsafe { ShowWindow(hwnd.0 as _, SW_HIDE) };
    }
}

#[cfg(target_os = "macos")]
mod glass {
    use std::cell::RefCell;

    use objc2::rc::Retained;
    use objc2::runtime::NSObjectProtocol;
    use objc2::{MainThreadMarker, msg_send, sel};
    use objc2_app_kit::{
        NSAnimatablePropertyContainer, NSAnimationContext, NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSView,
        NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState, NSVisualEffectView, NSWindow, NSWindowOrderingMode,
    };
    use objc2_foundation::{NSPoint, NSRect, NSSize};
    use objc2_quartz_core::CAMediaTimingFunction;
    use tauri::WebviewWindow;

    use super::Area;

    /// The radius of the box on the Mac (`--cx-r`).
    const RADIUS: f64 = 22.0;

    thread_local! {
        static VIEW: RefCell<Option<Retained<NSVisualEffectView>>> = const { RefCell::new(None) };
    }

    /// Made once, behind the page, and kept: hidden, it costs nothing.
    fn view(window: &WebviewWindow, mtm: MainThreadMarker) -> Option<Retained<NSVisualEffectView>> {
        VIEW.with(|cell| {
            if let Some(view) = cell.borrow().as_ref() {
                return Some(view.clone());
            }
            let ptr = window.ns_window().ok()?;
            // SAFETY: the window of this webview, alive while the app runs; this is the main thread.
            let ns: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
            let content = ns.contentView()?;
            let view = NSVisualEffectView::initWithFrame(mtm.alloc(), NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0)));
            view.setMaterial(NSVisualEffectMaterial::Popover);
            view.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
            view.setState(NSVisualEffectState::Active);
            // The radius the system gives its own panels; the call Tauri uses for its effects, not in Apple's documents.
            if view.respondsToSelector(sel!(setCornerRadius:)) {
                // SAFETY: the view answers to it, and it takes one CGFloat.
                let () = unsafe { msg_send![&*view, setCornerRadius: RADIUS] };
            }
            view.setAlphaValue(0.0);
            content.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Below, None);
            *cell.borrow_mut() = Some(view.clone());
            Some(view)
        })
    }

    pub fn set(window: &WebviewWindow, area: Option<Area>, fade: Option<u32>, dark: bool) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(view) = view(window, mtm) else { return };
        let Some(area) = area else {
            return alpha(&view, 0.0, fade);
        };
        let name = if dark { unsafe { NSAppearanceNameDarkAqua } } else { unsafe { NSAppearanceNameAqua } };
        view.setAppearance(NSAppearance::appearanceNamed(name).as_deref());
        // The page counts from the top; the view of the window may count from the bottom.
        let Some(parent) = (unsafe { view.superview() }) else { return };
        let y = if parent.isFlipped() { area.y } else { parent.bounds().size.height - area.y - area.h };
        view.setFrame(NSRect::new(NSPoint::new(area.x, y), NSSize::new(area.w, area.h)));
        if fade.is_some() {
            view.setAlphaValue(0.0);
            alpha(&view, 1.0, fade);
        }
    }

    /// The opacity, at once or in `fade` milliseconds on the curve of the box.
    fn alpha(view: &NSVisualEffectView, to: f64, fade: Option<u32>) {
        let Some(ms) = fade.filter(|ms| *ms > 0) else {
            return view.setAlphaValue(to);
        };
        NSAnimationContext::beginGrouping();
        let context = NSAnimationContext::currentContext();
        context.setDuration(ms as f64 / 1000.0);
        // In on EASE.out, out on the ease-in of the page's fade.
        let (a, b, c, d) = if to > 0.0 { (0.23, 1.0, 0.32, 1.0) } else { (0.42, 0.0, 1.0, 1.0) };
        context.setTimingFunction(Some(&CAMediaTimingFunction::functionWithControlPoints(a, b, c, d)));
        let plain: &NSView = view;
        plain.animator().setAlphaValue(to);
        NSAnimationContext::endGrouping();
    }
}

/// Whether the board was in front when the box opened, and where the icon by the clock is, in the box's points.
#[derive(serde::Serialize)]
pub struct Target {
    front: bool,
    tray: Option<Area>,
}

#[tauri::command]
pub fn float_target(app: AppHandle, window: WebviewWindow) -> Target {
    let tray = (|| {
        let rect = app.tray_by_id("host")?.rect().ok()??;
        let scale = window.scale_factor().ok()?;
        let origin = window.inner_position().ok()?;
        let (at, size) = (rect.position.to_physical::<f64>(scale), rect.size.to_physical::<f64>(scale));
        Some(Area { x: (at.x - origin.x as f64) / scale, y: (at.y - origin.y as f64) / scale, w: size.width / scale, h: size.height / scale })
    })();
    Target { front: FRONT.load(Ordering::SeqCst), tray }
}

/// «Ver», or the bump of its row: the board does it. `see:` brings the window of the board.
#[tauri::command]
pub fn float_tell(app: AppHandle, what: String) {
    if what.starts_with("see:") {
        crate::show_main(&app);
    }
    if what.starts_with("see:") || what.starts_with("bump:") {
        let _ = app.emit_to("main", "menu", what);
    }
}

#[tauri::command]
pub fn hotkey_get(app: AppHandle) -> HotkeyState {
    state(&app)
}

/// A new shortcut: the system is asked first, and if another app has it, the one before stays.
#[tauri::command]
pub fn hotkey_set(app: AppHandle, keys: String) -> Result<HotkeyState, String> {
    let next = shortcut(&keys).ok_or("not a shortcut")?;
    let hotkey = app.state::<Hotkey>();
    let before = hotkey.keys.lock().unwrap().clone();
    let taken = hotkey.taken.load(Ordering::SeqCst);
    if before == keys && !taken {
        return Ok(state(&app));
    }
    let shortcuts = app.global_shortcut();
    if shortcuts.register(next).is_err() {
        return Ok(HotkeyState { keys, taken: true });
    }
    if !taken && let Some(old) = shortcut(&before) {
        let _ = shortcuts.unregister(old);
    }
    save(&app, &keys)?;
    *hotkey.keys.lock().unwrap() = keys;
    hotkey.taken.store(false, Ordering::SeqCst);
    let now = state(&app);
    crate::tray_hotkey(&app, &now);
    let _ = app.emit("hotkey", now.clone());
    Ok(now)
}
