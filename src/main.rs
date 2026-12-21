#![windows_subsystem = "windows"]

use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{ErrorKind, Write};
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
mod plugins;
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
            if !desktop::ports(None)?.is_empty() {
                desktop::launch(None)?;
            }
            return Ok(());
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
    let attach = env::args_os().nth(1).is_some_and(|arg| arg == "--attach");
    let mut restart_allowed = !attach;
    let mut port = if attach {
        debug_port(&agent)?.context("没有可连接的 Codex 调试端口。")?
    } else {
        connect_or_restart(&agent, true, &mut restart_allowed)?.context("Codex 已退出。")?
    };
    let mut workers: HashMap<String, thread::JoinHandle<()>> = HashMap::new();
    let mut connected = false;
    log("等待 Codex 主页面连接。");
    let mut start = Instant::now();
    loop {
        workers.retain(|_, worker| !worker.is_finished());
        if !desktop::ports(Some(port))?.is_empty() {
            if let Ok(ids) = pages(&agent, port) {
                connected = true;
                restart_allowed = !attach;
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
            if desktop::instances()?.is_empty() {
                log("Codex 已退出。");
                return Ok(());
            }
            if connected || start.elapsed() > Duration::from_secs(30) {
                let Some(new_port) = connect_or_restart(&agent, false, &mut restart_allowed)? else {
                    log("Codex 已退出。");
                    return Ok(());
                };
                port = new_port;
                connected = false;
                start = Instant::now();
                continue;
            }
        }
        thread::sleep(Duration::from_millis(if connected { 2000 } else { 250 }));
    }
}

fn debug_port(agent: &ureq::Agent) -> Result<Option<u16>> {
    Ok(desktop::ports(None)?.into_iter().find(|p| pages(agent, *p).is_ok()))
}

fn connect_or_restart(agent: &ureq::Agent, startup: bool, restart_allowed: &mut bool) -> Result<Option<u16>> {
    let original = desktop::instances()?;
    if !original.is_empty() {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if let Some(port) = debug_port(agent)? {
                if startup {
                    desktop::launch(None)?;
                }
                return Ok(Some(port));
            }
            if Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(250));
        }
    }

    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let current = desktop::instances()?;
    if current.is_empty() && !startup {
        return Ok(None);
    }
    if !current.is_empty() {
        if !*restart_allowed {
            bail!("未检测到 Codex 调试端口。");
        }
        *restart_allowed = false;
        let [process] = original.as_slice() else {
            bail!("Codex 实例数量发生变化或存在多个实例，已取消自动重启。");
        };
        if current != original {
            bail!("Codex 实例已变更，已取消自动重启。");
        }
        log("Codex 未开放调试端口，正在自动重启。");
        desktop::shutdown(*process).context("Codex 未能正常退出，已取消自动重启")?;
        let deadline = Instant::now() + Duration::from_secs(15);
        while !desktop::instances()?.is_empty() {
            if Instant::now() >= deadline {
                bail!("等待 Codex 退出超时，已取消自动重启。");
            }
            thread::sleep(Duration::from_millis(250));
        }
    }
    let port = listener.local_addr()?.port();
    drop(listener);
    desktop::launch(Some(port))?;
    Ok(Some(port))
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
    let interval = Duration::from_millis(500);
    socket.get_mut().set_read_timeout(Some(interval))?;
    let mut plugins = plugins::Watcher::default();
    let mut next_scan = Instant::now();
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
        if initialize || Instant::now() >= next_scan {
            next_scan = Instant::now() + interval;
            if first {
                send("Runtime.enable", json!({}), "Runtime.enable")?;
                send("Page.enable", json!({}), "Page.enable")?;
                send(
                    "Runtime.addBinding",
                    json!({"name":"__launcherUsage"}),
                    "Runtime.addBinding",
                )?;
            }
            let mut evaluate = |name: &str, source: Option<&str>| -> Result<()> {
                send(
                    "Runtime.evaluate",
                    json!({
                        "expression": plugins::expression(name, source)?,
                        "awaitPromise": true,
                        "returnByValue": true
                    }),
                    name,
                )
            };
            if initialize {
                evaluate("bridge", Some(include_str!("bridge.js")))?;
            }
            plugins.scan(directory, initialize, evaluate)?;
            initialize = false;
        }
        let text = match socket.read() {
            Ok(Message::Text(text)) => text,
            Ok(_) => continue,
            Err(tungstenite::Error::Io(error))
                if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) =>
            {
                continue;
            },
            Err(error) => return Err(error.into()),
        };
        let event: Value = serde_json::from_str(&text)?;
        if let Some(id) = event["id"].as_u64() {
            if let Some(label) = pending.remove(&id) {
                if let Some(error) = event.get("error").or_else(|| event["result"].get("exceptionDetails")) {
                    log(&format!("{label}: {error}"));
                } else if label != "bridge"
                    && let Some(action) = event["result"]["result"]["value"].as_str()
                {
                    log(&format!("{action} {label}"));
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
