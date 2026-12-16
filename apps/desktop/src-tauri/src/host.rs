//! This computer can keep the board itself: the app starts the server that travels inside it, and stops it when it quits.
//! `host.json`, in the folder of the app settings, says whether it does, on which port and where the board is.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{Manager, path::BaseDirectory};

const FIRST_PORT: u16 = 4630;
const READY_WAIT: Duration = Duration::from_secs(15);
const STOP_WAIT: Duration = Duration::from_secs(5);
/// A server that falls starts again, but not more than this many times in a minute.
const RESTARTS: usize = 3;
const LOG_LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone)]
pub struct Settings {
    enabled: bool,
    port: u16,
    /// Another folder for the board. Empty: the one of the app.
    data: Option<PathBuf>,
    /// He was already told, the first time he closed the window, that the board stays on.
    #[serde(default)]
    close_notice: bool,
}

#[derive(Default)]
struct Running {
    child: Option<Child>,
    /// While the app holds this pipe, the server lives. Closing it is how it is asked to stop.
    stdin: Option<ChildStdin>,
    stopping: bool,
    starts: VecDeque<Instant>,
}

#[derive(Default)]
pub struct Host {
    running: Mutex<Running>,
}

impl Settings {
    pub fn on(&self) -> bool {
        self.enabled
    }
}

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("host.json"))
}

pub fn settings(app: &tauri::AppHandle) -> Option<Settings> {
    let text = std::fs::read_to_string(settings_path(app).ok()?).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn hosting(app: &tauri::AppHandle) -> bool {
    settings(app).is_some_and(|s| s.enabled)
}

/// On a computer that does not keep the board, he heard once that the app stays by the clock for the shortcut.
fn away_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("away.json"))
}

/// Whether he already heard what closing the window leaves on: the board here, the shortcut elsewhere.
pub fn told(app: &tauri::AppHandle) -> bool {
    if !hosting(app) {
        return away_path(app).is_ok_and(|p| p.exists());
    }
    settings(app).is_some_and(|s| s.close_notice)
}

/// He heard it: it is not said again.
pub fn tell(app: &tauri::AppHandle) -> Result<(), String> {
    if !hosting(app) {
        let path = away_path(app)?;
        std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        return std::fs::write(path, b"{\"told\":true}\n").map_err(|e| e.to_string());
    }
    let mut settings = settings(app).filter(|s| s.enabled).ok_or("Esta computadora no tiene el tablero.")?;
    settings.close_notice = true;
    save(app, &settings)
}

fn save(app: &tauri::AppHandle, settings: &Settings) -> Result<(), String> {
    let path = settings_path(app)?;
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let part = path.with_extension("json.part");
    std::fs::write(&part, serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(part, path).map_err(|e| e.to_string())
}

fn data(app: &tauri::AppHandle, settings: &Settings) -> Result<PathBuf, String> {
    match &settings.data {
        Some(folder) => Ok(folder.clone()),
        None => Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("board")),
    }
}

/// Node travels beside the app, and the server among its resources.
fn program(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let node = exe.parent().ok_or("no folder")?.join(if cfg!(windows) { "boardia-node.exe" } else { "boardia-node" });
    let script = app.path().resolve("server/server.mjs", BaseDirectory::Resource).map_err(|e| e.to_string())?;
    if !node.exists() || !script.exists() {
        return Err("Esta copia de la app no trae el servidor.".into());
    }
    Ok((node, script))
}

pub fn can_host(app: &tauri::AppHandle) -> bool {
    program(app).is_ok()
}

fn log(app: &tauri::AppHandle) -> Result<std::fs::File, String> {
    let folder = app.path().app_log_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let path = folder.join("server.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > LOG_LIMIT) {
        let _ = std::fs::rename(&path, folder.join("server.old.log"));
    }
    std::fs::OpenOptions::new().create(true).append(true).open(path).map_err(|e| e.to_string())
}

