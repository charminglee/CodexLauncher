#[path = "usage.rs"]
mod usage_tests;

use std::io::{BufRead, BufReader, Write};
use std::sync::mpsc::channel;

use super::*;

#[test]
fn injects_only_into_main_page_and_reports_script_errors() -> Result<()> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let port = listener.local_addr()?.port();
    let server = thread::spawn(move || {
        let (mut http, _) = listener.accept().unwrap();
        let mut lines = BufReader::new(&http).lines();
        assert!(lines.next().unwrap().unwrap().starts_with("GET /json/list "));
        for line in lines {
            if line.unwrap().is_empty() {
                break;
            }
        }
        let pages = json!([
            {"type": "page", "url": "https://example.org", "id": "browser"},
            {"type": "page", "url": "app://-/index.html?initialRoute=%2Favatar-overlay", "id": "overlay"},
            {"type": "page", "url": "app://-/index.html?hostId=local", "id": "main"}
        ])
        .to_string();
        write!(
            http,
            "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{pages}",
            pages.len()
        )
        .unwrap();
        drop(http);
        let (stream, _) = listener.accept().unwrap();
        let mut socket =
            tungstenite::accept_hdr(stream, |request: &tungstenite::handshake::server::Request, response| {
                assert_eq!(request.uri().path(), "/devtools/page/main");
                Ok(response)
            })
            .unwrap();
        socket.get_mut().set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        for method in [
            "Runtime.enable",
            "Page.enable",
            "Runtime.addBinding",
            "Runtime.addBinding",
            "Runtime.evaluate",
            "Runtime.evaluate",
            "Runtime.evaluate",
        ] {
            let request: Value = serde_json::from_str(&socket.read().unwrap().into_text().unwrap()).unwrap();
            assert_eq!(request["method"], method);
            if request["id"] == 4 {
                assert_eq!(request["params"]["name"], "__launcherUpdate");
            }
            let result = if request["id"] == 6 {
                json!({"exceptionDetails": {"exception": {"description": "bad script"}}})
            } else {
                json!({"result": {"type": "undefined"}})
            };
            socket
                .send(Message::text(json!({"id":request["id"], "result": result}).to_string()))
                .unwrap();
        }
        for payload in ["ready", "installing", "restart", "settled"] {
            socket
                .send(Message::text(
                    json!({
                        "method":"Runtime.bindingCalled",
                        "params":{"name":"__launcherUpdate","payload":payload}
                    })
                    .to_string(),
                ))
                .unwrap();
        }
        let payload = json!({"id":"abc","route":"/thread-usage-history","session_id":SESSION});
        socket
            .send(Message::text(
                json!({
                    "method":"Runtime.bindingCalled",
                    "params":{"name":"__launcherUsage","payload":payload.to_string()}
                })
                .to_string(),
            ))
            .unwrap();
        let response: Value = serde_json::from_str(&socket.read().unwrap().into_text().unwrap()).unwrap();
        let reply = response["params"]["expression"].as_str().unwrap();
        assert!(reply.contains("\"total_tokens\":75"));
        assert!(!reply.contains("private"));
        socket
            .send(Message::text(r#"{"method":"Page.domContentEventFired"}"#))
            .unwrap();
        let refresh: Value = serde_json::from_str(&socket.read().unwrap().into_text().unwrap()).unwrap();
        assert_eq!(refresh["method"], "Runtime.evaluate");
        socket.close(None).unwrap();
    });
    let targets = pages(&ureq::Agent::config_builder().proxy(None).build().into(), port)?;
    assert_eq!(targets, ["main"]);
    let home = fixture("bridge")?;
    fs::write(home.join("a.js"), "throw Error('bad script')")?;
    fs::write(home.join("b.js"), "window.demo = true")?;
    let (sender, receiver) = channel();
    let _ = serve(port, &targets[0], &home, &home, |event| sender.send(event).unwrap());
    server.join().unwrap();
    assert_eq!(
        receiver.try_iter().collect::<Vec<_>>(),
        [update::Event::Installing, update::Event::Settled]
    );
    Ok(())
}

const SESSION: &str = "01234567-1234-7000-8000-000000000000";

fn fixture(name: &str) -> Result<PathBuf> {
    let home = Path::new(env!("CARGO_MANIFEST_DIR")).join(".tmp").join(name);
    fs::create_dir_all(home.join("sessions"))?;
    let entry = json!({
        "timestamp":"2026-12-17T20:00:00Z", "type":"event_msg",
        "payload":{"type":"token_count","info":{
            "last_token_usage":{"total_tokens":75,"input_tokens":60,"cached_input_tokens":40,"output_tokens":15,"other":"private"},
            "total_token_usage":{"total_tokens":175},"model_context_window":10000
        },"rate_limits":{"limit_id":"codex","primary":{"window_minutes":300,"used_percent":5}}}
    });
    fs::write(
        home.join(format!("sessions/rollout-test-{SESSION}.jsonl")),
        format!("{{\"type\":\"turn_context\",\"payload\":{{\"turn_id\":\"test\"}}}}\r\n{entry}\r\n{entry}\r\n"),
    )?;
    Ok(home)
}

#[test]
fn usage_tracks_incremental_writes_and_restricts_routes() -> Result<()> {
    let home = fixture("usage")?;
    let mut usage = usage::Usage::default();
    let live = "/thread-usage-live";
    assert!(usage.query(&home, "/other", SESSION).is_err());
    assert!(usage.query(&home, live, "../test").is_err());
    let result = usage.query(&home, live, SESSION)?;
    assert_eq!(result["samples"], 1);
    assert_eq!(result["events"][0]["total_tokens"], 75);
    assert_eq!(result["limits"][0]["windowDurationMins"], 300);
    let file = home.join(format!("sessions/rollout-test-{SESSION}.jsonl"));
    let data = fs::read_to_string(&file)?;
    let next = data.lines().last().unwrap().replace("175", "295");
    let mut writer = fs::OpenOptions::new().append(true).open(&file)?;
    write!(writer, "{next}")?;
    assert_eq!(usage.query(&home, live, SESSION)?["samples"], 1);
    write!(writer, "\r\n")?;
    let result = usage.query(&home, "/thread-usage-history", SESSION)?;
    assert_eq!(result["history"][1]["turn_id"], "test");
    assert_eq!(result["history"][1]["usage"]["contextUsed"], 295);
    fs::write(&file, "")?;
    assert_eq!(usage.query(&home, live, SESSION)?["samples"], 0);
    Ok(())
}

#[test]
fn hot_reload_tracks_stable_changes_without_page_events() -> Result<()> {
    let directory = fixture("hot-reload")?;
    let path = directory.join("demo.js");
    fs::write(&path, "window.version = 1")?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
    let port = listener.local_addr()?.port();
    let server = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut socket = tungstenite::accept(stream).unwrap();
        let mut read = || {
            let request: Value = serde_json::from_str(&socket.read().unwrap().into_text().unwrap()).unwrap();
            request["params"]["expression"].as_str().unwrap_or_default().to_owned()
        };
        for _ in 0..5 {
            read();
        }
        assert!(read().contains("window.version = 1"));
        fs::write(&path, "window.version = 222").unwrap();
        assert!(read().contains("window.version = 222"));
        fs::remove_file(&path).unwrap();
        assert!(read().ends_with(r#"("demo.js", null)"#));
        fs::write(&path, "window.version = 3").unwrap();
        assert!(read().contains("window.version = 3"));
        socket.close(None).unwrap();
    });
    let _ = serve(port, "main", &directory, &directory, |_| unreachable!());
    server.join().unwrap();
    Ok(())
}
