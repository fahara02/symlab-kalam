/**
 * Bundles the Kalam lab (The Late Edition) into example/lab/app.js for GitHub Pages.
 *
 *   npm run lab:build
 *
 * Kalam comes from the built dist/ modules; the brand logo is copied beside the page.
 */
import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const lab = `${root}example/lab/`;

await mkdir(`${lab}assets`, { recursive: true });
await copyFile(`${root}assets/logo.png`, `${lab}assets/logo.png`);
await build({
  entryPoints: [`${lab}main.ts`],
  outfile: `${lab}app.js`,
  bundle: true,
  minify: true,
  format: "esm",
  sourcemap: true,
  target: "es2022",
  logLevel: "info",
});
console.log(`Kalam lab built at ${lab}`);
