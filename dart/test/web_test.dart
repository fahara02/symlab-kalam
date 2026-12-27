@TestOn('browser')
library;

import 'package:symlab_kalam/symlab_kalam.dart';
import 'package:test/test.dart';

const ms = Duration(milliseconds: 1);

void main() {
  setUpAll(() => Kalam.load(wasm: Uri.parse('kalam_ffi.wasm')));

  test('in the browser, the WebAssembly core runs the same rules', () {
    final clock = FakeScheduler();
    final calls = <String>[];
    final kalam = Kalam<String>(read: () => 'doc', scheduler: clock);
    kalam.listen('findings', (run) => calls.add('findings'), priority: KalamPriority.low);
    kalam.listen('canvas', (run) => calls.add('canvas ${run.dirty}'), priority: KalamPriority.high);
    kalam.changed(dirty: ['b7']);
    clock.advance(ms * 20);
    expect(calls, isEmpty);
    clock.advance(ms * 200);
    expect(calls, ['canvas {b7}', 'findings']);
    kalam.changed();
    kalam.flush();
    expect(calls, hasLength(4));
    kalam.dispose();
  });

  test('the cost of a keystroke into the core', () {
    final clock = FakeScheduler();
    final kalam = Kalam<String>(read: () => 'doc', scheduler: clock);
    for (var i = 0; i < 8; i++) {
      kalam.listen('listener $i', (run) {}, priority: KalamPriority.values[i % 3]);
    }
    const keys = 20000;
    final watch = Stopwatch()..start();
    for (var key = 0; key < keys; key++) {
      kalam.changed(dirty: ['block-${key % 50}']);
    }
    watch.stop();
    final perKey = watch.elapsedMicroseconds / keys;
    final run = Stopwatch()..start();
    kalam.flush();
    run.stop();
    // ignore: avoid_print
    print('per keystroke (changed + the core deciding to wait): ${perKey.toStringAsFixed(2)} µs; '
        'a flush of 8 listeners: ${run.elapsedMicroseconds} µs');
    expect(perKey, lessThan(50), reason: 'a keystroke must cost far less than a frame');
    kalam.dispose();
  });
}
