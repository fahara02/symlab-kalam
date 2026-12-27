//! The scheduler.

use std::collections::BTreeMap;

use crate::model::{Action, Dirty, KalamError, ListenerId, Priority, Run, Settings, Wait};
use crate::timing::{Times, Timing};

/// One registered listener.
#[derive(Debug)]
struct Entry {
    priority: Priority,
    order: u64,
    once: bool,
    due: bool,
    dirty: Vec<u32>,
    all: bool,
    times: Times,
}

/// Where the scheduler is.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Phase {
    /// Nothing due.
    Idle,
    /// Work is due: waiting for a frame, the quiet gap, or the deadline.
    Armed { first_at: u64, painted: bool },
    /// A run wants the document read.
    Reading { flushed: bool },
    /// A run is calling listeners.
    Running {
        revision: u64,
        flushed: bool,
        started_at: u64,
        queue: Vec<ListenerId>,
        calling: Option<ListenerId>,
    },
    /// A scheduled run used its slice: the rest after a new task.
    Yielded {
        revision: u64,
        queue: Vec<ListenerId>,
        resumed: bool,
    },
    /// The read failed: try again at this moment.
    Retry { at: u64 },
}

/// When an editor's derived work runs. See the crate documentation.
#[derive(Debug)]
pub struct Kalam {
    settings: Settings,
    entries: BTreeMap<ListenerId, Entry>,
    order: u64,
    revision: u64,
    last_change_at: u64,
    pending_since: Option<u64>,
    read_failures: u32,
    stalled: bool,
    phase: Phase,
}

impl Kalam {
    /// A scheduler with these settings.
    ///
    /// # Errors
    ///
    /// [`KalamError::InvalidSettings`] when the deadline, slice or listener count is zero, or
    /// the slice is longer than the deadline.
    pub fn new(settings: Settings) -> Result<Kalam, KalamError> {
        let bad = settings.deadline_ms == 0
            || settings.slice_ms == 0
            || settings.listeners_max == 0
            || settings.slice_ms > settings.deadline_ms;
        if bad {
            return Err(KalamError::InvalidSettings);
        }
        Ok(Kalam {
            settings,
            entries: BTreeMap::new(),
            order: 0,
            revision: 0,
            last_change_at: 0,
            pending_since: None,
            read_failures: 0,
            stalled: false,
            phase: Phase::Idle,
        })
    }

    /// Document changes counted so far.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Whether some work is due.
    #[must_use]
    pub fn pending(&self) -> bool {
        self.entries.values().any(|entry| entry.due)
    }

    /// Registers a listener run after every burst of changes.
    ///
    /// # Errors
    ///
    /// [`KalamError::Duplicate`] or [`KalamError::Full`].
    pub fn listen(&mut self, id: ListenerId, priority: Priority) -> Result<(), KalamError> {
        self.add(id, priority, false)
    }

    /// Schedules one piece of work for the next run, under an id of its own; scheduled again
    /// before it ran, it still runs once. It is forgotten once it ran.
    ///
    /// # Errors
    ///
    /// [`KalamError::Full`], or [`KalamError::Duplicate`] when the id is a listener's.
    pub fn schedule(
        &mut self,
        id: ListenerId,
        priority: Priority,
        now: u64,
    ) -> Result<(), KalamError> {
        match self.entries.get_mut(&id) {
            Some(entry) if entry.once => {
                entry.due = true;
                self.stalled = false;
            }
            Some(_) => return Err(KalamError::Duplicate(id)),
            None => {
                self.add(id, priority, true)?;
                if let Some(entry) = self.entries.get_mut(&id) {
                    entry.due = true;
                }
            }
        }
        self.arm(now);
        Ok(())
    }

    /// Removes a listener or scheduled work; a run in progress skips it.
    ///
    /// # Errors
    ///
    /// [`KalamError::Unknown`].
    pub fn remove(&mut self, id: ListenerId) -> Result<(), KalamError> {
        self.entries
            .remove(&id)
            .map(|_| ())
            .ok_or(KalamError::Unknown(id))
    }

    /// The document changed; `dirty` names what changed (block ids), or is empty when the host
    /// does not know.
    pub fn changed(&mut self, now: u64, dirty: &[u32]) {
        self.revision = self.revision.saturating_add(1);
        self.last_change_at = now;
        self.read_failures = 0;
        self.stalled = false;
        let limit = self.settings.dirty_max;
        for entry in self.entries.values_mut() {
            if !entry.once {
                entry.due = true;
            }
            mark(entry, dirty, limit);
        }
        if matches!(self.phase, Phase::Retry { .. }) {
            self.phase = Phase::Idle;
        }
        self.arm(now);
    }

