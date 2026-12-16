// Bundles the harness page into output/harness (esbuild). Kalam comes from the built dist, so run `npm run build` first.
import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
export const site = `${root}output/harness`;

export async function buildHarness() {
  await mkdir(site, { recursive: true });
  await build({
    entryPoints: [`${root}harness/main.jsx`],
    outfile: `${site}/main.js`,
    bundle: true,
    format: "esm",
    jsx: "automatic",
    minify: true,
    sourcemap: false,
    target: "chrome120",
    logLevel: "warning",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  await copyFile(`${root}harness/index.html`, `${site}/index.html`);
  return site;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) console.log(await buildHarness());
