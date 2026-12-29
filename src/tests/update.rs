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
    for version in [None, Some(VERSION), Some([26, 12, 8, 0])] {
        assert_eq!(pending.poll(now, &[], || version), Action::Wait);
    }
    assert_eq!(pending.poll(now, &[], || Some(NEWER)), Action::Reconnect);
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
