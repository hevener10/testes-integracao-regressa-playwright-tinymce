'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const normalize = s => String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
async function frame(page) {
  const handle = await page.locator('iframe[title="Área de texto rico"]').first().elementHandle();
  assert.ok(handle, 'iframe real do TinyMCE ausente');
  const result = await handle.contentFrame();
  await handle.dispose();
  assert.ok(result, 'frame real indisponível');
  return result;
}
async function positionAtDocumentEnd(page) {
  const f = await frame(page);
  return f.evaluate(() => {
    const editor = window.parent.tinymce.activeEditor;
    if (editor.getDoc() !== document || !document.body.isContentEditable) throw new Error('EDITOR_NOT_EDITABLE');
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(document.body);
    range.collapse(false);
    editor.selection.setRng(range);
    const current = editor.selection.getRng();
    const tail = document.createRange();
    tail.selectNodeContents(document.body);
    tail.setStart(current.endContainer, current.endOffset);
    const remaining = tail.cloneContents();
    const significant = [...remaining.querySelectorAll('*')].filter(element =>
      !element.closest('[data-mce-bogus],[data-documento-paginacao],[data-documento-selecao-paginada]')
      && element.getAttribute('aria-hidden') !== 'true');
    return {
      focused: document.hasFocus(), collapsed: current.collapsed,
      container: current.startContainer.nodeName, offset: current.startOffset,
      trailingText: remaining.textContent.trim().length,
      trailingElements: significant.map(element => element.tagName),
      trailingContent: significant.filter(element => /^(TABLE|IMG|BR)$/.test(element.tagName)).length,
      insideTable: !!editor.dom.getParent(current.startContainer, 'table'),
      tables: document.body.querySelectorAll('table').length
    };
  });
}

