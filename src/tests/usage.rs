use time::OffsetDateTime;

use super::*;

#[test]
fn aggregates_sessions_and_archives_by_time_and_quota_cycle() -> Result<()> {
    let home = fixture("usage-range")?;
    fs::create_dir_all(home.join("archived_sessions"))?;
    let now = OffsetDateTime::now_utc().replace_nanosecond(0)? - time::Duration::seconds(10);
    let at = format!(
        "{}T{:02}:{:02}:{:02}Z",
        now.date(),
        now.hour(),
        now.minute(),
        now.second()
    );
    let ms = now.unix_timestamp_nanos() / 1_000_000;
    let reset = now.unix_timestamp() + 10000;
    let response = json!({"timestamp":at, "type":"token_usage_record", "payload":{"model":"gpt-6.3-astra"}});
    let output = json!({"type":"event_msg","payload":{"type":"item_completed",
        "item":{"type":"AgentMessage"}, "started_at_ms":(ms as i64 - 1500)}});
    let mut event = json!({"timestamp":at,"type":"event_msg","payload":{"type":"token_count",
        "rate_limits":{"limit_id":"codex","primary":{"window_minutes":10080,"used_percent":5,"resets_at":reset}},
        "info":{"total_token_usage":{"total_tokens":150},"last_token_usage":{
            "input_tokens":110,"cached_input_tokens":50,"cache_write_input_tokens":10,
            "output_tokens":40,"total_tokens":150,"other":"private"}}}});
    let path = home.join(format!("sessions/rollout-test-{SESSION}.jsonl"));
    fs::write(&path, format!("{output}\r\n{response}\r\n{event}\r\n{event}\r\n"))?;
    event["payload"]["rate_limits"]["primary"]["resets_at"] = json!(reset + 60);
    let archived = home.join("archived_sessions/rollout-archived.jsonl");
    fs::write(&archived, format!("{response}\r\n{event}\r\n"))?;

    let mut usage = usage::Usage::default();
    let range = format!("/usage-range/{ms}/{ms}");
    let totals = usage.query(&home, &range, "")?;
    assert_eq!(
        totals,
        json!({"input":220,"cached":100,"output":80,"total":300,"calls":2})
    );
    assert_eq!(
        usage.query(&home, &format!("/usage-range/0/{}", ms - 1), "")?["calls"],
        0
    );
    assert!(usage.query(&home, "/usage-range/30/10", "").is_err());
    let result = usage.query(&home, "/quota-usage", "")?;
    let rows = result["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    for row in rows {
        assert_eq!(row["model"], "gpt-6.3-astra");
        assert_eq!(row["minutes"], 10080);
        assert_eq!(row["write"], 10);
        assert_eq!(row["total"], 150);
    }
    assert!(!result.to_string().contains("private"));
    let history = usage.query(&home, "/thread-usage-history", SESSION)?;
    assert_eq!(history["history"][0]["decode_ms"], 1500);
    fs::write(&archived, "")?;
    assert_eq!(usage.query(&home, &range, "")?["total"], 150);
    Ok(())
}

#[test]
fn weekly_history_includes_the_oldest_cycle_and_quota_updates_without_new_tokens() -> Result<()> {
    let home = fixture("quota-history-weeks")?;
    let now = OffsetDateTime::now_utc().replace_nanosecond(0)?;
    let mut data = String::new();
    for days in [34, 36] {
        let reset = now - time::Duration::days(days);
        let at = reset - time::Duration::days(5);
        let timestamp = format!("{}T{:02}:{:02}:{:02}Z", at.date(), at.hour(), at.minute(), at.second());
        let mut event = json!({"timestamp":timestamp,"type":"event_msg","payload":{"type":"token_count",
            "rate_limits":{"limit_id":"codex",
                "primary":{"window_minutes":300,"used_percent":25,"resets_at":at.unix_timestamp()+600},
                "secondary":{"window_minutes":10080,"used_percent":78,"resets_at":reset.unix_timestamp()}},
            "info":{"total_token_usage":{"total_tokens":days*100},"last_token_usage":{"total_tokens":150}}}});
        data.push_str(&format!("{event}\r\n"));
        event["payload"]["rate_limits"]["secondary"]["used_percent"] = json!(95);
        data.push_str(&format!("{event}\r\n"));
        event["payload"]["info"] = Value::Null;
        event["payload"]["rate_limits"]["secondary"]["resets_at"] = json!(reset.unix_timestamp() + 1);
        event["payload"]["rate_limits"]["secondary"]["used_percent"] = json!(100);
        data.push_str(&format!("{event}\r\n"));
    }
    fs::write(home.join("sessions/rollout-weeks.jsonl"), data)?;

    let mut usage = usage::Usage::default();
    let result = usage.query(&home, "/quota-usage", "")?;
    let rows = result["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["minutes"], 10080);
    assert_eq!(rows[0]["reset"], (now - time::Duration::days(34)).unix_timestamp());
    assert_eq!(rows[0]["calls"], 1);
    assert_eq!(rows[0]["total"], 150);
    assert_eq!(rows[0]["used"], 100.0);
    Ok(())
}
