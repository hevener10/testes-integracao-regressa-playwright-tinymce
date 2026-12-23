'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {popplerExecutable} = require('./pdf-audit.cjs');
const editor = require('./editor-checks.cjs');
const {baseline, expected, layout, checkLayout, json, sha, equal} = require('./ct07-checks.cjs');
const {compareSemanticHtml} = require('./semantic-html.cjs');

const filename = 'ARESP 3364812MT (202602953590).docx';
const digest = 'be214124d00667c2a348c808973159b5f69b75015bc31b96c0affbe6f241c94c';
const dates = text => text.match(/\b\d{2}\/\d{2}\/\d{4}\b/g) || [];
const slashes = text => text.split(/\s+/).filter(token => token.includes('/'));
const aligned = (values, tolerance) => values.length > 0 && Math.max(...values) - Math.min(...values) <= tolerance;

function reference() {
  // O .bat envia apenas o nome ao RDS. Ler o arquivo local de referência, nunca o texto colado.
  const requested = process.env.CT06_SOURCE_FILE || filename;
  const folder = process.env.CT06_SOURCE_DIR || path.join(process.env.USERPROFILE,
    'OneDrive - STJ- Superior Tribunal de Justiça', 'RDS-Testes');
  const file = path.isAbsolute(requested) ? requested : path.join(folder, filename);
  if (sha(fs.readFileSync(file)) !== digest) throw Error('CT06_ARESP_DOCX_DIVERGENTE');
  return expected(baseline(file), 'A');
}

async function geometry(frame) {
  return frame.evaluate(() => {
    const origin = document.body.getBoundingClientRect().left;
    const empty = [], items = [];
    const blocks = [...document.body.querySelectorAll('p,li')]
      .filter(b => !b.closest('[data-mce-bogus],[data-documento-paginacao]'));
    for (const [index, block] of blocks.entries()) {
      const style = getComputedStyle(block);
      const line = parseFloat(style.lineHeight) / parseFloat(style.fontSize);
      if (!block.textContent.trim()) {
        empty.push({paragraph:index + 1, align:style.textAlign, left:parseFloat(style.marginLeft),
          indent:parseFloat(style.textIndent), line});
      }
      if (block.tagName !== 'LI') continue;
      const range = document.createRange();
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      const starts = [];
      let node, y;
      while ((node = walker.nextNode())) {
        for (const word of node.data.matchAll(/\S+/g)) {
          range.setStart(node, word.index);
          range.setEnd(node, word.index + word[0].length);
          for (const rect of range.getClientRects()) {
            if (!rect.width || (y !== undefined && Math.abs(y - rect.y) < 5)) continue;
            starts.push(rect.left - origin);
            y = rect.y;
          }
        }
      }
      items.push({paragraph:index + 1, starts, align:style.textAlign, line, display:style.display,
        position:style.listStylePosition, marker:getComputedStyle(block, '::marker').content});
    }
    return {empty, items, lists:document.body.querySelectorAll('ol').length};
  });
}

function checkEmpty(empty) {
  // Medidas em px (twips / 15) e entrelinhas relativas do RTF original.
  const styles = [
    [2, 'center', 0, 0], [3, 'center', 1447/15, -2], [5, 'center', 0, 0], [6, 'center', 0, 0],
    [7, 'justify', 0, 0, 1.5], [9, 'justify', 0, 47.2, 1.5], [65, 'left', 0, 0],
    [67, 'left', 0, 0, 278/240], [68, 'left', 0, 0, 278/240]
  ];
  assert.deepEqual(empty.map(p=>p.paragraph), styles.map(s=>s[0]));
  for (const [paragraph, align, left, indent, line] of styles) {
    const actual = empty.find(p=>p.paragraph === paragraph);
    assert.ok(actual.align === align && Math.abs(actual.left - left) < .1 &&
      Math.abs(actual.indent - indent) < .1 && (!line || Math.abs(actual.line - line) < .01),
      'Estilo incorreto no parágrafo vazio ' + paragraph + ': ' + JSON.stringify(actual));
  }
}

