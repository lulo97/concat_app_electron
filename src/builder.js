const $ = window.jQuery;
const fs = require('fs').promises;
const path = require('path');
const { ipcRenderer } = require('electron');
const { readSearchSpec } = require('./matchers');
const { extractRelevant } = require('./extractor');
const { setProgress, updateConflictUI } = require('./ui');
const { LARGE_FILE_BYTES } = require('./constants');
const { splitCsv, toInt, tick, mapLimit } = require('./utils');

function readExtractOptions() {
  return {
    mode: $('#extractMode').val(),
    context: toInt($('#ctxLines').val(), 10),
    smallFile: toInt($('#smallFile').val(), 150),
    keepHead: toInt($('#keepHead').val(), 0),
    lineNumbers: $('#lineNumbers').prop('checked'),
  };
}

function addToManualExcludes(name) {
  const current = splitCsv($('#excludeInput').val());
  if (!current.some((value) => value.toLowerCase() === name.toLowerCase())) {
    current.push(name);
    $('#excludeInput').val(current.join(', '));
    updateConflictUI();
  }
}

/** Read, trim, and combine files. The returned counters describe source lines, not headers. */
async function buildOutput(files, signal) {
  const searchSpec = readSearchSpec();
  const extractOptions = readExtractOptions();

  // 1) stat everything in parallel
  const stats = await mapLimit(files, 32, async (filePath) => {
    if (signal?.aborted) return null;
    try { return await fs.stat(filePath); } catch { return null; }
  });
  if (signal?.aborted) return { aborted: true };

  // 2) large-file prompts (sequential, they are dialogs)
  const queue = [];
  const skippedNames = new Set();
  let stopped = false;
  for (let i = 0; i < files.length; i += 1) {
    const fileName = path.basename(files[i]);
    if (skippedNames.has(fileName.toLowerCase())) continue;
    const stat = stats[i];
    if (stat && stat.size > LARGE_FILE_BYTES) {
      const choice = await ipcRenderer.invoke('show-large-file-warning', fileName, stat.size / 1048576);
      if (signal?.aborted) return { aborted: true };
      if (choice === 1) {
        addToManualExcludes(fileName);
        skippedNames.add(fileName.toLowerCase());
        continue;
      }
      if (choice === 2) { stopped = true; break; }
    }
    queue.push(i);
  }

  let newest = null;
  for (const i of queue) {
    const s = stats[i];
    if (s && (!newest || s.mtimeMs > newest.mtimeMs)) newest = { path: files[i], mtimeMs: s.mtimeMs };
  }

  // 3) read + extract in parallel, results kept in order
  const parts = new Array(queue.length);
  let done = 0;
  let lastPaint = 0;
  await mapLimit(queue, 16, async (fileIndex, k) => {
    if (signal?.aborted) return;
    const filePath = files[fileIndex];
    try {
      const content = await fs.readFile(filePath, 'utf8');
      const extracted = extractRelevant(content, filePath, searchSpec.matchers, extractOptions);
      const note = extracted.trimmed
        ? ` (showing ${extracted.shown.toLocaleString()} of ${extracted.total.toLocaleString()} lines)`
        : '';
      parts[k] = { text: `===== ${filePath} =====${note}\n\n${extracted.text}`, total: extracted.total, shown: extracted.shown };
    } catch (error) {
      parts[k] = { text: `===== ${filePath} =====\n\n[Error reading file: ${error.message}]`, total: 0, shown: 0 };
    }
    done += 1;
    const now = performance.now();
    if (now - lastPaint > 100) {            // repaint at most 10x/second
      lastPaint = now;
      setProgress(Math.round((done / queue.length) * 100), path.basename(filePath));
      await tick();
    }
  });
  if (signal?.aborted) return { aborted: true };

  const finished = parts.filter(Boolean);
  return {
    aborted: false,
    stopped,
    combined: finished.map((p) => p.text).join('\n\n'),
    newest,
    linesTotal: finished.reduce((n, p) => n + p.total, 0),
    linesShown: finished.reduce((n, p) => n + p.shown, 0),
  };
}

module.exports = { buildOutput, readExtractOptions };
