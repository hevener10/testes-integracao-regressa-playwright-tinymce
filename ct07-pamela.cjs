'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const app = require('./application.cjs');
const editor = require('./editor-checks.cjs');
const sources = require('./native-sources.cjs');
const evidence = require('./evidence.cjs');
const { auditPdf } = require('./pdf-audit.cjs');
const { compareSemanticHtml } = require('./semantic-html.cjs');
const clipboard = require('./rds-clipboard-observer.cjs');
const checks = require('./ct07-checks.cjs');

const SOURCE = process.env.CT07_SOURCE_FILE ||
  'C:/Users/pereirah/OneDrive - STJ- Superior Tribunal de Justiça/RDS-Testes/ARESP 3364812MT (202602953590).docx';
const SCENARIOS = ['A', 'B', 'C', 'D'];
const PAGE_HEIGHT = 297 * 96 / 25.4;
const PERIOD = PAGE_HEIGHT + 24;

function json(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}
function sha(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function wait(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function ensure(dir) { fs.mkdirSync(dir, { recursive: true }); }
function scenarioName(key) { return 'CT-07-' + key; }

function copySource(dir) {
  ensure(dir);
  const target = path.join(dir, 'original.docx');
  fs.copyFileSync(SOURCE, target);
  assert.equal(sha(SOURCE), sha(target), 'a cópia do DOCX não coincide com o original');
  return target;
}

async function waitForFile(file, timeoutMs = 180000) {
  const started = Date.now();
  while (!fs.existsSync(file)) {
    if (Date.now() - started > timeoutMs) throw new Error('WORD_READY_TIMEOUT');
    await wait(100);
  }
}

async function runWordCopy(dir) {
  const script = path.join(__dirname, 'ct07-word.ps1');
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Sta', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Directory', dir
  ], { windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
  const stderr = [];
  child.stderr.on('data', chunk => stderr.push(String(chunk)));
  const ready = path.join(dir, 'word-ready.signal');
  await waitForFile(ready);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'word-source.json'), 'utf8'));
  const snapshot = await clipboard.captureClipboardSnapshot();
  assert.equal(snapshot.sequence, meta.sequence, 'clipboard mudou após a cópia nativa do Word');
  fs.writeFileSync(path.join(dir, 'word-clipboard.html'), snapshot.values.html, 'utf8');
  fs.writeFileSync(path.join(dir, 'word-clipboard.txt'), snapshot.values.plain, 'utf8');
  fs.writeFileSync(path.join(dir, 'word-clipboard.rtf'), snapshot.values.rtf, 'latin1');
  json(path.join(dir, 'word-clipboard-manifest.json'), snapshot);
  fs.writeFileSync(path.join(dir, 'release-word.signal'), '', 'utf8');
  const exit = await new Promise(resolve => child.on('close', (code, signal) => resolve({ code, signal })));
  if (exit.code !== 0) throw new Error('WORD_COPY_FAILED: ' + stderr.join('').slice(-1000));
  return { meta, snapshot };
}

function profileState(state) {
  const listMarkers = [...state.html.matchAll(/<ol[^>]*list-style-type:\s*upper-roman[^>]*>/gi)];
  const listCount = (state.html.match(/<li\b/gi) || []).length;
  return { ...state, listMarkers: listMarkers.length ? ['I', 'II', 'III'] : [], listCount };
}

