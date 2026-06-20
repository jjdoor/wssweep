'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/core.js');

// helper: build a latin1 string from a JS string with explicit bytes already as chars
const checks = (s, ext) => core.analyze(s, ext || 'txt').map((i) => i.check);
const fix = (s, ext, opts) => core.fix(s, ext || 'txt', opts);

test('trailing-whitespace: space/tab at line end, per line', () => {
  const f = core.analyze('foo  \nbar\t\nbaz\n', 'txt');
  assert.deepEqual(f.filter((i) => i.check === 'trailing-whitespace').map((i) => i.line), [1, 2]);
});

test('trailing-whitespace before CRLF is detected (terminator stripped first)', () => {
  assert.deepEqual(checks('x  \r\n', 'txt'), ['trailing-whitespace']);
});

test('mixed-eol only when BOTH CRLF and lone LF present', () => {
  assert.deepEqual(checks('a\r\nb\nc\r\n', 'txt'), ['mixed-eol']);
  assert.deepEqual(checks('a\r\nb\r\n', 'txt'), []);       // consistent CRLF: clean
  assert.deepEqual(checks('a\nb\n', 'txt'), []);            // consistent LF: clean
});

test('lone-cr flagged; CRLF is not a lone CR', () => {
  assert.deepEqual(checks('a\rb\rc\n', 'txt'), ['lone-cr']);
  assert.deepEqual(checks('a\r\nb\r\n', 'txt'), []);
});

test('missing-final-newline (non-empty, no trailing nl); empty file is clean', () => {
  assert.deepEqual(checks('x', 'txt'), ['missing-final-newline']);
  assert.deepEqual(checks('', 'txt'), []);                 // empty file: nothing
  assert.deepEqual(checks('x\n', 'txt'), []);
});

test('trailing-blank-lines (extra trailing newlines / blank-with-ws line)', () => {
  assert.deepEqual(checks('x\n\n\n', 'txt'), ['trailing-blank-lines']);
  assert.deepEqual(checks('x\n', 'txt'), []);
  // blank line with whitespace at EOF triggers both trailing-ws and trailing-blank-lines
  assert.deepEqual(checks('x\n   \n', 'txt').sort(), ['trailing-blank-lines', 'trailing-whitespace']);
});

test('utf8-bom detected and stripped on fix', () => {
  assert.deepEqual(checks('\xef\xbb\xbfhi\n', 'txt'), ['utf8-bom']);
  assert.equal(fix('\xef\xbb\xbfhi\n', 'txt'), 'hi\n');
});

test('mixed-indentation: tab+space in LEADING run only; alignment tab ignored', () => {
  assert.deepEqual(checks('\t  x\n', 'py'), ['mixed-indentation']);   // tab then spaces in indent
  assert.deepEqual(checks('  \tx\n', 'py'), ['mixed-indentation']);   // spaces then tab in indent
  assert.deepEqual(checks('x = 1\t# aligned\n', 'py'), []);           // tab AFTER content: not indent
});

test('markdown: trailing-whitespace check skipped (two-space hard break preserved)', () => {
  assert.deepEqual(checks('line one  \nline two\n', 'md'), []);
  assert.equal(fix('line one  \nline two\n', 'md'), 'line one  \nline two\n'); // unchanged
});

test('fix: trims trailing ws, normalizes mixed EOL to LF, single final newline', () => {
  assert.equal(fix('a  \r\nb\n\n\n', 'txt'), 'a\nb\n');
});

test('fix: keeps a consistently-CRLF file as CRLF (only trims ws)', () => {
  assert.equal(fix('a  \r\nb\r\n', 'txt'), 'a\r\nb\r\n');
});

test('fix: .bat forced to CRLF', () => {
  assert.equal(fix('a\nb\n', 'bat'), 'a\r\nb\r\n');
});

test('fix: --crlf targets CRLF; idempotent', () => {
  const once = fix('a  \nb', 'txt', { crlf: true });
  assert.equal(once, 'a\r\nb\r\n');
  assert.equal(fix(once, 'txt', { crlf: true }), once); // idempotent
});

test('fix: adds missing final newline; empty stays empty', () => {
  assert.equal(fix('x', 'txt'), 'x\n');
  assert.equal(fix('', 'txt'), '');
});

test('fix respects --skip for trailing-whitespace and utf8-bom', () => {
  assert.equal(fix('a  \n', 'txt', { skip: new Set(['trailing-whitespace']) }), 'a  \n');
  assert.equal(fix('\xef\xbb\xbfhi\n', 'txt', { skip: new Set(['utf8-bom']) }), '\xef\xbb\xbfhi\n');
});

test('fix is idempotent for the full transform set', () => {
  const once = fix('\xef\xbb\xbfa  \r\nb\n\n\n', 'txt');
  assert.equal(fix(once, 'txt'), once);
});

test('toJson + summarize shapes; byType insertion follows sorted records', () => {
  const recs = core.sortFileIssues([
    { file: 'b.txt', check: 'utf8-bom', line: null, message: 'm' },
    { file: 'a.txt', check: 'trailing-whitespace', line: 2, message: 'm' },
    { file: 'a.txt', check: 'trailing-whitespace', line: 1, message: 'm' },
  ]);
  assert.deepEqual(recs.map((r) => `${r.file}:${r.line}`), ['a.txt:1', 'a.txt:2', 'b.txt:null']);
  const sum = core.summarize(recs, 2);
  assert.deepEqual(sum, { filesScanned: 2, filesWithIssues: 2, issueCount: 3, byType: { 'trailing-whitespace': 2, 'utf8-bom': 1 } });
  const j = core.toJson(recs, sum);
  assert.equal(j.version, 1);
  assert.equal(j.files[0].path, 'a.txt');
  assert.equal(j.files[0].issues.length, 2);
});

test('fix-mode report does not label/count report-only mixed-indentation as fixed', () => {
  const recs = core.sortFileIssues([
    { file: 'a.py', check: 'mixed-indentation', line: 2, message: 'mixed' },
    { file: 'a.py', check: 'trailing-whitespace', line: 1, message: 'trailing whitespace' },
  ]);
  const out = core.formatReport(recs, core.summarize(recs, 1), null, { fixed: true });
  assert.match(out, /✓ fixed 1 issue in 1 file/);     // only the fixable one
  assert.match(out, /fixed trailing-whitespace/);
  assert.doesNotMatch(out, /fixed mixed-indentation/); // report-only: no "fixed" label
  assert.match(out, /\(trailing-whitespace=1\)/);      // byType excludes mixed-indentation
});

test('formatReport clean + issue summary', () => {
  assert.match(core.formatReport([], core.summarize([], 3), null, {}), /no whitespace issues/);
  const recs = [{ file: 'a.txt', check: 'utf8-bom', line: null, message: 'UTF-8 BOM' }];
  assert.match(core.formatReport(recs, core.summarize(recs, 1), null, {}), /1 whitespace issue in 1 file/);
});
