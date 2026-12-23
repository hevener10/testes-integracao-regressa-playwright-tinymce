'use strict';

const fs = require('node:fs');
const path = require('node:path');
const editor = require('./editor-checks.cjs');
const { compare } = require('./ct06-reference.cjs');

const json = (dir, name, value) => fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(value, null, 2));

function attach(page, dir) {
  const records = [];
  const jobs = [];
  function listener(message) {
    if (!message.text().startsWith('[TinyMCE clipboard]')) return;
    const {url, lineNumber, columnNumber} = message.location();
    const record = {
      at: new Date().toISOString(), type: message.type(),
      location: {url: url?.split(/[?#]/)[0], lineNumber, columnNumber}
    };
    records.push(record);
    jobs.push(Promise.all(message.args().map(async arg => {
      try { return await arg.jsonValue(); }
      catch (error) {
        record.error = error.message;
        return {error: 'CONSOLE_ARGUMENT_UNAVAILABLE'};
      }
    })).then(args => {
      record.title = args[0];
      record.args = args;
    }));
  }
  page.on('console', listener);
  return async function finish(result) {
    page.off('console', listener);
    await Promise.all(jobs);
    json(dir, 'console-detalhado', records);
    const prepared = records.findLast(r => /preparado para inserção/i.test(r.title))?.args[1]?.html;
    if (typeof prepared === 'string') fs.writeFileSync(path.join(dir, 'editor-prepared.html'), prepared);
    result.console = {count: records.length, prepared: typeof prepared === 'string'};
    if (records.some(r => r.error)) result.pending.push({id: 'ct06-console', reason: 'Argumento do console indisponível.'});
    if (result.pasteEvent?.present && !records.length) result.pending.push({id: 'ct06-console', reason: 'Log do TinyMCE ausente.'});
    if (result.visual && !result.console.prepared && result.pasteEvent?.metrics?.source !== 'plain') {
      result.pending.push({id: 'ct06-prepared', reason: 'HTML preparado para inserção não registrado.'});
    }
  };
}

async function readGeometry() {
  const body = document.body;
  const box = body.getBoundingClientRect();
  const excluded = '[data-mce-bogus],[data-documento-paginacao],[data-documento-selecao-paginada]';
  const nodes = [...body.querySelectorAll('p,div,li,img,table,td,th,h1,h2,h3,pre,span')].filter(el => !el.closest(excluded));
  const items = nodes.map(el => {
    const rect = el.getBoundingClientRect(), s = getComputedStyle(el);
    return {
      tag: el.tagName, top: rect.top - box.top, left: rect.left - box.left, width: rect.width, height: rect.height,
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, font: s.fontFamily, size: s.fontSize, color: s.color,
      bg: s.backgroundColor, align: s.textAlign, borders: [s.borderTop, s.borderRight, s.borderBottom, s.borderLeft],
      weight: s.fontWeight, wrap: s.whiteSpace, italic: s.fontStyle, indent: s.textIndent, margin: s.marginLeft,
      decoration: s.textDecoration, text: el.innerText, inTable: !!el.closest('table'),
      natural: el.tagName === 'IMG' ? [el.naturalWidth, el.naturalHeight] : undefined
    };
  });
  const fonts = new Set(), byCell = new Map(), cellFonts = {};
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent.trim() || n.parentElement.closest(excluded)) continue;
    const font = getComputedStyle(n.parentElement).fontFamily;
    fonts.add(font);
    const td = n.parentElement.closest('td,th');
    if (!td) continue;
    if (!byCell.has(td)) byCell.set(td, new Set());
    byCell.get(td).add(font);
  }
  body.querySelectorAll('table').forEach((table, ti) => [...table.rows].forEach((tr, ri) => {
    [...tr.cells].forEach((td, ci) => {
      if (byCell.has(td)) cellFonts[[ti, ri, ci].join(':')] = [...byCell.get(td)];
    });
  }));
  return {items, cellFonts, textFonts: [...fonts], visibleText: body.innerText, pages: body.dataset.documentoPaginas,
    width: box.width, height: box.height, view: [innerWidth, innerHeight],
    scroll: [document.scrollingElement.scrollWidth, document.scrollingElement.scrollHeight]};
}

// Lê as linhas consolidadas sem incluir o trilho de paginação e sem executar HTML da origem.
function readLines({html, initial}) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const root = template.content;
  if (initial && html.startsWith(initial)) template.innerHTML = html.slice(initial.length);
  else if (root.firstElementChild?.outerHTML === '<div>&nbsp;</div>' && root.childElementCount > 1) {
    root.firstElementChild.remove();
  }
  const blocks = [...root.querySelectorAll('p,div,pre')].filter(el => !el.querySelector('p,div,pre'));
  const lines = blocks.flatMap(block => {
    if (block.children.length === 1 && block.firstElementChild.tagName === 'BR' && !block.textContent) return [''];
    block.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
    return block.textContent.split('\n');
  });
  return blocks.length ? lines : root.textContent.split('\n');
}

