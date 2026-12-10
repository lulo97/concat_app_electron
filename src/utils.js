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

module.exports = { escapeHtml, escapeRegex, splitCsv, toInt, formatTimestamp, formatBytes, tick, debounce, commonDir };
