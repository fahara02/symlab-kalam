@TestOn('vm')
library;

import 'package:symlab_kalam/symlab_kalam.dart';
import 'package:test/test.dart';

const ms = Duration(milliseconds: 1);

void main() {
  late FakeScheduler clock;
  late Kalam<String> kalam;
  late String document;
  late List<String> calls;

  setUp(() {
    clock = FakeScheduler();
    document = 'a';
    calls = [];
    kalam = Kalam<String>(read: () => document, scheduler: clock);
  });

  tearDown(() => kalam.dispose());

  test('work runs after a painted frame and the quiet gap, once per burst', () {
    kalam.listen('words', (run) => calls.add('words ${run.document}'));
    for (var key = 0; key < 5; key++) {
      document += 'b';
      kalam.changed();
      clock.advance(ms * 20);
    }
    expect(calls, isEmpty, reason: 'typing every 20 ms keeps the quiet gap from ending');
    clock.advance(ms * 100);
    expect(calls, ['words abbbbb'], reason: 'the deadline wins, with the last document');
  });

  test('a hidden tab still runs on a timer', () {
    kalam.listen('save', (run) => calls.add('save'));
    clock.painting = false;
    kalam.changed();
    clock.advance(ms * 300);
    expect(calls, ['save']);
  });

  test('priorities, one read per run, and dirty ids since the listener last ran', () {
    var reads = 0;
    kalam.dispose();
    kalam = Kalam<String>(read: () => reads++ == 0 ? 'doc' : 'doc', scheduler: clock);
    final seen = <String, Set<String>?>{};
    kalam.listen('findings', (run) => calls.add('findings'), priority: KalamPriority.low);
    kalam.listen('canvas', (run) {
      calls.add('canvas');
      seen['canvas'] = run.dirty;
    }, priority: KalamPriority.high);
    kalam.listen('inspector', (run) => calls.add('inspector'));
    kalam.changed(dirty: ['block-7']);
    kalam.changed(dirty: ['block-2', 'block-7']);
    clock.advance(ms * 300);
    expect(calls, ['canvas', 'inspector', 'findings']);
    expect(reads, 1);
    expect(seen['canvas'], {'block-2', 'block-7'});
    kalam.changed();
    clock.advance(ms * 300);
    expect(seen['canvas'], isNull, reason: 'no ids named: assume everything');
  });

  test('flush runs everything due now, before a save', () {
    kalam.listen('outline', (run) => calls.add('outline ${run.flushed}'));
    kalam.changed();
    kalam.flush();
    expect(calls, ['outline true']);
    clock.advance(ms * 300);
    expect(calls, hasLength(1));
  });

  test('a listener that throws does not stop the others, and is reported', () {
    final failures = <KalamFailure>[];
    kalam.dispose();
    kalam = Kalam<String>(read: () => document, scheduler: clock, onFailure: failures.add);
    kalam.listen('broken', (run) => throw StateError('jammed'));
    kalam.listen('fine', (run) => calls.add('fine'));
    kalam.changed();
    clock.advance(ms * 300);
    expect(calls, ['fine']);
    expect(failures.single.key, 'broken');
  });

  test('a long run yields to input between listeners and finishes', () {
    for (final name in ['a', 'b', 'c', 'd']) {
      kalam.listen(name, (run) {
        calls.add(name);
        clock.spend(ms * 5);
      });
    }
    kalam.changed();
    clock.advance(ms * 300);
    expect(calls, ['a', 'b', 'c', 'd']);
    expect(clock.yields, greaterThanOrEqualTo(1), reason: '20 ms of work in 8 ms slices');
    final before = clock.yields;
    kalam.changed();
    kalam.flush();
    expect(calls, hasLength(8));
    expect(clock.yields, before, reason: 'a flush never yields');
  });

  test('timings come from the core, per listener', () {
    final timings = <KalamTiming>[];
    kalam.dispose();
    kalam = Kalam<String>(read: () => document, scheduler: clock, onTiming: timings.add);
    kalam.listen('layout', (run) => clock.spend(ms * 3));
    for (var key = 0; key < 4; key++) {
      kalam.changed();
      clock.advance(ms * 300);
    }
    expect(timings, hasLength(4));
    expect(timings.last.stats?.count, 4);
    expect(timings.last.stats?.p95Us, 3000);
    expect(kalam.stats('layout')?.maxUs, 3000);
  });

  test('a stale asynchronous result is dropped, a fresh one applied', () async {
    final applied = <String>[];
    kalam.scheduleAsync<String>(
        'layout', (run) async => 'laid out ${run.document}', (result, run) => applied.add(result));
    kalam.flush();
    await kalam.settle();
    expect(applied, ['laid out a']);
    kalam.scheduleAsync<String>('layout', (run) async {
      document = 'changed';
      kalam.changed();
      return 'too late';
    }, (result, run) => applied.add(result));
    kalam.flush();
    await kalam.settle();
    expect(applied, ['laid out a'], reason: 'the document changed while it worked');
  });

  test('memo values are shared within a revision and typed by key', () {
    const words = MemoKey<int>('words');
    var counted = 0;
    int count(String doc) {
      counted++;
      return doc.length;
    }

    kalam.listen('one', (run) => run.memo(words, count));
    kalam.listen('two', (run) => run.memo(words, count));
    kalam.changed();
    kalam.flush();
    expect(counted, 1);
  });

  test('a long listener splits itself across frames with shouldYield and continueLater', () {
    var done = 0;
    void work(KalamRun<String> run) {
      while (done < 20) {
        done++;
        clock.spend(ms * 2);
        if (run.shouldYield) {
          calls.add('paused at $done');
          run.continueLater(work);
          return;
        }
      }
      calls.add('finished');
    }

    kalam.listen('layout', work);
    kalam.changed();
    clock.advance(ms * 1000);
    expect(done, 20);
    expect(calls.last, 'finished');
    expect(calls.where((c) => c.startsWith('paused')).length, greaterThanOrEqualTo(3));
  });
}
