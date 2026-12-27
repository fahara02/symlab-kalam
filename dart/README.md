# symlab_kalam

Your editor paints the letter first. Everything else waits its turn.

Derived work (layout, an inspector, findings, autosave) runs just after the paint, once per
burst of typing, by priority, and in slices short enough that the next key is not kept
waiting. The decisions are made by Kalam's Rust core: through `dart:ffi` on Android, iOS,
macOS, Windows and Linux, and as WebAssembly on the web. Your listeners stay Dart.

```dart
import 'package:symlab_kalam/symlab_kalam.dart';

final kalam = Kalam<Lesson>(
  read: () => editor.lesson,
  scheduler: FlutterScheduler(), // see KalamScheduler: frame() after the paint
  onTiming: (timing) => log('${timing.key}: ${timing.took.inMicroseconds} µs, p95 ${timing.stats?.p95Us}'),
);

kalam.listen('canvas', (run) => layOut(run.document, run.dirty), priority: KalamPriority.high);
kalam.listen('inspector', (run) => inspect(run.document));
kalam.listen('findings', (run) => check(run.document), priority: KalamPriority.low);

editor.onChange = (blockIds) => kalam.changed(dirty: blockIds);
saveButton.onPressed = () async {
  await kalam.settle(); // everything due runs now, async work included
  save(editor.lesson);
};
```

- Work runs after a painted frame and a quiet gap (50 ms), never later than the deadline
  (150 ms) after the first change waiting, and on a timer when frames stop (a hidden tab).
- One read of the document per run, shared by every listener; `run.memo(key, …)` shares a
  value per revision under a typed `MemoKey`.
- By priority, then in the order registered; a scheduled run yields after its slice (8 ms);
  a change during the pause leaves the rest due for the next run. `flush()` never yields.
- `run.dirty` holds the ids named since that listener last ran (null: assume everything).
- `scheduleAsync` drops a result whose document changed meanwhile (`run.isStale`).
- Every listener's time is kept by the core: `kalam.stats(key)` gives count, p50, p95, max.
- A listener that throws is reported to `onFailure`; the others still run.

On the web, `await Kalam.load()` once before the first `Kalam`.

The native library comes with the package's build hook: the prebuilt one for your target
from the GitHub release, or, in a checkout of the repository with cargo, built from source;
`SYMLAB_KALAM_LIB` points it at one you built yourself.
