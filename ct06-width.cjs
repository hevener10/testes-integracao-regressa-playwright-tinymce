'use strict';

// Exercício opt-in da decisão funcional de tabelas largas. Este módulo é
// chamado pelo CT-06 depois da prévia original e mantém a rodada de ajuste em
// uma subpasta própria, sem substituir as evidências da colagem.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const editor = require('./editor-checks.cjs');
const app = require('./application.cjs');

const { comparePreviewHtml } = require('./semantic-html.cjs');
const { auditPdf } = require('./pdf-audit.cjs');
const contentWidth = (210 - 2 * 12.7) * 96 / 25.4;
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const saveJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2));
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 2,
  `largura esperada: ${expected}px; medida: ${actual}px`);

async function measure(page, html) {
  return page.evaluate(value => {
    const template = document.createElement('template');
    template.innerHTML = value;
    const table = template.content.querySelector('table');
    if (!table) return null;
    const width = table.style.width || table.getAttribute('width') || '';
    const match = /^(\d+(?:\.\d+)?)(pt|px)?$/i.exec(width);
    return {
      width, px: match ? Number(match[1]) * (match[2] === 'pt' ? 96 / 72 : 1) : null,
      grid: Array.from(table.rows, row => Array.from(row.cells, c => [c.rowSpan, c.colSpan]))
    };
  }, html);
}

async function selectFirstCell(page) {
  const frame = await editor.frame(page);
  const cell = frame.locator('table').first().locator('td,th').first();
  await cell.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest' }));
  await cell.click({ noWaitAfter: true });
}

async function lastColumn(page, table, capture, check) {
  const last = table.cells.find(c => c.col === 18 && c.colspan === 1);
  if (!last) return check('ct06-width-column-s', () => assert.fail('Coluna S ausente.'));
  const frame = await editor.frame(page);
  const target = frame.locator('table').first().locator('tr').nth(last.row).locator('td,th').nth(last.index);
  await target.scrollIntoViewIfNeeded();
  const visible = await target.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.left >= -1 && rect.right <= document.documentElement.clientWidth + 1 &&
      el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  });
  check('ct06-width-column-s', () => assert.ok(visible, 'Não foi possível alcançar a coluna S.'));
  await capture('width-last-column');
}

async function validate(page, directory, check, capture, beforeState) {
  const state = beforeState || await editor.read(page);
  const table = state.tables[0];
  if (!table) {
    check('ct06-width-table-present', () => assert.fail('nenhuma tabela disponível para o cenário de largura'));
    return { skipped: true, reason: 'NO_TABLE' };
  }

  const fitDir = path.join(directory, 'width-manual-fit');
  fs.mkdirSync(fitDir, { recursive: true });
  const source = await measure(page, fs.readFileSync(path.join(directory, 'ct06-paste-html.html'), 'utf8'));
  const original = await measure(page, readJson(path.join(directory, 'preview-request.json')).body.html);
  saveJson(path.join(fitDir, 'width-original.json'), { source, original, rendered:table.rect.width });
  check('ct06-width-original-grid', () => {
    assert.deepEqual([table.rows, table.columns, table.cells.length], [44, 19, 772]);
    assert.deepEqual(original?.grid, source?.grid);
  });
  check('ct06-width-original-preserved', () => {
    assert.ok(source?.px > contentWidth);
    near(table.rect.width, source.px);
    near(original?.px, source.px);
  });

  await lastColumn(page, table, capture, check);
  await selectFirstCell(page);
  await page.getByRole('button', { name: 'Ajustar as colunas da tabela', exact: true }).click();
  const fit = page.getByRole('menu').last().getByText('Ajustar à largura do documento', { exact: true });
  await fit.click({ noWaitAfter: true });
  await page.waitForTimeout(900);

  const fitted = await editor.save(page, fitDir, 'after-fit-window');
  const fittedTable = fitted.tables[table.index];
  check('ct06-width-manual-fit-applied', () => near(fittedTable?.rect.width, contentWidth));
  check('ct06-width-manual-fit-keeps-grid', () => editor.assertSame(state, fitted));
  await capture('width-after-fit-window');

  const serialized = await app.payloadContent(page);
  fs.writeFileSync(path.join(fitDir, 'modal-serialized-fit.html'), serialized);
  const preview = await app.preview(page, fitDir);
  const payload = await measure(page, preview.requestBody.html);
  const comparison = await comparePreviewHtml(page, serialized, preview.requestBody.html);
  saveJson(path.join(fitDir, 'width-fit.json'), {payload, comparison, rendered:fittedTable?.rect.width});
  check('ct06-width-manual-fit-payload', () => {
    assert.equal(comparison.equal, true);
    assert.deepEqual(payload?.grid, original?.grid);
    near(payload?.px, contentWidth);
  });
  const audit = await auditPdf(preview.pdf, fitDir, {
    expectedText:fitted.text, expectedDates:[...new Set(fitted.dates)],
    expectedCells:table.cells.map(cell => cell.text)
  });
  check('ct06-width-manual-fit-a4', () => assert.ok(audit.pages.length && audit.pages.every(p=>p.a4)));
  check('ct06-width-manual-fit-dates', () => {
    assert.deepEqual(audit.dates.fragmented, []);
    assert.equal(fitted.dates.length, 30);
    for (const date of audit.dates.details) assert.equal(date.preservedCount, date.expectedCount);
  });
  await capture('width-preview-fit');
  await app.back(page);

  const returned = await editor.save(page, fitDir, 'after-fit-preview-return');
  check('ct06-width-fit-preview-return', () => {
    editor.assertSame(fitted, returned);
    near(returned.tables[table.index]?.rect.width, contentWidth);
  });

  await capture('width-after-fit-preview-return');
  await selectFirstCell(page);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(900);
  const restored = await editor.save(page, fitDir, 'after-fit-undo');
  const restoredTable = restored.tables[table.index];
  const restoredRecord = await measure(page, restored.html);
  saveJson(path.join(fitDir, 'width-restored.json'), {restoredRecord, rendered:restoredTable?.rect.width});
  check('ct06-width-undo-restores-grid', () => editor.assertSame(state, restored));
  check('ct06-width-undo-restores-size', () => {
    near(restoredTable?.rect.width, table.rect.width);
    near(restoredRecord?.px, table.rect.width);
    assert.deepEqual(restoredTable?.columnsCss, table.columnsCss);
  });
  await capture('width-after-undo');

  if (!audit.visual.rendered || audit.visual.files.length !== audit.pageCount) {
    throw new Error('CT06_WIDTH_PREVIEW_RENDER_INCOMPLETE');
  }
  return {
    originalWidth: table.rect.width,
    fittedWidth: fittedTable?.rect.width,
    restoredWidth: restoredTable?.rect.width,
    rendered: audit.visual.rendered && !!audit.visual.files.length,
    rows: table.rows,
    columns: table.columns,
    cells: table.cells.length,
    preview: preview.metadata
  };
}

module.exports = { validate };
