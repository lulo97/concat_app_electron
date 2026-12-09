// src/as2-parser.js
// Line-based ActionScript 2.0 parser for FFDec-decompiled .as files. No native modules, no WASM.
// Handles class/interface files (__Packages) and frame scripts (top-level functions/vars/assigned functions).

const MAX_HEADER_LINES = 30;

const MODS = '(?:(?:public|private|static)\\s+)*';
const IMPORT_RE = /^\s*import\s+([\w$.*]+)/;
const TYPE_RE = /^\s*(?:(?:public|internal|final|dynamic|intrinsic)\s+)*(class|interface)\s+([\w$.]+)(?:\s+extends\s+([\w$.,\s]+?))?(?:\s+implements\s+([\w$.,\s]+?))?\s*(?:\{.*)?$/;
const FUNC_RE = new RegExp(`^\\s*(${MODS})function\\b\\s*(?:(get|set)\\s+(?=[A-Za-z_$]))?([A-Za-z_$][\\w$]*)`);
const VAR_RE = new RegExp(`^\\s*(${MODS})var\\s+([A-Za-z_$][\\w$]*)\\s*(?::\\s*([\\w$.]+))?`);
const ASSIGN_FN_RE = /^\s*([A-Za-z_$][\w$.]*)\s*=\s*function\b/;
// Top-level `foo = ...`, `_global.foo = ...`, `_root.foo = ...` (not ==, not deeper paths)
const GLOBAL_ASSIGN_RE = /^\s*((?:_global\.|_root\.)?[A-Za-z_$][\w$]*)\s*=(?!=)/;

const collapse = (s) => s.replace(/\s+/g, ' ').trim();

/** Blank out comments and string contents so braces/keywords inside them are ignored. */
function stripCode(lines) {
  const out = [];
  let inBlock = false;
  for (const line of lines) {
    let res = '';
    for (let i = 0; i < line.length; i += 1) {
      const c = line[i];
      const n = line[i + 1];
      if (inBlock) {
        if (c === '*' && n === '/') { inBlock = false; i += 1; }
        continue;
      }
      if (c === '/' && n === '/') break;
      if (c === '/' && n === '*') { inBlock = true; i += 1; continue; }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < line.length && line[j] !== c) {
          if (line[j] === '\\') j += 1;
          j += 1;
        }
        res += c + c;
        i = j;
        continue;
      }
      res += c;
    }
    out.push(res);
  }
  return out;
}

/** `///` or `/** ... *\/` comment lines directly above a declaration. */
function docBefore(lines, declLine) {
  const parts = [];
  for (let k = declLine - 1; k >= 0; k -= 1) {
    const t = lines[k].trim();
    if (t.startsWith('///')) parts.unshift(t.replace(/^\/\/\/\s?/, ''));
    else if (/^(?:\/\*\*|\*)/.test(t)) parts.unshift(t.replace(/^\/\*\*+\s?|^\*+\/?\s?|\*+\/\s*$/g, '').trim());
    else break;
  }
  const text = parts.filter(Boolean).join(' ').trim();
  return text ? ' ' + JSON.stringify(text.length > 160 ? text.slice(0, 157) + '...' : text) : '';
}

/** Read "(params)" possibly spanning several lines; returns the compact params and the text after ")". */
function readSignature(code, lineIdx, fromCol) {
  const joined = [code[lineIdx].slice(fromCol), ...code.slice(lineIdx + 1, lineIdx + MAX_HEADER_LINES)].join('\n');
  const open = joined.indexOf('(');
  if (open < 0) return null;
  let depth = 0;
  for (let p = open; p < joined.length; p += 1) {
    if (joined[p] === '(') depth += 1;
    else if (joined[p] === ')' && --depth === 0) {
      return {
        params: collapse(joined.slice(open, p + 1)).replace(/\s*([,:=()])\s*/g, '$1'),
        rest: joined.slice(p + 1),
      };
    }
  }
  return null;
}

