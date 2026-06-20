'use strict';

/**
 * wssweep core — pure whitespace detection & fixing. No fs, no walking.
 *
 * Everything operates on a LATIN-1 (byte-faithful) string: each byte 0x00–0xFF
 * maps to one code point, reversibly, so the Node and Python builds see the
 * exact same bytes and emit byte-for-byte identical output. We never use \s
 * (Unicode-divergent), never str.splitlines (over-splits on VT/FF/NEL/LS/PS),
 * and never a text-mode reader (would translate newlines). The CLI converts
 * file bytes <-> latin1 string at the IO boundary.
 *
 * Checks (all default on): trailing-whitespace, mixed-eol, lone-cr,
 * missing-final-newline, trailing-blank-lines, utf8-bom, mixed-indentation.
 */

const BOM = '\xef\xbb\xbf'; // UTF-8 BOM EF BB BF in latin1
const CRLF_EXTS = new Set(['bat', 'cmd', 'ps1', 'sln', 'csproj', 'vcxproj', 'props']);
const MD_EXTS = new Set(['md', 'markdown']);

// Order for deterministic sorting when issues share a line (file-level = null).
const CHECK_ORDER = {
  'utf8-bom': 0, 'mixed-eol': 1, 'lone-cr': 2, 'missing-final-newline': 3,
  'trailing-blank-lines': 4, 'trailing-whitespace': 5, 'mixed-indentation': 6,
};

function countSub(s, sub) {
  if (sub === '') return 0;
  let n = 0, i = 0;
  while ((i = s.indexOf(sub, i)) !== -1) { n++; i += sub.length; }
  return n;
}

function splitPhysicalLines(s) { return s.split(/\r\n|\r|\n/); }

/**
 * Detect whitespace issues in a latin1-decoded file string.
 *
 * @param {string} s    latin1 (byte-faithful) file contents
 * @param {string} ext  lowercased extension (no dot)
 * @returns {Array<{check:string, line:number|null, message:string}>}
 */
function analyze(s, ext) {
  const issues = [];
  const isMd = MD_EXTS.has(ext);
  const hasBom = s.startsWith(BOM);
  const body = hasBom ? s.slice(3) : s;
  if (hasBom) issues.push({ check: 'utf8-bom', line: null, message: 'UTF-8 BOM' });

  const crlf = countSub(body, '\r\n');
  const loneLf = countSub(body, '\n') - crlf;
  const loneCr = countSub(body, '\r') - crlf;
  if (crlf > 0 && loneLf > 0) issues.push({ check: 'mixed-eol', line: null, message: `mixed line endings (CRLF×${crlf}, LF×${loneLf})` });
  if (loneCr > 0) issues.push({ check: 'lone-cr', line: null, message: `${loneCr} bare CR` });

  const lines = splitPhysicalLines(body);
  const endsWithNewline = body.length > 0 && lines[lines.length - 1] === '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!isMd && /[ \t]+$/.test(line)) issues.push({ check: 'trailing-whitespace', line: i + 1, message: 'trailing whitespace' });
    const indent = /^[ \t]*/.exec(line)[0];
    if (indent.indexOf(' ') !== -1 && indent.indexOf('\t') !== -1) {
      issues.push({ check: 'mixed-indentation', line: i + 1, message: 'mixed tabs and spaces in indent' });
    }
  }

  if (body.length > 0 && !body.endsWith('\n') && !body.endsWith('\r')) {
    issues.push({ check: 'missing-final-newline', line: null, message: 'no newline at end of file' });
  }

  if (endsWithNewline) {
    const content = lines.slice(0, -1);
    let k = 0;
    for (let j = content.length - 1; j >= 0; j--) {
      if (/^[ \t]*$/.test(content[j])) k++; else break;
    }
    if (k >= 1) issues.push({ check: 'trailing-blank-lines', line: null, message: `${k} trailing blank line${k === 1 ? '' : 's'}` });
  }

  issues.sort((a, b) => {
    const la = a.line == null ? 0 : a.line, lb = b.line == null ? 0 : b.line;
    if (la !== lb) return la - lb;
    return CHECK_ORDER[a.check] - CHECK_ORDER[b.check];
  });
  return issues;
}

// Issues that can be auto-fixed (mixed-indentation is report-only).
const FIXABLE = new Set(['utf8-bom', 'mixed-eol', 'lone-cr', 'missing-final-newline', 'trailing-blank-lines', 'trailing-whitespace']);

function hasFixableIssue(issues) {
  return issues.some((i) => FIXABLE.has(i.check));
}

/**
 * Produce the corrected latin1 string. Only touches whitespace that was flagged;
 * a consistently-CRLF file keeps CRLF (so a clean Windows file is a no-op).
 * Idempotent: fix(fix(s)) === fix(s).
 *
 * @param {string} s
 * @param {string} ext
 * @param {{crlf?:boolean}} [opts]
 * @returns {string}
 */
