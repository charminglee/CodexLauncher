use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use walkdir::WalkDir;

const WEEK_MS: i64 = 7 * 86_400_000;

#[derive(Default)]
pub struct Usage {
    session: String,
    path:    PathBuf,
    logs:    HashMap<PathBuf, Rollout>,
}

#[derive(Default)]
struct Rollout {
    offset:       u64,
    turn:         String,
    model:        String,
    first_output: Option<i64>,
    response_end: Option<i64>,
    seen:         HashSet<u64>,
    history:      Vec<Sample>,
    weekly_used:  HashMap<u64, f64>,
    limits:       Value,
}

struct Sample {
    at:         i64,
    turn:       String,
    model:      String,
    input:      u64,
    cached:     u64,
    write:      u64,
    output:     u64,
    total:      u64,
    cumulative: Option<u64>,
    context:    Option<u64>,
    decode_ms:  Option<i64>,
    resets:     [u64; 2],
    short_used: f64,
}

#[derive(Default)]
struct Totals {
    input:  u64,
    cached: u64,
    write:  u64,
    output: u64,
    total:  u64,
    calls:  u64,
    used:   f64,
}

impl Totals {
    fn add(&mut self, sample: &Sample) {
        self.input += sample.input;
        self.cached += sample.cached;
        self.write += sample.write;
        self.output += sample.output;
        self.total += sample.total;
        self.calls += 1;
    }
}

impl Usage {
    pub fn query(&mut self, home: &Path, route: &str, id: &str) -> Result<Value> {
        if let Some(bounds) = route.strip_prefix("/usage-range/") {
            let (start, end) = bounds.split_once('/').context("用量时间范围无效")?;
            return self.aggregate(home, start.parse()?, end.parse()?, false);
        }
        if route == "/quota-usage" {
            let now = UNIX_EPOCH.elapsed()?.as_millis() as i64;
            // 本期加上最近五期，保留最早一期重置前完整的七天。
            return self.aggregate(home, now - 6 * WEEK_MS, now, true);
        }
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
            self.path = Self::paths(home)
                .find(|path| {
                    path.file_name()
                        .is_some_and(|name| name.to_string_lossy().ends_with(&suffix))
                })
                .context("未找到本地会话")?;
            self.session = id.into();
        }
        let log = self.logs.entry(self.path.clone()).or_default();
        log.refresh(&self.path)?;
        if route == "/thread-usage-history" {
            let history: Vec<_> = log
                .history
                .iter()
                .map(|sample| {
                    json!({
                        "observed_at_ms": sample.at, "turn_id":sample.turn, "decode_ms":sample.decode_ms,
                        "usage": {
                            "input_tokens":sample.input, "cached_input_tokens":sample.cached,
                            "output_tokens":sample.output, "total_tokens":sample.total,
                            "contextUsed":sample.cumulative, "contextLimit":sample.context
                        }
                    })
                })
                .collect();
            return Ok(json!({"status": "ok", "history": history}));
        }
        let events = log
            .history
            .last()
            .map(|sample| json!({"total_tokens":sample.total, "context_window":sample.context}))
            .into_iter()
            .collect::<Vec<_>>();
        Ok(json!({"status": "ok", "events": events, "samples": log.history.len(), "limits": log.limits}))
    }

    fn paths(home: &Path) -> impl Iterator<Item=PathBuf> {
        ["sessions", "archived_sessions"]
            .into_iter()
            .flat_map(|dir| WalkDir::new(home.join(dir)).max_depth(4))
            .filter_map(Result::ok)
            .filter(|entry| {
                let name = entry.file_name().to_string_lossy();
                entry.file_type().is_file() && name.starts_with("rollout-") && name.ends_with(".jsonl")
            })
            .map(|entry| entry.into_path())
    }

    fn aggregate(&mut self, home: &Path, start: i64, end: i64, quota: bool) -> Result<Value> {
        ensure!(0 <= start && start <= end, "用量时间范围无效");
        let mut total = Totals::default();
        let mut groups = HashMap::new();
        let mut weekly_used = BTreeMap::<u64, f64>::new();
        let mut paths = HashSet::new();
        for path in Self::paths(home) {
            let Ok(metadata) = path.metadata() else { continue };
            if metadata.modified()?.duration_since(UNIX_EPOCH)?.as_millis() < start as u128 {
                // 切换到今日等较短的用量范围时，保留已读取的周记录。
                if !quota {
                    paths.insert(path);
                }
                continue;
            }
            paths.insert(path.clone());
            let log = self.logs.entry(path.clone()).or_default();
            if metadata.len() != log.offset {
                log.refresh(&path)?;
            }
            if quota {
                for (&reset, &percent) in &log.weekly_used {
                    let used = weekly_used.entry(reset).or_default();
                    *used = used.max(percent);
                }
            }
            for sample in &log.history {
                if !(start..=end).contains(&sample.at) {
                    continue;
                }
                if !quota {
                    total.add(sample);
                    continue;
                }
                for (index, reset) in sample.resets.iter().copied().enumerate() {
                    if reset == 0
                        || (index == 0 && sample.at < end - WEEK_MS)
                        || (index == 1 && reset < ((start + WEEK_MS) / 1000) as u64)
                    {
                        continue;
                    }
                    // 周重置时间参与短周期分组，避免同时使用的不同账号合并。
                    let key = (
                        index,
                        reset,
                        sample.resets[1],
                        sample.model.clone(),
                        sample.input > 272_000,
                    );
                    let group = groups.entry(key).or_insert_with(Totals::default);
                    group.add(sample);
                    if index == 0 {
                        group.used = group.used.max(sample.short_used);
                    }
                }
            }
        }
        self.logs.retain(|path, _| path == &self.path || paths.contains(path));
        if !quota {
            return Ok(
                json!({"input":total.input, "cached":total.cached, "output":total.output,
                "total":total.total, "calls":total.calls}),
            );
        }
        let rows: Vec<_> = groups
            .into_iter()
            .map(|((index, reset, week, model, long), group)| {
                let used = if index == 0 {
                    group.used
                } else {
                    weekly_used
                        .range(reset.saturating_sub(2)..=reset.saturating_add(2))
                        .map(|(_, &percent)| percent)
                        .fold(0., f64::max)
                };
                json!({
                    "minutes": ([300, 10080][index]), "reset":reset, "week":week, "model":model, "long":long,
                    "input":group.input, "cached":group.cached, "write":group.write, "output":group.output,
                    "total":group.total, "used":used, "calls":group.calls
                })
            })
            .collect();
        Ok(json!({"rows":rows}))
    }
}

