#![allow(
    clippy::unwrap_used,
    clippy::panic,
    clippy::arithmetic_side_effects,
    clippy::cognitive_complexity,
    clippy::indexing_slicing,
    clippy::as_conversions,
    reason = "a test: a failed step should stop it loudly"
)]
//! Each rule of the scheduler, driven by a host that keeps a clock, paints frames every
//! 16 ms (unless hidden), and calls listeners that take a set time.

use std::collections::BTreeMap;

use kalam_core::{Action, Dirty, Kalam, ListenerId, Priority, Run, Settings};

struct Host {
    kalam: Kalam,
    now: u64,
    hidden: bool,
    costs: BTreeMap<u32, u64>,
    runs: Vec<(u64, Run)>,
    reads: Vec<u64>,
    read_fails: u32,
    yields: u32,
}

impl Host {
    fn new() -> Host {
        Host {
            kalam: Kalam::new(Settings::default()).unwrap(),
            now: 0,
            hidden: false,
            costs: BTreeMap::new(),
            runs: Vec::new(),
            reads: Vec::new(),
            read_fails: 0,
            yields: 0,
        }
    }

    fn listen(&mut self, id: u32, priority: Priority, cost_ms: u64) {
        self.kalam.listen(ListenerId(id), priority).unwrap();
        let _ = self.costs.insert(id, cost_ms);
    }

    /// Does whatever the scheduler asks until it says to wait; answers yields at once.
    fn pump(&mut self) {
        for _ in 0..10_000 {
            match self.kalam.poll(self.now) {
                Action::Read { .. } if self.read_fails > 0 => {
                    self.read_fails -= 1;
                    self.kalam.read_failed(self.now);
                }
                Action::Read { .. } => {
                    self.reads.push(self.now);
                    self.kalam.read_ok(self.now);
                }
                Action::Run(run) => {
                    let cost = self.costs.get(&run.listener.0).copied().unwrap_or(0);
                    self.runs.push((self.now, run.clone()));
                    self.now += cost;
                    self.kalam.done(run.listener, self.now, cost * 1_000);
                }
                Action::Wait(wait) if wait.yield_now => self.yields += 1,
                Action::Wait(_) => return,
            }
        }
        panic!("the scheduler never waited");
    }

    /// Lets `ms` pass one millisecond at a time, painting every 16 ms unless hidden.
    fn pass(&mut self, ms: u64) {
        let end = self.now + ms;
        while self.now < end {
            self.now += 1;
            if !self.hidden && self.now % 16 == 0 {
                self.kalam.painted(self.now);
            }
            self.pump();
        }
    }

    fn type_key(&mut self, dirty: &[u32]) {
        self.kalam.changed(self.now, dirty);
        self.pump();
    }

    fn ran(&self) -> Vec<u32> {
        self.runs.iter().map(|(_, run)| run.listener.0).collect()
    }
}

#[test]
fn work_waits_for_a_frame_and_the_quiet_gap_then_runs_once_per_burst() {
    let mut host = Host::new();
    host.listen(1, Priority::Normal, 1);
    for _ in 0..5 {
        host.type_key(&[]);
        host.pass(20);
        assert!(
            host.runs.is_empty(),
            "typing every 20 ms: quiet not reached before the deadline"
        );
    }
    // The deadline (150 ms after the first key) wins over the quiet gap.
    host.pass(60);
    assert_eq!(host.runs.len(), 1);
    assert!(host.runs[0].0 <= 150 + 16, "ran at {}", host.runs[0].0);
    assert_eq!(host.reads.len(), 1);
    host.pass(500);
    assert_eq!(host.runs.len(), 1, "nothing new: nothing runs");
}

#[test]
fn a_single_key_runs_after_the_quiet_gap_not_before_a_frame() {
    let mut host = Host::new();
    host.listen(1, Priority::Normal, 0);
    host.now = 3;
    host.type_key(&[]);
    host.pass(40);
    assert!(host.runs.is_empty());
    host.pass(30);
    assert_eq!(host.runs.len(), 1);
    let at = host.runs[0].0;
    assert!(
        (53..=60).contains(&at),
        "quiet ends 50 ms after the key: ran at {at}"
    );
}

#[test]
fn a_hidden_tab_still_runs_after_the_deadline_and_grace() {
    let mut host = Host::new();
    host.listen(1, Priority::Normal, 0);
    host.hidden = true;
    for _ in 0..100 {
        host.type_key(&[]);
        host.pass(10);
    }
    // 1 s of edits every 10 ms, no frames: a run at least every 200 ms.
    assert!(host.runs.len() >= 5, "{} runs", host.runs.len());
    let mut last = 0;
    for (at, _) in &host.runs {
        assert!(at - last <= 200 + 10, "{last} to {at}");
        last = *at;
    }
}