async function validate(page, dir, check, after) {
  const base = reference();
  const frame = await editor.frame(page);
  const geo = await layout(frame);
  const detail = await geometry(frame);
  json(dir, 'ct06-formatting', {sha256:digest, geo, ...detail});
  checkLayout((id, ok) => check(id, () => assert.ok(ok, 'Divergência em ct06-formatting.json: ' + id)),
    geo, base, 'ct06-editor', {allowedFonts:['Arial','Aptos']});
  check('ct06-editor-vazios', () => checkEmpty(detail.empty));
  check('ct06-editor-recuos', () => {
    assert.equal(detail.lists, 1);
    assert.equal(detail.items.length, base.markers.length);
    assert.ok(detail.items.every(item => item.starts.length && item.display === 'list-item' &&
      item.position === 'outside' && item.marker === 'normal' && item.align === 'justify' &&
      Math.abs(item.line - 1.5) < .01), 'Itens sem marcador nativo, alinhamento ou entrelinha do Word');
    const starts = detail.items.flatMap(item=>item.starts);
    assert.ok(starts.length > detail.items.length && aligned(starts, 1),
      'Início das linhas dos itens varia mais de 1 px');
  });
  check('ct06-editor-datas', () => assert.ok(equal(dates(after.text), base.dates)));
  check('ct06-editor-barras', () => assert.ok(equal(slashes(after.text), base.slashes)));
  check('ct06-editor-serializado', () => {
    assert.equal((after.html.match(/<li\b/gi) || []).length, base.markers.length);
    assert.ok(editor.normalize(after.text) === base.text, 'Texto consolidado diferente do DOCX');
  });
}