async function read(page) {
  const f=await frame(page);
  return f.evaluate(() => {
    const editor = window.parent?.tinymce?.activeEditor;
    if (!editor) throw new Error('TINYMCE_NOT_READY');
    const host = window.parent?.document.querySelector('app-template-editor');
    const component = host && window.parent?.ng?.getComponent(host);
    if (!component?.obterConteudoDocumento) throw new Error('CONSOLIDATED_CONTENT_API_NOT_AVAILABLE');
    const html = component.obterConteudoDocumento();
    const box = document.createElement('div'); box.innerHTML = html;
    const normalizedText = e => {
      const clone=e.cloneNode(true);
      clone.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6').forEach(block=>block.appendChild(document.createTextNode(' ')));
      clone.querySelectorAll('br').forEach(br=>br.replaceWith(document.createTextNode(' ')));
      return (clone.textContent || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
    };
    const selectedCells = new Set(editor.model.table.getSelectedCells());
    const tables = [...editor.getBody().querySelectorAll('table')].map((table, ti) => {
      const rows = [...table.rows].filter(r => r.closest('table') === table);
      const grid = [], cells = [];
      rows.forEach((row, ri) => {
        grid[ri] ||= [];
        let col = 0;
        [...row.cells].forEach((cell, ci) => {
          while (grid[ri][col] !== undefined) col++;
          const style = getComputedStyle(cell), rect = cell.getBoundingClientRect().toJSON();
          const record = { key: `${ti}:${ri}:${ci}`, table: ti, row: ri, index: ci, col,
            rowspan: cell.rowSpan, colspan: cell.colSpan, text: normalizedText(cell),
            rect, style: { fontFamily: style.fontFamily, fontSize: style.fontSize, textAlign: style.textAlign,
              verticalAlign: style.verticalAlign, borders: [style.borderTop, style.borderRight, style.borderBottom, style.borderLeft] },
            selected: selectedCells.has(cell),
            visualSelected: cell.hasAttribute('data-mce-selected'),
            background: style.backgroundColor, selectedShadow: style.boxShadow };
          for (let r = ri; r < ri + cell.rowSpan; r++) {
            grid[r] ||= [];
            for (let c = col; c < col + cell.colSpan; c++) grid[r][c] = record.key;
          }
          cells.push(record); col += cell.colSpan;
        });
      });
      return { index: ti, rows: rows.length, columns: Math.max(0, ...grid.map(r=>r.length)), cells,
        rect: table.getBoundingClientRect().toJSON(), columnsCss: [...table.querySelectorAll(':scope > colgroup > col')].map(e=>e.style.width), grid };
    });
    return { html, text: normalizedText(box), tables, images: box.querySelectorAll('img').length,
      dates: [...box.textContent.matchAll(/\b\d{2}\/\d{2}\/\d{4}\b/g)].map(m=>m[0]),
      markers: [...box.querySelectorAll('*')].flatMap(e=>[...e.attributes].map(a=>a.name)).filter(a=>/^(data-mce-|data-documento-(paginacao|selecao|bloco|celula-fragmentada))/.test(a)),
      selected: tables.flatMap(t=>t.cells.filter(c=>c.selected)),
      selectedVisual: tables.flatMap(t=>t.cells.filter(c=>c.visualSelected)) };
  });
}
function structural(state) {
  return { text: state.text, images: state.images, tables: state.tables.map(t=>({rows:t.rows,columns:t.columns,cells:t.cells.map(c=>({row:c.row,col:c.col,text:c.text,rowspan:c.rowspan,colspan:c.colspan}))})) };
}
function assertSame(expected, actual) { assert.deepEqual(structural(actual), structural(expected)); }
async function save(page, dir, name) {
  const state = await read(page);
  fs.writeFileSync(path.join(dir, `${name}.html`), state.html);
  fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(state,null,2));
  return state;
}
function cellLocator(f, cell) { return f.locator('table').nth(cell.table).locator('tr').nth(cell.row).locator('td,th').nth(cell.index); }
async function clickCell(page,f,cell,shift=false){
  const target=cellLocator(f,cell);
  await target.evaluate(e=>e.scrollIntoView({block:'center',inline:'nearest'}));
  const box=await target.boundingBox();
  assert.ok(box,'célula sem posição visível');
  if(shift)await page.keyboard.down('Shift');
  try{await page.mouse.click(box.x+Math.min(box.width/2,10),box.y+Math.min(box.height/2,10));}
  finally{if(shift)await page.keyboard.up('Shift');}
}
async function menu(page, section, action) {
  await page.locator('.tox-menubar').getByRole('menuitem',{name:'Tabela',exact:true}).click({noWaitAfter:true});
  const item = page.getByRole('menu').last().getByText(section,{exact:true});
  assert.equal(await item.count(),1,`submenu real ${section} ausente`);
  await item.hover();
  const command = page.getByRole('menu').last().getByText(action,{exact:true});
  assert.equal(await command.count(),1,`ação real ${action} ausente`);
  const disabled = await command.evaluate(e => e.closest('[role=menuitem]')?.getAttribute('aria-disabled'));
  assert.notEqual(disabled,'true',`ação real ${action} desabilitada`);
  await command.click({noWaitAfter:true});
  await page.waitForTimeout(900);
}
async function selectColumn(page, f, cell) {
  await clickCell(page,f,cell);
  await page.getByRole('button',{name:/Selecionar linha ou coluna/i}).click({noWaitAfter:true});
  await page.getByRole('menu').last().getByText('Coluna inteira',{exact:true}).click({noWaitAfter:true});
  await page.waitForTimeout(300);
}
function columnExpected(table, start, end) {
  let min=start,max=end+1,changed=true;
  while(changed){changed=false;for(const c of table.cells){if(c.col<max && c.col+c.colspan>min && (c.col<min || c.col+c.colspan>max)){min=Math.min(min,c.col);max=Math.max(max,c.col+c.colspan);changed=true;}}}
  return table.cells.filter(c=>c.col<max && c.col+c.colspan>min).map(c=>c.key).sort();
}
function rowExpected(table,start,end){
  let min=start,max=end+1,changed=true;
  while(changed){changed=false;for(const c of table.cells){if(c.row<max&&c.row+c.rowspan>min&&(c.row<min||c.row+c.rowspan>max)){min=Math.min(min,c.row);max=Math.max(max,c.row+c.rowspan);changed=true;}}}
  return table.cells.filter(c=>c.row<max&&c.row+c.rowspan>min).map(c=>c.key).sort();
}
function assertSelection(state, expected) {
  assert.deepEqual(state.selected.map(c=>c.key).sort(),expected,'seleção lógica difere do intervalo esperado');
  assert.deepEqual(state.selectedVisual.map(c=>c.key).sort(),expected,'destaque difere da seleção lógica');
  assert.ok(state.selectedVisual.every(c=>/21,\s*101,\s*192|1565c0|b4d7ff/i.test(`${c.selectedShadow||''} ${c.background||''}`)),'destaque azul não foi comprovado por estilo');
  const right=Math.max(...state.selectedVisual.map(c=>c.rect.right)),bottom=Math.max(...state.selectedVisual.map(c=>c.rect.bottom));
  assert.ok(right>0&&bottom>0,'limite geométrico do destaque ausente');
}
async function exercise(page,dir,capture,check) {
  console.log('operações: lendo grade');
  let f=await frame(page), before=await save(page,dir,'before-operations');
  const table=before.tables.find(t=>t.cells.some(c=>c.rowspan>1||c.colspan>1)) || before.tables[0];
  assert.ok(table?.cells.length,'nenhuma tabela real colada');
  const anchor=table.cells.find(c=>c.col+c.colspan===table.columns && c.colspan===1) || table.cells[table.cells.length-1];
  await selectColumn(page,f,anchor);
  console.log('operações: última coluna selecionada');
  let selected=await save(page,dir,'selection-last-column');
  await capture('selection-last-column-top');
  check('select-last-column',()=>assertSelection(selected,columnExpected(table,anchor.col,anchor.col)));
  check('select-last-column-right-edge',()=>assert.ok(Math.abs(Math.max(...selected.selectedVisual.map(c=>c.rect.right))-selected.tables[table.index].rect.right)<=1));
  const last=selected.selected[selected.selected.length-1];
  if(last){await cellLocator(f,last).evaluate(e=>e.scrollIntoView({block:'center',inline:'nearest'}));await capture('selection-last-column-bottom');}
  const adjacent=table.cells.find(c=>c.col===Math.max(0,anchor.col-1) && c.colspan===1);
  if(adjacent){
    console.log('operações: ampliando seleção com Shift');
    await clickCell(page,f,adjacent,true);
    selected=await save(page,dir,'selection-two-columns-shift');
    await capture('selection-two-columns-shift');
    check('select-two-columns-shift',()=>assertSelection(selected,columnExpected(table,adjacent.col,anchor.col)));
    console.log('operações: seleção dupla conferida');
  }
  console.log('operações: linha inteira');
  const row=table.cells.find(c=>c.row===Math.min(2,table.rows-1));
  await clickCell(page,f,row);
  await page.getByRole('button',{name:/Selecionar linha ou coluna/i}).click({noWaitAfter:true});
  await page.getByRole('menu').last().getByText('Linha inteira',{exact:true}).click({noWaitAfter:true});
  const rowSelection=await save(page,dir,'selection-row');
  check('select-row',()=>assertSelection(rowSelection,rowExpected(table,row.row,row.row)));
  await capture('selection-row');
  const square=table.cells.find(a=>a.rowspan===1&&a.colspan===1&&[
    [a.row,a.col+1],[a.row+1,a.col],[a.row+1,a.col+1]
  ].every(([r,c])=>table.cells.some(b=>b.row===r&&b.col===c&&b.rowspan===1&&b.colspan===1)));
  if(square){
    const endCell=table.cells.find(c=>c.row===square.row+1&&c.col===square.col+1);
    await clickCell(page,f,square);await clickCell(page,f,endCell,true);
    const range=await save(page,dir,'selection-2x2');
    const expected=table.cells.filter(c=>c.row>=square.row&&c.row<=square.row+1&&c.col>=square.col&&c.col<=square.col+1).map(c=>c.key).sort();
    check('select-2x2-shift',()=>assertSelection(range,expected));await capture('selection-2x2');
  }
  const merged=table.cells.find(c=>c.rowspan>1 || c.colspan>1);
  console.log('operações: dividindo célula mesclada');
  if(!merged){
    await capture('split-unavailable-no-merged-cell');
    return { splitSkipped: true, reason: 'NO_MERGED_CELL_IN_SOURCE' };
  }
  await clickCell(page,f,merged);
  await capture('before-split-merged');
  await menu(page,'Célula','Dividir célula');
  const split=await save(page,dir,'after-split');
  check('split-real-cell',()=>{
    assert.equal(split.tables[table.index].rows,table.rows); assert.equal(split.tables[table.index].columns,table.columns);
    assert.equal(split.tables[table.index].cells.length,table.cells.length+merged.rowspan*merged.colspan-1);
    assert.equal(normalize(split.text),normalize(before.text),'conteúdo alterado pela divisão');
  });
  await capture('after-split');
  await page.getByRole('button',{name:'Desfazer',exact:true}).click({noWaitAfter:true});await page.waitForTimeout(800);
  console.log('operações: undo da divisão');
  const undone=await save(page,dir,'split-undone');check('split-undo',()=>assertSame(before,undone));await capture('split-undone');
  await page.getByRole('button',{name:'Refazer',exact:true}).click({noWaitAfter:true});await page.waitForTimeout(800);
  console.log('operações: redo da divisão');
  const redone=await save(page,dir,'split-redone');check('split-redo',()=>assertSame(split,redone));await capture('split-redone');
  const tail=redone.tables[table.index].cells.find(c=>c.col+c.colspan===table.columns);
  await selectColumn(page,f,tail);
  const end=await save(page,dir,'selection-after-split');
  check('select-after-split',()=>assertSelection(end,columnExpected(redone.tables[table.index],tail.col,tail.col+tail.colspan-1)));
  check('select-after-split-right-edge',()=>assert.ok(Math.abs(Math.max(...end.selectedVisual.map(c=>c.rect.right))-end.tables[table.index].rect.right)<=1));
  await cellLocator(f,tail).evaluate(e=>e.scrollIntoView({block:'center',inline:'nearest'})); await capture('selection-after-split-bottom');
  return redone;
}
module.exports={frame,positionAtDocumentEnd,read,save,structural,assertSame,exercise,normalize};