    /// A frame was painted.
    pub fn painted(&mut self, _now: u64) {
        if let Phase::Armed { painted, .. } = &mut self.phase {
            *painted = true;
        }
    }

    /// Run everything due now, without yielding: before a save, a close.
    pub fn flush(&mut self, _now: u64) {
        if self.pending() {
            self.pending_since = None;
            self.phase = Phase::Reading { flushed: true };
        }
    }

    /// The document was read for the run [`Action::Read`] asked for.
    pub fn read_ok(&mut self, now: u64) {
        let Phase::Reading { flushed } = self.phase else {
            return;
        };
        self.read_failures = 0;
        self.phase = Phase::Running {
            revision: self.revision,
            flushed,
            started_at: now,
            queue: self.due_in_order(),
            calling: None,
        };
    }

    /// Reading the document failed: the work stays due and the read is tried again after
    /// 16 ms, doubling, `read_attempts` times; then not before the next change.
    pub fn read_failed(&mut self, now: u64) {
        if !matches!(self.phase, Phase::Reading { .. }) {
            return;
        }
        self.read_failures = self.read_failures.saturating_add(1);
        self.phase = if self.read_failures > self.settings.read_attempts {
            // Given up until the next change: an editor that always fails does not loop.
            self.stalled = true;
            Phase::Idle
        } else {
            let doublings = self.read_failures.saturating_sub(1).min(16);
            Phase::Retry {
                at: now.saturating_add(16_u64 << doublings),
            }
        };
    }

    /// The listener [`Action::Run`] named finished, taking `took_us` microseconds.
    pub fn done(&mut self, id: ListenerId, _now: u64, took_us: u64) {
        if let Some(entry) = self.entries.get_mut(&id) {
            entry.times.add(took_us);
        }
        if let Phase::Running { calling, .. } = &mut self.phase
            && *calling == Some(id)
        {
            *calling = None;
        }
    }

    /// A listener's times, if it is registered.
    #[must_use]
    pub fn timing(&self, id: ListenerId) -> Option<Timing> {
        self.entries.get(&id).map(|entry| entry.times.summary())
    }

    /// The next thing to do. Call it after every event, and when a [`Wait`] says.
    pub fn poll(&mut self, now: u64) -> Action {
        match self.phase.clone() {
            Phase::Idle => self.idle(now),
            Phase::Armed { first_at, painted } => self.armed(now, first_at, painted),
            Phase::Reading { .. } => Action::Read {
                revision: self.revision,
            },
            Phase::Running { .. } => self.running(now),
            Phase::Yielded {
                revision,
                queue,
                resumed,
            } => self.yielded(now, revision, queue, resumed),
            Phase::Retry { at } => self.retry(now, at),
        }
    }

    fn add(&mut self, id: ListenerId, priority: Priority, once: bool) -> Result<(), KalamError> {
        if self.entries.contains_key(&id) {
            return Err(KalamError::Duplicate(id));
        }
        if self.entries.len() >= self.settings.listeners_max {
            return Err(KalamError::Full);
        }
        let entry = Entry {
            priority,
            order: self.order,
            once,
            due: false,
            dirty: Vec::new(),
            all: false,
            times: Times::default(),
        };
        self.order = self.order.saturating_add(1);
        let _none = self.entries.insert(id, entry);
        Ok(())
    }

    fn arm(&mut self, now: u64) {
        if self.pending() && self.pending_since.is_none() {
            self.pending_since = Some(now);
        }
        if self.phase == Phase::Idle && self.pending() && !self.stalled {
            let first_at = self.pending_since.unwrap_or(now);
            self.phase = Phase::Armed {
                first_at,
                painted: false,
            };
        }
    }

    fn idle(&mut self, now: u64) -> Action {
        self.arm(now);
        if self.phase == Phase::Idle {
            Action::Wait(Wait::default())
        } else {
            self.poll(now)
        }
    }

