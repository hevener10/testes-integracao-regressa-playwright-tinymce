'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { profileRtf } = require('./rtf-profile.cjs');

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const normalizeLines = value => value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
const family = value => value.split(',')[0].replace(/["']/g, '').trim().toLowerCase();

function imageSize(buffer) {
  if (buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47) {
    return {width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20)};
  }
  if (buffer.length > 10 && buffer.readUInt16BE(0) === 0xffd8) {
    let offset = 2;
    while (offset + 9 < buffer.length && buffer[offset] === 0xff) {
      const marker = buffer[offset + 1];
      if (marker >= 0xc0 && marker <= 0xc3) {
        return {height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7)};
      }
      if (marker === 0xda) break;
      offset += 2 + buffer.readUInt16BE(offset + 2);
    }
  }
  throw new Error('CT06_ORIGINAL_IMAGE_UNREADABLE');
}

function profile(extension, buffer) {
  if (['.docx', '.xlsx'].includes(extension)) {
    // Leitor independente do editor. O mesmo buffer produz o hash e a referência.
    const task = spawnSync('python', ['-B', path.join(__dirname, 'ct06-ooxml.py')], {
      input: buffer, timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true
    });
    if (task.error) throw task.error;
    if (task.status !== 0) throw new Error(task.stderr.toString().trim().split('\n').at(-1));
    return JSON.parse(task.stdout);
  }
  if (['.png', '.jpg', '.jpeg'].includes(extension)) return {dimensions: imageSize(buffer)};
  if (['.txt', '.json'].includes(extension)) {
    const plain = normalizeLines(buffer.toString('utf8'));
    return {plain, lines: plain.split('\n').length, blankLines: blankLines(plain)};
  }
  if (extension === '.rtf') {
    const rtf = profileRtf(buffer.toString('latin1'));
    return {fonts: rtf.fonts, text: rtf.text};
  }
  if (['.htm', '.html'].includes(extension)) return {html: buffer.toString('utf8')};
  return {};
}

function sourceReference(sourceFile) {
  const alias = path.win32.basename(sourceFile);
  const base = process.env.CT06_SOURCE_DIR || path.join(process.env.OneDriveCommercial ||
    process.env.OneDrive || path.join(process.env.USERPROFILE || '', 'OneDrive - STJ- Superior Tribunal de Justiça'), 'RDS-Testes');
  const local = path.join(base, alias);
  const explicit = path.isAbsolute(sourceFile) && fs.existsSync(sourceFile) ? sourceFile : null;
  const file = path.resolve(explicit || local);
  const reference = {alias, file, exists: fs.existsSync(file)};
  if (!reference.exists) return reference;
  try {
    const buffer = fs.readFileSync(file);
    const modifiedAt = fs.statSync(file).mtime.toISOString();
    const fingerprint = {bytes: buffer.length, modifiedAt, sha256: sha256(buffer)};
    try {
      return {...reference, ...fingerprint, ...profile(path.extname(alias).toLowerCase(), buffer)};
    } catch (error) {
      return {...reference, ...fingerprint, error: error.message};
    }
  } catch (error) {
    return {...reference, error: error.message};
  }
}

function matchesSource(ref, values) {
  if (!ref.exists || ref.error || !ref.bytes) return false;
  if (ref.plain !== undefined) return normalizeLines(values.plain) === ref.plain;
  const compact = value => value.normalize('NFC').replace(/\s/g,'');
  if (ref.text) return compact(ref.text) === compact(values.plain);
  if (ref.paragraphs) {
    const text = compact(values.plain);
    let offset = 0;
    return ref.paragraphs.length > 0 && ref.paragraphs.every(paragraph => {
      const chunk = compact(paragraph);
      const index = text.indexOf(chunk, offset);
      if (index < 0) return false;
      offset = index + chunk.length;
      return true;
    });
  }
  if (ref.cellFonts) {
    const rows = normalizeLines(values.plain).replace(/\n$/,'').split('\n');
    return rows.length === ref.tables[0].rows && rows.every(row=>row.split('\t').length===ref.tables[0].columns);
  }
  if (ref.dimensions) {
    if (!values.dib?.length) return false;
    const task = spawnSync('python', ['-B','-c',[
      'import io,sys',
      'from PIL import Image,ImageChops,ImageStat',
      'a=Image.open(sys.argv[1]).convert("RGB")',
      'b=Image.open(io.BytesIO(sys.stdin.buffer.read())).convert("RGB")',
      'assert a.size == b.size',
      'diff=ImageStat.Stat(ImageChops.difference(a,b))',
      'sys.exit(0 if max(diff.mean) <= (0 if sys.argv[1].lower().endswith(".png") else 0.1) else 1)'
    ].join('\n'),ref.file], {input:values.dib,timeout:15000,windowsHide:true});
    return task.status===0;
  }
  return !!ref.html;
}

function blankLines(text) {
  return text.split('\n').flatMap((line, index) => line === '' ? [index + 1] : []);
}

function comparePlain(ref, geo, plain, issue) {
  if (plain == null || normalizeLines(plain) !== ref.plain) {
    issue('texto-origem-divergente', {expected: ref.lines, received: plain == null ? 0 : normalizeLines(plain).split('\n').length}, 'rds');
    return;
  }
  // As medições históricas incluíam o trilho de paginação e um bloco inicial vazio.
  const observed = geo.lines ?? geo.visibleText.replace(/^(?:Página \d+\n)+\n*/, '').split('\n');
  const lines = observed.map(s => s.replace(/\u00a0/g, ' '));
  const expected = ref.plain.split('\n').map(s => s.replace(/\u00a0/g, ' '));
  const actual = blankLines(lines.join('\n'));
  if (JSON.stringify(actual) !== JSON.stringify(ref.blankLines)) {
    issue('linhas-em-branco', {expected: ref.blankLines, observed: actual});
  }
  if (lines.filter(Boolean).join('\n') !== expected.filter(Boolean).join('\n')) {
    issue('texto-linhas', {expected: expected.length, observed: lines.length});
  }
}

