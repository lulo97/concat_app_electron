const fs = require('fs').promises;
const path = require('path');
const state = require('./state');
const { BINARY_EXTS, NOISE_MAP } = require('./constants');
const { getFilterContext, fileMatchesIncludes, isExcluded } = require('./filters');
const { readSearchSpec, fileMatches } = require('./matchers');
const { createLimiter, mapLimit } = require('./utils');

const limitReaddir = createLimiter(32);
const readDir = (dir) => limitReaddir(async () => {
  try { return await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
});

/** Parallel recursive walk. Order is identical to the old sequential walk. Symlinks skipped. */
async function collectFiles(dir, ctx, signal) {
  if (signal?.aborted) return [];
  const entries = await readDir(dir);
  const parts = await Promise.all(entries.map(async (entry) => {
    if (signal?.aborted || entry.isSymbolicLink()) return [];
    const fullPath = path.join(dir, entry.name);
    if (isExcluded(fullPath, entry.name, ctx)) return [];
    if (entry.isDirectory()) return collectFiles(fullPath, ctx, signal);
    return entry.isFile() ? [fullPath] : [];
  }));
  return parts.flat();
}

async function scanNoise(dirs, signal) {
  const found = new Set();
  const visit = async (dir, depth) => {
    if (signal?.aborted || depth > 3) return;
    const entries = await readDir(dir);
    await Promise.all(entries.map(async (entry) => {
      if (signal?.aborted) return;
      const canonical = NOISE_MAP.get(entry.name.toLowerCase());
      if (canonical) { found.add(canonical); return; }
      if (entry.isDirectory() && !entry.isSymbolicLink()) await visit(path.join(dir, entry.name), depth + 1);
    }));
  };
  await Promise.all(dirs.map((dir) => visit(dir, 0)));
  return found;
}

/** Only ONE matching file per extension is needed, so stop searching an extension once it hits. */
async function scanExtensions(dirs, signal) {
  const ctx = getFilterContext();
  const spec = readSearchSpec();
  const byExt = new Map();

  const lists = await Promise.all(dirs.map((dir) => collectFiles(dir, ctx, signal)));
  for (const fullPath of lists.flat()) {
    const ext = path.extname(fullPath).toLowerCase();
    if (!ext || BINARY_EXTS.has(ext) || !fileMatchesIncludes(fullPath, ctx.includes)) continue;
    if (!byExt.has(ext)) byExt.set(ext, []);
    byExt.get(ext).push(fullPath);
  }
  if (!spec.matchers.length) return new Set(byExt.keys());

  const extensions = new Set();
  await mapLimit([...byExt], 8, async ([ext, paths]) => {
    for (const p of paths) {
      if (signal?.aborted) return;
      if (await fileMatches(p, spec, signal)) { extensions.add(ext); return; }
    }
  });
  return extensions;
}

/** extFilter (optional RegExp) is applied BEFORE the expensive content search. */
async function getFiles(signal, onStatus, extFilter) {
  const ctx = getFilterContext();
  const seen = new Set();
  const files = [];

  const enabled = state.folders.filter((f) => f.enabled);
  const lists = await Promise.all(enabled.map((f) => collectFiles(f.path, ctx, signal)));
  if (signal?.aborted) return [];

  for (const fullPath of lists.flat()) {
    const ext = path.extname(fullPath).toLowerCase();
    if (BINARY_EXTS.has(ext) || state.excludedTypes.has(ext)) continue;
    if (extFilter && !extFilter.test(fullPath)) continue;
    if (!fileMatchesIncludes(fullPath, ctx.includes)) continue;
    const normalized = path.resolve(fullPath).toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    files.push(fullPath);
  }

  const spec = readSearchSpec();
  if (!spec.matchers.length) return files;

  let done = 0;
  const flags = await mapLimit(files, 16, async (file) => {
    if (signal?.aborted) return false;
    const ok = await fileMatches(file, spec, signal);
    done += 1;
    if (done % 50 === 0) onStatus?.(`Searching contents... ${done}/${files.length}`);
    return ok;
  });
  if (signal?.aborted) return [];
  return files.filter((_, i) => flags[i]);
}

module.exports = { scanNoise, scanExtensions, getFiles };
