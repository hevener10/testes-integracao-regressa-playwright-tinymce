'use strict';

const fs = require('node:fs');
const path = require('node:path');
const compact = text => text.replace(/\s/g, '');
const toPx = pt => pt * 96 / 72;

// Os índices compactos só localizam as quebras. A conferência de espaços e de
// texto ordenado permanece independente em verifyPdf. Blocos e linhas começam em 1.
function locate(lines, expected) {
  const aligned = lines.map(line => compact(line.text)).join('') === compact(expected.text);
  let offset = 0;
  const blocks = expected.blocks.map((text, index) => {
    const start = offset;
    offset += compact(text).length;
    const position = expected.numbered.indexOf(index);
    return { number:index+1, start, end:offset, marker:expected.markers[position] ?? null };
  });
  offset = 0;
  const located = lines.map(({ text, page }, i) => {
    const start = offset;
    offset += compact(text).length;
    const block = aligned && blocks.find(b => b.start <= start && offset <= b.end);
    return { line:i+1, page, start, end:offset, text,
      block:block?.number ?? null, marker:block?.marker ?? null,
      dates:text.match(/\d{2}\/\d{2}\/\d{4}/g) || [],
      punctuation:text.match(/\p{P}/gu) || [] };
  });
  return { aligned, lines:located };
}

function editorReport(geo, expected) {
  const {lines:measures, ...context} = geo.typography || {};
  const input = geo.lines.map((line, i) => ({ ...line, text:measures?.[i]?.raw ?? line.text }));
  const {aligned, lines} = locate(input, expected);
  return {
    ...context, aligned, pages:geo.pages, widthPx:geo.width, heightPx:geo.height,
    widths:'Range para posição e ocupação. Canvas por trecho para avanço natural, sem justificação.',
    lines:lines.map((line,i) => {
      const m = measures?.[i];
      const block = context.blocks?.[geo.lines[i].index];
      const styles = block?.children.filter(c => c.start < m.end && c.end > m.start);
      return { ...line, blockIndex:geo.lines[i].index, blockStyle:block?.parent, runs:styles,
        topPx:m?.top ?? null, leftPx:m?.leftPx ?? null, rightPx:m?.rightPx ?? null,
        availablePx:m?.availablePx ?? null, occupiedPx:m?.occupiedPx ?? null,
        remainingPx:m?.remainingPx ?? null, naturalPx:m?.naturalPx ?? null,
        naturalReason:m?.naturalPx == null ? 'Medição do Canvas indisponível.' : null,
        nextWord:m?.nextWord ?? null, nextWordPx:m?.nextWordPx ?? null, withNextPx:m?.withNextPx ?? null,
        nextReason:m?.nextReason ?? null, first:m?.first ?? null,
        naturalRemainingPx:m?.naturalPx == null ? null : m.availablePx-m.naturalPx,
        remainingWithNextPx:m?.withNextPx == null ? null : m.availablePx-m.withNextPx };
    })
  };
}

function pdfGeometry(line, page, margins) {
  // Marcadores isolados têm coordenadas próprias. Se o marcador e o texto
  // vierem no mesmo item, o PDF.js não fornece o x exato do início do texto.
  const {items} = line;
  const markerOnly = /^[IVXLCDM]+\.$/.test(items[0].str.trim());
  const runs = markerOnly ? items.slice(1) : items;
  const mixed = !markerOnly && /^[IVXLCDM]+\.\s/.test(items[0].str.trim());
  const left = !mixed && runs.length ? Math.min(...runs.map(r => r.x)) : null;
  const right = runs.length ? Math.max(...runs.map(r => r.x+r.width)) : null;
  const remaining = right!=null && Number.isFinite(margins?.right) ? page.widthPt-margins.right-right : null;
  return {
    baselinePt:line.y, leftPx:left==null ? null : toPx(left), rightPx:right==null ? null : toPx(right),
    offsetFromLeftMarginPx:left!=null && Number.isFinite(margins?.left) ? toPx(left-margins.left) : null,
    occupiedPx:left==null ? null : toPx(right-left),
    occupiedReason:left==null ? 'Não foi possível isolar a posição do texto após o marcador.' : null,
    toRightMarginPx:remaining==null ? null : toPx(remaining),
    fromStartToMarginPx:left==null || remaining==null ? null : toPx(remaining+right-left),
    availablePx:null, remainingPx:null, naturalPx:null, nextWordPx:null, justification:null,
    runs:items.map(item => {
      const font = page.fonts.find(f => f.id===item.font);
      return { text:item.str, xPt:item.x, widthPt:item.width, sizePt:item.height,
        fontId:item.font, name:font?.name ?? null, embedded:font?.embedded ?? null };
    })
  };
}

