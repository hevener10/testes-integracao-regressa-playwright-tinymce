'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  return { ok: result.status === 0 && !result.error, stdout: result.stdout || '', stderr: result.stderr || '', error: result.error?.code || null };
}

function popplerBin() {
  return 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1123-915-0_26.1123.915.0_x64__3k8sg7r9htsxt/dependencies/native/poppler/Library/bin';
}

function pdfInfo(file) {
  const result = run(path.join(popplerBin(), 'pdfinfo.exe'), [file]);
  const fields = {};
  for (const line of result.stdout.split(/\r?\n/)) {
    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (match) fields[match[1].trim()] = match[2].trim();
  }
  return { ok: result.ok, fields, stderr: result.stderr };
}

function normalizarTexto(value) {
  return String(value || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function lineGroups(items) {
  const groups = [];
  for (const item of items.filter(item => item.str)) {
    const y = item.y;
    let group = groups.find(candidate => Math.abs(candidate.y - y) <= 2.5);
    if (!group) { group = { y, items: [] }; groups.push(group); }
    group.items.push(item);
  }
  return groups.sort((a, b) => b.y - a.y).map(group => {
    const ordered = group.items.sort((a, b) => a.x - b.x);
    let text = '';
    let previous;
    for (const item of ordered) {
      const gap = previous ? item.x - (previous.x + previous.width) : 0;
      if (previous && gap > 3) text += ' ';
      text += item.str;
      previous = item;
    }
    return { y: group.y, text, items: ordered };
  });
}

function tokenAudit(text, expectedText) {
  const expectedTokens = normalizarTexto(expectedText).split(' ').filter(token => token.length >= 4);
  const actual = normalizarTexto(text);
  const missing = expectedTokens.filter(token => !actual.includes(token));
  return { expectedTokens: expectedTokens.length, missingTokens: missing.slice(0, 200), missingCount: missing.length,
    warning: 'Busca de tokens indica perdas possíveis; não comprova ordem, contagem de repetições nem fidelidade visual.' };
}

function dateAudit(lines, expectedDates, expectedText) {
  const text = lines.map(line => line.text).join('\n');
  const dates = [...new Set(expectedDates || [])];
  const details = dates.map(date => {
    const preservedCount = text.split(date).length - 1;
    const expectedCount = expectedText ? String(expectedText).split(date).length - 1 : null;
    const splits = [];
    lines.forEach((line, index) => {
      const nextLine = lines[index + 1];
      if (!nextLine || line.page !== nextLine.page) return;
      for (let splitAt = 2; splitAt < date.length - 1; splitAt++) {
        const prefix = date.slice(0, splitAt);
        const suffix = date.slice(splitAt);
        for (const first of line.items.filter(item => item.str.endsWith(prefix))) {
          const height = first.height || 8;
          if (first.y - nextLine.y <= 0 || first.y - nextLine.y > height * 2.5) continue;
          const second = nextLine.items.find(item => item.str.startsWith(suffix)
            && Math.abs(item.height - height) <= 1
            && item.x >= line.items[0].x - 2 && item.x <= first.x + first.width + 2);
          if (second) splits.push({ page: line.page, date, prefix, suffix, first, second });
        }
      }
    });
    return { date, expectedCount, preservedCount, splitCount: splits.length, splits };
  });
  return {
    expected: dates,
    preserved: details.filter(item => item.preservedCount > 0).map(item => item.date),
    fragmented: details.filter(item => item.splitCount > 0).map(item => item.date),
    missing: details.filter(item => !item.preservedCount && !item.splitCount).map(item => item.date),
    details,
    warning: 'As quebras listadas são candidatas confirmadas por texto adjacente e coordenadas; a imagem do PDF deve ser inspecionada.'
  };
}

async function auditPdf(file, directory, options = {}) {
  fs.mkdirSync(directory,{recursive:true});
  const manifest = {
    file,
    exists: fs.existsSync(file),
    signature: fs.existsSync(file) ? fs.readFileSync(file).subarray(0, 8).toString('ascii') : null,
    generatedAt: new Date().toISOString(),
    pages: [],
    visual: null,
    warning: 'A auditoria textual e geométrica não substitui a inspeção visual humana.'
  };
  if (!manifest.exists || !manifest.signature.startsWith('%PDF-')) {
    manifest.error = 'PDF_INVALIDO_OU_AUSENTE';
    fs.writeFileSync(path.join(directory, 'pdf-audit.json'), JSON.stringify(manifest, null, 2));
    return manifest;
  }
  const info = pdfInfo(file);
  manifest.info = info;
  const loading = pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), disableWorker: true, isEvalSupported:false });
  const document = await loading.promise;
  manifest.pageCount = document.numPages;
  const fullText = [];
  for (let index = 1; index <= document.numPages; index++) {
    const page = await document.getPage(index);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items = content.items.map(item => ({
      str: item.str,
      x: item.transform[4],
      y: item.transform[5],
      width: item.width,
      height: Math.abs(item.transform[3]),
      font: item.fontName
    }));
    const lines = lineGroups(items).map(line => ({ ...line, page: index }));
    const text = lines.map(line => line.text).join('\n');
    fullText.push(text);
    manifest.pages.push({
      number: index,
      widthPt: viewport.width,
      heightPt: viewport.height,
      a4: Math.abs(viewport.width - 595.28) < 2 && Math.abs(viewport.height - 841.89) < 2,
      text,
      lines,
      fonts: [...new Set(items.map(item => item.font))].map(font => ({
        id: font, family: content.styles[font]?.fontFamily || null,
        sizesPt: [...new Set(items.filter(item => item.font === font).map(item => Math.round(item.height * 100) / 100))]
      })),
      outsidePage: items.filter(item => item.str.trim() && (item.x < -1 || item.y < -1 || item.x + item.width > viewport.width + 1 || item.y > viewport.height + 1)),
      dates: dateAudit(lines, options.expectedDates),
      tokenAudit: tokenAudit(text, options.expectedText)
    });
  }
  manifest.text = fullText.join('\n');
  manifest.dates = dateAudit(manifest.pages.flatMap(page => page.lines), options.expectedDates, options.expectedText);
  manifest.content = tokenAudit(manifest.text, options.expectedText);
  manifest.cells = (options.expectedCells || []).map(cell => {
    const text = normalizarTexto(typeof cell === 'string' ? cell : cell.text);
    return { text, found: !text || normalizarTexto(manifest.text).includes(text), warning: 'Conferir fragmentação, ordem e bordas nas imagens rasterizadas.' };
  });
  manifest.expectedTables = options.expectedTables || null;
  manifest.tableStructure = 'não confirmado por extração de texto; exige comparar PDF rasterizado e grade HTML';
  const prefix = path.join(directory, 'pdf-page');
  const rendered = run(path.join(popplerBin(), 'pdftoppm.exe'), ['-png', '-r', '96', file, prefix]);
  manifest.visual = { rendered: rendered.ok, error: rendered.ok ? null : (rendered.error || rendered.stderr.slice(0, 1000)), prefix,
    files: rendered.ok ? fs.readdirSync(directory).filter(name => /^pdf-page-\d+\.png$/.test(name)).map(name => path.join(directory, name)) : [] };
  await document.destroy();
  fs.writeFileSync(path.join(directory, 'pdf-audit.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

module.exports = { auditPdf, pdfInfo };
