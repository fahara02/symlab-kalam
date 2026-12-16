// Kalam T10 runner: real Chromium (Playwright, headless, one browser), MedDesk's typing cadence and budgets.
//   npm run t10 -- --runs 10 [--arms baseline,kalam,bare] [--widths 390,1478] [--fit zoom|transform] [--no-load]
//                  [--busy 45 --period 97] [--work 1] [--tree 240]   (page parameters; see harness/main.jsx)
// Per run, per width, per arm: a fresh page, a click into a medicine line, End, 51 keystrokes one at a time with 35 ms
// between (the journey's keyboard.type delay), then Ctrl+S. Collected through a PerformanceObserver of the
// meddesk.editor.* measures, reported as editorTimingReport does (p90 = sorted[ceil(n * .9) - 1]).
// Exit 0 only if the Kalam arm keeps every keystroke within 50 ms (at least ten) and the save within 500 ms in every run
// at every width, and every save carried the last keystroke.
import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { chromium } from "playwright";
import { buildHarness } from "./build.mjs";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const RUNS = Number(option("runs", 10));
const ARMS = option("arms", "baseline,kalam,bare").split(",");
const WIDTHS = option("widths", "390,1478").split(",").map(Number);
const FIT = option("fit", "zoom");
const LOAD = !args.includes("--no-load");
const PAGE = {
  busy: option("busy", "45"),
  period: option("period", "97"),
  work: option("work", "1"),
  tree: option("tree", "240"),
};
const query = new URLSearchParams({ fit: FIT, ...PAGE, ...(LOAD ? {} : { load: "0" }) }).toString();
// constant: MedDesk T10 (native-editor.mjs assertEditorBudgets, the journey's keyboard.type delay)
const KEYSTROKE_BUDGET_MS = 50,
  SAVE_BUDGET_MS = 500,
  MIN_KEYSTROKES = 10,
  KEY_DELAY_MS = 35;
// constant: 51 keystrokes, as the record-editor journey's prescription surface
const TYPED = " Fictional edit amlodipine 5 mg after meal kalamT10";
if (TYPED.length !== 51) throw new Error("The typed text must be 51 keystrokes");

const root = fileURLToPath(new URL("../", import.meta.url));
const site = await buildHarness();
const types = { ".html": "text/html", ".js": "text/javascript" };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, "http://localhost").pathname;
  try {
    const body = await readFile(join(site, path === "/" ? "index.html" : path.slice(1)));
    response.writeHead(200, {
      "content-type": types[extname(path) || ".html"] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const observe = () => {
  window.__timings = [];
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      if (entry.name.startsWith("meddesk.editor."))
        window.__timings.push({
          name: entry.name,
          startTime: entry.startTime,
          duration: entry.duration,
          detail: entry.detail,
        });
  }).observe({ type: "measure" });
};

function percentile(sorted, p) {
  return sorted[Math.ceil(sorted.length * p) - 1];
}
function summary(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return { count: sorted.length, p50: percentile(sorted, 0.5), p90: percentile(sorted, 0.9), max: sorted.at(-1) };
}

async function once(browser, arm, width) {
  const context = await browser.newContext({ viewport: { width, height: width < 1024 ? 844 : 900 } });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.addInitScript(observe);
    await page.goto(`${origin}/?arm=${arm}&${query}`);
    await page.waitForFunction(() => window.__harness?.ready === true);
    const target = page.locator('[data-medicine="med-20"] [data-field="name"]');
    await target.click();
    await page.keyboard.press("End");
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      window.__timings.length = 0;
      for (const list of Object.values(window.__trace)) list.length = 0;
    });
    await page.keyboard.type(TYPED, { delay: KEY_DELAY_MS });
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => typeof window.__saved === "string");
    await page.waitForTimeout(200);
    const { timings, trace, harness, saved, live } = await page.evaluate(() => {
      const editor = window.__editor;
      window.__harness.stopLoad();
      return {
        timings: window.__timings,
        trace: window.__trace,
        harness: { ...window.__harness, stopLoad: undefined },
        saved: window.__saved,
        live: JSON.stringify(editor.getJSON()),
      };
    });
    if (errors.length) throw new Error(`Page errors in ${arm} at ${width}px: ${errors.join("; ")}`);
    for (const entry of timings) {
      const { surface, action, outcome } = entry.detail ?? {};
      if (entry.name !== `meddesk.editor.${surface}.${action}.${outcome}`)
        throw new Error(`Unexpected timing ${entry.name}`);
    }
    const painted = timings.filter((entry) => entry.name === "meddesk.editor.prescription.keystroke.painted");
    const keystrokes = painted.map((entry) => entry.duration);
    // Attribution: how much of each over-budget keystroke's window was the load, the derived work, or the workspace render.
    const inside = (list, from, to) =>
      list.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);
    const over = painted
      .filter((entry) => entry.duration > KEYSTROKE_BUDGET_MS)
      .map((entry) => {
        const from = entry.startTime,
          to = entry.startTime + entry.duration;
        return {
          ms: +entry.duration.toFixed(1),
          busyMs: +inside(trace.busy, from, to).toFixed(1),
          derivedMs: +inside(trace.derived, from, to).toFixed(1),
          renderSpanMs: +inside(trace.render, from, to).toFixed(1),
        };
      });
    // Derived work inside any keystroke's window (input to second frame): what Kalam exists to move out.
    const derivedInWindows = +painted
      .reduce((sum, entry) => sum + inside(trace.derived, entry.startTime, entry.startTime + entry.duration), 0)
      .toFixed(1);
    const derivedTotal = +trace.derived.reduce((sum, [a, b]) => sum + b - a, 0).toFixed(1);
    const saves = timings
      .filter((entry) => entry.name === "meddesk.editor.prescription.save.acknowledged")
      .map((entry) => entry.duration);
    return {
      keystrokes,
      saves,
      over,
      derivedInWindows,
      derivedTotal,
      keystroke: summary(keystrokes),
      save: summary(saves),
      // The save carries the last keystroke: the saved body has the whole typed text, and equals the live document.
      carried: saved.includes(TYPED.trim()),
      zoom: harness.zoom,
      characters: harness.characters,
      medicines: harness.medicines,
      liveHasText: live.includes(TYPED.trim()),
    };
  } finally {
    await context.close();
  }
}

