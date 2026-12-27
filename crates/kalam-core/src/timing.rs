//! How long each listener takes: the last 256 calls, as percentiles.

/// Calls kept per listener.
const KEPT: usize = 256;

/// A listener's times, in microseconds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Timing {
    /// Calls in all.
    pub count: u64,
    /// The last call.
    pub last_us: u64,
    /// The median of the kept calls.
    pub p50_us: u64,
    /// The 95th percentile of the kept calls.
    pub p95_us: u64,
    /// The longest call ever.
    pub max_us: u64,
}

/// The kept times of one listener.
#[derive(Clone, Debug, Default)]
pub struct Times {
    kept: Vec<u64>,
    next: usize,
    count: u64,
    last: u64,
    max: u64,
}

impl Times {
    /// Keeps one call's time.
    pub fn add(&mut self, took_us: u64) {
        if self.kept.len() < KEPT {
            self.kept.push(took_us);
        } else if let Some(slot) = self.kept.get_mut(self.next) {
            *slot = took_us;
        }
        self.next = self.next.saturating_add(1) % KEPT;
        self.count = self.count.saturating_add(1);
        self.last = took_us;
        self.max = self.max.max(took_us);
    }

    /// The summary.
    #[must_use]
    pub fn summary(&self) -> Timing {
        let mut sorted = self.kept.clone();
        sorted.sort_unstable();
        Timing {
            count: self.count,
            last_us: self.last,
            p50_us: percentile(&sorted, 50),
            p95_us: percentile(&sorted, 95),
            max_us: self.max,
        }
    }
}

/// The nearest-rank percentile of sorted values.
fn percentile(sorted: &[u64], percent: usize) -> u64 {
    if sorted.is_empty() {
        return 0;
    }
    let rank = sorted.len().saturating_mul(percent).div_ceil(100).max(1);
    sorted.get(rank.saturating_sub(1)).copied().unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentiles_follow_the_kept_calls() {
        let mut times = Times::default();
        for took in 1..=100 {
            times.add(took);
        }
        let summary = times.summary();
        assert_eq!(
            (summary.p50_us, summary.p95_us, summary.max_us),
            (50, 95, 100)
        );
        for _ in 0..KEPT {
            times.add(7);
        }
        let later = times.summary();
        assert_eq!((later.p95_us, later.max_us, later.count), (7, 100, 356));
    }
}
