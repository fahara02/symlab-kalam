/// Runs an editor's derived work just after the paint, once per burst of typing, by priority
/// and within a frame budget, with timings per listener. The scheduling core is Rust: through
/// `dart:ffi` on Android, iOS, macOS, Windows and Linux, and as WebAssembly on the web.
library;

export 'src/core.dart' show KalamStats;
export 'src/kalam.dart';
export 'src/scheduler.dart';