function parseAS2(source) {
  const lines = source.split(/\r\n|\r|\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  const code = stripCode(lines);

  const items = [];
  const imports = new Set();
  const seenGlobals = new Set();
  const stack = [];   // open scopes: { kind: 'class' | 'func', depth, item, startLine, short }
  let pending = null; // declared, waiting for its opening brace
  let depth = 0;

  const addFunction = (i, line, from, tag, displayName, prefix) => {
    const sig = readSignature(code, i, from);
    if (!sig) return;
    const t = /^\s*(?::\s*([\w$.]+))?\s*([;{]?)/.exec(sig.rest);
    const ret = t[1] ? `->${t[1]}` : '';
    const doc = docBefore(lines, i);
    if (t[2] === ';') { // interface member: declaration only
      items.push([i + 1, `P ${prefix}${displayName}${sig.params}${ret}${doc}`]);
      return;
    }
    const item = [i + 1, `${tag} ${prefix}${displayName}${sig.params}${ret} (@@L)${doc}`];
    items.push(item);
    pending = { kind: 'func', item, startLine: i };
  };

  for (let i = 0; i < code.length; i += 1) {
    const line = code[i];

    if (!pending && line.trim()) {
      const top = stack[stack.length - 1];
      const inFunc = stack.some((s) => s.kind === 'func');
      const frameLevel = stack.length === 0;
      const inClassBody = top?.kind === 'class' && depth === top.depth;
      const prefix = top?.kind === 'class' ? `${top.short}.` : '';
      let m;

      if (frameLevel && (m = IMPORT_RE.exec(line))) {
        imports.add(m[1]);
      } else if (frameLevel && (m = TYPE_RE.exec(line))) {
        const full = m[2];
        const ext = m[3] ? ` extends ${collapse(m[3])}` : '';
        const impl = m[4] ? ` implements ${collapse(m[4]).replace(/\s*,\s*/g, ',')}` : '';
        const kind = m[1] === 'interface' ? ' [interface]' : '';
        const item = [i + 1, `C ${full}${kind}${ext}${impl} (@@L)${docBefore(lines, i)}`];
        items.push(item);
        pending = { kind: 'class', item, startLine: i, short: full.split('.').pop() };
      } else if (!inFunc && (inClassBody || frameLevel) && (m = FUNC_RE.exec(line))) {
        const isStatic = /\bstatic\b/.test(m[1]);
        const name = (m[2] ? `${m[2]} ` : '') + m[3];
        addFunction(i, line, line.indexOf('function', m.index), isStatic ? 'F*' : 'F', name, prefix);
      } else if (frameLevel && (m = ASSIGN_FN_RE.exec(line))) {
        addFunction(i, line, line.indexOf('function', m.index), 'F', m[1], '');
      } else if (!inFunc && (inClassBody || (frameLevel && depth === 0)) && (m = VAR_RE.exec(line))) {
        const type = m[3] ? `:${m[3]}` : '';
        items.push([i + 1, `G ${prefix}${m[2]}${type}${docBefore(lines, i)}`]);
      } else if (frameLevel && depth === 0 && (m = GLOBAL_ASSIGN_RE.exec(line))) {
        if (!seenGlobals.has(m[1])) { // only report the first assignment of each name
          seenGlobals.add(m[1]);
          items.push([i + 1, `G ${m[1]}${docBefore(lines, i)}`]);
        }
      }
    }

    for (const ch of line) {
      if (ch === '{') {
        depth += 1;
        if (pending) {
          pending.depth = depth;
          stack.push(pending);
          pending = null;
        }
      } else if (ch === '}') {
        const top = stack[stack.length - 1];
        if (top && top.depth === depth) {
          stack.pop();
          top.item[1] = top.item[1].replace('@@L', `${i - top.startLine + 1}L`);
        }
        if (depth > 0) depth -= 1;
      }
    }
  }

  // Unclosed scopes (truncated/broken decompile output): count to end of file.
  for (const scope of [...stack, pending].filter(Boolean)) {
    scope.item[1] = scope.item[1].replace('@@L', `${code.length - scope.startLine}L`);
  }

  for (const name of imports) items.push([0, `I ${name}`]);
  items.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return { lines: lines.length, items };
}

module.exports = { parseAS2 };
