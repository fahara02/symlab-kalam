//! Kalam's core: when an editor's derived work runs.
//!
//! An editor paints the letter first; everything derived from the document (layout, panels,
//! findings, autosave) should run just after the paint, once per burst of typing, by priority,
//! and in slices short enough that the next key is not kept waiting. [`Kalam`] decides when and
//! in what order. It is a pure state machine: no clock, thread or callback. The host tells it
//! what happened ([`Kalam::changed`], [`Kalam::painted`], [`Kalam::done`]) and asks
//! [`Kalam::poll`] what to do next:
//!
//! - [`Action::Read`]: read the document once for this run (then [`Kalam::read_ok`] or
//!   [`Kalam::read_failed`]);
//! - [`Action::Run`]: call this listener, with the ids marked dirty since it last ran;
//! - [`Action::Wait`]: nothing now; ask again after the next painted frame, at a moment, or in a
//!   new task (to let input go first).
//!
//! The rules, each tested:
//!
//! - work runs after a painted frame and a quiet gap, never later than the deadline after the
//!   first change waiting, and without a frame when frames stop (a hidden tab);
//! - one read of the document per run, shared by every listener;
//! - by priority, then in the order registered;
//! - a scheduled run yields once its slice is used; a change during the pause leaves the rest
//!   due for the next run; a flush runs everything at once and never yields;
//! - a failed read keeps the work due and is tried again with a growing pause, a bounded
//!   number of times;
//! - every listener's time is kept: count, last, p50, p95 and the longest.
//!
//! ```
//! use kalam_core::{Action, Kalam, ListenerId, Priority, Settings};
//!
//! let mut kalam = Kalam::new(Settings::default())?;
//! kalam.listen(ListenerId(1), Priority::High)?;
//! kalam.changed(0, &[7]);
//! assert!(matches!(kalam.poll(0), Action::Wait(wait) if wait.frame));
//! kalam.painted(16);
//! // 50 ms of quiet after the frame.
//! assert!(matches!(kalam.poll(66), Action::Read { revision: 1 }));
//! kalam.read_ok(66);
//! let Action::Run(run) = kalam.poll(66) else { unreachable!() };
//! assert_eq!(run.listener, ListenerId(1));
//! kalam.done(run.listener, 70, 4_000);
//! assert_eq!(kalam.timing(ListenerId(1)).map(|t| t.last_us), Some(4_000));
//! # Ok::<(), kalam_core::KalamError>(())
//! ```

mod kalam;
mod model;
mod timing;

pub use kalam::Kalam;
pub use model::{Action, Dirty, KalamError, ListenerId, Priority, Run, Settings, Wait};
pub use timing::Timing;
