//! Kalam's C ABI, for Dart FFI, Swift, Kotlin and C hosts, and the same functions exported
//! from WebAssembly for the web.
//!
//! Every function takes the handle from [`kalam_new`]; a null handle does nothing and returns
//! the "null" result. Times are milliseconds on the host's monotonic clock. Results of the
//! `int32_t` functions: 0 done, 1 duplicate id, 2 full, 3 unknown id, 4 invalid settings,
//! −1 null handle.

#![allow(
    unsafe_code,
    reason = "a C ABI: every pointer is checked for null before use"
)]
#![allow(
    clippy::missing_safety_doc,
    reason = "the safety contract is stated once, above"
)]

use kalam_core::{Action, Dirty, Kalam, KalamError, ListenerId, Priority, Settings};

/// A time from the host (milliseconds, or microseconds for a duration) as a whole number:
/// negative and NaN give 0. Times cross the ABI as `double` so a WebAssembly host passes plain
/// numbers; they are exact up to 2^53.
#[allow(
    clippy::as_conversions,
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "clamped first"
)]
fn ms(value: f64) -> u64 {
    if value.is_nan() || value <= 0.0 {
        0
    } else {
        value.min(9_007_199_254_740_992.0) as u64
    }
}

/// What [`kalam_poll`] says to do.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct KalamAction {
    /// 0 wait, 1 read the document, 2 run a listener.
    pub kind: u32,
    /// The listener to run (kind 2).
    pub listener: u32,
    /// The revision to read or that the run sees.
    pub revision: u64,
    /// 1 when the run is a flush.
    pub flushed: u32,
    /// 1: wait for the next painted frame.
    pub frame: u32,
    /// 1: ask again in a new task.
    pub yield_now: u32,
    /// 1 when `at_ms` holds a moment to ask again at.
    pub has_at: u32,
    /// The moment to ask again at.
    pub at_ms: u64,
    /// 1 when the run's listener should assume everything changed.
    pub dirty_all: u32,
    /// The number of dirty ids [`kalam_dirty`] gives for this run.
    pub dirty_len: u32,
}

/// A listener's times, in microseconds.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct KalamTiming {
    /// Calls in all.
    pub count: u64,
    /// The last call.
    pub last_us: u64,
    /// The median.
    pub p50_us: u64,
    /// The 95th percentile.
    pub p95_us: u64,
    /// The longest.
    pub max_us: u64,
}

/// A scheduler and the dirty ids of its last run.
pub struct KalamHandle {
    kalam: Kalam,
    dirty: Vec<u32>,
}

fn code(result: Result<(), KalamError>) -> i32 {
    match result {
        Ok(()) => 0,
        Err(KalamError::Duplicate(_)) => 1,
        Err(KalamError::Full) => 2,
        Err(KalamError::Unknown(_)) => 3,
        Err(KalamError::InvalidSettings) => 4,
    }
}

fn handle<'a>(pointer: *mut KalamHandle) -> Option<&'a mut KalamHandle> {
    // SAFETY: the host passes a pointer from kalam_new, not yet freed, or null.
    unsafe { pointer.as_mut() }
}

/// A new scheduler; null when the settings are invalid. Free it with [`kalam_free`].
#[unsafe(no_mangle)]
pub extern "C" fn kalam_new(
    quiet_ms: u32,
    deadline_ms: u32,
    frame_grace_ms: u32,
    slice_ms: u32,
    read_attempts: u32,
) -> *mut KalamHandle {
    let settings = Settings {
        quiet_ms: u64::from(quiet_ms),
        deadline_ms: u64::from(deadline_ms),
        frame_grace_ms: u64::from(frame_grace_ms),
        slice_ms: u64::from(slice_ms),
        read_attempts,
        ..Settings::default()
    };
    match Kalam::new(settings) {
        Ok(kalam) => Box::into_raw(Box::new(KalamHandle {
            kalam,
            dirty: Vec::new(),
        })),
        Err(_) => std::ptr::null_mut(),
    }
}

/// Frees a scheduler.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kalam_free(pointer: *mut KalamHandle) {
    if !pointer.is_null() {
        // SAFETY: from kalam_new, freed once.
        drop(unsafe { Box::from_raw(pointer) });
    }
}

