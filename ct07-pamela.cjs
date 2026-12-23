'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const app = require('./application.cjs');
const editor = require('./editor-checks.cjs');
const evidence = require('./evidence.cjs');
const { compareSemanticHtml, comparePreviewHtml } = require('./semantic-html.cjs');
const clipboard = require('./rds-clipboard-observer.cjs');
const checks = require('./ct07-checks.cjs');

const SOURCE = process.env.CT07_SOURCE_FILE || path.join(require('node:os').homedir(),
  'OneDrive - STJ- Superior Tribunal de Justiça','RDS-Testes','ARESP 3364812MT (202602953590).docx');
const SCENARIOS = ['A', 'B', 'C', 'D'];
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

async function runWordCopy(dir, paste) {
  const script = path.join(__dirname, 'ct07-word.ps1');
  const child = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Sta', '-ExecutionPolicy', 'Bypass',
    '-File', script, '-Directory', dir
  ], { windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
  const stderr = [];
  child.stderr.on('data', chunk => stderr.push(String(chunk)));
  const ready = path.join(dir, 'word-ready.signal');
  const exit = new Promise(resolve => {
    child.once('error',error=>{stderr.push(error.message);resolve(-1);});
    child.once('close',code=>resolve(code));
  });
  const deadline = Date.now() + 150000;
  while (!fs.existsSync(ready)) {
    if (!child.pid || child.exitCode !== null) throw Error('WORD_COPY_FAILED: ' + stderr.join('').slice(-1000));
    if (Date.now() >= deadline) throw Error('WORD_READY_TIMEOUT');
    await wait(100);
  }
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(dir, 'word-source.json'), 'utf8'));
    const snapshot = await clipboard.captureClipboardSnapshot();
    assert.equal(snapshot.sequence, meta.sequence, 'clipboard mudou após a cópia nativa do Word');
    fs.writeFileSync(path.join(dir, 'word-clipboard.html'), snapshot.values.html, 'utf8');
    fs.writeFileSync(path.join(dir, 'word-clipboard.txt'), snapshot.values.plain, 'utf8');
    fs.writeFileSync(path.join(dir, 'word-clipboard.rtf'), snapshot.values.rtf, 'latin1');
    const {values, ...manifest} = snapshot;
    json(path.join(dir, 'word-clipboard-manifest.json'), {...manifest, plainInfo: values.plainInfo});
    await paste(meta, snapshot);
    return meta;
  } finally {
    fs.writeFileSync(path.join(dir, 'release-word.signal'), '', 'utf8');
    if (await exit !== 0) throw Error('WORD_COPY_FAILED: ' + stderr.join('').slice(-1000));
  }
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
      const block = document.querySelectorAll('ol > li')[5];
      if (!block?.textContent.trim().endsWith('03/05/2011;')) throw Error('DATE_WITH_SEMICOLON_NOT_FOUND');
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let node, last;
      while ((node = walker.nextNode())) if (node.data.trim()) last = node;
      const index = last.data.lastIndexOf(';');
      if (index < 0) throw Error('SEMICOLON_NOT_FOUND');
      getSelection().setBaseAndExtent(last,index,last,index+1);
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

