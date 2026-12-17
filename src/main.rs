#![windows_subsystem = "windows"]

use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::Write;
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tungstenite::Message;
use windows::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError};
use windows::Win32::System::Threading::CreateMutexW;
use windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;
use windows::core::w;

mod desktop;
mod usage;

#[cfg(test)]
mod tests;

fn log(message: &str) {
    if let Ok(exe) = env::current_exe()
        && let Ok(mut file) = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(exe.with_extension("log"))
    {
        let _ = write!(file, "{message}\r\n");
    }
}

fn main() -> ExitCode {
    if let Err(error) = run() {
        log(&format!("{error:#}"));
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

fn run() -> Result<()> {
    // 互斥体句柄由系统在进程结束时释放。
    unsafe {
        SetCurrentProcessExplicitAppUserModelID(&desktop::app_id())?;
        let _mutex = CreateMutexW(None, false, w!("Local\\CodexLauncher.Resident"))?;
        if GetLastError() == ERROR_ALREADY_EXISTS {
            return desktop::launch(None);
        }
    }
    let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("plugins");
    let home = match env::var_os("CODEX_HOME") {
        Some(home) => PathBuf::from(home),
        None => PathBuf::from(env::var_os("USERPROFILE").context("缺少 USERPROFILE")?).join(".codex"),
    };
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(2)))
        .build()
        .into();
    let port = if desktop::running()? {
        let existing = desktop::ports(None)?.into_iter().find(|p| pages(&agent, *p).is_ok());
        desktop::launch(None)?;
        existing.context("Codex 已在运行且未开启调试端口。请完全退出 Codex 后从 Launcher 启动。")?
    } else {
        let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port();
        desktop::launch(Some(port))?;
        port
    };
    let mut workers: HashMap<String, thread::JoinHandle<()>> = HashMap::new();
    let mut connected = false;
    log("等待 Codex 主页面连接。");
    let start = Instant::now();
    loop {
        workers.retain(|_, worker| !worker.is_finished());
        if !desktop::ports(Some(port))?.is_empty() {
            connected = true;
            if let Ok(ids) = pages(&agent, port) {
                for id in ids {
                    if workers.contains_key(&id) {
                        continue;
                    }
                    let target = id.clone();
                    let home = home.clone();
                    let directory = directory.clone();
                    workers.insert(
                        id,
                        thread::spawn(move || {
                            if let Err(error) = serve(port, &target, &home, &directory) {
                                log(&format!("页面连接结束：{error}"));
                            }
                        }),
                    );
                }
            }
        } else if connected || start.elapsed() > Duration::from_secs(3) {
            if !desktop::running()? {
                log("Codex 已退出。");
                return Ok(());
            }
            if !connected && start.elapsed() > Duration::from_secs(30) {
                bail!("未检测到 Codex 调试端口。");
            }
        }
        thread::sleep(Duration::from_millis(if connected { 2000 } else { 250 }));
    }
}

