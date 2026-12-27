import 'dart:async';
import 'dart:typed_data';

import 'core.dart';
import 'open_core.dart';
import 'scheduler.dart';

/// The order derived work runs in: everything at [high] before anything at [normal], and so
/// on. Within a priority, work runs in the order it was registered.
enum KalamPriority {
  /// What the person sees change as they type (the canvas around the cursor).
  high,

  /// Panels beside it (an inspector, an outline).
  normal,

  /// Work nobody waits for (findings, statistics, a journal).
  low,
}

/// A typed key for [KalamRun.memo]: two listeners share a value only by sharing the key
/// object, so names cannot collide and the type is checked.
final class MemoKey<T> {
  /// A key; [name] is for debugging only.
  const MemoKey(this.name);

  /// The name.
  final String name;

  @override
  String toString() => 'MemoKey<$T>($name)';
}

/// What one piece of derived work sees: one read of the document, shared by every listener
/// of the run.
final class KalamRun<D> {
  KalamRun._(this.document, this.revision, this.dirty, this.flushed, this._kalam, this._key, this._priority);

  final String _key;
  final KalamPriority _priority;

  /// The document, read once for the whole run.
  final D document;

  /// The revision the document was read at.
  final int revision;

  /// The ids named as changed ([Kalam.changed]) since this listener last ran; null when the
  /// host named none, or too many: assume everything changed.
  final Set<String>? dirty;

  /// Whether this run is a [Kalam.flush] (a save, a close): its results must land now.
  final bool flushed;

  final Kalam<D> _kalam;

  /// Whether the document changed since this run read it: a result computed from it is
  /// stale and should not be applied.
  bool get isStale => _kalam.revision != revision;

  /// Whether this run has used its slice: a long listener should stop here and hand the rest
  /// to [continueLater]. Always false in a flush, which never yields.
  bool get shouldYield => !flushed && _kalam._sliceUsed();

  /// Runs [rest] in a later run (after the next painted frame), at this listener's priority:
  /// how a listener longer than a slice splits itself, since Kalam yields only between
  /// listeners. Check [isStale] in [rest] if the document may have changed meanwhile.
  void continueLater(void Function(KalamRun<D> run) rest) =>
      _kalam.schedule('$_key\u0000more', rest, priority: _priority);

  /// A value derived from this revision of the document, computed once whoever asks.
  T memo<T>(MemoKey<T> key, T Function(D document) derive) =>
      _kalam._memo(revision, key, () => derive(document));
}

/// How long one listener took, reported after every call.
final class KalamTiming {
  const KalamTiming._(this.key, this.revision, this.took, this.flushed, this.applied, this.stats);

  /// The listener's key.
  final String key;

  /// The revision it saw.
  final int revision;

  /// How long it took (asynchronous work: until its result arrived).
  final Duration took;

  /// Whether it ran in a flush.
  final bool flushed;

  /// For asynchronous work: whether its result was applied (false: the document changed
  /// meanwhile and it was dropped). True for synchronous work.
  final bool applied;

  /// The listener's times so far, from the core: count, p50, p95, longest.
  final KalamStats? stats;

  @override
  String toString() => 'KalamTiming($key, ${took.inMicroseconds} µs, revision $revision'
      '${flushed ? ', flushed' : ''}${applied ? '' : ', dropped as stale'})';
}

/// What failed.
enum KalamFailureKind {
  /// A listener threw; the others still ran.
  listener,

  /// Reading the document threw; the work stays due and is tried again.
  read,

  /// Asynchronous work failed.
  asynchronous,
}

/// A failure Kalam contained: nothing it reports stops the other work.
final class KalamFailure {
  const KalamFailure._(this.kind, this.key, this.error, this.stack, this.revision);

  /// What failed.
  final KalamFailureKind kind;

  /// The listener's key; null for a failed read.
  final String? key;

  /// The error.
  final Object error;

  /// Where.
  final StackTrace stack;

  /// The revision at the time.
  final int revision;

  @override
  String toString() => 'KalamFailure(${kind.name}${key == null ? '' : ' $key'}: $error)';
}

/// A registered listener; [cancel] removes it.
final class KalamListener {
  KalamListener._(this._cancel);

  final void Function() _cancel;

  /// Stops calling the listener. Calling it twice is harmless.
  void cancel() => _cancel();
}

final class _Work<D> {
  _Work(this.key, this.work, this.priority);

  final String key;
  final KalamPriority priority;
  final void Function(KalamRun<D> run) work;
  bool async = false;
}

