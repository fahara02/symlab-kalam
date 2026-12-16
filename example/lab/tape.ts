/** The proof strip: one column per keystroke. Up is what the typist felt; down is what the presses did. */

/** One keystroke: the wait until it was painted, and the press time that followed (or blocked) it. */
export interface KeyMark {
  wait: number;
  readonly kalam: boolean;
  press: number;
  flushed: boolean;
}

/** What a run of keystrokes felt like. */
export interface Summary {
  readonly median: number;
  readonly worst: number;
  /** How many took longer than 50 ms. */
  readonly late: number;
}

const CYAN = "#0086b3";
const MAGENTA = "#c9186a";
const YELLOW = "#e0b400";
const INK = "#17191a";
const STEP = 7;
const SCALE_MS = 120;
const MARGIN = 84;

function prepare(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null {
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const context = canvas.getContext("2d");
  context?.setTransform(ratio, 0, 0, ratio, 0, 0);
  context?.clearRect(0, 0, width, height);
  return context;
}

/** Draws the newest keystrokes that fit the strip's width. */
export function drawTape(canvas: HTMLCanvasElement, marks: readonly KeyMark[]): void {
  const width = Math.max(280, Math.round(canvas.clientWidth));
  const height = Math.round(canvas.clientHeight);
  const context = prepare(canvas, width, height);
  if (!context) return;
  const middle = Math.round(height * 0.55);
  const up = (ms: number): number => (Math.min(ms, SCALE_MS) / SCALE_MS) * (middle - 8);
  const down = (ms: number): number => (Math.min(ms, SCALE_MS) / SCALE_MS) * (height - middle - 4);
  context.font = '15px "Courier Prime", monospace';
  for (const [ms, label] of [
    [16.7, "1 frame"],
    [100, "100 ms"],
  ] as const) {
    const y = Math.round(middle - up(ms));
    context.fillStyle = "rgb(23 25 26 / 0.28)";
    context.fillRect(0, y, width - MARGIN, 1);
    context.fillStyle = INK;
    context.fillText(label, width - MARGIN + 8, y + 5);
  }
  marks.slice(-Math.floor((width - MARGIN) / STEP)).forEach((mark, index) => {
    const x = index * STEP;
    context.fillStyle = mark.kalam ? CYAN : INK;
    context.fillRect(x, middle - up(mark.wait), STEP - 2, up(mark.wait));
    if (mark.press === 0) return;
    context.fillStyle = mark.flushed ? YELLOW : MAGENTA;
    context.fillRect(x, middle + 1, STEP - 2, Math.max(2, down(mark.press)));
  });
  context.fillStyle = INK;
  context.fillRect(0, middle, width - MARGIN, 1);
}

/** The middle and the worst of a set of waits, and how many a typist would notice. */
export function summarise(marks: readonly KeyMark[]): Summary {
  const waits = marks.map((mark) => mark.wait).sort((a, b) => a - b);
  return {
    median: waits[Math.floor(waits.length / 2)] ?? 0,
    worst: waits.at(-1) ?? 0,
    late: waits.filter((wait) => wait > 50).length,
  };
}