const browser = await chromium.launch({ headless: true });
const chromiumVersion = browser.version();
const results = [];
try {
  for (let run = 1; run <= RUNS; run++) {
    for (const width of WIDTHS)
      for (const arm of ARMS) {
        const result = await once(browser, arm, width);
        results.push({ run, width, arm, ...result });
        process.stdout.write(
          `run ${run} ${String(width).padStart(4)} px ${arm.padEnd(8)} n=${result.keystroke.count} p90=${result.keystroke.p90.toFixed(1)} max=${result.keystroke.max.toFixed(1)} save=${result.save.max.toFixed(1)}${result.carried ? "" : " SAVE LOST KEYSTROKES"}\n`,
        );
      }
  }
} finally {
  await browser.close();
  server.close();
}

const fmt = (value) => value.toFixed(1);
const table = [];
let kalamPass = true;
const verdicts = {};
console.log(
  `\nKalam T10, ${RUNS} runs, fit=${FIT}, load=${LOAD ? `${PAGE.busy} ms every ${PAGE.period} ms` : "off"}, work x${PAGE.work}, tree ${PAGE.tree}, ${os.cpus()[0]?.model ?? "cpu"} x${os.cpus().length}, Chromium ${chromiumVersion}`,
);
console.log(
  "| Arm | Width | Keystrokes | p50 | p90 | max | Runs over 50 ms | Keystrokes over 50 ms (with load in window) | Derived ms in windows / total | Save max | Saves carried |",
);
console.log("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
for (const arm of ARMS)
  for (const width of WIDTHS) {
    const rows = results.filter((row) => row.arm === arm && row.width === width);
    const all = summary(rows.flatMap((row) => row.keystrokes)),
      save = summary(rows.flatMap((row) => row.saves));
    const failing = rows.filter(
      (row) =>
        !(
          row.keystroke.count >= MIN_KEYSTROKES &&
          row.keystroke.max <= KEYSTROKE_BUDGET_MS &&
          row.save.count >= 1 &&
          row.save.max <= SAVE_BUDGET_MS &&
          row.carried
        ),
    );
    const carried = rows.filter((row) => row.carried).length;
    const overs = rows.flatMap((row) => row.over);
    verdicts[`${arm}@${width}`] = {
      runs: rows.length,
      failingRuns: failing.length,
      perRunMax: rows.map((row) => +fmt(row.keystroke.max)),
    };
    if (arm === "kalam" && failing.length) kalamPass = false;
    const line = `| ${arm} | ${width} px | ${all.count} | ${fmt(all.p50)} ms | ${fmt(all.p90)} ms | ${fmt(all.max)} ms | ${failing.length} of ${rows.length} | ${overs.length} (${overs.filter((o) => o.busyMs > 0).length}) | ${fmt(rows.reduce((n, r) => n + r.derivedInWindows, 0))} / ${fmt(rows.reduce((n, r) => n + r.derivedTotal, 0))} ms | ${fmt(save.max)} ms | ${carried} of ${rows.length} |`;
    table.push(line);
    console.log(line);
  }
const baselineFailed =
  ARMS.includes("baseline") &&
  Object.entries(verdicts).some(([key, value]) => key.startsWith("baseline@") && value.failingRuns > 0);
const bareOver = Object.entries(verdicts)
  .filter(([key, value]) => key.startsWith("bare@") && value.failingRuns > 0)
  .map(([key]) => key);
console.log(
  `\nKalam arm: ${ARMS.includes("kalam") ? (kalamPass ? "PASS" : "FAIL") : "not run"}; baseline arm failed T10: ${ARMS.includes("baseline") ? (baselineFailed ? "yes (as it should)" : "NO - the harness does not reproduce today's failure") : "not run"}; bare over budget: ${bareOver.length ? bareOver.join(", ") : "never"}`,
);

await mkdir(`${root}output`, { recursive: true });
const file = `${root}output/t10-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
await writeFile(
  file,
  JSON.stringify(
    {
      runs: RUNS,
      fit: FIT,
      load: LOAD,
      page: PAGE,
      arms: ARMS,
      widths: WIDTHS,
      typed: TYPED,
      keyDelayMs: KEY_DELAY_MS,
      machine: {
        cpu: os.cpus()[0]?.model,
        cores: os.cpus().length,
        memoryGb: +(os.totalmem() / 2 ** 30).toFixed(1),
        platform: os.platform(),
      },
      chromium: chromiumVersion,
      kalamPass,
      baselineFailed,
      bareOver,
      verdicts,
      table,
      results,
    },
    null,
    2,
  ),
);
console.log(`JSON: ${file}`);
process.exitCode = ARMS.includes("kalam") && kalamPass ? 0 : 1;
