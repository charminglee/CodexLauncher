use std::io::{BufRead, BufReader, Write};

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
        for id in 1..=2 {
            let request: Value = serde_json::from_str(&socket.read().unwrap().into_text().unwrap()).unwrap();
            assert_eq!(request["method"], "Runtime.evaluate");
            assert_eq!(request["id"], id);
            assert!(
                request["params"]["expression"]
                    .as_str()
                    .unwrap()
                    .contains("window.demo")
            );
            socket
                .send(Message::text(r#"{"method":"Runtime.consoleAPICalled"}"#))
                .unwrap();
            let result = if id == 1 {
                json!({"exceptionDetails": {"exception": {"description": "bad script"}}})
            } else {
                json!({"result": {"type": "undefined"}})
            };
            socket
                .send(Message::text(json!({"id":id, "result": result}).to_string()))
                .unwrap();
        }
    });
    let mut socket = open_page(&ureq::Agent::config_builder().proxy(None).build().into(), port)?;
    assert_eq!(
        inject(&mut socket, 1, "bad.js", "window.demo").unwrap_err().to_string(),
        "bad script"
    );
    inject(&mut socket, 2, "ok.js", "window.demo = true")?;
    server.join().unwrap();
    Ok(())
}