// O editor pode ter a barra vertical no contêiner do iframe e a horizontal no próprio documento.
function scrollBoxes(frame, position) {
  const boxes = [frame.contentDocument.scrollingElement];
  for (let el = frame.parentElement; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if ((el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(style.overflowY)) ||
        (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(style.overflowX))) boxes.push(el);
  }
  return boxes.map((el, i) => {
    if (position?.[i]) el.scrollTo({left: position[i][0], top: position[i][1], behavior: 'instant'});
    return {x: el.scrollLeft, y: el.scrollTop, width: el.clientWidth, height: el.clientHeight,
      maxX: el.scrollWidth - el.clientWidth, maxY: el.scrollHeight - el.clientHeight};
  });
}

function offsets(limit, viewport) {
  if (viewport <= 0) throw new Error('CT06_EMPTY_VIEWPORT');
  const result = [0];
  while (result.at(-1) < limit && result.length <= 150) result.push(Math.min(limit, result.at(-1) + Math.max(1, viewport - 36)));
  return result;
}

async function captureScreens(page, frame, dir, capture, result) {
  const handle = await frame.frameElement();
  const shots = [];
  let boxes;
  try {
    boxes = await handle.evaluate(scrollBoxes);
    let positions = [[]];
    for (const box of boxes) {
      const next = [];
      outer: for (const x of offsets(box.maxX, box.width)) {
        for (const y of offsets(box.maxY, box.height)) {
          for (const pos of positions) {
            next.push([...pos, [x, y]]);
            if (next.length > 150) break outer;
          }
        }
      }
      positions = next;
    }
    if (positions.length > 150) result.pending.push({id: 'ct06-screens', reason: 'Mais de 150 telas necessárias.'});
    for (const pos of positions.slice(0, 150)) {
      const observed = await handle.evaluate(scrollBoxes, pos);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      const key = 'editor-' + String(shots.length + 1).padStart(3, '0');
      const image = await capture(key);
      shots.push({key, pos, observed, captured: !!image});
      if (observed.some((box, i) => Math.abs(box.x - pos[i][0]) > 1 || Math.abs(box.y - pos[i][1]) > 1)) {
        result.pending.push({id: 'ct06-scroll-' + key, reason: 'Posição de rolagem não atingida.'});
      }
    }
  } finally {
    json(dir, 'telas', shots);
    try { if (boxes) await handle.evaluate(scrollBoxes, boxes.map(b => [b.x, b.y])); }
    finally { await handle.dispose(); }
  }
  return shots.length;
}

async function inspect(page, dir, capture, result, reference, event, before, after, check) {
  const frame = await editor.frame(page);
  fs.writeFileSync(path.join(dir, 'editor-after-paste.html'), after.html);
  await frame.waitForFunction(() => document.fonts.status === 'loaded' && [...document.images].every(i => i.complete), null, {timeout: 15000});
  const geometry = await frame.evaluate(readGeometry);
  geometry.notices = await page.locator('.tox-notification').allTextContents();
  if (reference.plain !== undefined) geometry.lines = await frame.evaluate(readLines, {html: after.html, initial: before.html});
  json(dir, 'editor-geometry', geometry);
  const comparison = compare(reference, after, geometry, event.profile, event.plain);
  json(dir, 'editor-comparison', comparison);
  result.visual = {classification: comparison.classification, issues: comparison.issues.length};
  const product = comparison.issues.filter(i => i.category === 'produto');
  const validate = issues => {
    if (issues.length) throw new Error(issues.map(i => i.id).join(', ') + ' — editor-comparison.json');
  };
  if (reference.dimensions) check('ct06-image-within-content', () => validate(product.filter(i => i.id.startsWith('imagem-'))));
  if (reference.plain !== undefined) check('ct06-plain-text-line-breaks', () =>
    validate(product.filter(i => ['linhas-em-branco','texto-linhas'].includes(i.id))));
  if (reference.headerImages?.length) {
    const startsWithImages = await frame.evaluate(count => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      let images = 0;
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.parentElement?.closest('[data-mce-bogus],[data-documento-paginacao]')) continue;
        if (n.nodeType === Node.TEXT_NODE && n.textContent.trim()) break;
        if (n.nodeName === 'IMG') images++;
      }
      return images >= count;
    }, reference.headerImages.length);
    check('ct06-header-image-once', () => {
      if (!startsWithImages) throw new Error('Imagem do cabeçalho ausente antes do texto.');
      validate(product.filter(i => i.id.includes('word')));
    });
  }
  if (after.tables.length) check('ct06-no-auto-fit-notice', () => {
    if (geometry.notices.some(n => /ajust|largura|excede/i.test(n))) throw new Error(geometry.notices.join('; '));
  });
  check('ct06-editor-visual', () => {
    if (product.length) throw new Error([...new Set(product.map(i => i.id))].join(', ') + ' — editor-comparison.json');
  });
  for (const issue of comparison.issues.filter(i => i.category !== 'produto')) {
    if (issue.category === 'gate') result.pending.push({id: issue.id, reason: JSON.stringify(issue.evidence)});
    else result.errors.push({category: issue.category === 'rds' ? 'ambiente' : 'automacao', stage: 'editor-visual',
      code: issue.id, message: JSON.stringify(issue.evidence)});
  }
  result.visual.screens = await captureScreens(page, frame, dir, capture, result);
}

module.exports = {attach, inspect, captureScreens};