function fix(s, ext, opts) {
  opts = opts || {};
  const skip = opts.skip || new Set();
  const isMd = MD_EXTS.has(ext);
  const hasBom = s.startsWith(BOM);
  const stripBom = hasBom && !skip.has('utf8-bom');
  const body = stripBom ? s.slice(3) : s;
  if (body.length === 0) return '';
  const skipTrailing = isMd || skip.has('trailing-whitespace');

  const crlf = countSub(body, '\r\n');
  const loneLf = countSub(body, '\n') - crlf;
  const loneCr = countSub(body, '\r') - crlf;
  const consistentCrlf = crlf > 0 && loneLf === 0 && loneCr === 0;
  // Default LF; keep a consistently-CRLF file's CRLF; force CRLF for .bat-style
  // or --crlf; only ever rewrite endings when needed (otherwise output == input).
  let eol = '\n';
  if (opts.crlf || CRLF_EXTS.has(ext) || consistentCrlf) eol = '\r\n';

  const lines = splitPhysicalLines(body);
  const endsWithNewline = lines[lines.length - 1] === '';
  const content = endsWithNewline ? lines.slice(0, -1) : lines;
  const fixed = content.map((l) => (skipTrailing ? l : l.replace(/[ \t]+$/, '')));
  while (fixed.length > 0 && /^[ \t]*$/.test(fixed[fixed.length - 1])) fixed.pop();
  let out = fixed.join(eol);
  if (fixed.length > 0) out += eol;
  return out;
}

// ---- rendering -------------------------------------------------------------

const PLAIN = { red: (s) => s, green: (s) => s, yellow: (s) => s, dim: (s) => s, bold: (s) => s, cyan: (s) => s };

function sortFileIssues(records) {
  // records: [{file, check, line, message}]
  return records.slice().sort((a, b) => {
    const c = bufCompare(a.file, b.file);
    if (c !== 0) return c;
    const la = a.line == null ? 0 : a.line, lb = b.line == null ? 0 : b.line;
    if (la !== lb) return la - lb;
    return CHECK_ORDER[a.check] - CHECK_ORDER[b.check];
  });
}

function bufCompare(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function summarize(records, filesScanned) {
  const byType = {};
  for (const r of records) byType[r.check] = (byType[r.check] || 0) + 1;
  const files = new Set(records.map((r) => r.file));
  return { filesScanned, filesWithIssues: files.size, issueCount: records.length, byType };
}

function toJson(records, summary) {
  const byFile = {};
  const order = [];
  for (const r of records) {
    if (!(r.file in byFile)) { byFile[r.file] = []; order.push(r.file); }
    byFile[r.file].push({ check: r.check, line: r.line, message: r.message });
  }
  return {
    version: 1,
    summary,
    files: order.map((f) => ({ path: f, issues: byFile[f] })),
  };
}

function formatReport(records, summary, paint, opts) {
  const p = paint || PLAIN;
  const quiet = opts && opts.quiet;
  const fixed = opts && opts.fixed;
  if (records.length === 0) {
    return p.green('✓ no whitespace issues') + ` (${summary.filesScanned} file${summary.filesScanned === 1 ? '' : 's'} scanned)`;
  }
  const lines = [];
  if (!quiet) {
    let current = null;
    for (const r of records) {
      if (r.file !== current) {
        if (current !== null) lines.push('');
        current = r.file;
        const n = records.filter((x) => x.file === r.file).length;
        lines.push(p.bold(r.file) + p.dim(`  (${n})`));
      }
      const loc = r.line == null ? p.dim('   -  ') : p.dim(String(r.line).padStart(4) + ':');
      const verb = fixed && FIXABLE.has(r.check) ? p.green('fixed ') : '';
      lines.push(`  ${loc} ${verb}${p.cyan(r.check)}  ${p.dim(r.message)}`);
    }
    lines.push('');
  }
  if (fixed) {
    // Count only the issues that were actually auto-fixed (report-only checks
    // like mixed-indentation never change bytes and aren't "fixed").
    const fixRecs = records.filter((r) => FIXABLE.has(r.check));
    const fc = fixRecs.length;
    const ff = new Set(fixRecs.map((r) => r.file)).size;
    const byType = {};
    for (const r of fixRecs) byType[r.check] = (byType[r.check] || 0) + 1;
    const types = Object.keys(byType).sort().map((k) => `${k}=${byType[k]}`).join(', ');
    lines.push(p.green(`✓ fixed ${fc} issue${fc === 1 ? '' : 's'} in ${ff} file${ff === 1 ? '' : 's'}`) + (types ? p.dim(`  (${types})`) : ''));
  } else {
    const ic = summary.issueCount, fi = summary.filesWithIssues;
    const types = Object.keys(summary.byType).sort().map((k) => `${k}=${summary.byType[k]}`).join(', ');
    lines.push(p.red(`✖ ${ic} whitespace issue${ic === 1 ? '' : 's'} in ${fi} file${fi === 1 ? '' : 's'}`) + p.dim(`  (${types})`));
  }
  return lines.join('\n');
}

module.exports = {
  analyze, fix, hasFixableIssue, sortFileIssues, summarize, toJson, formatReport, PLAIN,
  // exported for tests
  countSub, splitPhysicalLines, FIXABLE, MD_EXTS, CRLF_EXTS, BOM,
};