function pdfReport(audit, input, expected, wordMeta) {
  const {aligned, lines} = locate(input, expected);
  const pages = audit.pages.map(({ number, widthPt, heightPt }) => ({
    number, widthPt, heightPt, marginsPt:wordMeta ?
      wordMeta.pages.find(p => p.page===number)?.marginsPt ?? null :
      { top:36, right:36, bottom:36, left:36 }
  }));
  return {
    aligned, pages, embeddedFonts:audit.embeddedFonts,
    marginsSource:wordMeta ? 'Word desktop' : 'Contrato institucional de 1,27 cm',
    limitation:'PDF.js informa posições finais. A largura até a margem é geométrica. A caixa CSS, '+
      'o avanço natural antes da justificação e o espaço para a próxima palavra não constam do PDF.',
    lines:lines.map((line, i) => {
      const page = audit.pages[line.page-1];
      const next = lines[i+1];
      const nextWord = line.block && next?.block===line.block ? next.text.trim().split(/\s+/)[0] : null;
      return { ...line, nextWord, ...pdfGeometry(input[i], page, pages[line.page-1].marginsPt) };
    })
  };
}

function compare(editor, pdf, bodyRecognized, breaks) {
  const comparable = bodyRecognized && editor.aligned && pdf.aligned;
  const size = Math.max(editor.lines.length, pdf.lines.length);
  const differences = [];
  if (comparable) for(let i=0; i<size; i++) {
    const a=editor.lines[i], b=pdf.lines[i];
    if (a?.end!==b?.end || a?.page!==b?.page) {
      differences.push({line:i+1, editor:a ?? null, pdf:b ?? null,
        endMismatch:a?.end!==b?.end, pageMismatch:a?.page!==b?.page});
    }
  }
  return { comparable, bodyRecognized, editorAligned:editor.aligned, pdfAligned:pdf.aligned,
    editorLines:editor.lines.length, pdfLines:pdf.lines.length,
    offsets:'UTF-16 sem brancos, início inclusivo e fim exclusivo.',
    differentEndings:comparable ? differences.filter(d => d.endMismatch).length : null,
    differences:comparable ? differences : null,
    reason:comparable ? null : 'Corpo não reconhecido ou texto desalinhado. Conferir os arquivos de origem.',
    pageBreaks:breaks.rows };
}

const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
const px = value => Number.isFinite(value) ? value.toFixed(2) : '—';

function cell(line) {
  if (!line) return '<td>Sem linha correspondente</td>';
  return '<td>Página '+line.page+' · bloco '+(line.block ?? '—')+' '+escape(line.marker || '')+
    ' · ['+line.start+', '+line.end+')<p>'+escape(line.text)+'</p>'+
    'Largura ocupada '+px(line.occupiedPx)+' px</td>';
}

function reportHtml(comparison) {
  const links = ['editor','word','pdf','comparison'].map(key =>
    '<a href="typography-'+key+'.json">'+key+'.json</a>').join(' · ');
  const rows = (comparison.differences || []).map(({line,editor,pdf}) =>
    '<tr><th>'+line+'</th>'+cell(editor)+cell(pdf)+'<td>'+px(editor?.availablePx)+
      ' px disponíveis<br>'+px(editor?.naturalPx)+' px naturais<br>Próxima palavra '+
      escape(editor?.nextWord ?? '—')+'<br>Saldo com ela '+px(editor?.remainingWithNextPx)+' px</td></tr>');
  const summary = comparison.reason ?? ('Finais de linha divergentes: '+comparison.differentEndings+
    '. Total de linhas no editor: '+comparison.editorLines+'. Na prévia: '+comparison.pdfLines+'.');
  return '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>CT-07 · Tipografia</title>'+
    '<style>body{font:16px/1.5 Arial;margin:2rem;color:#162c40}table{border-collapse:collapse}'+
    'td,th{padding:1rem;vertical-align:top;border:1px solid #becbd4}th{background:#edf4fc}'+
    'td p{white-space:pre-wrap;overflow-wrap:anywhere;font-weight:bold}</style>'+
    '<h1>CT-07 · Quebras no TinyMCE e na prévia</h1><nav>'+links+
    ' · <a href="preview.pdf">Prévia PDF</a> · <a href="word.pdf">Word</a></nav><p>'+
    escape(summary)+'</p><p>'+escape(comparison.offsets)+
    ' O saldo estima a largura que sobra após incluir a próxima palavra sem justificação.</p>'+
    (rows.length ? '<table><thead><tr><th>Linha</th><th>TinyMCE</th><th>PDF</th>'+
      '<th>Medições do editor</th></tr></thead><tbody>'+rows.join('')+'</tbody></table>' : '')+'</html>';
}

function writeTypography({dir,base,expected,geo,wordMeta,original,preview,source,body,breaks}) {
  const editor = editorReport(geo, expected);
  const word = pdfReport(original, source.lines, base, wordMeta);
  const pdf = pdfReport(preview, body.lines, expected);
  const comparison = compare(editor, pdf, body.recognized, breaks);
  for (const [key, data] of Object.entries({editor,word,pdf,comparison})) {
    fs.writeFileSync(path.join(dir,'typography-'+key+'.json'),JSON.stringify(data,null,2));
  }
  fs.writeFileSync(path.join(dir,'typography-differences.html'),reportHtml(comparison));
  return comparison;
}

module.exports = {writeTypography};
