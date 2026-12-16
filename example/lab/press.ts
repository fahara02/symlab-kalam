/** Three editions of one story, set and drawn on canvas. Each edition is one derived subscriber. */
import { fitHeadline, galleyOf, setStory, type Column, type Galley, type Setting } from "./typeset.js";

/** The story as every edition reads it: a headline and paragraphs of measured words. */
export interface Story {
  readonly headline: readonly string[];
  readonly galleys: readonly Galley[];
  readonly text: string;
}

/** What one run of one press did. */
export interface PressRun {
  readonly size: number;
  readonly lines: number;
  readonly sizesTried: number;
  readonly fits: boolean;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The layout of one edition, in page units. */
export interface EditionPlan {
  readonly width: number;
  readonly height: number;
  readonly plate: { readonly size: number; readonly y: number; readonly ruleY: number };
  readonly headline: Box & { readonly rows: number };
  readonly photo: Box;
  /** Baseline of the photo's caption, or 0 for none. */
  readonly caption: number;
  readonly measure: number;
  readonly columns: readonly Column[];
  readonly largest: number;
  readonly smallest: number;
}

const INK = "#17191a";
const PAPER = "#ebeae4";
const TITLE = "The Holm Quay Courier";

const BROADSHEET: EditionPlan = {
  width: 620,
  height: 800,
  plate: { size: 50, y: 58, ruleY: 74 },
  headline: { x: 24, y: 100, width: 572, height: 182, rows: 2 },
  photo: { x: 221, y: 296, width: 375, height: 200 },
  caption: 510,
  measure: 178,
  columns: [
    { x: 24, y: 294, height: 486 },
    { x: 221, y: 526, height: 254 },
    { x: 418, y: 526, height: 254 },
  ],
  largest: 17,
  smallest: 6,
};

const TABLOID: EditionPlan = {
  width: 300,
  height: 400,
  plate: { size: 19, y: 24, ruleY: 32 },
  headline: { x: 12, y: 40, width: 276, height: 128, rows: 3 },
  photo: { x: 12, y: 176, width: 276, height: 84 },
  caption: 0,
  measure: 132,
  columns: [
    { x: 12, y: 268, height: 124 },
    { x: 156, y: 268, height: 124 },
  ],
  largest: 12,
  smallest: 3.5,
};

const POCKET: EditionPlan = {
  width: 220,
  height: 400,
  plate: { size: 15, y: 22, ruleY: 29 },
  headline: { x: 12, y: 36, width: 196, height: 62, rows: 2 },
  photo: { x: 12, y: 104, width: 196, height: 62 },
  caption: 0,
  measure: 196,
  columns: [{ x: 12, y: 174, height: 216 }],
  largest: 12,
  smallest: 3.5,
};

/** The three editions, in the order their presses run. */
export const EDITIONS = [BROADSHEET, TABLOID, POCKET] as const;

const ruler = document.createElement("canvas").getContext("2d");
const bodyWidths = new Map<string, number>();

function measureAt(font: string, text: string): number {
  if (!ruler) return text.length * 0.45;
  ruler.font = `100px ${font}`;
  return ruler.measureText(text).width / 100;
}

function bodyWidth(word: string): number {
  let width = bodyWidths.get(word);
  if (width === undefined) {
    width = measureAt("Newsreader", word);
    bodyWidths.set(word, width);
  }
  return width;
}

/** Fonts arrive after the first measurements: forgets the widths of their stand-ins. */
export function forgetWidths(): void {
  bodyWidths.clear();
}

/** Splits a document's blocks into the headline and measured paragraphs. */
export function storyOf(blocks: readonly string[]): Story {
  const [headline = "", ...paragraphs] = blocks;
  return {
    headline: headline.split(/\s+/).filter(Boolean),
    galleys: paragraphs.filter((text) => text.trim()).map((text) => galleyOf(text, bodyWidth)),
    text: blocks.join("\n"),
  };
}

function freshPaper(canvas: HTMLCanvasElement, plan: EditionPlan): CanvasRenderingContext2D | null {
  const ratio = Math.max(1.5, Math.min(window.devicePixelRatio || 1, 2)) * 1.25;
  const width = Math.round(plan.width * ratio);
  const height = Math.round(plan.height * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.fillStyle = PAPER;
  context.fillRect(0, 0, plan.width, plan.height);
  context.fillStyle = INK;
  context.strokeStyle = INK;
  return context;
}

function drawPlate(context: CanvasRenderingContext2D, plan: EditionPlan): void {
  const large = plan.caption > 0;
  const right = plan.width - plan.headline.x;
  context.textAlign = "center";
  context.font = `600 ${plan.plate.size}px Newsreader`;
  context.fillText(TITLE, plan.width / 2, plan.plate.y);
  context.lineWidth = large ? 1 : 0.6;
  context.beginPath();
  for (const y of large ? [plan.plate.ruleY, plan.plate.ruleY + 18] : [plan.plate.ruleY]) {
    context.moveTo(plan.headline.x, y);
    context.lineTo(right, y);
  }
  context.stroke();
  if (large) {
    const now = new Date().toLocaleTimeString([], { hour12: false });
    context.font = "italic 11.5px Newsreader";
    context.textAlign = "left";
    context.fillText("Late edition", plan.headline.x, plan.plate.ruleY + 13);
    context.textAlign = "right";
    context.fillText(`Set at ${now}`, right, plan.plate.ruleY + 13);
  }
  context.textAlign = "left";
}

function drawHeadline(context: CanvasRenderingContext2D, plan: EditionPlan, words: readonly string[]): void {
  const upper = words.map((word) => word.toUpperCase());
  const { size, rows } = fitHeadline(upper, (text) => measureAt('"League Gothic"', text), plan.headline);
  context.font = `${size}px "League Gothic"`;
  const top = plan.headline.y + (plan.headline.height - rows.length * size * 0.94) / 2;
  rows.forEach((row, index) => {
    context.fillText(row, plan.headline.x, top + size * 0.84 + index * size * 0.94);
  });
}

/** Whether a point is on a clock hand at `degrees` from twelve. */
function onHand(dx: number, dy: number, hand: { degrees: number; length: number; thick: number }): boolean {
  const turn = (hand.degrees * Math.PI) / 180;
  const along = dx * Math.sin(turn) - dy * Math.cos(turn);
  const across = dx * Math.cos(turn) + dy * Math.sin(turn);
  return along > -0.02 && along < hand.length && Math.abs(across) < hand.thick;
}

/** Brightness (0 to 1) inside the clock face, at a distance from its centre. */
function clockFace(dx: number, dy: number, radius: number): number {
  const hour = onHand(dx, dy, { degrees: 125.5, length: 0.1, thick: 0.011 });
  const minute = onHand(dx, dy, { degrees: 66, length: 0.155, thick: 0.007 });
  if (hour || minute || radius < 0.014) return 0.04;
  const spoke = ((Math.atan2(dy, dx) / Math.PI) * 6 + 12) % 1;
  const tick = radius > 0.145 && radius < 0.17 && (spoke < 0.12 || spoke > 0.88);
  return tick ? 0.08 : 0.97 - radius * 0.6;
}

/** Brightness of the photograph at a point: the customs house clock, stopped at 4.11. */
function photograph(x: number, y: number): number {
  const dx = x - 0.62;
  const dy = (y - 0.46) * 0.57;
  const radius = Math.hypot(dx, dy);
  if (radius < 0.185) return clockFace(dx, dy, radius);
  if (radius < 0.205) return 0.1;
  if (Math.abs(dx) < 0.25) return 0.34 + (dx + 0.25) * 0.34 - (Math.floor(y * 13) % 2 ? 0.05 : 0);
  const roofs = 0.82 - 0.1 * Math.abs(Math.sin(x * 21)) - 0.05 * Math.sin(x * 7);
  if (y > roofs) return 0.12 + 0.1 * x;
  return 0.9 - y * 0.46 + 0.07 * Math.sin(x * 9 + y * 14);
}

const plates = new Map<EditionPlan, Path2D>();

/** The photograph as a halftone plate, etched once: darker means larger dots. */
function etch(plan: EditionPlan): Path2D {
  const { x, y, width, height } = plan.photo;
  const plate = new Path2D();
  const pitch = plan.caption ? 3.3 : 2.5;
  const crop = height / width / 0.57;
  for (let row = 0; row * pitch < height; row++) {
    for (let px = row % 2 ? pitch / 2 : 0; px < width; px += pitch) {
      const py = row * pitch;
      const light = photograph(px / width, 0.46 + (py / height - 0.46) * crop);
      const radius = Math.sqrt(1 - light) * pitch * 0.66;
      if (radius < 0.2) continue;
      plate.moveTo(x + px + radius, y + py);
      plate.arc(x + px, y + py, radius, 0, Math.PI * 2);
    }
  }
  return plate;
}

function drawPhoto(context: CanvasRenderingContext2D, plan: EditionPlan): void {
  const plate = plates.get(plan) ?? etch(plan);
  plates.set(plan, plate);
  context.fill(plate);
  if (!plan.caption) return;
  context.font = "italic 11px Newsreader";
  context.fillText("The customs house clock at 4.11, where it stayed.", plan.photo.x, plan.caption);
}

function drawStory(context: CanvasRenderingContext2D, plan: EditionPlan, setting: Setting): void {
  context.font = `${setting.size}px Newsreader`;
  const waiting = setting.lines[Symbol.iterator]();
  for (const column of plan.columns) {
    const room = Math.floor(column.height / setting.leading);
    for (let row = 0; row < room; row++) {
      const line = waiting.next().value;
      if (!line) return;
      let x = column.x + line.indent;
      const y = column.y + setting.size * 0.8 + row * setting.leading;
      for (let index = line.first; index < line.end; index++) {
        context.fillText(line.galley.words[index] ?? "", x, y);
        x += (line.galley.widths[index] ?? 0) * setting.size + line.space;
      }
    }
  }
}

/** Sets and prints one edition. */
export function runPress(canvas: HTMLCanvasElement, plan: EditionPlan, story: Story): PressRun {
  const setting = setStory(story.galleys, plan);
  const context = freshPaper(canvas, plan);
  if (context) {
    drawPlate(context, plan);
    drawHeadline(context, plan, story.headline);
    drawPhoto(context, plan);
    drawStory(context, plan, setting);
  }
  return { size: setting.size, lines: setting.lines.length, sizesTried: setting.sizesTried, fits: setting.fits };
}