/// Registers a listener; `priority` 0 high, 1 normal, 2 low.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_listen(pointer: *mut KalamHandle, id: u32, priority: u32) -> i32 {
    handle(pointer).map_or(-1, |h| {
        code(
            h.kalam
                .listen(ListenerId(id), Priority::from_number(priority)),
        )
    })
}

/// Schedules one piece of work under its own id.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_schedule(
    pointer: *mut KalamHandle,
    id: u32,
    priority: u32,
    now: f64,
) -> i32 {
    handle(pointer).map_or(-1, |h| {
        code(
            h.kalam
                .schedule(ListenerId(id), Priority::from_number(priority), ms(now)),
        )
    })
}

/// Removes a listener or scheduled work.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_remove(pointer: *mut KalamHandle, id: u32) -> i32 {
    handle(pointer).map_or(-1, |h| code(h.kalam.remove(ListenerId(id))))
}

/// The document changed; `dirty` holds `len` ids (null or 0: unknown, so everything).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kalam_changed(
    pointer: *mut KalamHandle,
    now: f64,
    dirty: *const u32,
    len: usize,
) {
    let Some(h) = handle(pointer) else { return };
    let ids: &[u32] = if dirty.is_null() || len == 0 {
        &[]
    } else {
        // SAFETY: the host passes `len` readable u32 values.
        unsafe { std::slice::from_raw_parts(dirty, len) }
    };
    h.kalam.changed(ms(now), ids);
}

/// A frame was painted.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_painted(pointer: *mut KalamHandle, now: f64) {
    if let Some(h) = handle(pointer) {
        h.kalam.painted(ms(now));
    }
}

/// Runs everything due now, without yielding.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_flush(pointer: *mut KalamHandle, now: f64) {
    if let Some(h) = handle(pointer) {
        h.kalam.flush(ms(now));
    }
}

/// The document was read.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_read_ok(pointer: *mut KalamHandle, now: f64) {
    if let Some(h) = handle(pointer) {
        h.kalam.read_ok(ms(now));
    }
}

/// Reading the document failed.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_read_failed(pointer: *mut KalamHandle, now: f64) {
    if let Some(h) = handle(pointer) {
        h.kalam.read_failed(ms(now));
    }
}

/// A listener finished, taking `took_us` microseconds.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_done(pointer: *mut KalamHandle, id: u32, now: f64, took_us: f64) {
    if let Some(h) = handle(pointer) {
        h.kalam.done(ListenerId(id), ms(now), ms(took_us));
    }
}

/// What to do next, written to `out`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kalam_poll(pointer: *mut KalamHandle, now: f64, out: *mut KalamAction) {
    let (Some(h), false) = (handle(pointer), out.is_null()) else {
        return;
    };
    let polled = h.kalam.poll(ms(now));
    let action = to_c(h, polled);
    // SAFETY: `out` is a writable KalamAction.
    unsafe { out.write(action) };
}

fn to_c(h: &mut KalamHandle, action: Action) -> KalamAction {
    match action {
        Action::Wait(wait) => KalamAction {
            frame: u32::from(wait.frame),
            yield_now: u32::from(wait.yield_now),
            has_at: u32::from(wait.at_ms.is_some()),
            at_ms: wait.at_ms.unwrap_or(0),
            ..KalamAction::default()
        },
        Action::Read { revision } => KalamAction {
            kind: 1,
            revision,
            ..KalamAction::default()
        },
        Action::Run(run) => {
            let all = run.dirty == Dirty::All;
            h.dirty = match run.dirty {
                Dirty::Some(ids) => ids,
                Dirty::All => Vec::new(),
            };
            KalamAction {
                kind: 2,
                listener: run.listener.0,
                revision: run.revision,
                flushed: u32::from(run.flushed),
                dirty_all: u32::from(all),
                dirty_len: u32::try_from(h.dirty.len()).unwrap_or(u32::MAX),
                ..KalamAction::default()
            }
        }
    }
}

/// Copies the last run's dirty ids into `out` (room for `capacity`); returns how many.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kalam_dirty(
    pointer: *mut KalamHandle,
    out: *mut u32,
    capacity: usize,
) -> usize {
    let (Some(h), false) = (handle(pointer), out.is_null()) else {
        return 0;
    };
    let count = h.dirty.len().min(capacity);
    // SAFETY: `out` has room for `capacity` u32 values; `count` is at most that.
    unsafe { std::ptr::copy_nonoverlapping(h.dirty.as_ptr(), out, count) };
    count
}