fn command(app: &tauri::AppHandle, args: &[&std::ffi::OsStr]) -> Result<Command, String> {
    let (node, script) = program(app)?;
    let mut command = Command::new(node);
    command.arg(script).args(args);
    // What the server would read from the environment comes only from here.
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("TASKBOARD_") {
            command.env_remove(name);
        }
    }
    command.env("NODE_ENV", "production");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(command)
}

#[derive(Deserialize, Serialize, Clone)]
pub struct Code {
    pub code: String,
    pub instance_id: String,
}

/// `init` for a new board, `pair` for one that is already there. Both answer with a code that works once.
fn code(app: &tauri::AppHandle, folder: &std::path::Path) -> Result<Code, String> {
    let verb = if folder.join("board.db").exists() { "pair" } else { "init" };
    let out = command(app, &[verb.as_ref(), "--data".as_ref(), folder.as_os_str(), "--json".as_ref()])?.stdin(Stdio::null()).stderr(log(app)?).output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!("El servidor no pudo preparar el tablero ({verb})."));
    }
    let text = String::from_utf8_lossy(&out.stdout);
    serde_json::from_str(text.lines().last().unwrap_or_default()).map_err(|e| e.to_string())
}

fn free_port() -> u16 {
    (FIRST_PORT..FIRST_PORT + 40).find(|&p| TcpListener::bind((Ipv4Addr::LOCALHOST, p)).is_ok()).unwrap_or(FIRST_PORT)
}

/// The board answers on its port, and it is ours: the same instance the lock in its folder names.
fn healthy(port: u16, folder: &std::path::Path) -> bool {
    let Ok(lock) = std::fs::read_to_string(folder.join("server.lock")) else { return false };
    let Some(instance) = serde_json::from_str::<serde_json::Value>(&lock).ok().and_then(|v| v["instance"].as_str().map(str::to_string)) else { return false };
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_secs(1)) else { return false };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    if stream.write_all(b"GET /healthz HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").is_err() {
        return false;
    }
    let mut answer = String::new();
    let _ = stream.read_to_string(&mut answer);
    let body = answer.split_once("\r\n\r\n").map(|(_, b)| b).unwrap_or_default();
    serde_json::from_str::<serde_json::Value>(body).ok().is_some_and(|v| v["ok"] == true && v["instance_id"] == instance.as_str())
}

fn busy(port: u16) -> String {
    format!("Otro programa usa el puerto {port}, el del tablero de esta computadora. Ciérralo y abre la app otra vez.")
}

pub fn url(settings: &Settings) -> String {
    format!("http://127.0.0.1:{}", settings.port)
}

impl Host {
    fn spawn(app: &tauri::AppHandle, settings: &Settings, running: &mut Running) -> Result<(), String> {
        let folder = data(app, settings)?;
        let port = settings.port.to_string();
        let out = log(app)?;
        let mut child = command(app, &["serve".as_ref(), "--data".as_ref(), folder.as_os_str(), "--port".as_ref(), port.as_ref(), "--stop-with-parent".as_ref()])?
            .stdin(Stdio::piped())
            .stdout(out.try_clone().map_err(|e| e.to_string())?)
            .stderr(out)
            .spawn()
            .map_err(|e| e.to_string())?;
        running.stdin = child.stdin.take();
        running.child = Some(child);
        running.stopping = false;
        running.starts.push_back(Instant::now());
        Ok(())
    }