/// Runs an editor's derived work just after the paint, once per burst of typing. The decisions
/// (when, in what order, when to yield, the timings) are made by Kalam's Rust core; this class
/// carries them out.
///
/// Tell it about every document change with [changed]. Listeners ([listen]) then run after the
/// next painted frame and a quiet gap, but never later than the deadline after the first change
/// waiting, even when frames stop (a hidden tab). A run reads the document once for all
/// listeners, takes them by priority, and yields to input once it has used its slice; a change
/// during the pause leaves the rest due for the next run. [flush] runs everything due at once,
/// before a save or a close.
///
/// A listener that throws is reported to [onFailure] with its key; the run goes on with the next
/// listener in the same slice, and the thrower's time still counts. Kalam yields only between
/// listeners: one listener longer than a slice blocks for its whole length unless it splits
/// itself with [KalamRun.shouldYield] and [KalamRun.continueLater].
///
/// On the web, `await Kalam.load()` once first.
class Kalam<D> {
  /// A Kalam reading the document with [read]. Times in milliseconds.
  Kalam({
    required D Function() read,
    KalamScheduler? scheduler,
    int quietMs = 50,
    int deadlineMs = 150,
    int frameGraceMs = 50,
    int sliceMs = 8,
    int readAttempts = 5,
    this.onTiming,
    this.onFailure,
  })  : _read = read,
        _scheduler = scheduler ?? TimerScheduler(),
        _sliceMs = sliceMs,
        _core = openCore(quietMs, deadlineMs, frameGraceMs, sliceMs, readAttempts);

  /// Loads the core on the web, from [bytes] you hold or from [wasm] (your own URL; by default the
  /// package's asset); nothing is fetched from anywhere else. Does nothing elsewhere.
  static Future<void> load({Uri? wasm, Uint8List? bytes}) => loadCore(wasm: wasm, bytes: bytes);

  /// Called after every listener with how long it took.
  final void Function(KalamTiming timing)? onTiming;

  /// Called with every failure Kalam contained.
  final void Function(KalamFailure failure)? onFailure;

  final int _sliceMs;
  Duration _sliceStart = Duration.zero;
  final D Function() _read;
  final KalamScheduler _scheduler;
  final KalamCore _core;
  final Map<int, _Work<D>> _work = {};
  final Map<String, int> _ids = {};
  final Map<String, int> _dirtyIds = {};
  final List<String> _dirtyNames = [];
  final Map<MemoKey<Object?>, Object?> _memos = {};
  final Set<Future<void>> _inFlight = {};
  int _nextId = 1;
  int _memoRevision = -1;
  bool _disposed = false;
  bool _pumping = false;
  late D _document;
  Cancel? _frame;
  Cancel? _timer;
  Cancel? _yield;

  /// Document changes counted so far.
  int get revision => _disposed ? -1 : _core.revision;

  /// The times the core keeps for a listener.
  KalamStats? stats(String key) {
    final id = _ids[key];
    return id == null || _disposed ? null : _core.stats(id);
  }

  /// Registers derived work run after each burst of changes, under a unique [key].
  KalamListener listen(String key, void Function(KalamRun<D> run) work,
      {KalamPriority priority = KalamPriority.normal}) {
    if (_ids.containsKey(key)) throw ArgumentError.value(key, 'key', 'is registered');
    final id = _nextId++;
    final result = _core.listen(id, priority.index);
    if (result != 0) throw StateError('the core refused listener $key ($result)');
    _ids[key] = id;
    _work[id] = _Work(key, work, priority);
    return KalamListener._(() {
      if (_ids[key] != id || _disposed) return;
      _ids.remove(key);
      _work.remove(id);
      _core.remove(id);
    });
  }

  /// Schedules one piece of work for the next run; scheduled again under the same [key]
  /// before it ran, it runs once, the last version.
  void schedule(String key, void Function(KalamRun<D> run) work,
      {KalamPriority priority = KalamPriority.normal}) {
    if (_disposed) return;
    final id = _ids.putIfAbsent('\u0000once:$key', () => _nextId++);
    _work[id] = _Work(key, work, priority);
    _core.schedule(id, priority.index, _now());
    _pump();
  }

  /// Schedules asynchronous work; [apply] gets its result only if the document has not changed
  /// since the work read it.
  void scheduleAsync<R>(
    String key,
    Future<R> Function(KalamRun<D> run) work,
    void Function(R result, KalamRun<D> run) apply, {
    KalamPriority priority = KalamPriority.normal,
  }) {
    schedule(key, (run) => _startAsync(key, run, work, apply), priority: priority);
    final id = _ids['\u0000once:$key'];
    if (id != null) _work[id]?.async = true;
  }

  /// The document changed; [dirty] names what changed (block ids), when the host knows.
  void changed({Iterable<String> dirty = const []}) {
    if (_disposed) return;
    _core.changed(_now(), [for (final name in dirty) _intern(name)]);
    _pump();
  }

  /// Runs everything due now, without yielding: before a save, a close.
  void flush() {
    if (_disposed) return;
    _core.flush(_now());
    _pump();
  }

  /// [flush], then waits for asynchronous work in flight.
  Future<void> settle() async {
    flush();
    while (_inFlight.isNotEmpty) {
      await Future.wait(_inFlight.toList());
    }
  }