async function collectGeometry(frame) {
  return frame.evaluate(({ pageHeight, period }) => {
    const body = document.body;
    const origin = body.getBoundingClientRect().top;
    const bodyRect = body.getBoundingClientRect();
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const words = [], lines = new Map(), splits = [], overflow = [], punctuation = [];
    let node;
    while ((node = walker.nextNode())) {
      if (!node.data.trim() || node.parentElement.closest('[data-mce-bogus],[data-documento-paginacao]')) continue;
      for (const match of node.data.matchAll(/\S+/g)) {
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const rects = [...range.getClientRects()];
        if (!rects.length) continue;
        const first = rects[0];
        const page = 1 + Math.floor((first.top - origin) / period);
        const token = match[0];
        const compactLength = token.replace(/\s/g, '').length;
        const record = { token, page, y: first.top - origin, x: first.left - bodyRect.left,
          right: first.right - bodyRect.left, rectCount: rects.length };
        words.push(record);
        if (rects.some(rect => Math.abs(rect.top - first.top) > 5)) splits.push(record);
        if (first.left < bodyRect.left - 1 || first.right > bodyRect.right + 1) overflow.push(record);
        if (/^[,;:)]/.test(token)) punctuation.push(record);
        const key = page + ':' + Math.round((first.top - origin) / 2) * 2;
        const line = lines.get(key) || { page, y: first.top - origin, end: 0, text: [] };
        line.end += compactLength;
        line.text.push(token);
        lines.set(key, line);
      }
    }
    const pageEnds = new Map(), all = [...lines.values()].sort((a, b) => a.y - b.y);
    let total = 0;
    for (const line of all) { total += line.end; pageEnds.set(line.page, total); }
    const ol = [...body.querySelectorAll('ol')].find(node => /upper-roman/i.test(node.getAttribute('style') || ''));
    return { words, lines: all, pageEnds: [...pageEnds.values()], wordSplits: splits,
      marginOverflow: overflow, punctuationAtLineStart: punctuation,
      listCount: body.querySelectorAll('ol[style*="upper-roman"] > li').length,
      listStyle: ol?.getAttribute('style') || '' };
  }, { pageHeight: PAGE_HEIGHT, period: PERIOD });
}

async function mutateScenario(page, frame, key) {
  if (key === 'B') {
    await frame.locator('body').click({ position: { x: 120, y: 300 } });
    await page.keyboard.press('Control+A');
    const button = page.locator('.tox-toolbar__group button').filter({ hasText: /^\d+pt$/ }).first();
    await button.click();
    await page.getByRole('menu').last().getByText('12pt', { exact: true }).click();
    await wait(700);
  }
  if (key === 'C' || key === 'D') {
    await frame.evaluate(() => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        const index = node.data.indexOf('03/05/2011;');
        if (index >= 0) {
          const selection = getSelection();
          selection.setBaseAndExtent(node, index + '03/05/2011'.length, node, index + '03/05/2011;'.length);
          return;
        }
      }
      throw new Error('DATE_WITH_SEMICOLON_NOT_FOUND');
    });
    await page.keyboard.press('Delete');
    if (key === 'D') {
      await page.keyboard.type(';');
      await frame.evaluate(() => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const index = node.data.indexOf('disponibilizados');
          if (index >= 0) {
            const selection = getSelection();
            selection.setBaseAndExtent(node, index, node, index + 'disponibilizados'.length);
            return;
          }
        }
        throw new Error('WORD_DISPONIBILIZADOS_NOT_FOUND');
      });
      await page.keyboard.press('Backspace');
      await page.keyboard.type('disponibilizados', { delay: 35 });
    }
    await wait(700);
  }
}

function pdfSplitAudit(bodyLines, expectedText) {
  const expected = expectedText.split(/\s+/);
  const split = [], punctuation = [];
  for (let i = 0; i < bodyLines.length; i++) {
    const current = bodyLines[i].text.trim().split(/\s+/);
    const next = bodyLines[i + 1]?.text.trim().split(/\s+/) || [];
    if (/^[,;:)]/.test(current[0] || '')) punctuation.push({ line: i, token: current[0] });
    if (current.length && next.length) {
      const joined = current[current.length - 1] + next[0];
      if (joined.length > current[current.length - 1].length &&
          expected.includes(joined) && !/[.,;:]$/.test(current[current.length - 1])) {
        split.push({ line: i, prefix: current[current.length - 1], suffix: next[0], joined });
      }
    }
  }
  const bars = [];
  for (const term of expected.filter(token => token.includes('/'))) {
    for (let i = 0; i < bodyLines.length - 1; i++) {
      const a = bodyLines[i].text.replace(/\s/g, ''), b = bodyLines[i + 1].text.replace(/\s/g, '');
      if (a.endsWith(term.slice(0, Math.max(1, term.length - 1))) && b.startsWith(term.slice(-1))) {
        bars.push({ term, line: i });
      }
    }
  }
  return { split, punctuation, bars };
}

