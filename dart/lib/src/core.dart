/// The Rust core's functions, as the Dart side calls them. Two implementations: `dart:ffi`
/// (Android, iOS, macOS, Windows, Linux) and the WebAssembly module (web).
library;

/// What the core says to do next.
final class CoreAction {
  /// An action.
  const CoreAction(this.kind, this.listener, this.revision, this.flushed, this.frame, this.yieldNow,
      this.atMs, this.dirtyAll, this.dirtyLength);

  /// 0 wait, 1 read the document, 2 run a listener.
  final int kind;

  /// The listener to run.
  final int listener;

  /// The revision to read, or that the run sees.
  final int revision;

  /// Whether the run is a flush.
  final bool flushed;

  /// Wait for the next painted frame.
  final bool frame;

  /// Ask again in a new task.
  final bool yieldNow;

  /// Ask again at this moment (milliseconds), or null.
  final double? atMs;

  /// The listener should assume everything changed.
  final bool dirtyAll;

  /// How many dirty ids [KalamCore.dirty] gives.
  final int dirtyLength;
}

/// A listener's times, in microseconds, kept by the core.
final class KalamStats {
  /// Times.
  const KalamStats(this.count, this.lastUs, this.p50Us, this.p95Us, this.maxUs);

  /// Calls in all.
  final int count;

  /// The last call.
  final int lastUs;

  /// The median of the last 256 calls.
  final int p50Us;

  /// The 95th percentile of the last 256 calls.
  final int p95Us;

  /// The longest call.
  final int maxUs;

  @override
  String toString() => 'KalamStats($count calls, p50 $p50Us µs, p95 $p95Us µs, max $maxUs µs)';
}

/// One scheduler in the Rust core.
abstract interface class KalamCore {
  /// Registers a listener; 0 done, 1 duplicate, 2 full.
  int listen(int id, int priority);

  /// Schedules one piece of work under its own id.
  int schedule(int id, int priority, double now);

  /// Removes a listener.
  int remove(int id);

  /// The document changed.
  void changed(double now, List<int> dirty);

  /// A frame was painted.
  void painted(double now);

  /// Run everything due now.
  void flush(double now);

  /// The document was read.
  void readOk(double now);

  /// Reading failed.
  void readFailed(double now);

  /// A listener finished.
  void done(int id, double now, double tookUs);

  /// What to do next.
  CoreAction poll(double now);

  /// The last run's dirty ids.
  List<int> dirty(int length);

  /// A listener's times, or null when it is not registered.
  KalamStats? stats(int id);

  /// Document changes so far.
  int get revision;

  /// Frees the core.
  void free();
}