    fn armed(&mut self, now: u64, first_at: u64, painted: bool) -> Action {
        let deadline = first_at.saturating_add(self.settings.deadline_ms);
        let no_frame_at = deadline.saturating_add(self.settings.frame_grace_ms);
        if !painted {
            if now >= no_frame_at {
                return self.start_run(now);
            }
            return Action::Wait(Wait {
                frame: true,
                at_ms: Some(no_frame_at),
                yield_now: false,
            });
        }
        let quiet_ends = self.last_change_at.saturating_add(self.settings.quiet_ms);
        let at = quiet_ends.min(deadline);
        if now >= at {
            return self.start_run(now);
        }
        Action::Wait(Wait {
            frame: false,
            at_ms: Some(at),
            yield_now: false,
        })
    }

    fn start_run(&mut self, now: u64) -> Action {
        self.pending_since = None;
        self.phase = Phase::Reading { flushed: false };
        self.poll(now)
    }

    fn retry(&mut self, now: u64, at: u64) -> Action {
        if now < at {
            return Action::Wait(Wait {
                frame: false,
                at_ms: Some(at),
                yield_now: false,
            });
        }
        self.phase = Phase::Reading { flushed: false };
        self.poll(now)
    }

    fn yielded(
        &mut self,
        now: u64,
        revision: u64,
        queue: Vec<ListenerId>,
        resumed: bool,
    ) -> Action {
        if !resumed {
            self.phase = Phase::Yielded {
                revision,
                queue,
                resumed: true,
            };
            return Action::Wait(Wait {
                frame: false,
                at_ms: None,
                yield_now: true,
            });
        }
        if revision != self.revision {
            // A change during the pause: the rest stays due for the next run.
            self.phase = Phase::Idle;
            return self.poll(now);
        }
        self.phase = Phase::Running {
            revision,
            flushed: false,
            started_at: now,
            queue,
            calling: None,
        };
        self.poll(now)
    }

    fn running(&mut self, now: u64) -> Action {
        let Phase::Running {
            revision,
            flushed,
            started_at,
            queue,
            calling,
        } = &mut self.phase
        else {
            return Action::Wait(Wait::default());
        };
        // A listener the host did not report as finished counts as finished now.
        *calling = None;
        let (revision, flushed) = (*revision, *flushed);
        let used = now.saturating_sub(*started_at);
        if !flushed && used >= self.settings.slice_ms && !queue.is_empty() {
            let rest = std::mem::take(queue);
            self.phase = Phase::Yielded {
                revision,
                queue: rest,
                resumed: false,
            };
            return self.poll(now);
        }
        while let Some(id) = pop_front(queue) {
            if let Some(run) = take_run(&mut self.entries, id, revision, flushed) {
                if let Phase::Running { calling, .. } = &mut self.phase {
                    *calling = Some(id);
                }
                return Action::Run(run);
            }
        }
        self.finish_run(now)
    }

    fn finish_run(&mut self, now: u64) -> Action {
        self.entries.retain(|_, entry| !(entry.once && !entry.due));
        self.phase = Phase::Idle;
        self.idle(now)
    }

    fn due_in_order(&self) -> Vec<ListenerId> {
        let mut due: Vec<(Priority, u64, ListenerId)> = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.due)
            .map(|(id, entry)| (entry.priority, entry.order, *id))
            .collect();
        due.sort_unstable();
        due.into_iter().map(|(_, _, id)| id).collect()
    }
}

fn pop_front(queue: &mut Vec<ListenerId>) -> Option<ListenerId> {
    if queue.is_empty() {
        None
    } else {
        Some(queue.remove(0))
    }
}

/// Marks one entry dirty with these ids.
fn mark(entry: &mut Entry, dirty: &[u32], limit: usize) {
    if dirty.is_empty() {
        entry.all = true;
    }
    if entry.all {
        return;
    }
    for id in dirty {
        if let Err(at) = entry.dirty.binary_search(id) {
            entry.dirty.insert(at, *id);
        }
    }
    if entry.dirty.len() > limit {
        entry.all = true;
        entry.dirty.clear();
    }
}

/// The run of one listener, if it is still registered and due; clears what it is given.
fn take_run(
    entries: &mut BTreeMap<ListenerId, Entry>,
    id: ListenerId,
    revision: u64,
    flushed: bool,
) -> Option<Run> {
    let entry = entries.get_mut(&id).filter(|entry| entry.due)?;
    entry.due = false;
    let dirty = if entry.all || entry.dirty.is_empty() {
        Dirty::All
    } else {
        Dirty::Some(std::mem::take(&mut entry.dirty))
    };
    entry.all = false;
    entry.dirty.clear();
    Some(Run {
        listener: id,
        revision,
        flushed,
        dirty,
    })
}
