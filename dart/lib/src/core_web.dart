/// The Rust core as a WebAssembly module, through `dart:js_interop`. Call [loadCore] once
/// before the first `Kalam` (it fetches `kalam_ffi.wasm`).
library;

import 'dart:js_interop';
import 'dart:js_interop_unsafe';
import 'dart:typed_data';

import 'core.dart';

@JS('fetch')
external JSPromise<JSObject> _fetch(JSString url);

@JS('WebAssembly.instantiate')
external JSPromise<JSObject> _instantiate(JSArrayBuffer bytes, JSObject imports);

extension type _Response(JSObject _) implements JSObject {
  external JSPromise<JSArrayBuffer> arrayBuffer();
  external bool get ok;
  external int get status;
}

JSObject? _exports;

/// Loads the module from [bytes] you hold, or fetches it from [wasm] (default: the package's
/// asset path in a Flutter web build). Nothing is downloaded from anywhere else. Needs only
/// `'wasm-unsafe-eval'` in a content security policy (and the URL allowed by `connect-src`).
Future<void> loadCore({Uri? wasm, Uint8List? bytes}) async {
  if (_exports != null) return;
  JSArrayBuffer buffer;
  if (bytes != null) {
    buffer = bytes.buffer.toJS;
  } else {
    final url = (wasm ?? Uri.parse('assets/packages/symlab_kalam/web/kalam_ffi.wasm')).toString();
    final response = _Response(await _fetch(url.toJS).toDart);
    if (!response.ok) throw StateError('could not fetch $url (${response.status})');
    buffer = await response.arrayBuffer().toDart;
  }
  final result = await _instantiate(buffer, JSObject()).toDart;
  _exports = (result['instance'] as JSObject)['exports'] as JSObject;
}

JSObject get _x {
  final exports = _exports;
  if (exports == null) {
    throw StateError('call `await Kalam.load()` before the first Kalam on the web');
  }
  return exports;
}

int _int(JSAny? value) => (value as JSNumber).toDartInt;

int _call(String name, [List<JSAny?> arguments = const []]) =>
    _int(_x.callMethodVarArgs<JSNumber>(name.toJS, arguments));

double _double(String name, [List<JSAny?> arguments = const []]) =>
    _x.callMethodVarArgs<JSNumber>(name.toJS, arguments).toDartDouble;

void _void(String name, [List<JSAny?> arguments = const []]) =>
    _x.callMethodVarArgs<JSAny?>(name.toJS, arguments);

ByteData get _memory => ((_x['memory'] as JSObject)['buffer'] as JSArrayBuffer).toDart.asByteData();

/// A core in the WebAssembly module.
KalamCore openCore(int quiet, int deadline, int grace, int slice, int attempts) {
  final handle = _call('kalam_new', [quiet.toJS, deadline.toJS, grace.toJS, slice.toJS, attempts.toJS]);
  if (handle == 0) throw ArgumentError('invalid Kalam settings');
  return _WebCore(handle);
}

/// Sizes of the C structs on wasm32.
const _actionBytes = 48;
const _timingBytes = 40;

final class _WebCore implements KalamCore {
  _WebCore(this._handle)
      : _action = _call('kalam_alloc', [_actionBytes.toJS]),
        _timing = _call('kalam_alloc', [_timingBytes.toJS]);

  int _handle;
  final int _action;
  final int _timing;
  int _ids = 0;
  int _idsCapacity = 0;

  int _room(int length) {
    if (length > _idsCapacity) {
      if (_ids != 0) _void('kalam_dealloc', [_ids.toJS, (_idsCapacity * 4).toJS]);
      _idsCapacity = length < 64 ? 64 : length;
      _ids = _call('kalam_alloc', [(_idsCapacity * 4).toJS]);
    }
    return _ids;
  }

  JSNumber get _h => _handle.toJS;

  @override
  int listen(int id, int priority) => _call('kalam_listen', [_h, id.toJS, priority.toJS]);

  @override
  int schedule(int id, int priority, double now) =>
      _call('kalam_schedule', [_h, id.toJS, priority.toJS, now.toJS]);

  @override
  int remove(int id) => _call('kalam_remove', [_h, id.toJS]);

  @override
  void changed(double now, List<int> dirty) {
    if (dirty.isEmpty) {
      _void('kalam_changed', [_h, now.toJS, 0.toJS, 0.toJS]);
      return;
    }
    final room = _room(dirty.length);
    final memory = _memory;
    for (var index = 0; index < dirty.length; index++) {
      memory.setUint32(room + index * 4, dirty[index], Endian.little);
    }
    _void('kalam_changed', [_h, now.toJS, room.toJS, dirty.length.toJS]);
  }

  @override
  void painted(double now) => _void('kalam_painted', [_h, now.toJS]);

  @override
  void flush(double now) => _void('kalam_flush', [_h, now.toJS]);

  @override
  void readOk(double now) => _void('kalam_read_ok', [_h, now.toJS]);

  @override
  void readFailed(double now) => _void('kalam_read_failed', [_h, now.toJS]);

  @override
  void done(int id, double now, double tookUs) => _void('kalam_done', [_h, id.toJS, now.toJS, tookUs.toJS]);

  /// A u64 field as two halves, so dart2js reads it too.
  static int _u64(ByteData memory, int at) =>
      memory.getUint32(at, Endian.little) + memory.getUint32(at + 4, Endian.little) * 4294967296;

  @override
  CoreAction poll(double now) {
    _void('kalam_poll', [_h, now.toJS, _action.toJS]);
    final m = _memory;
    final a = _action;
    int u32(int offset) => m.getUint32(a + offset, Endian.little);
    final hasAt = u32(28) == 1;
    return CoreAction(u32(0), u32(4), _u64(m, a + 8), u32(16) == 1, u32(20) == 1, u32(24) == 1,
        hasAt ? _u64(m, a + 32).toDouble() : null, u32(40) == 1, u32(44));
  }

  @override
  List<int> dirty(int length) {
    if (length == 0) return const [];
    final room = _room(length);
    final count = _call('kalam_dirty', [_h, room.toJS, length.toJS]);
    final m = _memory;
    return [for (var index = 0; index < count; index++) m.getUint32(room + index * 4, Endian.little)];
  }

  @override
  KalamStats? stats(int id) {
    if (_call('kalam_timing', [_h, id.toJS, _timing.toJS]) != 0) return null;
    final m = _memory;
    return KalamStats(_u64(m, _timing), _u64(m, _timing + 8), _u64(m, _timing + 16), _u64(m, _timing + 24),
        _u64(m, _timing + 32));
  }

  @override
  int get revision => _double('kalam_revision', [_h]).toInt();

  @override
  void free() {
    if (_handle == 0) return;
    _void('kalam_free', [_h]);
    _handle = 0;
    _void('kalam_dealloc', [_action.toJS, _actionBytes.toJS]);
    _void('kalam_dealloc', [_timing.toJS, _timingBytes.toJS]);
    if (_ids != 0) _void('kalam_dealloc', [_ids.toJS, (_idsCapacity * 4).toJS]);
  }
}
