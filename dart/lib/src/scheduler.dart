import 'dart:async';

/// Cancels something a [KalamScheduler] arranged. Calling it twice is harmless.
typedef Cancel = void Function();

/// When Kalam's deferred work may run. Injected, so ordering is tested with a fake clock and
/// measured with the real one.
///
/// In Flutter, `frame` should fire just after a frame is painted:
///
/// ```dart
/// class FlutterScheduler extends TimerScheduler {
///   @override
///   Cancel frame(void Function() run) {
///     var live = true;
///     SchedulerBinding.instance.addPostFrameCallback((_) { if (live) run(); });
///     SchedulerBinding.instance.ensureVisualUpdate();
///     return () => live = false;
///   }
/// }
/// ```
///
/// Where frames stop (a hidden tab, a minimised window) Kalam does not wait for them: past the
/// deadline it runs on a timer.
abstract interface class KalamScheduler {
  /// Calls [run] just after the next frame is painted.
  Cancel frame(void Function() run);

  /// Calls [run] after [after], as a new task.
  Cancel timeout(Duration after, void Function() run);

  /// Calls [run] in a new task, so input waiting to be handled goes first.
  Cancel yieldTask(void Function() run);

  /// A monotonic clock.
  Duration now();
}

/// A scheduler on Dart timers alone: a "frame" is a 16 ms timer. Fine for a server or a test
/// of real timing; in Flutter use a scheduler whose frame follows the paint.
class TimerScheduler implements KalamScheduler {
  final Stopwatch _clock = Stopwatch()..start();

  @override
  Cancel frame(void Function() run) => timeout(const Duration(milliseconds: 16), run);

  @override
  Cancel timeout(Duration after, void Function() run) {
    final timer = Timer(after, run);
    return timer.cancel;
  }

  @override
  Cancel yieldTask(void Function() run) => timeout(Duration.zero, run);

  @override
  Duration now() => _clock.elapsed;
}

/// A scheduler driven by hand, for tests: time moves only when [advance] or [paint] says so.
class FakeScheduler implements KalamScheduler {
  Duration _now = Duration.zero;
  int _next = 0;
  final Map<int, void Function()> _frames = {};
  final Map<int, (Duration, void Function())> _timers = {};

  /// Whether frames are painted at all: false behaves as a hidden tab.
  bool painting = true;

  @override
  Duration now() => _now;

  /// Moves the clock by [by] without running anything: work that took this long.
  void spend(Duration by) => _now += by;

  @override
  Cancel frame(void Function() run) {
    final id = _next++;
    _frames[id] = run;
    return () => _frames.remove(id);
  }

  @override
  Cancel timeout(Duration after, void Function() run) {
    final id = _next++;
    _timers[id] = (_now + after, run);
    return () => _timers.remove(id);
  }

  /// Times work yielded to input.
  int yields = 0;

  @override
  Cancel yieldTask(void Function() run) {
    yields++;
    return timeout(Duration.zero, run);
  }

  /// Frames waiting to be painted.
  int get waitingFrames => _frames.length;

  /// Paints a frame (when [painting]), then runs the timers that fall due.
  void paint() {
    if (painting) {
      final due = Map.of(_frames);
      _frames.clear();
      for (final run in due.values) {
        run();
      }
    }
    _runDue();
  }

  /// Moves the clock by [by] in steps of [step], painting a frame at each step, and runs
  /// whatever falls due on the way.
  void advance(Duration by, {Duration step = const Duration(milliseconds: 16)}) {
    final end = _now + by;
    while (_now < end) {
      final left = end - _now;
      _now += left < step ? left : step;
      paint();
    }
    _runDue();
  }

  void _runDue() {
    while (true) {
      final due = _timers.entries.where((entry) => entry.value.$1 <= _now).toList()
        ..sort((a, b) => a.value.$1.compareTo(b.value.$1));
      if (due.isEmpty) return;
      final first = due.first;
      _timers.remove(first.key);
      first.value.$2();
    }
  }
}
