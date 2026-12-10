const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const splitCsv = (v = '') => String(v).split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
const toInt = (v, def, min = 0) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(min, n) : def;
};
const pad = (n) => String(n).padStart(2, '0');
const formatTimestamp = (d) =>
  `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const formatBytes = (b) =>
  b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(2)} KB` : `${(b / 1048576).toFixed(2)} MB`;
const tick = () => new Promise((r) => setTimeout(r, 0));
const debounce = (fn, ms) => {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
};

/** Longest shared directory of all files (case-insensitive), or '' if none. */
function commonDir(files) {
  if (!files.length) return '';
  const path = require('path');
  const split = files.map((f) => path.dirname(f).split(path.sep));
  let n = split[0].length;
  for (const parts of split) {
    let i = 0;
    while (i < n && i < parts.length && parts[i].toLowerCase() === split[0][i].toLowerCase()) i += 1;
    n = i;
  }
  if (n === 0) return '';
  const root = split[0].slice(0, n).join(path.sep);
  // path.join('C:') => 'C:.' on Windows; keep drive roots absolute.
  if (/^[a-zA-Z]:$/.test(root)) return root + path.sep;
  return root;
}

function createLimiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active += 1;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { active -= 1; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}

/** Like Promise.all(items.map(fn)) but with at most `limit` running; result order is preserved. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function countStats(text) {
  let lines = 1;
  let words = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 10) lines += 1;
    const space = c === 32 || c === 10 || c === 13 || c === 9;
    if (space) inWord = false;
    else if (!inWord) { inWord = true; words += 1; }
  }
  return { lines, words };
}

/**
 * Render relative file paths as an indented tree (tabs).
 * Folders first, then files, each sorted case-insensitively. Folders end with "/".
 * Single-child folder chains are collapsed ("backups/backup1/src_translation/")
 * so deep, narrow paths don't waste a line per level.
 */
function buildTree(relPaths, { collapse = true } = {}) {
  const root = { dirs: new Map(), files: [] };
  for (const rel of relPaths) {
    const parts = rel.split(/[\\/]/).filter(Boolean);
    const file = parts.pop();
    let node = root;
    for (const part of parts) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
    node.files.push(file);
  }

  const cmp = (a, b) => a.toLowerCase().localeCompare(b.toLowerCase());
  const out = [];

  const render = (node, depth) => {
    const indent = '\t'.repeat(depth);
    for (const name of [...node.dirs.keys()].sort(cmp)) {
      let label = name;
      let child = node.dirs.get(name);
      // Collapse chains: a dir whose only content is exactly one subdirectory.
      while (collapse && child.files.length === 0 && child.dirs.size === 1) {
        const [[nextName, nextChild]] = child.dirs;
        label += '/' + nextName;
        child = nextChild;
      }
      out.push(`${indent}${label}/`);
      render(child, depth + 1);
    }
    for (const file of node.files.sort(cmp)) out.push(`${indent}${file}`);
  };

  render(root, 0);
  return out;
}

module.exports = { escapeHtml, escapeRegex, splitCsv, toInt, formatTimestamp, formatBytes, tick, debounce, commonDir, createLimiter, mapLimit, countStats, buildTree };
