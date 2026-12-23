'use strict';

// Leitura independente do conversor Angular. O Word pode repetir \trowd no
// início e no fim da mesma linha. Só \cell e \row concluem conteúdo.
const ignore = new Set((
  'colortbl stylesheet defchp defpap info filetbl generator latentstyles rsidtbl ' +
  'xmlnstbl themedata colorschememapping datastore mmathpr pnseclvl listtable ' +
  'listoverridetable listtext pntext pn pntxta pntxtb fldinst datafield ' +
  'header headerl headerr headerf footer footerl footerr footerf footnote ' +
  'annotation atnauthor atnid private objdata nonshppict picprop'
).split(' '));
const characters = {
  tab: '\t', line: '\n', emdash: '—', endash: '–', bullet: '•',
  emspace: ' ', enspace: ' ', qmspace: ' ', lquote: '‘', rquote: '’',
  ldblquote: '“', rdblquote: '”', '~': ' ', '_': '‑', '\\': '\\', '{': '{', '}': '}'
};
const normalize = text => text.replace(/\s+/g, ' ').trim();

function tableGrid(rows) {
  const cells = [];
  // Word omite os divisores internos de uma mesclagem; Excel pode mantê-los
  // explicitamente com clmgf/clmrg. Conte as colunas pela união dos limites.
  const edges = new Set(rows.flatMap(r => [r.left, ...r.entries.map(e => e.right)]));
  if (![...edges].every(Number.isSafeInteger)) return null;
  const index = new Map([...edges].sort((a,b) => a-b).map((x,i) => [x,i]));
  const columns = edges.size - 1;
  const verticalStarts = [];
  let above = new Map();
  for (const [row, {left, entries}] of rows.entries()) {
    const current = new Map();
    let col = index.get(left);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (entry.horizontal === 'continue') return null;
      let end = index.get(entry.right);
      if (end <= col) return null;
      if (entry.horizontal === 'start') {
        if (entries[i+1]?.horizontal !== 'continue') return null;
        while (entries[i+1]?.horizontal === 'continue') {
          const next = entries[++i];
          if (next.text || next.picture || (next.vertical && next.vertical !== entry.vertical)) return null;
          if (index.get(next.right) <= end) return null;
          end = index.get(next.right);
        }
      }
      const colspan = end - col;
      if (entry.vertical === 'continue') {
        const source = above.get(col);
        if (entry.text || entry.picture || source?.colspan !== colspan) return null;
        source.rowspan++;
        current.set(col, source);
      } else {
        const cell = { row, col, rowspan: 1, colspan, text: entry.text };
        cells.push(cell);
        if (entry.vertical === 'start') {
          current.set(col, cell);
          verticalStarts.push(cell);
        }
      }
      col = end;
    }
    above = current;
  }
  if (verticalStarts.some(c => c.rowspan === 1)) return null;
  return { rows: rows.length, columns, cells };
}

