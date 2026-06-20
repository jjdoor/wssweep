'use strict';

const fs = require('fs');
const path = require('path');

/**
 * wssweep IO — directory walking and raw-byte file reading. No whitespace logic.
 * Both builds must discover the SAME file set (same ignore dirs, same binary
 * skip by extension + content, same symlink policy, same size cap, same glob
 * exclude), and read RAW BYTES (never text mode, which would translate newlines).
 */

const IGNORE_DIRS = new Set([
  '.git', '.svn', '.hg', 'node_modules', 'vendor', 'dist', 'build', 'out',
  'target', '.venv', 'venv', '.tox', 'coverage', '.next', '.nuxt', '.cache',
]);

const BINARY_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff', 'pdf',
  'zip', 'gz', 'tgz', 'tar', 'bz2', 'xz', '7z', 'rar', 'jar', 'war', 'wasm',
  'woff', 'woff2', 'ttf', 'otf', 'eot', 'mp4', 'mov', 'avi', 'webm', 'mkv',
  'mp3', 'wav', 'flac', 'ogg', 'exe', 'dll', 'so', 'dylib', 'o', 'a', 'class',
  'bin', 'dat', 'db', 'sqlite', 'pyc', 'pyo', 'node', 'lock',
]);

const SIZE_CAP = 5 * 1024 * 1024;

function toPosix(p) {
  const s = p.split(path.sep).join('/');
  return s.startsWith('./') ? s.slice(2) : s;
}

function extOf(p) { return path.extname(p).slice(1).toLowerCase(); }

function rootExists(p) { try { fs.statSync(p); return true; } catch (e) { return false; } }

// Minimal glob -> RegExp, identical in both builds: ** => any, * => non-slash
// run, ? => one non-slash, everything else literal. A pattern without '/' is
// matched against the basename; otherwise against the full posix path.
function globToRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') { re += '.*'; i++; } else re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if ('\\^$.|+()[]{}'.indexOf(c) !== -1) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  return new RegExp('^' + re + '$');
}

function makeExcluder(patterns) {
  const compiled = (patterns || []).filter(Boolean).map((g) => ({ re: globToRe(g), basename: g.indexOf('/') === -1 }));
  return (posixPath) => {
    const base = posixPath.split('/').pop();
    return compiled.some((c) => c.re.test(c.basename ? base : posixPath));
  };
}

function collectFiles(roots, opts) {
  opts = opts || {};
  const all = !!opts.all;
  const excluded = makeExcluder(opts.exclude);
  const out = [];

  function visit(p, isRoot) {
    let st;
    try { st = isRoot ? fs.statSync(p) : fs.lstatSync(p); } catch (e) { return; }
    if (!isRoot && st.isSymbolicLink()) return;
    const posix = toPosix(p);
    if (st.isDirectory()) {
      if (!isRoot && ((!all && IGNORE_DIRS.has(path.basename(p))) || excluded(posix))) return;
      let entries;
      try { entries = fs.readdirSync(p); } catch (e) { return; }
      entries.sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
      for (const e of entries) visit(path.join(p, e), false);
    } else if (st.isFile()) {
      if (!isRoot && excluded(posix)) return;
      if (!all && BINARY_EXTS.has(extOf(p))) return;
      out.push(p);
    }
  }

  for (const r of roots) visit(r, true);
  return out;
}

// Read raw bytes, or null if the file should be skipped (too big without --all,
// contains a NUL byte, or is not valid UTF-8).
function readFileBytes(p, all) {
  let buf;
  try { buf = fs.readFileSync(p); } catch (e) { return null; }
  if (!all && buf.length > SIZE_CAP) return null;
  const head = buf.subarray(0, 8192);
  if (head.includes(0)) return null;
  if (!Buffer.from(buf.toString('utf8'), 'utf8').equals(buf)) return null;
  return buf;
}

function bytesToLatin1(buf) { return buf.toString('latin1'); }
function latin1ToBytes(s) { return Buffer.from(s, 'latin1'); }

function writeFileAtomic(p, buf) {
  const dir = path.dirname(p);
  const tmp = path.join(dir, '.wssweep-' + process.pid + '-' + path.basename(p) + '.tmp');
  let mode;
  try { mode = fs.statSync(p).mode; } catch (e) { mode = undefined; }
  fs.writeFileSync(tmp, buf);
  if (mode !== undefined) { try { fs.chmodSync(tmp, mode); } catch (e) { /* best effort */ } }
  fs.renameSync(tmp, p);
}

module.exports = {
  IGNORE_DIRS, BINARY_EXTS, SIZE_CAP, toPosix, extOf, rootExists, collectFiles,
  readFileBytes, bytesToLatin1, latin1ToBytes, writeFileAtomic, makeExcluder,
};
