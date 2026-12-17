use std::collections::HashSet;
use std::fs::File;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use walkdir::WalkDir;

#[derive(Default)]
pub struct Usage {
    session: String,
    path: PathBuf,
    offset: u64,
    turn: String,
    seen: HashSet<u64>,
    history: Vec<Value>,
    limits: Value,
}

impl Usage {
    pub fn query(&mut self, home: &Path, route: &str, id: &str) -> Result<Value> {
        ensure!(
            matches!(route, "/thread-usage-history" | "/thread-usage-live"),
            "未知接口"
        );
        ensure!(
            id.len() == 36
                && id.bytes().enumerate().all(|(i, c)| {
                    if matches!(i, 8 | 13 | 18 | 23) {
                        c == b'-'
                    } else {
                        c.is_ascii_hexdigit()
                    }
                }),
            "会话 ID 无效"
        );

        if self.session != id || !self.path.is_file() {
            let suffix = format!("-{id}.jsonl");
            let path = ["sessions", "archived_sessions"]
                .into_iter()
                .find_map(|dir| {
                    WalkDir::new(home.join(dir))
                        .max_depth(4)
                        .into_iter()
                        .filter_map(Result::ok)
                        .find(|entry| {
                            let name = entry.file_name().to_string_lossy();
                            entry.file_type().is_file() && name.starts_with("rollout-") && name.ends_with(&suffix)
                        })
                        .map(|entry| entry.into_path())
                })
                .context("未找到本地会话")?;
            *self = Self {
                session: id.into(),
                path,
                ..Self::default()
            };
        }
        let mut file = File::open(&self.path)?;
        if file.metadata()?.len() < self.offset {
            self.offset = 0;
            self.history.clear();
            self.seen.clear();
            self.turn.clear();
            self.limits = Value::Null;
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut reader = BufReader::new(file);
        let mut line = Vec::new();
        loop {
            line.clear();
            let count = reader.read_until(b'\n', &mut line)?;
            // 写入中的最后一行留到下一次轮询。
            if line.last() != Some(&b'\n') {
                break;
            }
            self.offset += count as u64;
            let Ok(text) = std::str::from_utf8(&line) else { continue };
            if !text.contains("\"token_count\"")
                && !text.contains("\"task_started\"")
                && !text.contains("\"turn_context\"")
            {
                continue;
            }
            if let Ok(event) = serde_json::from_str::<Value>(text) {
                self.record(&event);
            }
        }
        if route == "/thread-usage-history" {
            return Ok(json!({"status": "ok", "history": self.history}));
        }
        let events = self
            .history
            .last()
            .map(|row| {
                json!({
                    "total_tokens": row["usage"]["total_tokens"],
                    "context_window": row["usage"]["contextLimit"]
                })
            })
            .into_iter()
            .collect::<Vec<_>>();
        Ok(json!({"status": "ok", "events": events, "samples": self.history.len(), "limits": self.limits}))
    }

    fn record(&mut self, event: &Value) {
        let payload = &event["payload"];
        if event["type"] == "turn_context" || (event["type"] == "event_msg" && payload["type"] == "task_started") {
            if let Some(turn) = payload["turn_id"].as_str() {
                self.turn = turn.into();
            }
            return;
        }
        if event["type"] != "event_msg" || payload["type"] != "token_count" {
            return;
        }
        let limits = &payload["rate_limits"];
        if limits["limit_id"] == "codex" {
            self.limits = Value::Array(
                ["primary", "secondary"]
                    .iter()
                    .filter_map(|key| {
                        let window = &limits[*key];
                        Some(json!({
                            "windowDurationMins": window["window_minutes"].as_u64()?,
                            "usedPercent": window["used_percent"].as_f64()?,
                            "resetsAt": window["resets_at"].as_u64()
                        }))
                    })
                    .collect(),
            );
        }
        let info = &payload["info"];
        let last = &info["last_token_usage"];
        let Some(total) = last["total_tokens"].as_u64() else {
            return;
        };
        let cumulative = info["total_token_usage"]["total_tokens"].as_u64();
        if cumulative.is_some_and(|value| !self.seen.insert(value)) {
            return;
        }
        self.history.push(json!({
            "observed_at": event["timestamp"],
            "turn_id": self.turn,
            "usage": {
                "input_tokens": last["input_tokens"].as_u64(),
                "cached_input_tokens": last["cached_input_tokens"].as_u64(),
                "output_tokens": last["output_tokens"].as_u64(),
                "total_tokens": total,
                "contextUsed": cumulative,
                "contextLimit": info["model_context_window"].as_u64()
            }
        }));
    }
}