fn pages(agent: &ureq::Agent, port: u16) -> Result<Vec<String>> {
    let body = agent
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .call()?
        .body_mut()
        .read_to_vec()?;
    let pages: Vec<Value> = serde_json::from_slice(&body)?;
    Ok(pages
        .iter()
        .filter_map(|page| {
            let url = page["url"].as_str()?.to_ascii_lowercase();
            let id = page["id"].as_str()?;
            (page["type"] == "page"
                && url.split(['?', '#']).next() == Some("app://-/index.html")
                && !["avatar-overlay", "quick-chat", "spotlight"]
                    .iter()
                    .any(|s| url.contains(s))
                && !id.is_empty()
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
            .then(|| id.to_owned())
        })
        .collect())
}

fn serve(port: u16, id: &str, home: &Path, directory: &Path) -> Result<()> {
    let timeout = Duration::from_secs(5);
    let stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), timeout)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    let (mut socket, _) = tungstenite::client(format!("ws://127.0.0.1:{port}/devtools/page/{id}"), stream)?;
    socket.get_mut().set_read_timeout(None)?;
    let mut usage = usage::Usage::default();
    let mut seq = 0;
    let mut pending = HashMap::new();
    let mut initialize = true;
    loop {
        let first = seq == 0;
        let mut send = |method: &str, params: Value, label: &str| -> Result<()> {
            seq += 1;
            socket.send(Message::text(
                json!({"id":seq, "method":method, "params":params}).to_string(),
            ))?;
            pending.insert(seq, label.to_owned());
            Ok(())
        };
        if initialize {
            if first {
                send("Runtime.enable", json!({}), "Runtime.enable")?;
                send("Page.enable", json!({}), "Page.enable")?;
                send(
                    "Runtime.addBinding",
                    json!({"name":"__launcherUsage"}),
                    "Runtime.addBinding",
                )?;
            }
            let mut plugins = Vec::new();
            for entry in fs::read_dir(directory)? {
                let path = entry?.path();
                if path.is_file() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("js")) {
                    plugins.push(path);
                }
            }
            plugins.sort_by_cached_key(|p| p.to_string_lossy().to_lowercase());
            let mut evaluate = |name: &str, source: &str| -> Result<()> {
                send(
                    "Runtime.evaluate",
                    json!({
                        "expression": expression(name, source)?,
                        "awaitPromise": true,
                        "returnByValue": true
                    }),
                    name,
                )
            };
            evaluate("bridge", include_str!("bridge.js"))?;
            for path in plugins {
                let name = path.file_name().unwrap().to_string_lossy();
                match fs::read_to_string(&path) {
                    Ok(source) => evaluate(&name, &source)?,
                    Err(error) => log(&format!("{name}: {error}")),
                }
            }
            initialize = false;
        }
        let Message::Text(text) = socket.read()? else { continue };
        let event: Value = serde_json::from_str(&text)?;
        if let Some(id) = event["id"].as_u64() {
            if let Some(label) = pending.remove(&id) {
                if let Some(error) = event.get("error").or_else(|| event["result"].get("exceptionDetails")) {
                    log(&format!("{label}: {error}"));
                } else if label.ends_with(".js") {
                    log(&format!("已加载 {label}"));
                }
            }
            continue;
        }
        let params = &event["params"];
        match event["method"].as_str() {
            Some("Page.domContentEventFired") => initialize = true,
            Some("Runtime.bindingCalled") if params["name"] == "__launcherUsage" => {
                let Some(payload) = params["payload"].as_str().filter(|p| p.len() <= 512) else {
                    continue;
                };
                let Ok(request) = serde_json::from_str::<Value>(payload) else {
                    continue;
                };
                let Some(key) = request["id"].as_str() else { continue };
                let route = request["route"].as_str().unwrap_or_default();
                let session = request["session_id"].as_str().unwrap_or_default();
                let result = usage
                    .query(home, route, session)
                    .unwrap_or_else(|e| json!({"error":e.to_string()}));
                let response = format!(
                    "location.protocol === 'app:' && location.host === '-' && location.pathname === '/index.html' && window.codexLauncher?.receive({}, {})",
                    json!(key),
                    result
                );
                seq += 1;
                socket.send(Message::text(
                    json!({"id": seq, "method":"Runtime.evaluate", "params":{"expression":response}}).to_string(),
                ))?;
            },
            _ => {},
        }
    }
}

fn expression(name: &str, source: &str) -> Result<String> {
    Ok(format!(
        r#"(async () => {{
    if (location.protocol !== 'app:' || location.host !== '-' || location.pathname !== '/index.html')
        throw Error('Unexpected page');
    const loaded = window[Symbol.for('CodexLauncher.loaded')] ??= new Set();
    const key = {};
    if (loaded.has(key)) return;
    loaded.add(key);
    try {{
        if (document.readyState === 'loading')
            await new Promise(resolve => document.addEventListener('DOMContentLoaded', () => resolve(), {{once:true}}));
        await (async () => {{
{}
        }})();
    }} catch (error) {{
        loaded.delete(key);
        throw error;
    }}
}})()"#,
        serde_json::to_string(name)?,
        source
    ))
}