  /// Stops: work still due is dropped without running, asynchronous results still on the way
  /// are dropped when they arrive, and every call after this does nothing. Call [settle] first
  /// to finish what is due.
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    _cancelWaits();
    _core.free();
    _work.clear();
    _memos.clear();
  }

  double _now() => _scheduler.now().inMicroseconds / 1000.0;

  bool _sliceUsed() => (_scheduler.now() - _sliceStart).inMicroseconds >= _sliceMs * 1000;

  int _intern(String name) {
    final known = _dirtyIds[name];
    if (known != null) return known;
    if (_dirtyNames.length >= 1 << 20) {
      _dirtyIds.clear();
      _dirtyNames.clear();
    }
    _dirtyNames.add(name);
    return _dirtyIds[name] = _dirtyNames.length - 1;
  }

  T _memo<T>(int revision, MemoKey<T> key, T Function() derive) {
    if (_memoRevision != revision) {
      _memos.clear();
      _memoRevision = revision;
    }
    if (_memos.containsKey(key)) return _memos[key] as T;
    final value = derive();
    _memos[key] = value;
    return value;
  }

  void _cancelWaits() {
    _frame?.call();
    _timer?.call();
    _yield?.call();
    _frame = _timer = _yield = null;
  }

  /// Does what the core says until it says to wait.
  void _pump() {
    if (_pumping || _disposed) return;
    _pumping = true;
    try {
      for (var step = 0; step < 100000 && !_disposed; step++) {
        final action = _core.poll(_now());
        switch (action.kind) {
          case 1:
            _readDocument();
          case 2:
            _run(action);
          default:
            _wait(action);
            return;
        }
      }
    } finally {
      _pumping = false;
    }
  }

  void _readDocument() {
    _sliceStart = _scheduler.now();
    try {
      _document = _read();
      _core.readOk(_now());
    } catch (error, stack) {
      _report(KalamFailure._(KalamFailureKind.read, null, error, stack, revision));
      _core.readFailed(_now());
    }
  }

  void _run(CoreAction action) {
    final work = _work[action.listener];
    final started = _scheduler.now();
    if (work == null) {
      _core.done(action.listener, _now(), 0);
      return;
    }
    final names = action.dirtyAll
        ? null
        : Set<String>.unmodifiable(_core
            .dirty(action.dirtyLength)
            .where((id) => id < _dirtyNames.length)
            .map((id) => _dirtyNames[id]));
    final run =
        KalamRun<D>._(_document, action.revision, names, action.flushed, this, work.key, work.priority);
    try {
      work.work(run);
    } catch (error, stack) {
      _report(KalamFailure._(KalamFailureKind.listener, work.key, error, stack, action.revision));
    }
    final took = _scheduler.now() - started;
    _core.done(action.listener, _now(), took.inMicroseconds.toDouble());
    // Done once-work is forgotten, unless it was scheduled again while it ran (a replacement).
    if (_ids['\u0000once:${work.key}'] == action.listener && identical(_work[action.listener], work)) {
      _ids.remove('\u0000once:${work.key}');
      _work.remove(action.listener);
    }
    if (!work.async) _time(work.key, run, took, applied: true, id: action.listener);
  }

  void _wait(CoreAction action) {
    _cancelWaits();
    if (action.frame) {
      _frame = _scheduler.frame(() {
        _frame = null;
        if (_disposed) return;
        _core.painted(_now());
        _pump();
      });
    }
    final at = action.atMs;
    if (at != null) {
      final waitUs = ((at - _now()) * 1000).ceil();
      _timer = _scheduler.timeout(Duration(microseconds: waitUs < 0 ? 0 : waitUs), () {
        _timer = null;
        _pump();
      });
    }
    if (action.yieldNow) {
      _yield = _scheduler.yieldTask(() {
        _yield = null;
        _sliceStart = _scheduler.now();
        _pump();
      });
    }
  }

  void _startAsync<R>(String key, KalamRun<D> run, Future<R> Function(KalamRun<D> run) work,
      void Function(R result, KalamRun<D> run) apply) {
    final started = _scheduler.now();
    final done = Future<void>.sync(() async {
      final result = await work(run);
      final fresh = !_disposed && !run.isStale;
      if (fresh) apply(result, run);
      _time(key, run, _scheduler.now() - started, applied: fresh, id: null);
    }).catchError((Object error, StackTrace stack) {
      _report(KalamFailure._(KalamFailureKind.asynchronous, key, error, stack, run.revision));
    });
    _inFlight.add(done);
    unawaited(done.whenComplete(() => _inFlight.remove(done)));
  }

  void _time(String key, KalamRun<D> run, Duration took, {required bool applied, required int? id}) {
    final hook = onTiming;
    if (hook == null) return;
    final stats = id == null || _disposed ? null : _core.stats(id);
    try {
      hook(KalamTiming._(key, run.revision, took, run.flushed, applied, stats));
    } catch (error, stack) {
      _report(KalamFailure._(KalamFailureKind.listener, 'onTiming', error, stack, run.revision));
    }
  }

  void _report(KalamFailure failure) {
    try {
      onFailure?.call(failure);
    } catch (_) {
      // A failing failure hook has nowhere left to report to.
    }
  }
}
