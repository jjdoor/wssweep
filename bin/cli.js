#!/usr/bin/env node
'use strict';

const core = require('../src/core.js');
const walk = require('../src/walk.js');
const VERSION = require('../package.json').version;

process.stdout.on('error', (e) => { if (e && e.code === 'EPIPE') process.exit(0); });

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const mkPaint = (on) => {
  const col = (c, s) => (on ? `\x1b[${c}m${s}\x1b[0m` : s);
  return {
    red: (s) => col('31', s), green: (s) => col('32', s), yellow: (s) => col('33', s),
    dim: (s) => col('2', s), bold: (s) => col('1', s), cyan: (s) => col('36', s),
  };
};

const HELP = `${mkPaint(useColor).bold('wssweep')} — find (and --fix) whitespace problems. Zero config, zero dependencies.

Reports trailing whitespace, mixed CRLF/LF line endings, a missing final newline,
extra trailing blank lines, a UTF-8 BOM, lone CRs, and mixed tabs/spaces in indents.

${mkPaint(useColor).bold('Usage')}
  wssweep [path...]      Scan paths (default: current directory)
  wssweep --fix          Fix the issues in place (atomic, only changed files)
  wssweep --json         Machine-readable output, for CI

${mkPaint(useColor).bold('Options')}
  --fix              Rewrite files in place (off by default — report only)
  --crlf             When fixing, normalize line endings to CRLF instead of LF
  --skip=a,b         Skip checks (e.g. --skip=mixed-indentation)
  --exclude=<glob>   Skip paths matching a glob (repeatable; e.g. --exclude='*.min.js')
  --all              Scan vendored dirs + large/binary-extension files too
  --json             JSON output (byte-identical across the Node and Python builds)
  --quiet            Print only the summary line
  --no-color         Disable ANSI color
  --help | --version

${mkPaint(useColor).bold('Checks')}  trailing-whitespace · mixed-eol · lone-cr · missing-final-newline · trailing-blank-lines · utf8-bom · mixed-indentation
${mkPaint(useColor).bold('Exit')}  0 clean · 1 issues found · 2 error
`;

function die(msg) { process.stderr.write(mkPaint(useColor).red(`wssweep: ${msg}\n`)); process.exit(2); }

function main() {
  const argv = process.argv.slice(2);
  const ddIdx = argv.indexOf('--');
  const pre = ddIdx === -1 ? argv : argv.slice(0, ddIdx);
  if (pre.includes('-h') || pre.includes('--help')) { process.stdout.write(HELP); return 0; }
  if (pre.includes('-v') || pre.includes('--version')) { process.stdout.write(VERSION + '\n'); return 0; }

  let doFix = false, crlf = false, asJson = false, quiet = false, noColor = false, all = false;
  const roots = [], excludes = [];
  let skip = new Set();
  let dd = false;
  const takeValue = (inline, i) => (inline !== null ? inline : argv[i + 1]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (dd) { roots.push(a); continue; }
    if (a === '--') { dd = true; continue; }
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    const flag = eq !== -1 ? a.slice(0, eq) : a;
    const inline = eq !== -1 ? a.slice(eq + 1) : null;
    if (flag === '--fix') { doFix = true; continue; }
    if (flag === '--crlf') { crlf = true; continue; }
    if (flag === '--json') { asJson = true; continue; }
    if (flag === '--quiet') { quiet = true; continue; }
    if (flag === '--no-color') { noColor = true; continue; }
    if (flag === '--all') { all = true; continue; }
    if (flag === '--skip') { (takeValue(inline, i) || '').split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => skip.add(x)); if (inline === null) i++; continue; }
    if (flag === '--exclude') { const v = takeValue(inline, i); if (v) excludes.push(v); if (inline === null) i++; continue; }
    if (a === '-h' || a === '--help' || a === '-v' || a === '--version') continue;
    if (a.startsWith('-') && a !== '-') die(`unknown option: ${a} (use -- to end options)`);
    roots.push(a);
  }
  if (roots.length === 0) roots.push('.');
  const paint = mkPaint(useColor && !noColor);

  for (const r of roots) if (!walk.rootExists(r)) die(`cannot access '${r}'`);

  let files;
  try { files = walk.collectFiles(roots, { all, exclude: excludes }); } catch (e) { die(e.message); }

  let records = [];
  let filesScanned = 0;
  const changedFiles = [];
  for (const f of files) {
    const buf = walk.readFileBytes(f, all);
    if (buf === null) continue;
    filesScanned++;
    const ext = walk.extOf(f);
    const s = walk.bytesToLatin1(buf);
    let issues = core.analyze(s, ext).filter((iss) => !skip.has(iss.check));
    if (doFix && core.hasFixableIssue(issues)) {
      const out = core.fix(s, ext, { crlf, skip });
      if (out !== s) { try { walk.writeFileAtomic(f, walk.latin1ToBytes(out)); changedFiles.push(f); } catch (e) { die(e.message); } }
    }
    const posix = walk.toPosix(f);
    for (const iss of issues) records.push({ file: posix, check: iss.check, line: iss.line, message: iss.message });
  }
  records = core.sortFileIssues(records);
  const summary = core.summarize(records, filesScanned);

  if (asJson) {
    process.stdout.write(JSON.stringify(core.toJson(records, summary), null, 2) + '\n');
  } else if (doFix) {
    const remaining = records.filter((r) => !core.FIXABLE.has(r.check));
    process.stdout.write(core.formatReport(records, summary, paint, { quiet, fixed: true }) + '\n');
    if (remaining.length) {
      process.stdout.write(paint.yellow(`  ${remaining.length} issue(s) need manual fixing (not auto-fixable)`) + '\n');
    }
  } else {
    process.stdout.write(core.formatReport(records, summary, paint, { quiet }) + '\n');
  }

  if (doFix) return records.some((r) => !core.FIXABLE.has(r.check)) ? 1 : 0;
  return records.length > 0 ? 1 : 0;
}

process.exit(main());