async function edit(page, dir, check, capture) {
  const frame = await editor.frame(page);
  const base = reference();
  const before = await editor.save(page, dir, 'ct06-before-edit');
  if (!check('ct06-edit-lista', () => assert.equal((before.html.match(/<li\b/gi) || []).length, 36))) return;
  // Dividir no início de II cria um novo II vazio; o antigo II passa a III.
  // Backspace no início de III reúne os dois itens sem inserir texto de teste.
  const position = async index => frame.locator('ol > li').nth(index).evaluate(item => {
    const editor = window.parent.tinymce.activeEditor;
    item.scrollIntoView({block:'center'});
    editor.focus();
    const first = document.createTreeWalker(item, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    range.setStart(first || item, 0);
    range.collapse(true);
    editor.selection.setRng(range);
  });
  const original = base.numbered.map(i => base.blocks[i]);
  const inserted = [original[0], '', ...original.slice(1)];
  async function step(key, name, expectedItems) {
    await page.keyboard.press(key);
    await page.waitForTimeout(500);
    const state = await editor.save(page, dir, name);
    const items = await frame.evaluate(() => [...document.querySelectorAll('ol > li')].map(item => ({
      text:item.textContent.replace(/\s+/g, ' ').trim(), start:item.parentElement.start,
      reversed:item.parentElement.reversed, position:[...item.parentElement.children].indexOf(item),
      fixed:item.hasAttribute('value'), style:getComputedStyle(item).listStyleType
    })));
    await capture(name);
    check(name, () => {
      assert.ok(equal(items.map(i=>i.text), expectedItems), 'Ordem ou conteúdo dos itens diverge do DOCX');
      assert.ok(items.every((item,i) => !item.fixed && !item.reversed && item.start + item.position === i + 1 &&
        item.style === 'upper-roman'), 'Renumeração automática incorreta');
      editor.assertSame(before, state);
    });
    return state;
  }
  await position(1);
  await capture('ct06-before-edit');
  const split = await step('Enter', 'ct06-insert', inserted);
  const undo = await step('Control+z', 'ct06-insert-undo', original);
  const redo = await step('Control+y', 'ct06-insert-redo', inserted);
  await position(2);
  const merged = await step('Backspace', 'ct06-delete', original);
  const unmerged = await step('Control+z', 'ct06-delete-undo', inserted);
  const remerged = await step('Control+y', 'ct06-delete-redo', original);
  // Excluir é uma nova edição: o TinyMCE pode proteger espaços junto a uma data.
  // Desfazer as duas operações para levar à prévia exatamente a colagem inicial.
  await step('Control+z', 'ct06-restore-split', inserted);
  const restored = await step('Control+z', 'ct06-restore-paste', original);
  const pairs = {insertUndo:[before,undo], insertRedo:[split,redo], deleteUndo:[redo,unmerged],
    deleteRedo:[merged,remerged], original:[before,restored]};
  const comparisons = {};
  for (const [name, [from, to]] of Object.entries(pairs)) {
    comparisons[name] = await compareSemanticHtml(page, from.html, to.html);
    check('ct06-edit-' + name, () => assert.ok(comparisons[name].equal));
  }
  json(dir, 'ct06-edit-restored', comparisons);
}

function pdfBody(audit, base) {
  const lines = audit.pages.flatMap(p=>p.lines).filter(line => line.text.trim());
  // Excluir o título repetido pelo modelo institucional e a assinatura do sistema.
  const first = lines.findIndex((l,i) => editor.normalize(l.text) === base.blocks[0] &&
    editor.normalize(lines[i+1]?.text) === base.blocks[3]);
  const last = lines.findIndex((l,i) => i > first && editor.normalize(l.text) === base.blocks.filter(Boolean).at(-1));
  if (first < 0 || last < 0) return {text:'', labels:[], starts:[], positions:[]};
  const labels = [], starts = [], positions = [];
  const text = lines.slice(first, last + 1).map(line => {
    const value = editor.normalize(line.text);
    const items = line.items.filter(item => item.str.trim());
    const label = /^([IVXLCDM]+\.)(?=\s|$)/.exec(value)?.[1];
    if (!label) return value;
    labels.push(label);
    if (editor.normalize(items[0]?.str) === label && items.length > 1) {
      starts.push(items[1].x);
      positions.push({page:line.page, label, left:items[0].x, right:items[0].x + items[0].width, text:items[1].x});
    }
    return value.slice(label.length).trim();
  });
  return {text:editor.normalize(text.join(' ')), labels, starts, positions};
}

async function preview(page, dir, check, preview, audit) {
  const base = reference();
  const body = pdfBody(audit, base);
  json(dir, 'ct06-pdf-formatting', body);
  check('ct06-pdf-paginas', () => {
    let visual = audit.visual;
    if (!visual.rendered) {
      const pdftoppm = popplerExecutable('pdftoppm');
      if (!pdftoppm) throw new Error('POPPPLER_NOT_FOUND');
      execFileSync(pdftoppm, ['-r', '96', '-png', preview.pdf, path.join(dir,'pdf-page')],
        {windowsHide:true, timeout:60000});
      const files = fs.readdirSync(dir).filter(n=>/^pdf-page-\d+\.png$/.test(n)).map(n=>path.join(dir,n));
      visual = {rendered:true, source:'PATH', files};
      json(dir, 'pdf-audit', {...audit, visual});
    }
    assert.equal(visual.files.length, audit.pageCount);
  });
  check('ct06-pdf-lista', () => assert.deepEqual(body.labels, base.markers));
  check('ct06-pdf-recuos', () => {
    assert.equal(body.starts.length, base.markers.length);
    assert.ok(aligned(body.starts, .75), 'Início dos itens do PDF varia mais de 1 px');
    assert.ok(body.positions.every(p => p.left >= 35 && p.right <= p.text + .75), 'Marcador fora da margem ou sobre o texto');
  });
  check('ct06-pdf-texto', () => assert.ok(body.text === base.text, 'Texto ordenado do PDF diferente do DOCX'));
  check('ct06-pdf-datas', () => assert.ok(equal(dates(body.text), base.dates)));
  check('ct06-pdf-barras', () => assert.ok(equal(slashes(body.text), base.slashes)));
}

module.exports = {validate, edit, preview};
