'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const pdfjs = require('pdfjs-dist/legacy/build/pdf.js');

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 8 * 1024 * 1024 });
  return { ok: result.status === 0 && !result.error, stdout: result.stdout || '', stderr: result.stderr || '', error: result.error?.code || null };
}

function executableFromPath(name) {
  const pathEntries = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const entry of pathEntries) {
    const file = path.join(entry, name);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function popplerExecutable(name) {
  const fromPath = executableFromPath(`${name}.exe`) || executableFromPath(name);
  if (fromPath) return fromPath;
  const roots = [
    'C:/Program Files/WindowsApps',
    'C:/Program Files (x86)/WindowsApps'
  ];
  const candidates = [];
  for (const root of roots) {
    let entries;
    try { entries = fs.readdirSync(root); } catch { continue; }
    for (const entry of entries.filter(item => /OpenAI\.CodexPrimaryRuntime/i.test(item)).sort().reverse()) {
      candidates.push(path.join(root, entry, 'dependencies/native/poppler/Library/bin', `${name}.exe`));
    }
  }
  return candidates.find(file => fs.existsSync(file)) || null;
}

function pdfInfo(file) {
  const executable = popplerExecutable('pdfinfo');
  const result = executable ? run(executable, [file]) : {ok:false,stdout:'',stderr:'pdfinfo.exe não localizado no PATH ou no runtime',error:'POPPPLER_NOT_FOUND'};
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

function multiplyTransform(left, right) {
  return [
    left[0] * right[0] + left[2] * right[1],
    left[1] * right[0] + left[3] * right[1],
    left[0] * right[2] + left[2] * right[3],
    left[1] * right[2] + left[3] * right[3],
    left[0] * right[4] + left[2] * right[5] + left[4],
    left[1] * right[4] + left[3] * right[5] + left[5]
  ];
}

function transformedBounds(matrix, width, height) {
  const points = [[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => [
    matrix[0] * x + matrix[2] * y + matrix[4],
    matrix[1] * x + matrix[3] * y + matrix[5]
  ]);
  return {
    left: Math.min(...points.map(point => point[0])),
    right: Math.max(...points.map(point => point[0])),
    bottom: Math.min(...points.map(point => point[1])),
    top: Math.max(...points.map(point => point[1]))
  };
}

function clipRectangle(ops, coords, matrix) {
  const {rectangle, moveTo, lineTo, closePath} = pdfjs.OPS;
  let [x,y,w,h] = coords;
  if (!(ops.length===1 && ops[0]===rectangle)) {
    // O Flying Saucer costuma desenhar o retângulo de recorte como polígono.
    if (ops[0]!==moveTo || ops.at(-1)!==closePath || !ops.slice(1,-1).every(op=>op===lineTo) ||
        ![8,10].includes(coords.length)) return null;
    const xs = new Set(coords.filter((_,i)=>i%2===0)), ys = new Set(coords.filter((_,i)=>i%2===1));
    if (xs.size!==2 || ys.size!==2) return null;
    for(let i=0;i<8;i+=2) {
      const j=(i+2)%8;
      if(coords[i]!==coords[j] && coords[i+1]!==coords[j+1])return null;
    }
    x=Math.min(...xs); y=Math.min(...ys); w=Math.max(...xs)-x; h=Math.max(...ys)-y;
  }
  return transformedBounds(multiplyTransform(matrix,[1,0,0,1,x,y]),w,h);
}

async function imageOperators(page, pageNumber, viewport) {
  const OPS = pdfjs.OPS || {};
  const operators = await page.getOperatorList();
  const images = [];
  let matrix = [1, 0, 0, 1, 0, 0];
  let clip = {left:0, bottom:0, right:viewport.width, top:viewport.height};
  let rectangle, uncertain = false;
  const stack = [];
  for (let index = 0; index < operators.fnArray.length; index++) {
    const fn = operators.fnArray[index];
    const args = operators.argsArray[index] || [];
    if (fn === OPS.save) stack.push({matrix,clip,uncertain});
    else if (fn === OPS.restore && stack.length) ({matrix,clip,uncertain} = stack.pop());
    else if (fn === OPS.constructPath) {
      const [ops,coords] = args;
      rectangle = clipRectangle(ops,coords,matrix);
    } else if (fn === OPS.clip || fn === OPS.eoClip) {
      if (rectangle) {
        clip = {left:Math.max(clip.left,rectangle.left),right:Math.min(clip.right,rectangle.right),
          top:Math.min(clip.top,rectangle.top),bottom:Math.max(clip.bottom,rectangle.bottom)};
      } else uncertain = true;
    } else if (fn === OPS.endPath) rectangle = null;
    else if (fn === OPS.transform && args.length >= 6) matrix = multiplyTransform(matrix, args.slice(0, 6));
    else if ([OPS.paintImageXObject, OPS.paintJpegXObject, OPS.paintImageMaskXObject, OPS.paintInlineImageXObject].includes(fn)) {
      const numeric = args.filter(value => typeof value === 'number');
      // O PDF.js fornece a dimensão natural nos argumentos, porém o CTM já
      // transforma o quadrado unitário usado pelo operador de pintura. Usar
      // a dimensão natural novamente multiplicaria a escala e criaria falsos
      // excedentes de página.
      const width = numeric[0] > 0 ? numeric[0] : null;
      const height = numeric[1] > 0 ? numeric[1] : null;
      const bounds = transformedBounds(matrix, 1, 1);
      const outside = bounds.left < -1 || bounds.bottom < -1 || bounds.right > viewport.width + 1 || bounds.top > viewport.height + 1;
      const clipped = bounds.left<clip.left-1 || bounds.right>clip.right+1 || bounds.bottom<clip.bottom-1 || bounds.top>clip.top+1;
      const institutional = width===532 && height===147 && Math.abs(bounds.top-(viewport.height-36))<2;
      images.push({page: pageNumber, operator: fn, width, height, matrix, bounds, outside,
        clip, clipped, uncertain, institutional});
    }
  }
  return images;
}

async function auditPdf(file, directory, options = {}) {
  fs.mkdirSync(directory,{recursive:true});
  const manifest = {
    file,
    exists: fs.existsSync(file),
    signature: fs.existsSync(file) ? fs.readFileSync(file).subarray(0, 8).toString('ascii') : null,
    generatedAt: new Date().toISOString(),
    pages: [],
    images: [],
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
  const pdffonts = popplerExecutable('pdffonts');
  const inventory = pdffonts && run(pdffonts,[file]);
  manifest.embeddedFonts = inventory?.ok ? inventory.stdout.split(/\r?\n/).slice(2).flatMap(line=>{
    const match = /^(\S+).*?\s(yes|no)\s+(yes|no)\s+(yes|no)\s+\d+\s+\d+\s*$/.exec(line);
    return match ? [{name:match[1].replace(/^[A-Z]{6}\+/,''),embedded:match[2]==='yes',subset:match[3]==='yes'}] : [];
  }) : null;
  const loading = pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), disableWorker: true, isEvalSupported:false });
  const document = await loading.promise;
  manifest.pageCount = document.numPages;
  const fullText = [];
  for (let index = 1; index <= document.numPages; index++) {
    const page = await document.getPage(index);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    manifest.images.push(...await imageOperators(page, index, viewport));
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
        name: page.commonObjs.has(font) ? page.commonObjs.get(font)?.name?.replace(/^[A-Z]{6}\+/,'') : null,
        embedded: page.commonObjs.has(font) ? page.commonObjs.get(font)?.missingFile===false : null,
        sizesPt: [...new Set(items.filter(item => item.font === font).map(item => Math.round(item.height * 100) / 100))]
      })),
      outsidePage: items.filter(item => item.str.trim() && (item.x < -1 || item.y < -1 || item.x + item.width > viewport.width + 1 || item.y > viewport.height + 1)),
      dates: dateAudit(lines, options.expectedDates),
      tokenAudit: tokenAudit(text, options.expectedText)
    });
  }
  manifest.text = fullText.join('\n');
  if(!manifest.embeddedFonts) manifest.embeddedFonts = [...new Map(manifest.pages
    .flatMap(p=>p.fonts).filter(f=>f.name).map(({name,embedded})=>[name,{name,embedded}])).values()];
  manifest.dates = dateAudit(manifest.pages.flatMap(page => page.lines), options.expectedDates, options.expectedText);
  manifest.content = tokenAudit(manifest.text, options.expectedText);
  manifest.cells = (options.expectedCells || []).map(cell => {
    const text = normalizarTexto(typeof cell === 'string' ? cell : cell.text);
    return { text, found: !text || normalizarTexto(manifest.text).includes(text), warning: 'Conferir fragmentação, ordem e bordas nas imagens rasterizadas.' };
  });
  manifest.expectedTables = options.expectedTables || null;
  manifest.tableStructure = 'não confirmado por extração de texto; exige comparar PDF rasterizado e grade HTML';
  const prefix = path.join(directory, 'pdf-page');
  const pdftoppm = popplerExecutable('pdftoppm');
  const rendered = pdftoppm ? run(pdftoppm, ['-png', '-r', '96', file, prefix]) : {ok:false,stderr:'pdftoppm.exe não localizado no PATH ou no runtime',error:'POPPPLER_NOT_FOUND'};
  manifest.visual = { rendered: rendered.ok, error: rendered.ok ? null : (rendered.error || rendered.stderr.slice(0, 1000)), prefix,
    files: rendered.ok ? fs.readdirSync(directory).filter(name => /^pdf-page-\d+\.png$/.test(name)).map(name => path.join(directory, name)) : [] };
  manifest.imageAudit = {
    count: manifest.images.length,
    outside: manifest.images.filter(image => image.outside),
    clipped: manifest.images.filter(image => image.clipped),
    documentImages: manifest.images.filter(image => !image.institutional).length,
    warning: 'Operadores gráficos permitem localizar imagens e seus limites. A classificação de cabeçalho institucional exige inspeção visual e referência do documento.'
  };
  await document.destroy();
  fs.writeFileSync(path.join(directory, 'pdf-audit.json'), JSON.stringify(manifest, null, 2));
  return manifest;
}

module.exports = { auditPdf, pdfInfo, popplerExecutable };
