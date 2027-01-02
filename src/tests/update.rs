use serde_json::json;

use super::*;

const VERSION: [u16; 4] = [26, 12, 9, 0];
const NEWER: [u16; 4] = [26, 12, 10, 0];

fn source() -> Source {
    Source {
        process: RM_UNIQUE_PROCESS {
            dwProcessId: 42,
            ..Default::default()
        },
        version: VERSION,
    }
}

#[test]
fn waits_for_both_process_exit_and_a_newer_registration() {
    let mut pending = Pending::new(source());
    let now = Instant::now();
    assert_eq!(
        pending.poll(now, &[source().process], || panic!("仍在安装")),
        Action::Wait
    );
    assert_eq!(pending.poll(now, &[], || Some(NEWER)), Action::Wait);
    let now = now + Duration::from_secs(1);
    for version in [None, Some(VERSION), Some([26, 12, 8, 0])] {
        assert_eq!(pending.poll(now, &[], || version), Action::Wait);
    }
    assert_eq!(pending.poll(now, &[], || Some(NEWER)), Action::Reconnect);
}

#[test]
fn native_handoff_covers_a_gap_without_a_renderer_notification() -> Result<()> {
    let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join(".tmp/update-handoff");
    fs::create_dir_all(&directory)?;
    let record = json!({
        "outcome": "handoff",
        "attempt": {
            "family": desktop::FAMILY, "from": "26.12.9.0", "trigger": "user", "handoffAtMs": 1000
        }
    });
    fs::write(directory.join("100-update.source.json"), record.to_string())?;
    fs::write(directory.join("200-update.destination.json"), "{}")?;
    let old = source();
    assert_eq!(old.recent_handoff(&directory, 3836), Some(true));
    assert_eq!(old.recent_handoff(&directory, 91_001), Some(false));
    assert_eq!(
        Source { version: NEWER, ..old }.recent_handoff(&directory, 3836),
        Some(false)
    );

    let now = Instant::now();
    let mut pending = Pending::new(old);
    assert_eq!(pending.poll(now, &[], || None), Action::Wait);
    let mut next = old.process;
    next.dwProcessId += 1;
    assert_eq!(
        pending.poll(now + Duration::from_millis(244), &[next], || Some(NEWER)),
        Action::Reconnect
    );
    Ok(())
}

#[test]
fn ignores_cancelled_automatic_and_unrelated_updates() -> Result<()> {
    let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join(".tmp/update-cancelled");
    fs::create_dir_all(&directory)?;
    let mut record = json!({
        "outcome": "handoff",
        "attempt": {
            "family": desktop::FAMILY, "from": "26.12.9.0", "trigger": "user", "handoffAtMs": 1000
        }
    });
    fs::write(directory.join("100-old.source.json"), record.to_string())?;
    let latest = directory.join("200-new.source.json");
    for outcome in ["cancelled", "failed", "accepted"] {
        record["outcome"] = json!(outcome);
        fs::write(&latest, record.to_string())?;
        assert_eq!(source().recent_handoff(&directory, 2000), Some(false));
    }
    record["outcome"] = json!("handoff");
    record["attempt"]["trigger"] = json!("idle");
    fs::write(&latest, record.to_string())?;
    assert_eq!(source().recent_handoff(&directory, 2000), Some(false));
    record["attempt"]["trigger"] = json!("user");
    record["attempt"]["family"] = json!("other");
    fs::write(&latest, record.to_string())?;
    assert_eq!(source().recent_handoff(&directory, 2000), Some(false));
    Ok(())
}

#[test]
fn recognizes_a_native_successor_even_with_the_same_pid() {
    let mut successor = source().process;
    successor.ProcessStartTime.dwLowDateTime += 1;
    let now = Instant::now();
    let mut pending = Pending::new(source());
    assert_eq!(pending.poll(now, &[successor], || Some(VERSION)), Action::Wait);
    assert_eq!(pending.poll(now, &[successor], || Some(NEWER)), Action::Reconnect);
}

#[test]
fn cancellation_and_timeouts_never_authorize_a_restart() {
    let mut pending = Pending::new(source());
    let now = Instant::now();
    pending.settled(now);
    let later = now + Duration::from_secs(16);
    assert_eq!(pending.poll(later, &[source().process], || None), Action::Expired);
    assert_eq!(pending.poll(later, &[], || Some(NEWER)), Action::Expired);
    let mut pending = Pending::new(source());
    assert_eq!(pending.poll(now, &[], || None), Action::Wait);
    assert_eq!(
        pending.poll(now + Duration::from_secs(91), &[], || None),
        Action::Expired
    );
}

#[test]
fn native_ready_before_quit_still_allows_delayed_registration() {
    let mut pending = Pending::new(source());
    let now = Instant::now();
    pending.settled(now);
    assert_eq!(pending.poll(now, &[], || None), Action::Wait);
    pending.settled(now);
    assert_eq!(
        pending.poll(now + Duration::from_secs(20), &[], || Some(NEWER)),
        Action::Reconnect
    );
}
