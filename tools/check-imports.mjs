/**
 * Checks the shape of the library's imports.
 *
 *   npm run check:imports
 *
 * 1. No import cycles: no two files may import each other, directly or through others
 *    (type imports count too).
 * 2. Layers import downwards only: see LAYERS below.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../src/", import.meta.url));
const LAYERS = [
  ["errors"],
  ["contracts"],
  ["scheduler", "snapshot"],
  ["validation", "store"],
  ["kalam"],
  ["react"],
  ["index"],
];
const IMPORT = /(?:^(?:import|export)[^;]*?from\s*|^import\s*|\bimport\(\s*)"(\.[^"]+)"/gms;

const files = typeScriptFiles(root);
const graph = new Map(files.map((file) => [file, importsOf(file)]));
const problems = [...cycleProblems(graph), ...layerProblems(graph)];

if (problems.length > 0) {
  console.error(`Import check failed:\n- ${problems.join("\n- ")}`);
  process.exitCode = 1;
} else {
  console.log(`Import check passed: ${files.length} files, no cycles, every layer imports downwards.`);
}

function typeScriptFiles(folder) {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (statSync(path).isDirectory()) return typeScriptFiles(path);
    return path.endsWith(".ts") ? [path] : [];
  });
}

function importsOf(file) {
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(IMPORT)].map(([, spec]) => normalize(join(dirname(file), spec.replace(/\.js$/, ".ts"))));
}

function groupOf(file) {
  const parts = relative(root, file).split(/[\\/]/);
  return parts[0].replace(/\.ts$/, "");
}

function levelOf(group) {
  return LAYERS.findIndex((level) => level.includes(group));
}

function layerProblems(imports) {
  const problems = new Set();
  for (const [file, targets] of imports) {
    for (const target of targets) {
      if (!graph.has(target)) continue;
      const from = groupOf(file);
      const to = groupOf(target);
      if (from === to) continue;
      if (levelOf(to) >= levelOf(from)) problems.add(`${from} imports ${to} (${relative(root, file)})`);
    }
  }
  return [...problems];
}

function cycleProblems(imports) {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const loops = [];
  let counter = 0;
  const visit = (file) => {
    index.set(file, counter);
    low.set(file, counter++);
    stack.push(file);
    onStack.add(file);
    for (const target of imports.get(file) ?? []) {
      if (!imports.has(target)) continue;
      if (!index.has(target)) {
        visit(target);
        low.set(file, Math.min(low.get(file), low.get(target)));
      } else if (onStack.has(target)) low.set(file, Math.min(low.get(file), index.get(target)));
    }
    if (low.get(file) !== index.get(file)) return;
    const loop = [];
    for (let member = stack.pop(); ; member = stack.pop()) {
      onStack.delete(member);
      loop.push(relative(root, member));
      if (member === file) break;
    }
    if (loop.length > 1) loops.push(`import cycle: ${loop.sort().join(" <-> ")}`);
  };
  for (const file of imports.keys()) if (!index.has(file)) visit(file);
  return loops;
}