function profileRtf(rtf) {
  const invalid = () => ({
    valid: false, text: null, tables: null, images: null,
    fonts: [], sizes: [], alignments: [], dates: [], warnings: ['RTF_INVALID']
  });
  if (typeof rtf !== 'string' || !/^\s*\{\\rtf1\b/i.test(rtf)) return invalid();
  const warnings = new Set(), fonts = new Set(), sizes = new Set(), alignments = new Set();
  const names = new Map(), stack = [], tables = [];
  let state, ansi = new TextDecoder('windows-1252'), fallback = 0;
  let text = '', line = '', rows = [], entries = [], definitions = [], merge = {};
  let inTable = false, pictures = 0, complete = false, lastRow = false;
  let left = 0, picture = false;
  const unsupportedGrid = () => warnings.add('RTF_GRID_UNCERTAIN');

  function append(value) {
    if (state.fontTable) {
      if (state.font !== undefined && !names.has(state.font)) {
        state.name = (state.name || '') + value;
        if (state.name.includes(';')) names.set(state.font, normalize(state.name.split(';')[0]));
      }
      return;
    }
    if (state.hidden) return;
    if (value.trim()) {
      if (names.has(state.font)) fonts.add(names.get(state.font));
      if (state.pt) sizes.add(state.pt);
      if (state.align) alignments.add(state.align);
    }
    text += value;
    line += value;
  }

  function finishTable() {
    if (!rows.length) return;
    const grid = tableGrid(rows);
    if (!grid) unsupportedGrid();
    else tables.push(grid);
    rows = [];
  }

  function structure(word, value) {
    switch (word) {
      case 'pard': inTable = false; state.align = 'left'; break;
      case 'intbl': inTable = value !== 0; break;
      case 'itap': if (value > 1) unsupportedGrid(); break;
      case 'nestrow': case 'nestcell': unsupportedGrid(); break;
      case 'trowd': definitions = []; merge = {}; left = 0; inTable = true; break;
      case 'trleft': left = value; break;
      case 'clmgf': case 'clmrg': merge.horizontal = word === 'clmgf' ? 'start' : 'continue'; break;
      case 'clvmgf': case 'clvmrg': merge.vertical = word === 'clvmgf' ? 'start' : 'continue'; break;
      case 'cellx': definitions.push({ ...merge, right: value }); merge = {}; break;
      case 'lastrow': lastRow = true; break;
      case 'cell':
        entries.push({ text: normalize(line), picture });
        picture = false;
        line = '';
        text += ' ';
        break;
      case 'row':
        if (!entries.length || line.trim() || definitions.length !== entries.length) unsupportedGrid();
        if (entries.length) rows.push({ left, entries: entries.map((entry, i) => ({ ...definitions[i], ...entry })) });
        entries = []; definitions = []; line = ''; inTable = false;
        if (lastRow) { finishTable(); lastRow = false; }
        break;
      case 'par':
        if (inTable) line += ' ';
        else { finishTable(); line = ''; picture = false; }
        text += ' ';
        break;
    }
  }

  function control(word, value) {
    if (word === 'ansicpg') {
      if (![1250,1251,1252,1253,1254,1255,1256,1257,1258].includes(value)) warnings.add('RTF_CODEPAGE_UNSUPPORTED');
      else ansi = new TextDecoder('windows-' + value);
    } else if (word === 'uc') state.uc = value;
    else if (word === 'u') { append(String.fromCharCode(value)); fallback = state.uc; }
    else if (word === 'f' || word === 'deff') state.font = value;
    else if (word === 'fs') state.pt = value / 2;
    else if (word === 'v' || word === 'deleted') state.hidden = value !== 0;
    else if (word === 'plain') { state.hidden = false; state.font = undefined; state.pt = undefined; }
    else if (['ql','qc','qr','qj'].includes(word)) state.align = { ql:'left', qc:'center', qr:'right', qj:'justify' }[word];
    else if (Object.hasOwn(characters, word)) append(characters[word]);
    else if (!state.fontTable) structure(word, value);
  }

  // Um destino opcional (\*) ou ignorado é descartado com todos os seus filhos.
  function destination(word) {
    if (state.skip) return;
    if (ignore.has(word) || (state.optional && !['shppict','fldrslt'].includes(word))) state.skip = true;
    else if (word === 'fonttbl') state.fontTable = true;
    else if (word === 'pict') { pictures++; picture = true; state.skip = true; }
    else if (word === 'object' || word === 'shp') { warnings.add('RTF_OBJECT_UNCERTAIN'); state.skip = true; }
  }

  const tokens = /[{}]|\\(?:'([\da-fA-F]{2})|([a-zA-Z]+)(-?\d+)? ?|([\s\S]))|[^{}\\]+/gy;
  let cursor = 0;
  while (cursor < rtf.length) {
    const token = tokens.exec(rtf);
    if (!token) return invalid();
    const [raw, hex, name, parameter, symbol] = token;
    const word = name?.toLowerCase() || symbol;
    const value = parameter === undefined ? undefined : Number(parameter);
    if (word === 'uc' && (!Number.isInteger(value) || value < 0 || value > 255)) return invalid();
    if (word === 'u' && (!Number.isInteger(value) || value < -32768 || value > 65535)) return invalid();
    if (raw === '{') {
      if (complete || stack.length >= 1024) return invalid();
      stack.push(state);
      state = { uc: 1, ...state, first: true, optional: false };
      fallback = 0;
    } else if (!state) {
      if (raw.trim()) return invalid();
    } else if (raw === '}') {
      state = stack.pop();
      if (!state) complete = true;
      fallback = 0;
    } else if (word === 'bin') {
      if (!Number.isSafeInteger(value) || value < 0 || tokens.lastIndex + value > rtf.length) return invalid();
      tokens.lastIndex += value;
    } else if (!state.skip) {
      if (state.first && word === '*') state.optional = true;
      else if (word || hex) {
        if (state.first) destination(word);
        state.first = false;
        if (!state.skip) {
          if (fallback > 0) fallback--;
          else if (hex) append(ansi.decode(Buffer.from(hex, 'hex')));
          else if (word === "'") return invalid();
          else control(word, value);
        }
      } else {
        const literal = raw.replace(/[\r\n]/g, '');
        if (literal) {
          state.first = false;
          append(literal.slice(fallback));
          fallback = Math.max(0, fallback - literal.length);
        }
      }
    }
    cursor = tokens.lastIndex;
  }
  if (!complete || stack.length) return invalid();
  if (entries.length || definitions.length || inTable) unsupportedGrid();
  finishTable();
  const body = warnings.has('RTF_CODEPAGE_UNSUPPORTED') || warnings.has('RTF_OBJECT_UNCERTAIN') ? null : normalize(text);
  return {
    valid: true, text: body, tables: body === null || warnings.has('RTF_GRID_UNCERTAIN') ? null : tables,
    images: warnings.has('RTF_OBJECT_UNCERTAIN') ? null : pictures,
    fonts: [...fonts], sizes: [...sizes], alignments: [...alignments],
    dates: body?.match(/\b\d{2}\/\d{2}\/\d{4}\b/g) || [], warnings: [...warnings]
  };
}

// O Excel entrega um RTF simplificado junto do HTML. Só a colagem que escolhe
// RTF como origem deve ser comparada com as mesclagens desta representação.
function checkRtfVerticalMerge(check, profile, before, after) {
  if (profile.source !== 'rtf' || !profile.tables) return;
  const expected = profile.tables.flatMap((table, index) =>
    table.cells.filter(cell => cell.rowspan > 1).map(cell => ({index, cell})));
  if (!expected.length) return;
  check('ct06-rtf-vertical-merge', () => {
    for (const {index, cell} of expected) {
      const table = after.tables[before.tables.length + index];
      const observed = table?.cells.find(c => c.row === cell.row && c.col === cell.col);
      if (observed?.rowspan !== cell.rowspan || observed.colspan !== cell.colspan ||
          normalize(observed.text) !== normalize(cell.text) || table.cells.length !== profile.tables[index].cells.length) {
        throw new Error(`Mesclagem RTF divergente na tabela ${index+1}, linha ${cell.row+1}, coluna ${cell.col+1}.`);
      }
    }
  });
}

module.exports = { profileRtf, checkRtfVerticalMerge };