    /// Starts the server and waits until it answers.
    pub fn start(&self, app: &tauri::AppHandle) -> Result<String, String> {
        let settings = settings(app).filter(|s| s.enabled).ok_or("Esta computadora no tiene el tablero.")?;
        let folder = data(app, &settings)?;
        {
            let mut running = self.running.lock().unwrap();
            if !running.child.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None))) {
                if TcpListener::bind((Ipv4Addr::LOCALHOST, settings.port)).is_err() {
                    return Err(busy(settings.port));
                }
                Self::spawn(app, &settings, &mut running)?;
            }
        }
        let until = Instant::now() + READY_WAIT;
        while Instant::now() < until {
            if healthy(settings.port, &folder) {
                return Ok(url(&settings));
            }
            if !self.alive() {
                break;
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        let log = app.path().app_log_dir().map(|f| f.join("server.log")).ok().and_then(|f| std::fs::read_to_string(f).ok()).unwrap_or_default();
        let last = log.lines().rev().take(20).any(|l| l.contains("EADDRINUSE"));
        Err(if last { busy(settings.port) } else { "El tablero de esta computadora no arrancó.".into() })
    }

    fn alive(&self) -> bool {
        let mut running = self.running.lock().unwrap();
        running.child.as_mut().is_some_and(|c| matches!(c.try_wait(), Ok(None)))
    }

    /// Closes the pipe, waits a little for the server to finish what it writes, and only then ends it.
    pub fn stop(&self) {
        let mut running = self.running.lock().unwrap();
        running.stopping = true;
        running.stdin = None;
        let Some(mut child) = running.child.take() else { return };
        drop(running);
        let until = Instant::now() + STOP_WAIT;
        while Instant::now() < until {
            if !matches!(child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
    }

    /// A server that falls is started again, a few times a minute at most.
    pub fn watch(app: tauri::AppHandle) {
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(1));
                let host = app.state::<Host>();
                let mut running = host.running.lock().unwrap();
                {
                    let fell = !running.stopping && running.child.as_mut().is_some_and(|c| !matches!(c.try_wait(), Ok(None)));
                    while running.starts.front().is_some_and(|t| t.elapsed() > Duration::from_secs(60)) {
                        running.starts.pop_front();
                    }
                    if fell {
                        running.child = None;
                        running.stdin = None;
                    }
                    if fell && running.starts.len() < RESTARTS && let Some(settings) = settings(&app).filter(|s| s.enabled) {
                        let _ = Self::spawn(&app, &settings, &mut running);
                    }
                }
            }
        });
    }
}

/// What the page needs to start: whether this computer keeps the board, at which address, and a code when it has no key yet.
#[derive(Serialize)]
pub struct Local {
    url: String,
    code: String,
}

/// The first time on this computer: the board starts here, empty, and the page connects to it with the code.
#[tauri::command]
pub async fn host_start(app: tauri::AppHandle) -> Result<Local, String> {
    tauri::async_runtime::spawn_blocking(move || begin(&app)).await.map_err(|e| e.to_string())?
}

fn begin(app: &tauri::AppHandle) -> Result<Local, String> {
    let app = app.clone();
    let host = app.state::<Host>();
    let mut settings = settings(&app).unwrap_or(Settings { enabled: false, port: 0, data: None, close_notice: false });
    if !settings.enabled || settings.port == 0 {
        settings.port = free_port();
    }
    let folder = data(&app, &settings)?;
    std::fs::create_dir_all(folder.parent().ok_or("no folder")?).map_err(|e| e.to_string())?;
    host.stop();
    let code = code(&app, &folder)?;
    settings.enabled = true;
    save(&app, &settings)?;
    let url = host.start(&app)?;
    crate::tray(&app).map_err(|e| e.to_string())?;
    Ok(Local { url, code: code.code })
}

/// This computer keeps the board but the keychain lost its key: a new code, from the server itself.
/// Starts the board of this computer again, on the same address, after it could not.
#[tauri::command]
pub async fn host_wake(app: tauri::AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Host>().start(&app)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn host_pair(app: tauri::AppHandle) -> Result<Local, String> {
    tauri::async_runtime::spawn_blocking(move || again(&app)).await.map_err(|e| e.to_string())?
}

fn again(app: &tauri::AppHandle) -> Result<Local, String> {
    let app = app.clone();
    let host = app.state::<Host>();
    let settings = settings(&app).filter(|s| s.enabled).ok_or("Esta computadora no tiene el tablero.")?;
    let folder = data(&app, &settings)?;
    host.stop();
    let code = code(&app, &folder);
    let url = host.start(&app)?;
    Ok(Local { url, code: code?.code })
}
