//! The values Kalam takes and gives.

use std::fmt;

/// A listener, numbered by the host.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ListenerId(pub u32);

/// The order derived work runs in: all of [`Priority::High`] before any of
/// [`Priority::Normal`], and so on; within one, in the order registered.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Priority {
    /// What the person sees change as they type.
    High,
    /// Panels beside it.
    Normal,
    /// Work nobody waits for.
    Low,
}

impl Priority {
    /// From a number: 0 high, 1 normal, anything else low.
    #[must_use]
    pub const fn from_number(number: u32) -> Priority {
        match number {
            0 => Priority::High,
            1 => Priority::Normal,
            _ => Priority::Low,
        }
    }
}

/// When things happen, in milliseconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Settings {
    /// Quiet after the painted frame before derived work runs. Default 50.
    pub quiet_ms: u64,
    /// The longest a change waits while typing goes on. Default 150.
    pub deadline_ms: u64,
    /// How long past the deadline a frame is waited for before running without one. Default 50.
    pub frame_grace_ms: u64,
    /// Time one scheduled run may take before it yields. Default 8.
    pub slice_ms: u64,
    /// How many times a failed read is tried again before waiting for the next change.
    /// Default 5.
    pub read_attempts: u32,
    /// The most listeners. Default 256.
    pub listeners_max: usize,
    /// The most dirty ids kept per listener; past it the listener is told "everything".
    /// Default 1024.
    pub dirty_max: usize,
}

impl Default for Settings {
    fn default() -> Settings {
        Settings {
            quiet_ms: 50,
            deadline_ms: 150,
            frame_grace_ms: 50,
            slice_ms: 8,
            read_attempts: 5,
            listeners_max: 256,
            dirty_max: 1_024,
        }
    }
}

/// What changed for one listener since it last ran.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Dirty {
    /// The host named these ids (sorted, each once).
    Some(Vec<u32>),
    /// The host named none, or more than `dirty_max`: assume everything changed.
    All,
}

/// One listener to call now.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Run {
    /// The listener.
    pub listener: ListenerId,
    /// The revision of the document read for this run.
    pub revision: u64,
    /// Whether this is a flush, whose results must land now.
    pub flushed: bool,
    /// What changed since it last ran.
    pub dirty: Dirty,
}

/// Nothing to do now; when to ask again.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Wait {
    /// Ask again just after the next painted frame (and report it with
    /// [`crate::Kalam::painted`]).
    pub frame: bool,
    /// Ask again at this moment, in milliseconds, whatever frames do.
    pub at_ms: Option<u64>,
    /// Ask again in a new task, once input waiting has been handled.
    pub yield_now: bool,
}

/// What the host should do next.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    /// Read the document for a run at this revision.
    Read {
        /// The revision.
        revision: u64,
    },
    /// Call a listener.
    Run(Run),
    /// Nothing now.
    Wait(Wait),
}

/// A request Kalam refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KalamError {
    /// A setting is zero where it must not be, or the slice is longer than the deadline.
    InvalidSettings,
    /// A listener with this id is registered.
    Duplicate(ListenerId),
    /// `listeners_max` listeners are registered.
    Full,
    /// No listener with this id.
    Unknown(ListenerId),
}

impl fmt::Display for KalamError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            KalamError::InvalidSettings => formatter.write_str("invalid settings"),
            KalamError::Duplicate(id) => write!(formatter, "listener {} is registered", id.0),
            KalamError::Full => formatter.write_str("every listener slot is taken"),
            KalamError::Unknown(id) => write!(formatter, "no listener {}", id.0),
        }
    }
}

impl std::error::Error for KalamError {}
