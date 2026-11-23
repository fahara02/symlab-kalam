import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { chromium } from "playwright";

// The binding in a real browser: a keystroke that lands while a derived re-render runs is painted at once when the
// re-render came through useKalamDerived (a transition React slices), and waits for the whole render when it came urgent.
const bundle = (await build({ entryPoints: [new URL("./browser/slow-render.jsx", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")], bundle: true, write: false,
  format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' }, logLevel: "warning" })).outputFiles[0].text;

async function keyDuringDerivedRender(mode) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<input id="key"><div id="root"></div>`);
    await page.addScriptTag({ content: bundle });
    await page.evaluate((m) => { window.mount(m); window.keys = []; new PerformanceObserver((list) => { for (const e of list.getEntries()) if (e.name === "keydown") window.keys.push(e.duration); }).observe({ type: "event", durationThreshold: 16 }); }, mode);
    await page.waitForTimeout(1500); // the first render is done
    await page.focus("#key");
    await page.evaluate(() => window.change());
    await page.waitForTimeout(120); // Kalam delivers after the paint and its 50 ms quiet gap; the slow render is now running
    await page.keyboard.press("a");
    await page.waitForTimeout(800);
    return Math.max(0, ...(await page.evaluate(() => window.keys)));
  } finally { await browser.close(); }
}

test("a key during a long derived re-render is not blocked: useKalamDerived delivers as a transition (an urgent render blocks it)", async () => {
  const urgent = await keyDuringDerivedRender("urgent"), binding = await keyDuringDerivedRender("binding");
  console.log(`KEY-DURING-RENDER urgent ${urgent} ms, binding ${binding} ms`);
  assert.ok(urgent > 100, `the control proves the render is long enough to block a key (urgent ${urgent} ms)`);
  assert.ok(binding <= 50, `the key paints within 50 ms through the binding (binding ${binding} ms, urgent ${urgent} ms)`);
});
