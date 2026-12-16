import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

// The binding in a real browser: a keystroke that lands while a derived re-render runs is painted at once when the
// re-render came through useKalamDerived (a transition React slices), and waits for the whole render when it came urgent.
const bundle = (
  await build({
    entryPoints: [new URL("./browser/slow-render.jsx", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning",
  })
).outputFiles[0].text;

async function keyDuringDerivedRender(mode) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<input id="key"><div id="root"></div>`);
    await page.addScriptTag({ content: bundle });
    await page.evaluate((m) => {
      window.mount(m);
      window.keys = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.name === "keydown") window.keys.push(e.duration);
      }).observe({ type: "event", durationThreshold: 16 });
    }, mode);
    await page.waitForTimeout(1500); // the first render is done
    await page.focus("#key");
    await page.evaluate(() => window.change());
    await page.waitForTimeout(120); // Kalam delivers after the paint and its 50 ms quiet gap; the slow render is now running
    await page.keyboard.press("a");
    await page.waitForTimeout(800);
    return Math.max(0, ...(await page.evaluate(() => window.keys)));
  } finally {
    await browser.close();
  }
}

test("a key during a long derived re-render is not blocked: useKalamDerived delivers as a transition (an urgent render blocks it)", async () => {
  const urgent = await keyDuringDerivedRender("urgent"),
    binding = await keyDuringDerivedRender("binding");
  console.log(`KEY-DURING-RENDER urgent ${urgent} ms, binding ${binding} ms`);
  assert.ok(urgent > 100, `the control proves the render is long enough to block a key (urgent ${urgent} ms)`);
  assert.ok(
    binding <= 50,
    `the key paints within 50 ms through the binding (binding ${binding} ms, urgent ${urgent} ms)`,
  );
});

async function draftDuringLiftRender(mode) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<input id="key"><div id="root"></div>`);
    await page.addScriptTag({ content: bundle });
    await page.evaluate((m) => {
      window.mountDraft(m);
      window.keys = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (e.name === "keydown") window.keys.push(e.duration);
      }).observe({ type: "event", durationThreshold: 16 });
    }, mode);
    await page.waitForTimeout(1500);
    await page.focus("#key");
    await page.evaluate(() => window.change());
    await page.waitForTimeout(120); // the lift is delivered; its slow render (a transition) is running
    await page.keyboard.press("a");
    // In the same window: the doctor types once more (lifted as a transition), the host is drawn urgently, and saves.
    const save = await page.evaluate(
      (m) =>
        new Promise((resolve) => {
          window.change();
          setTimeout(() => resolve(window.urgentDrawThenSave(m)), 70);
        }),
      mode,
    );
    await page.waitForTimeout(800);
    return { key: Math.max(0, ...(await page.evaluate(() => window.keys))), ...save };
  } finally {
    await browser.close();
  }
}

test("the draft store: a key during a long lift render paints at once, and a save in that window reads the last keystroke (a mirrored ref tears)", async () => {
  const store = await draftDuringLiftRender("store"),
    mirror = await draftDuringLiftRender("mirror");
  console.log(
    `DRAFT-DURING-LIFT store key ${store.key} ms saved ${store.saved}/${store.typed}; mirror saved ${mirror.saved}/${mirror.typed}`,
  );
  assert.ok(
    mirror.saved < mirror.typed,
    `the control proves the window: a mirrored ref read after an urgent draw is stale (${mirror.saved}/${mirror.typed})`,
  );
  assert.equal(store.saved, store.typed, "the save reads the last keystroke from the store");
  assert.ok(store.key <= 50, `the key paints within 50 ms during the lift's render (${store.key} ms)`);
});

test("useKalamValue: a flush mid-transition reaches React urgently and draws the new value", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<div id="root"></div>`);
    await page.addScriptTag({ content: bundle });
    await page.evaluate(() => window.mountFlushValue());
    await page.waitForTimeout(800); // the initial slow render (60 children of 4 ms) is done
    const value = await page.evaluate(
      () =>
        new Promise((resolve) => {
          window.changeFlush();
          setTimeout(() => {
            resolve(window.flushValueAndRead());
          }, 120);
        }),
    );
    assert.equal(value, "b");
  } finally {
    await browser.close();
  }
});

test("slices: a change to one field redraws only that field's component, never the shell or the other fields", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<div id="root"></div>`);
    await page.addScriptTag({ content: bundle });
    await page.evaluate(() => window.mountSlices());
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => ({ ...window.renders }));
    await page.evaluate(() => window.typeAdvice("rest well"));
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({ ...window.renders }));
    const delta = Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));
    console.log(`SLICE-RENDERS ${JSON.stringify(delta)}`);
    assert.deepEqual(delta, { shell: 0, advice: 1, complaints: 0, lineA: 0 });
  } finally {
    await browser.close();
  }
});