#[test]
fn listeners_run_by_priority_then_registration_with_one_read() {
    let mut host = Host::new();
    host.listen(3, Priority::Low, 0);
    host.listen(1, Priority::Normal, 0);
    host.listen(2, Priority::High, 0);
    host.listen(4, Priority::Normal, 0);
    host.type_key(&[]);
    host.pass(200);
    assert_eq!(host.ran(), vec![2, 1, 4, 3]);
    assert_eq!(host.reads.len(), 1, "one read for the whole run");
}

#[test]
fn a_run_yields_after_its_slice_and_a_change_in_the_pause_leaves_the_rest_due() {
    let mut host = Host::new();
    for id in 1..=4 {
        host.listen(id, Priority::Normal, 5);
    }
    host.type_key(&[]);
    host.pass(200);
    assert_eq!(host.ran(), vec![1, 2, 3, 4]);
    assert!(host.yields >= 1, "40 ms of work in 8 ms slices yields");
    // A change during the pause: the rest is not run on the old document.
    let mut kalam = Kalam::new(Settings::default()).unwrap();
    for id in 1..=4 {
        kalam.listen(ListenerId(id), Priority::Normal).unwrap();
    }
    kalam.changed(0, &[]);
    kalam.painted(16);
    assert!(matches!(kalam.poll(50), Action::Read { revision: 1 }));
    kalam.read_ok(50);
    assert!(matches!(kalam.poll(50), Action::Run(run) if run.listener == ListenerId(1)));
    kalam.done(ListenerId(1), 55, 5_000);
    assert!(matches!(kalam.poll(55), Action::Run(run) if run.listener == ListenerId(2)));
    kalam.done(ListenerId(2), 60, 5_000);
    assert!(matches!(kalam.poll(60), Action::Wait(wait) if wait.yield_now));
    kalam.changed(61, &[]);
    let after = kalam.poll(61);
    assert!(
        matches!(after, Action::Wait(wait) if wait.frame),
        "{after:?}"
    );
    kalam.painted(64);
    assert!(matches!(kalam.poll(111), Action::Read { revision: 2 }));
    kalam.read_ok(111);
    let mut next = Vec::new();
    while let Action::Run(run) = kalam.poll(111) {
        assert_eq!(run.revision, 2);
        next.push(run.listener.0);
        kalam.done(run.listener, 111, 0);
    }
    assert_eq!(
        next,
        vec![1, 2, 3, 4],
        "everything due again after the change"
    );
}

#[test]
fn a_flush_runs_everything_now_without_yielding() {
    let mut host = Host::new();
    for id in 1..=4 {
        host.listen(id, Priority::Normal, 10);
    }
    host.type_key(&[]);
    host.kalam.flush(host.now);
    host.pump();
    assert_eq!(host.ran(), vec![1, 2, 3, 4]);
    assert_eq!(host.yields, 0);
    assert!(host.runs.iter().all(|(_, run)| run.flushed));
    assert!(!host.kalam.pending());
}

#[test]
fn dirty_ids_reach_each_listener_since_it_last_ran() {
    let mut host = Host::new();
    host.listen(1, Priority::Normal, 0);
    host.type_key(&[9, 3]);
    host.type_key(&[3, 5]);
    host.pass(200);
    assert_eq!(host.runs[0].1.dirty, Dirty::Some(vec![3, 5, 9]));
    host.type_key(&[]);
    host.pass(200);
    assert_eq!(host.runs[1].1.dirty, Dirty::All, "no ids named: everything");
}

#[test]
fn a_failed_read_keeps_the_work_and_tries_again_a_bounded_number_of_times() {
    let mut host = Host::new();
    host.listen(1, Priority::Normal, 0);
    host.read_fails = 2;
    host.type_key(&[]);
    host.pass(400);
    assert_eq!(host.runs.len(), 1, "delivered once the editor recovered");
    let mut host = Host::new();
    host.listen(1, Priority::Normal, 0);
    host.read_fails = 1_000;
    host.type_key(&[]);
    host.pass(5_000);
    assert!(host.runs.is_empty());
    assert_eq!(
        host.read_fails,
        1_000 - 6,
        "the first read and five more, then it waits"
    );
}

#[test]
fn scheduled_work_runs_once_however_often_it_is_asked() {
    let mut host = Host::new();
    for _ in 0..10 {
        host.kalam
            .schedule(ListenerId(7), Priority::High, host.now)
            .unwrap();
        host.pass(5);
    }
    host.pass(300);
    assert_eq!(host.ran(), vec![7]);
    assert!(
        host.kalam.timing(ListenerId(7)).is_none(),
        "forgotten once it ran"
    );
}

#[test]
fn timings_are_kept_per_listener() {
    let mut host = Host::new();
    host.listen(1, Priority::Normal, 3);
    for _ in 0..20 {
        host.type_key(&[]);
        host.pass(200);
    }
    let timing = host.kalam.timing(ListenerId(1)).unwrap();
    assert_eq!(
        (timing.count, timing.p95_us, timing.max_us),
        (20, 3_000, 3_000)
    );
}