impl Rollout {
    fn refresh(&mut self, path: &Path) -> Result<()> {
        let mut file = File::open(path)?;
        if file.metadata()?.len() < self.offset {
            *self = Self::default();
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut reader = BufReader::with_capacity(128 * 1024, file);
        let mut line = Vec::new();
        loop {
            line.clear();
            let count = reader.read_until(b'\n', &mut line)?;
            // 写入中的最后一行留到下一次轮询。
            if line.last() != Some(&b'\n') {
                break;
            }
            self.offset += count as u64;
            let prefix = String::from_utf8_lossy(&line[..line.len().min(2048)]);
            if ![
                "\"token_count\"",
                "\"task_started\"",
                "\"turn_context\"",
                "\"item_completed\"",
                "\"token_usage_record\"",
            ]
            .iter()
            .any(|key| prefix.contains(key))
            {
                continue;
            }
            if let Ok(event) = serde_json::from_slice::<Value>(&line) {
                self.record(&event);
            }
        }
        Ok(())
    }

    fn record(&mut self, event: &Value) {
        let payload = &event["payload"];
        let timestamp = || {
            let at = OffsetDateTime::parse(event["timestamp"].as_str()?, &Rfc3339).ok()?;
            Some((at.unix_timestamp_nanos() / 1_000_000) as i64)
        };
        match (event["type"].as_str(), payload["type"].as_str()) {
            (Some("turn_context"), _) | (Some("event_msg"), Some("task_started")) => {
                if let Some(turn) = payload["turn_id"].as_str() {
                    self.turn = turn.into();
                }
                if let Some(model) = payload["model"].as_str() {
                    self.model = model.into();
                }
                self.first_output = None;
                self.response_end = None;
                return;
            },
            (Some("event_msg"), Some("item_completed")) => {
                if matches!(payload["item"]["type"].as_str(), Some("Reasoning" | "AgentMessage"))
                    && let Some(start) = payload["started_at_ms"].as_i64()
                {
                    self.first_output.get_or_insert(start);
                }
                return;
            },
            (Some("token_usage_record"), _) => {
                if let Some(model) = payload["model"].as_str() {
                    self.model = model.into();
                }
                self.response_end = timestamp();
                return;
            },
            (Some("event_msg"), Some("token_count")) => {},
            _ => return,
        }

        let limits = &payload["rate_limits"];
        let mut resets = [0; 2];
        let mut short_used = 0.;
        if limits["limit_id"] == "codex" {
            let mut windows = Vec::new();
            for key in ["primary", "secondary"] {
                let window = &limits[key];
                let Some(minutes) = window["window_minutes"].as_u64() else {
                    continue;
                };
                let Some(percent) = window["used_percent"].as_f64() else {
                    continue;
                };
                let reset = window["resets_at"].as_u64();
                windows.push(json!({"windowDurationMins":minutes, "usedPercent":percent, "resetsAt":reset}));
                match (minutes, reset) {
                    (300, Some(reset)) => {
                        resets[0] = reset;
                        short_used = percent;
                    },
                    (10080, Some(reset)) => {
                        resets[1] = reset;
                        // 纯额度更新和重复的用量通知也可能带来更高的周已用百分比。
                        let used = self.weekly_used.entry(reset).or_default();
                        *used = used.max(percent);
                    },
                    _ => {},
                }
            }
            if !windows.is_empty() {
                self.limits = Value::Array(windows);
            }
        }
        let info = &payload["info"];
        let last = &info["last_token_usage"];
        let (Some(total), Some(at)) = (last["total_tokens"].as_u64(), timestamp()) else {
            return;
        };
        let cumulative = info["total_token_usage"]["total_tokens"].as_u64();
        if cumulative.is_some_and(|value| !self.seen.insert(value)) {
            return;
        }
        // 只在本次响应有首个输出的时间戳时测速，跳过纯工具请求。
        let end = self.response_end.take();
        let decode_ms = self
            .first_output
            .take()
            .zip(end)
            .and_then(|(start, end)| end.checked_sub(start));
        self.history.push(Sample {
            at,
            turn: self.turn.clone(),
            model: self.model.clone(),
            input: last["input_tokens"].as_u64().unwrap_or_default(),
            cached: last["cached_input_tokens"].as_u64().unwrap_or_default(),
            write: last["cache_write_input_tokens"].as_u64().unwrap_or_default(),
            output: last["output_tokens"].as_u64().unwrap_or_default(),
            total,
            cumulative,
            context: info["model_context_window"].as_u64(),
            decode_ms,
            resets,
            short_used,
        });
    }
}
