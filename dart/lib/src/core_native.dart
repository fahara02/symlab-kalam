/// The Rust core through `dart:ffi`; the library comes with the package's build hook.
@DefaultAsset('package:symlab_kalam/src/core_native.dart')
library;

import 'dart:ffi';
import 'dart:typed_data';

import 'core.dart';

final class _Action extends Struct {
  @Uint32()
  external int kind;
  @Uint32()
  external int listener;
  @Uint64()
  external int revision;
  @Uint32()
  external int flushed;
  @Uint32()
  external int frame;
  @Uint32()
  external int yieldNow;
  @Uint32()
  external int hasAt;
  @Uint64()
  external int atMs;
  @Uint32()
  external int dirtyAll;
  @Uint32()
  external int dirtyLen;
}

final class _Timing extends Struct {
  @Uint64()
  external int count;
  @Uint64()
  external int lastUs;
  @Uint64()
  external int p50Us;
  @Uint64()
  external int p95Us;
  @Uint64()
  external int maxUs;
}

@Native<Pointer<Void> Function(Uint32, Uint32, Uint32, Uint32, Uint32)>(symbol: 'kalam_new')
external Pointer<Void> _kalamNew(int quiet, int deadline, int grace, int slice, int attempts);
@Native<Void Function(Pointer<Void>)>(symbol: 'kalam_free')
external void _kalamFree(Pointer<Void> handle);
@Native<Int32 Function(Pointer<Void>, Uint32, Uint32)>(symbol: 'kalam_listen', isLeaf: true)
external int _kalamListen(Pointer<Void> handle, int id, int priority);
@Native<Int32 Function(Pointer<Void>, Uint32, Uint32, Double)>(symbol: 'kalam_schedule', isLeaf: true)
external int _kalamSchedule(Pointer<Void> handle, int id, int priority, double now);
@Native<Int32 Function(Pointer<Void>, Uint32)>(symbol: 'kalam_remove', isLeaf: true)
external int _kalamRemove(Pointer<Void> handle, int id);
@Native<Void Function(Pointer<Void>, Double, Pointer<Uint32>, Size)>(symbol: 'kalam_changed', isLeaf: true)
external void _kalamChanged(Pointer<Void> handle, double now, Pointer<Uint32> dirty, int length);
@Native<Void Function(Pointer<Void>, Double)>(symbol: 'kalam_painted', isLeaf: true)
external void _kalamPainted(Pointer<Void> handle, double now);
@Native<Void Function(Pointer<Void>, Double)>(symbol: 'kalam_flush', isLeaf: true)
external void _kalamFlush(Pointer<Void> handle, double now);
@Native<Void Function(Pointer<Void>, Double)>(symbol: 'kalam_read_ok', isLeaf: true)
external void _kalamReadOk(Pointer<Void> handle, double now);
@Native<Void Function(Pointer<Void>, Double)>(symbol: 'kalam_read_failed', isLeaf: true)
external void _kalamReadFailed(Pointer<Void> handle, double now);
@Native<Void Function(Pointer<Void>, Uint32, Double, Double)>(symbol: 'kalam_done', isLeaf: true)
external void _kalamDone(Pointer<Void> handle, int id, double now, double tookUs);
@Native<Void Function(Pointer<Void>, Double, Pointer<_Action>)>(symbol: 'kalam_poll', isLeaf: true)
external void _kalamPoll(Pointer<Void> handle, double now, Pointer<_Action> out);
@Native<Size Function(Pointer<Void>, Pointer<Uint32>, Size)>(symbol: 'kalam_dirty', isLeaf: true)
external int _kalamDirty(Pointer<Void> handle, Pointer<Uint32> out, int capacity);
@Native<Int32 Function(Pointer<Void>, Uint32, Pointer<_Timing>)>(symbol: 'kalam_timing', isLeaf: true)
external int _kalamTiming(Pointer<Void> handle, int id, Pointer<_Timing> out);
@Native<Double Function(Pointer<Void>)>(symbol: 'kalam_revision', isLeaf: true)
external double _kalamRevision(Pointer<Void> handle);
@Native<Pointer<Uint8> Function(Size)>(symbol: 'kalam_alloc', isLeaf: true)
external Pointer<Uint8> _kalamAlloc(int length);
@Native<Void Function(Pointer<Uint8>, Size)>(symbol: 'kalam_dealloc', isLeaf: true)
external void _kalamDealloc(Pointer<Uint8> pointer, int length);