async function runScenario(state, key, root, sourceBaseline) {
  const directory = path.join(root, 'ct-07-' + key);
  ensure(directory);
  const result = {id:scenarioName(key), directory, status:'Em execução', checks:[], errors:[], pending:[]};
  const check = checks.checkFor(result);
  const page = state.page;
  let recording;
  try {
    recording = await evidence.startRecording(directory,page);
    const target = copySource(directory);
    const base = sourceBaseline;
    const digest = sha(target);
    check('docx-hash',digest === sourceBaseline.digest,digest);
    if (digest !== sourceBaseline.digest) throw Error('CT07_SOURCE_CHANGED');
    const expected = checks.expected(base,key);
    await page.bringToFront();
    await app.openModal(page);
    const frame = await editor.frame(page);
    const initial = await editor.save(page,directory,'initial');
    assert.ok(!initial.text && !initial.images && !initial.tables.length,'EDITOR_NOT_EMPTY');
    await page.getByPlaceholder('Complemento do Tipo Peça',{exact:true}).fill(result.id+'-'+Date.now());
    await recording.capture('initial');
    const word = await runWordCopy(directory,async (meta,snapshot)=>{
      result.baseline = {sha256:digest,paragraphs:base.blocks.length,numbered:base.numbered.length,word:meta};
      if (!meta.windowCaptured) result.pending.push({id:'word-window-capture',reason:meta.windowError});
      const copy = await checks.validateCopy(page,base,snapshot.values.plain,snapshot.values.html);
      check('word-source-copy',copy.plain && copy.markers && copy.html,copy,'Inconclusivo');
      await page.bringToFront();
      await editor.positionAtDocumentEnd(page);
      await clipboard.assertResponseUnchanged(snapshot);
      await page.keyboard.press('Control+V');
      await frame.waitForFunction(()=>document.body.innerText.includes('3.364.812/MT'),null,{timeout:30000});
    });
    await wait(900);
    const original = await editor.save(page,directory,'after-word');
    await recording.capture('after-word');
    const geo = await checks.layout(frame);
    const fonts = {allowedFonts:['Arial','Aptos']};
    checks.checkLayout(check,geo,checks.expected(base,'A'),'original',fonts);
    check('word-text',editor.normalize(original.text)===base.text);
    await mutateScenario(page,frame,key);
    const before = await editor.save(page,directory,'before-preview');
    const layout = await checks.layout(frame);
    json(path.join(directory,'editor-geometry.json'),layout);
    checks.checkLayout(check,layout,expected,'editor',fonts);
    check('editor-text',editor.normalize(before.text)===expected.text);
    await recording.capture('before-preview');
    await require('./ct06-visual.cjs').captureScreens(page,frame,directory,
      name=>recording.capture(name),result);
    const html = await app.payloadContent(page);
    const preview = await app.preview(page,directory);
    result.preview = preview.metadata;
    await recording.capture('preview');
    const sent = await comparePreviewHtml(page,html,preview.requestBody.html);
    check('preview-payload',sent.equal,sent.differences);
    const sourcePdf = await checks.pdf(path.join(directory,'word.pdf'),path.join(directory,'word'),base.text);
    const audit = await checks.pdf(preview.pdf,path.join(directory,'pdf'),expected.text);
    const reference=checks.verifyPdf(directory,check,base,expected,layout,word,sourcePdf,audit,app.PROCESS_NUMBER);
    await app.back(page);
    const after = await editor.save(page,directory,'after-preview-return');
    await recording.capture('after-preview-return');
    const semantic = await compareSemanticHtml(page,before.html,after.html);
    json(path.join(directory,'preview-return-semantic-comparison.json'),semantic);
    check('preview-return-semantic',semantic.equal,semantic.differences);
    check('preview-return-structure',checks.equal(editor.structural(before),editor.structural(after)));
    const returned=await checks.layout(await editor.frame(page));
    checks.checkLayout(check,returned,expected,'retorno',fonts);
    checks.verifyReturn(directory,check,expected,returned,reference);
    result.pending.push({id:'visual-review',reason:'Inspecionar as capturas e os PDFs do Word e da prévia.'});
  } catch (error) {
    result.errors.push({message:error.message});
    if (recording) await recording.capture('scenario-error').catch(e=>result.errors.push({message:e.message}));
  } finally {
    if (recording) {
      result.recording = await recording.stop().catch(e=>({encoded:false,error:e.message}));
      if (!result.recording.encoded || !result.recording.bytes) result.pending.push({id:'video',reason:result.recording.error});
    }
    result.finishedAt = new Date().toISOString();
    result.status = result.checks.some(c=>c.status==='Reprovado') ? 'Reprovado' :
      result.pending.length || result.errors.length || result.checks.some(c=>c.status==='Inconclusivo') ? 'Inconclusivo' : 'Aprovado';
    json(path.join(directory,'resultado.json'),result);
    console.log(result.id + ': ' + result.status + ' — ' + result.checks.length + ' verificações');
  }
  return result;
}

async function run(runId, requested) {
  const root = path.resolve(__dirname, 'output', 'pamela-local', 'ct-07', runId);
  ensure(root);
  let sourceBaseline;
  try {
    const digest = sha(SOURCE);
    sourceBaseline = {...checks.baseline(SOURCE), digest};
    json(path.join(root, 'source.json'), {source:SOURCE, digest, blocks:sourceBaseline.blocks.length});
  } catch (error) {
    const incompatible = error.message === 'DOCX_BASELINE_INCOMPATIBLE';
    const code = incompatible ? error.message : 'CT07_SOURCE_READ_FAILED';
    const message = (incompatible ? 'Revisão incompatível.' : 'Falha ao ler a referência: ' + error.message) +
      ' Defina CT07_SOURCE_FILE com o ARESP original de 68 blocos e 36 itens romanos.';
    const problem = {code, message, source:SOURCE, status:'Bloqueado'};
    json(path.join(root, 'preflight.json'), problem);
    const scenarios = [{id:'CT-07',status:problem.status,errors:[problem]}];
    json(path.join(root, 'summary.json'), {runId,scenarios});
    console.error(code, message, root);
    return scenarios;
  }
  let state;
  try { state = await app.connect(); json(path.join(root, 'preflight.json'), state.preflight); }
  catch (error) {
    json(path.join(root, 'preflight.json'), error.preflight || { code: error.code, message: error.message });
    return [{ id: 'CT-07', status: 'Inconclusivo', errors: [{ message: error.message }] }];
  }
  const keys = requested.includes('CT-07') ? SCENARIOS :
    requested.map(value => value.slice(-1)).filter(value => SCENARIOS.includes(value));
  const results = [];
  for (const key of [...new Set(keys)]) {
    try {
      results.push(await runScenario(state, key, root, sourceBaseline));
    } catch (error) {
      results.push({ id: scenarioName(key), status: 'Inconclusivo', errors: [{ message: error.message }] });
    }
  }
  json(path.join(root, 'summary.json'), { runId, scenarios: results });
  return results;
}

module.exports = { run };