function compareImage(ref, geometry, issue) {
  const images = geometry.items.filter(item => item.tag === 'IMG' && !item.inTable);
  if (images.length !== 1) return issue('imagem-ausente-ou-duplicada', {count: images.length});
  const {top, left, width, height, natural} = images[0];
  const margin = 12.7 * 96 / 25.4;
  const pageHeight = 297 * 96 / 25.4;
  const pageTop = top % (pageHeight + 24);
  const maxRight = geometry.width - margin;
  if (!natural?.[0] || !natural[1] || width <= 0 || height <= 0) {
    issue('imagem-nao-carregada', {natural, width, height});
  }
  if (left < margin - 1 || left + width > maxRight + 1 ||
      pageTop < margin - 1 || pageTop + height > pageHeight - margin + 1) {
    issue('imagem-cortada', {top, left, width, height, maxRight, pageTop, maxBottom: pageHeight - margin});
  }
  const size = ref.dimensions;
  if (Math.abs(height - width * size.height / size.width) > 1 || width > size.width + 1 || height > size.height + 1) {
    issue('imagem-escala', {original: size, width, height});
  }
}

function compareTables(tables, state, issue) {
  if (tables.length !== state.tables.length) issue('total-tabelas', {expected: tables.length, observed: state.tables.length});
  for (const [index, table] of tables.entries()) {
    const observed = state.tables[index];
    if (!observed) continue;
    const expected = [table.rows, table.columns, table.cellCount];
    const actual = [observed.rows, observed.columns, observed.cells.length];
    if (expected.some((value, i) => value !== actual[i])) issue('grade', {index, expected, observed: actual});
    for (const merge of table.merged) {
      const cell = observed.cells.find(c => c.row === merge.row && c.col === merge.col);
      if (!cell || cell.rowspan !== merge.rowspan || cell.colspan !== merge.colspan) {
        issue(merge.rowspan > 1 ? 'mesclagem-vertical' : 'mesclagem-horizontal', {
          index, expected: merge, observed: cell && {rowspan: cell.rowspan, colspan: cell.colspan}
        });
      }
    }
  }
}

function compareFonts(ref, state, geometry, profile, issue) {
  const serial = [...state.html.matchAll(/font-family:\s*([^;"]+)/gi)].map(m => family(m[1]));
  const observed = new Set([...serial, ...(geometry.textFonts || []).map(family)]);
  const expected = ref.fonts || profile?.rtf?.fonts || [];
  for (const font of expected) {
    if (/^(aptos( narrow)?|courier new)$/i.test(font) && !observed.has(family(font))) {
      // O RTF pode listar fontes usadas só em parágrafos vazios (ex.: ARESP).
      const uncertain = !ref.fonts && !ref.cellFonts && expected.length > 1;
      issue('fonte-substituida', {font, observed: [...observed]}, uncertain ? 'gate' : 'produto');
    }
  }
  for (const {row, col, font} of ref.cellFonts || []) {
    const cell = state.tables[0]?.cells.find(c => c.row === row && c.col === col);
    if (!cell?.text || !/^(aptos( narrow)?|courier new)$/i.test(font)) continue;
    const actual = geometry.cellFonts?.[cell.key] || [cell.style.fontFamily];
    if (!actual.some(f => family(f) === family(font))) issue('fonte-celula', {row, col, font, observed: actual});
  }
}

function wordImages(ref) {
  return [...ref.headerImages.filter(hash => !ref.bodyImages.includes(hash)), ...ref.bodyImages];
}

function compareWordImages(ref, state, issue) {
  const expected = wordImages(ref);
  if (expected.length !== state.images) {
    issue('imagens-word', {expected: expected.length, observed: state.images, headers: ref.headerImages.length});
    return;
  }
  const encoded = /<img\b[^>]*?\bsrc="data:image\/[^;]+;base64,([^"]+)"/gi;
  const hashes = [...state.html.matchAll(encoded)].map(m => sha256(Buffer.from(m[1], 'base64')));
  for (const [index, hash] of expected.entries()) {
    if (hashes[index] === hash) continue;
    // Um formato recodificado exige revisão de pixels; uma imagem existente trocada de posição é falha.
    issue('imagem-word-hash', {index, expected: hash, observed: hashes[index]}, hashes.includes(hash) ? 'produto' : 'gate');
  }
}

function compare(ref, state, geometry, profile, plain) {
  const issues = [];
  const issue = (id, evidence, category = 'produto') => issues.push({id, category, evidence});
  if (!ref.exists) issue('referencia-ausente', {file: ref.file}, 'gate');
  if (ref.error) issue('leitura-original', {error: ref.error}, 'automacao');
  if (ref.dimensions) compareImage(ref, geometry, issue);
  if (ref.tables) compareTables(ref.tables, state, issue);
  if (ref.plain !== undefined) comparePlain(ref, geometry, plain, issue);
  if (ref.bodyImages) compareWordImages(ref, state, issue);
  compareFonts(ref, state, geometry, profile, issue);
  const categories = [...new Set(issues.map(i => i.category))];
  return {
    source: {alias: ref.alias, sha256: ref.sha256, bytes: ref.bytes},
    editor: {tables: state.tables.length, images: state.images, pages: geometry.pages},
    categories, classification: categories[0] || 'sem-divergencia-observada', issues
  };
}

module.exports = {sourceReference, compare, wordImages, matchesSource};
