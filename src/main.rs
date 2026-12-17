#![windows_subsystem = "windows"]

use std::fs;
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::Path;
use std::process::ExitCode;
use std::thread;
use std::time::{Duration, Instant};

use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use tungstenite::{Message, WebSocket};

mod desktop;

#[cfg(test)]
mod tests;

fn main() -> ExitCode {
    let Ok(exe) = std::env::current_exe() else {
        return ExitCode::FAILURE;
    };
    let result = run(exe.parent().unwrap());
    let log = exe.with_extension("log");
    let message = match &result {
        Ok(message) => message.clone(),
        Err(error) => format!("{error:#}"),
    };
    let _ = fs::write(log, format!("{message}\r\n"));
    if result.is_ok() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

fn run(root: &Path) -> Result<String> {
    let directory = root.join("plugins");
    fs::create_dir_all(&directory)?;
    let mut plugins = Vec::new();
    for entry in fs::read_dir(directory)? {
        let path = entry?.path();
        if path.is_file() && path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("js")) {
            plugins.push(path);
        }
    }
    if plugins.is_empty() {
        desktop::launch(None)?;
        return Ok("已启动 Codex，plugins 目录中没有 JS 插件。".into());
    }
    plugins.sort_by_cached_key(|path| path.to_string_lossy().to_lowercase());
    let mut socket = connect()?;
    let mut errors = Vec::new();
    for (i, path) in plugins.iter().enumerate() {
        let name = path.file_name().unwrap().to_string_lossy();
        let result = fs::read_to_string(path)
            .map_err(anyhow::Error::from)
            .and_then(|source| inject(&mut socket, i + 1, &name, &source));
        if let Err(error) = result {
            errors.push(format!("{name}: {error:#}"));
        }
    }
    let _ = socket.close(None);
    ensure!(errors.is_empty(), "{}", errors.join("\r\n"));
    Ok(format!("已处理 {} 个插件，同一页面不重复加载。", plugins.len()))
}

fn connect() -> Result<WebSocket<TcpStream>> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(2)))
        .build()
        .into();
    for port in desktop::ports(None)? {
        if let Ok(socket) = open_page(&agent, port) {
            return Ok(socket);
        }
    }
    if desktop::running()? {
        desktop::launch(None)?;
        bail!("Codex 已在运行，未找到可连接的主页面。请完全退出 Codex 后重新运行启动器。");
    }
    let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?.local_addr()?.port();
    desktop::launch(Some(port))?;
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut last = None;
    while Instant::now() < deadline {
        if !desktop::ports(Some(port))?.is_empty() {
            match open_page(&agent, port) {
                Ok(socket) => return Ok(socket),
                Err(error) => last = Some(error),
            }
        }
        thread::sleep(Duration::from_millis(250));
    }
    if let Some(error) = last {
        return Err(error.context("未连接到 Codex 主页面"));
    }
    bail!("未检测到 Codex 调试端口。如果 Codex 已在运行，请完全退出后重新运行启动器。")
}

fn open_page(agent: &ureq::Agent, port: u16) -> Result<WebSocket<TcpStream>> {
    let body = agent
        .get(format!("http://127.0.0.1:{port}/json/list"))
        .call()?
        .body_mut()
        .read_to_vec()?;
    let pages: Vec<Value> = serde_json::from_slice(&body)?;
    let target = pages
        .iter()
        .find(|page| {
            let url = page["url"].as_str().unwrap_or_default().to_ascii_lowercase();
            page["type"] == "page"
                && url.split(['?', '#']).next() == Some("app://-/index.html")
                && !["avatar-overlay", "quick-chat", "spotlight"]
                    .iter()
                    .any(|s| url.contains(s))
        })
        .context("未找到 app://-/index.html")?;
    let id = target["id"].as_str().context("页面缺少 ID")?;
    ensure!(!id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'));
    let timeout = Duration::from_secs(5);
    let stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), timeout)?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    let (socket, _) = tungstenite::client(format!("ws://127.0.0.1:{port}/devtools/page/{id}"), stream)?;
    Ok(socket)
}

fn inject(socket: &mut WebSocket<TcpStream>, id: usize, name: &str, source: &str) -> Result<()> {
    let expression = format!(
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
    );
    let request = json!({
        "id": id,
        "method": "Runtime.evaluate",
        "params": {"expression": expression, "awaitPromise": true, "returnByValue": true}
    });
    socket.send(Message::text(request.to_string()))?;
    loop {
        let Message::Text(text) = socket.read()? else { continue };
        let reply: Value = serde_json::from_str(&text)?;
        if reply["id"] != id {
            continue;
        }
        if let Some(error) = reply.get("error") {
            bail!("{error}");
        }
        if let Some(error) = reply["result"].get("exceptionDetails") {
            bail!(
                "{}",
                error["exception"]["description"].as_str().unwrap_or("脚本执行失败")
            );
        }
        ensure!(reply["result"]["result"].is_object(), "无效的 CDP 响应");
        return Ok(());
    }
}
