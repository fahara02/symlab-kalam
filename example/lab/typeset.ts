/**
 * The typesetter: justification by whole paragraphs (after Knuth and Plass) and copyfitting. This is the lab's derived
 * work, and it is real work: nothing here sleeps or spins. Pure functions over words; press.ts draws the result.
 */

/** One paragraph as words, with the width of each word at a type size of 1. */
export interface Galley {
  readonly words: readonly string[];
  readonly widths: Float64Array;
}

/** A box that lines flow through, top to bottom. Every column of a form has the same measure. */
export interface Column {
  readonly x: number;
  readonly y: number;
  readonly height: number;
}

/** One justified line: which words it holds and the space set between them. */
export interface Line {
  readonly galley: Galley;
  readonly first: number;
  readonly end: number;
  readonly indent: number;
  readonly space: number;
}

/** A story set at the largest size that fits. */
export interface Setting {
  readonly size: number;
  readonly leading: number;
  readonly lines: readonly Line[];
  readonly sizesTried: number;
  readonly fits: boolean;
}

/** What the story must fit: the columns, their measure and the sizes allowed. */
export interface Form {
  readonly columns: readonly Column[];
  readonly measure: number;
  readonly largest: number;
  readonly smallest: number;
}

interface Breaks {
  /** The lowest total demerits of any way to break the words before each position. */
  readonly best: Float64Array;
  /** Where the line ending at each position starts. */
  readonly from: Int32Array;
  readonly spaces: Float64Array;
}

const SPACE = 0.25;
const STRETCH = 0.14;
const SHRINK = 0.07;
const LEADING = 1.2;
const SIZE_STEP = 0.1;
/** How loose a lone word counts as: worse than any spacing a full line can have. */
const LONE_WORD = 12;

/** Splits text into words and measures each one once, at size 1. */
export function galleyOf(text: string, measure: (word: string) => number): Galley {
  const words = text.split(/\s+/).filter(Boolean);
  return { words, widths: Float64Array.from(words, measure) };
}

/** Finds the breaks that make the whole paragraph, not each line in turn, as evenly spaced as it can be. */
function findBreaks(widths: Float64Array, size: number, measure: number, indent: number): Breaks {
  const count = widths.length;
  const best = new Float64Array(count + 1).fill(Infinity);
  const from = new Int32Array(count + 1);
  const spaces = new Float64Array(count + 1);
  best[0] = 0;
  for (let end = 1; end <= count; end++) {
    let words = 0;
    for (let first = end - 1; first >= 0; first--) {
      words += (widths[first] ?? 0) * size;
      const gaps = end - first - 1;
      const slack = measure - (first === 0 ? indent : 0) - words - gaps * SPACE * size;
      if (gaps > 0 && slack < -gaps * SHRINK * size) break;
      const loose = end === count && slack >= 0;
      const give = gaps * (slack >= 0 ? STRETCH : SHRINK) * size;
      const ratio = loose ? 0 : give === 0 ? LONE_WORD : slack / give;
      const total = (best[first] ?? Infinity) + (1 + 100 * Math.abs(ratio) ** 3) ** 2;
      if (total >= (best[end] ?? Infinity)) continue;
      best[end] = total;
      from[end] = first;
      spaces[end] = SPACE * size + (loose || gaps === 0 ? 0 : slack / gaps);
    }
  }
  return { best, from, spaces };
}

function linesOf(galley: Galley, size: number, measure: number, indent: number): Line[] {
  const { from, spaces } = findBreaks(galley.widths, size, measure, indent);
  const lines: Line[] = [];
  for (let end = galley.words.length; end > 0; end = from[end] ?? 0) {
    const first = from[end] ?? 0;
    lines.push({ galley, first, end, indent: first === 0 ? indent : 0, space: spaces[end] ?? 0 });
  }
  return lines.reverse();
}

/**
 * Copyfitting: tries every size from the largest down, a tenth of a pixel at a time, and keeps the first at which
 * the story fits its columns. The scan is linear because the number of lines does not fall evenly with the size.
 */
export function setStory(story: readonly Galley[], form: Form): Setting {
  let sizesTried = 0;
  let setting: Setting | undefined;
  for (let size = form.largest; size >= form.smallest; size -= SIZE_STEP) {
    sizesTried += 1;
    const leading = size * LEADING;
    const lines = story.flatMap((galley, index) => linesOf(galley, size, form.measure, index === 0 ? 0 : size));
    const room = form.columns.reduce((sum, column) => sum + Math.floor(column.height / leading), 0);
    setting = { size, leading, lines, sizesTried, fits: lines.length <= room };
    if (setting.fits) break;
  }
  return setting ?? { size: form.largest, leading: form.largest, lines: [], sizesTried, fits: true };
}

/** Sets a headline in at most `rows` lines, at the largest size that fills the box. */
export function fitHeadline(
  words: readonly string[],
  widthOf: (text: string) => number,
  box: { readonly width: number; readonly height: number; readonly rows: number },
): { readonly size: number; readonly rows: readonly string[] } {
  let best = { size: 0, rows: [words.join(" ")] };
  for (let rows = 1; rows <= Math.min(box.rows, Math.max(1, words.length)); rows++) {
    const split = splitEvenly(words, rows, widthOf);
    const widest = Math.max(...split.map(widthOf), 0.001);
    const size = Math.min(box.width / widest, box.height / (rows * 0.98));
    if (size > best.size) best = { size, rows: split };
  }
  return best;
}

function splitEvenly(words: readonly string[], rows: number, widthOf: (text: string) => number): string[] {
  const target = widthOf(words.join(" ")) / rows;
  const out: string[] = [];
  let row: string[] = [];
  for (const word of words) {
    const over = widthOf([...row, word].join(" ")) - target;
    const under = target - widthOf(row.join(" "));
    if (row.length > 0 && out.length < rows - 1 && over > Math.max(0, under)) {
      out.push(row.join(" "));
      row = [];
    }
    row.push(word);
  }
  out.push(row.join(" "));
  return out;
}