/// Nothing to load natively: the library is bundled by the build hook.
Future<void> loadCore({Uri? wasm, Uint8List? bytes}) async {}

/// A core through `dart:ffi`.
KalamCore openCore(int quiet, int deadline, int grace, int slice, int attempts) {
  final handle = _kalamNew(quiet, deadline, grace, slice, attempts);
  if (handle == nullptr) throw ArgumentError('invalid Kalam settings');
  return _NativeCore(handle);
}

final class _NativeCore implements KalamCore {
  _NativeCore(this._handle)
      : _action = _kalamAlloc(sizeOf<_Action>()).cast<_Action>(),
        _timing = _kalamAlloc(sizeOf<_Timing>()).cast<_Timing>();

  Pointer<Void> _handle;
  final Pointer<_Action> _action;
  final Pointer<_Timing> _timing;
  Pointer<Uint32> _ids = nullptr;
  int _idsCapacity = 0;

  Pointer<Uint32> _room(int length) {
    if (length > _idsCapacity) {
      if (_ids != nullptr) _kalamDealloc(_ids.cast(), _idsCapacity * 4);
      _idsCapacity = length < 64 ? 64 : length;
      _ids = _kalamAlloc(_idsCapacity * 4).cast();
    }
    return _ids;
  }

  @override
  int listen(int id, int priority) => _kalamListen(_handle, id, priority);

  @override
  int schedule(int id, int priority, double now) => _kalamSchedule(_handle, id, priority, now);

  @override
  int remove(int id) => _kalamRemove(_handle, id);

  @override
  void changed(double now, List<int> dirty) {
    if (dirty.isEmpty) {
      _kalamChanged(_handle, now, nullptr, 0);
      return;
    }
    final room = _room(dirty.length);
    room.asTypedList(dirty.length).setAll(0, dirty);
    _kalamChanged(_handle, now, room, dirty.length);
  }

  @override
  void painted(double now) => _kalamPainted(_handle, now);

  @override
  void flush(double now) => _kalamFlush(_handle, now);

  @override
  void readOk(double now) => _kalamReadOk(_handle, now);

  @override
  void readFailed(double now) => _kalamReadFailed(_handle, now);

  @override
  void done(int id, double now, double tookUs) => _kalamDone(_handle, id, now, tookUs);

  @override
  CoreAction poll(double now) {
    _kalamPoll(_handle, now, _action);
    final a = _action.ref;
    return CoreAction(a.kind, a.listener, a.revision, a.flushed == 1, a.frame == 1, a.yieldNow == 1,
        a.hasAt == 1 ? a.atMs.toDouble() : null, a.dirtyAll == 1, a.dirtyLen);
  }

  @override
  List<int> dirty(int length) {
    if (length == 0) return const [];
    final room = _room(length);
    final count = _kalamDirty(_handle, room, length);
    return List<int>.of(room.asTypedList(count));
  }

  @override
  KalamStats? stats(int id) {
    if (_kalamTiming(_handle, id, _timing) != 0) return null;
    final t = _timing.ref;
    return KalamStats(t.count, t.lastUs, t.p50Us, t.p95Us, t.maxUs);
  }

  @override
  int get revision => _kalamRevision(_handle).toInt();

  @override
  void free() {
    if (_handle == nullptr) return;
    _kalamFree(_handle);
    _handle = nullptr;
    _kalamDealloc(_action.cast(), sizeOf<_Action>());
    _kalamDealloc(_timing.cast(), sizeOf<_Timing>());
    if (_ids != nullptr) _kalamDealloc(_ids.cast(), _idsCapacity * 4);
  }
}