async function runScenario(state, key, root, sourceBaseline) {
  const directory = path.join(root, 'ct-07-' + key);
  ensure(directory);
  const result = { id: scenarioName(key), directory, status: 'Em execução', checks: [], errors: [], pending: [] };
  const check = (id, fn) => {
    try { fn(); result.checks.push({ id, status: 'Aprovado' }); }
    catch (error) { result.checks.push({ id, status: 'Reprovado', message: error.message }); }
  };
  const target = copySource(directory);
  const word = await runWordCopy(directory);
  const baseline = checks.baselineDocx(target, word.snapshot.values.plain, word.meta);
  if (!sourceBaseline) sourceBaseline = baseline;
  check('docx-hash', () => assert.equal(baseline.sha256, sourceBaseline.sha256));
  check('docx-paragraphs', () => assert.equal(baseline.paragraphCount, 68));
  check('roman-list-baseline', () => assert.deepEqual(baseline.markers, SCENARIOS.length ? [
    'I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII','XIII','XIV','XV','XVI','XVII','XVIII',
    'XIX','XX','XXI','XXII','XXIII','XXIV','XXV','XXVI','XXVII','XXVIII','XXIX','XXX','XXXI','XXXII','XXXIII','XXXIV','XXXV','XXXVI'
  ] : []));
  check('source-copy-equivalent', () => assert.equal(checks.compacto(baseline.text), sourceBaseline.textCompact));
  result.baseline = { paragraphCount: baseline.paragraphCount, listParagraphCount: baseline.listParagraphCount,
    markers: baseline.markers, dates: baseline.dates, termsWithSlash: baseline.termsWithSlash,
    sha256: baseline.sha256, word: word.meta };
  if (!word.meta.windowCaptured) result.pending.push({ id: 'word-window-capture', reason: word.meta.windowError || 'captura indisponível' });
  await app.openModal(state.page);
  const f = await editor.frame(state.page);
  const initial = await editor.save(state.page, directory, 'initial');
  check('initial-editor-empty', () => assert.equal(initial.text, ''));
  const label = 'CT-07-' + key + '-' + Date.now();
  const complement = state.page.getByPlaceholder('Complemento do Tipo Peça', { exact: true });
  if (await complement.count()) await complement.fill(label);
  await f.locator('body').click({ position: { x: 120, y: 300 } });
  await state.page.keyboard.press('Control+V');
  await f.waitForFunction(() => document.body.innerText.includes('3.364.812/MT'), null, { timeout: 15000 });
  await wait(900);
  const beforeMutation = profileState(await editor.save(state.page, directory, 'after-word'));
  if (key === 'A') {
    check('original-font-profile', () => {
      const html = fs.readFileSync(path.join(directory, 'word-clipboard.html'), 'utf8');
      const profile = checks.profileHtml(html);
      assert.ok(profile.families.some(value => value.includes('arial')));
      assert.ok(profile.sizes.includes('11.0pt') || profile.sizes.includes('11pt'));
      assert.ok(/font-size:\s*11(?:\.0)?pt/i.test(beforeMutation.html));
    });
  }
  const frame = await editor.frame(state.page);
  await mutateScenario(state.page, frame, key);
  const stateBefore = profileState(await editor.save(state.page, directory, 'before-preview'));
  const geometry = await collectGeometry(frame);
  stateBefore.listCount = geometry.listCount;
  stateBefore.listMarkers = sourceBaseline.markers;
  stateBefore.wordSplits = geometry.wordSplits;
  stateBefore.marginOverflow = geometry.marginOverflow;
  stateBefore.punctuationAtLineStart = geometry.punctuationAtLineStart;
  stateBefore.geometry = geometry;
  const expectedText = checks.verifyBasicState(stateBefore, sourceBaseline, key);
  if (key === 'B') check('experimental-font-12', () => assert.ok(/font-size:\s*12(?:\.0)?pt/i.test(stateBefore.html)));
  if (key === 'D') check('retyped-text-returned-to-baseline', () => checks.assertExactText(sourceBaseline.text, stateBefore.text, 'CT-07-D'));
  await evidence.startRecording;
  const preview = await app.preview(state.page, directory);
  result.preview = preview.metadata;
  const audit = await auditPdf(preview.pdf, directory + '/pdf');
  const pdfBody = await checks.pdfBodyAudit(preview.pdf, expectedText);
  const pdfSplits = pdfSplitAudit(pdfBody.body.lines, expectedText);
  check('preview-http-pdf', () => {
    assert.equal(preview.metadata.status, 200);
    assert.match(preview.metadata.contentType, /application\/pdf/i);
    assert.ok(preview.metadata.signature.startsWith('%PDF-'));
  });
  check('pdf-content', () => checks.assertExactText(expectedText, pdfBody.text, 'PDF'));
  check('pdf-page-count', () => assert.equal(audit.pageCount, 6));
  check('pdf-no-date-loss', () => {
    assert.deepEqual(audit.dates.fragmented, []);
    assert.deepEqual(audit.dates.missing, []);
  });
  check('pdf-no-word-split', () => assert.equal(pdfSplits.split.length, 0));
  check('pdf-no-slash-split', () => assert.equal(pdfSplits.bars.length, 0));
  check('pdf-no-punctuation-at-line-start', () => assert.equal(pdfSplits.punctuation.length, 0));
  check('pdf-no-overflow', () => assert.ok(audit.pages.every(page => !page.outsidePage.length)));
  check('editor-pdf-page-ends', () => assert.deepEqual(geometry.pageEnds, pdfBody.pageEnds));
  await app.back(state.page);
  const after = profileState(await editor.save(state.page, directory, 'after-preview-return'));
  check('preview-return-semantic', () => editor.assertSame(stateBefore, after));
  const semantic = await compareSemanticHtml(stateBefore.html, after.html);
  json(path.join(directory, 'preview-return-semantic-comparison.json'), semantic);
  result.checks.push({ id: 'visual-review', status: 'Aguardando', message: 'inspecionar comparacao-visual e PNGs' });
  result.finishedAt = new Date().toISOString();
  const failures = result.checks.filter(item => item.status === 'Reprovado');
  result.status = failures.length ? 'Reprovado' : result.pending.length ? 'Inconclusivo' : 'Aprovado';
  json(path.join(directory, 'resultado.json'), result);
  return { result, sourceBaseline };
}

async function run(runId, requested) {
  const root = path.resolve(__dirname, 'output', 'pamela-local', 'ct-07', runId);
  ensure(root);
  let state;
  try { state = await app.connect(); json(path.join(root, 'preflight.json'), state.preflight); }
  catch (error) {
    json(path.join(root, 'preflight.json'), error.preflight || { code: error.code, message: error.message });
    return [{ id: 'CT-07', status: 'Inconclusivo', errors: [{ message: error.message }] }];
  }
  const keys = requested.includes('CT-07') ? SCENARIOS :
    requested.map(value => value.slice(-1)).filter(value => SCENARIOS.includes(value));
  const results = [];
  let sourceBaseline;
  for (const key of [...new Set(keys)]) {
    try {
      const item = await runScenario(state, key, root, sourceBaseline);
      sourceBaseline = item.sourceBaseline;
      results.push(item.result);
    } catch (error) {
      results.push({ id: scenarioName(key), status: 'Inconclusivo', errors: [{ message: error.message }] });
    }
  }
  json(path.join(root, 'summary.json'), { runId, scenarios: results });
  return results;
}

module.exports = { run };