/// A listener's times; 0 when written, 3 for an unknown listener, −1 for a null pointer.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kalam_timing(
    pointer: *mut KalamHandle,
    id: u32,
    out: *mut KalamTiming,
) -> i32 {
    let (Some(h), false) = (handle(pointer), out.is_null()) else {
        return -1;
    };
    let Some(timing) = h.kalam.timing(ListenerId(id)) else {
        return 3;
    };
    let value = KalamTiming {
        count: timing.count,
        last_us: timing.last_us,
        p50_us: timing.p50_us,
        p95_us: timing.p95_us,
        max_us: timing.max_us,
    };
    // SAFETY: `out` is a writable KalamTiming.
    unsafe { out.write(value) };
    0
}

/// Document changes counted so far.
#[unsafe(no_mangle)]
#[allow(
    clippy::as_conversions,
    clippy::cast_precision_loss,
    reason = "exact below 2^53"
)]
pub extern "C" fn kalam_revision(pointer: *mut KalamHandle) -> f64 {
    handle(pointer).map_or(0.0, |h| h.kalam.revision() as f64)
}

/// 1 when some work is due.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_pending(pointer: *mut KalamHandle) -> u32 {
    handle(pointer).map_or(0, |h| u32::from(h.kalam.pending()))
}

/// Memory for `len` bytes, for hosts (WebAssembly) that pass arrays through the module's own
/// memory; free it with [`kalam_dealloc`] and the same `len`.
#[unsafe(no_mangle)]
pub extern "C" fn kalam_alloc(len: usize) -> *mut u8 {
    let mut buffer = vec![0_u8; len].into_boxed_slice();
    let pointer = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    pointer
}

/// Frees memory from [`kalam_alloc`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kalam_dealloc(pointer: *mut u8, len: usize) {
    if !pointer.is_null() {
        // SAFETY: from kalam_alloc with this length, freed once.
        drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, len)) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_struct_layouts_are_the_ones_the_dart_and_web_bindings_read() {
        use std::mem::{offset_of, size_of};
        assert_eq!(size_of::<KalamAction>(), 48);
        let offsets = [
            offset_of!(KalamAction, listener),
            offset_of!(KalamAction, revision),
            offset_of!(KalamAction, flushed),
            offset_of!(KalamAction, frame),
            offset_of!(KalamAction, yield_now),
            offset_of!(KalamAction, has_at),
            offset_of!(KalamAction, at_ms),
            offset_of!(KalamAction, dirty_all),
            offset_of!(KalamAction, dirty_len),
        ];
        assert_eq!(offsets, [4, 8, 16, 20, 24, 28, 32, 40, 44]);
        assert_eq!(size_of::<KalamTiming>(), 40);
    }

    #[test]
    fn the_c_functions_drive_a_run() {
        let h = kalam_new(50, 150, 50, 8, 5);
        assert!(!h.is_null());
        assert_eq!(kalam_listen(h, 1, 0), 0);
        assert_eq!(kalam_listen(h, 1, 0), 1);
        let ids = [4_u32, 2];
        unsafe { kalam_changed(h, 0.0, ids.as_ptr(), ids.len()) };
        kalam_painted(h, 16.0);
        let mut action = KalamAction::default();
        unsafe { kalam_poll(h, 66.0, &mut action) };
        assert_eq!((action.kind, action.revision), (1, 1));
        kalam_read_ok(h, 66.0);
        unsafe { kalam_poll(h, 66.0, &mut action) };
        assert_eq!((action.kind, action.listener, action.dirty_len), (2, 1, 2));
        let mut dirty = [0_u32; 4];
        assert_eq!(
            unsafe { kalam_dirty(h, dirty.as_mut_ptr(), dirty.len()) },
            2
        );
        assert_eq!(&dirty[..2], &[2, 4]);
        kalam_done(h, 1, 70.0, 1_500.0);
        let mut timing = KalamTiming::default();
        assert_eq!(unsafe { kalam_timing(h, 1, &mut timing) }, 0);
        assert_eq!(timing.last_us, 1_500);
        unsafe { kalam_free(h) };
        assert!(kalam_new(50, 0, 50, 8, 5).is_null());
        assert_eq!(kalam_listen(std::ptr::null_mut(), 1, 0), -1);
    }
}
