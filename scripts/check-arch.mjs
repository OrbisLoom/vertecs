#!/usr/bin/env node
/**
 * Vertecs Internal Architecture Guard (`npm run check:arch`).
 *
 * Enforces the invariants codified in `vertecs/docs/architecture.md`:
 *  1. Pure headless modules never import `three`.
 *  2. `src/core/` never depends on sibling engine subsystems (only `utils/`).
 *  3. `src/audio/` stays strictly decoupled from `scene/`, `renderer/`, `ui/`, and `three`.
 *  4. `src/runtime/` stays strictly decoupled from `renderer/`.
 *  5. No relative imports escape `vertecs/src/` into downstream game repositories.
 *  6. ZERO module-level dependency cycles of ANY length (Tarjan SCC = 0, strict DAG, zero allowlist).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, '../src');

/** Pure headless modules that must never import `three`. */
const HEADLESS_NO_THREE = new Set([
  'core',
  'app',
  'actor',
  'math',
  'utils',
  'modifiers',
  'physics',
  'environment',
  'time',
  'world',
  'storage',
  'save',
  'audio',
  'replay',
  'runtime',
  'jsx',
]);

/** Allowed external module imports from `src/core/`. */
const CORE_ALLOWED_DEPS = new Set(['utils']);

/** Forbidden targets for `src/audio/` (keeps audio decoupled from scene/render/UI). */
const AUDIO_FORBIDDEN_DEPS = new Set(['scene', 'renderer', 'ui']);

/** Forbidden targets for `src/runtime/` (keeps headless sim/render bridge decoupled from Three renderer). */
const RUNTIME_FORBIDDEN_DEPS = new Set(['renderer', 'ui']);

function walkSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkSourceFiles(full));
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) out.push(full);
  }
  return out;
}

/** Tarjan's Strongly Connected Components algorithm — detects ALL cycles of length >= 2. */
function findModuleSccs(modEdges) {
  let idx = 0;
  const index = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const sccs = [];

  function strongconnect(v) {
    index.set(v, idx);
    lowlink.set(v, idx);
    idx++;
    stack.push(v);
    onStack.add(v);

    for (const w of modEdges.get(v) ?? []) {
      if (!index.has(w)) {
        strongconnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), index.get(w)));
      }
    }

    if (lowlink.get(v) === index.get(v)) {
      const scc = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        scc.push(w);
      } while (w !== v);
      if (scc.length > 1) sccs.push(scc.sort());
    }
  }

  for (const mod of [...modEdges.keys()].sort()) {
    if (!index.has(mod)) strongconnect(mod);
  }
  return sccs;
}

function run() {
  const files = walkSourceFiles(SRC_ROOT);
  const violations = [];
  const modEdges = new Map();
  const edgeSamples = new Map();

  for (const file of files) {
    const rel = path.relative(SRC_ROOT, file).replace(/\\/g, '/');
    const parts = rel.split('/');
    const mod = parts.length > 1 ? parts[0] : '<root>';
    if (mod !== '<root>' && !modEdges.has(mod)) modEdges.set(mod, new Set());

    const src = fs.readFileSync(file, 'utf8');
    const stripped = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '');
    const re = /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
    let m;
    while ((m = re.exec(stripped))) {
      const spec = m[1];

      // Rule 1: Headless modules never import `three`
      if (HEADLESS_NO_THREE.has(mod) && /^three($|\/)/.test(spec)) {
        violations.push(`[headless-no-three] ${rel} imports "${spec}"`);
      }

      // Rule 5: Relative imports must stay inside `vertecs/src/`
      if (spec.startsWith('.')) {
        const resolved = path.resolve(path.dirname(file), spec);
        const relTarget = path.relative(SRC_ROOT, resolved).replace(/\\/g, '/');
        if (relTarget.startsWith('..')) {
          violations.push(`[no-escape] ${rel} escapes vertecs/src via "${spec}"`);
          continue;
        }
        const targetParts = relTarget.split('/');
        const isDirImport = targetParts.length === 1 && fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
        const targetMod = (targetParts.length > 1 || isDirImport) ? targetParts[0] : '<root>';
        if (targetMod === mod || mod === '<root>' || targetMod === '<root>') continue;

        if (!modEdges.has(targetMod)) modEdges.set(targetMod, new Set());
        modEdges.get(mod).add(targetMod);
        const edgeKey = `${mod}->${targetMod}`;
        if (!edgeSamples.has(edgeKey)) edgeSamples.set(edgeKey, `${rel} -> ${relTarget}`);

        // Rule 2: `src/core/` purity
        if (mod === 'core' && !CORE_ALLOWED_DEPS.has(targetMod)) {
          violations.push(`[core-purity] ${rel} imports forbidden module "${targetMod}" (${relTarget})`);
        }

        // Rule 3: `src/audio/` isolation
        if (mod === 'audio' && AUDIO_FORBIDDEN_DEPS.has(targetMod)) {
          violations.push(`[audio-isolation] ${rel} imports forbidden module "${targetMod}" (${relTarget})`);
        }

        // Rule 4: `src/runtime/` isolation
        if (mod === 'runtime' && RUNTIME_FORBIDDEN_DEPS.has(targetMod)) {
          violations.push(`[runtime-isolation] ${rel} imports forbidden module "${targetMod}" (${relTarget})`);
        }
      }
    }
  }

  // Rule 6: Strict DAG — ZERO Strongly Connected Components (size > 1)
  const sccs = findModuleSccs(modEdges);
  for (const scc of sccs) {
    const sccSet = new Set(scc);
    const sampleLines = [];
    for (const a of scc) {
      for (const b of modEdges.get(a) ?? []) {
        if (sccSet.has(b)) sampleLines.push(`    ${a} -> ${b} (${edgeSamples.get(`${a}->${b}`)})`);
      }
    }
    violations.push(`[strict-dag] Strongly connected cycle detected: [${scc.join(' <-> ')}]\n${sampleLines.join('\n')}`);
  }

  if (violations.length > 0) {
    console.error(`\n[vertecs check:arch] FAILED with ${violations.length} violation(s):\n`);
    for (const v of violations) console.error(`  - ${v}`);
    console.error('');
    process.exit(1);
  }

  console.log(
    `[vertecs check:arch] OK — ${files.length} files, ${modEdges.size} modules, strict DAG (0 SCCs, 0 allowlist).`,
  );
}

run();
