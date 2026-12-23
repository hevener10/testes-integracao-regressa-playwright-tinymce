'use strict';

// node ct06-report.cjs --output output/ct06-final --runs output/TIMESTAMP ... [--notes notas.json] [--source PASTA]
// Para incluir a regressão, passar também as raízes das rodadas CT-01 a CT-05 e output/pamela-local/ct-07/TIMESTAMP.
// As chaves de inspeção dos demais cenários são seus identificadores (por exemplo, "CT-03" e "CT-07-D").
// notas.json: { "arquivo.ext": { "run":"TIMESTAMP", "editor":"...", "pdf":"...",
//   "diferencas":"...", "visual":"aprovado|reprovado|inconclusivo" } }
// Para a regressão da lista, use "arquivo.ext#romana". O campo run vincula a inspeção à execução.
// A referência antiga fornece somente o antes; nunca é tratada como uma nova execução.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const html = value => String(value ?? '—').replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
const text = values => values.filter(Boolean).map(html).join('<br>');
const names = dir => fs.existsSync(dir) ? fs.readdirSync(dir, {withFileTypes:true}) : [];
const num = n => Number.isFinite(n) ? n.toLocaleString('pt-BR') : '—';
const dimensions = x => Math.round(x.width) + ' × ' + Math.round(x.height) + ' px';
const read = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/,'')) : null;
const join = path.join;

function parseArgs(argv) {
  const config = {runs:[], source:process.env.CT06_SOURCE_DIR || join(process.env.OneDriveCommercial ||
    process.env.OneDrive || join(process.env.USERPROFILE || '', 'OneDrive - STJ- Superior Tribunal de Justiça'), 'RDS-Testes')};
  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i];
    if (arg === '--runs') continue;
    if (['--output','--reference','--notes','--source'].includes(arg)) config[arg.slice(2)] = path.resolve(argv[++i]);
    else if (arg.startsWith('--')) throw Error('Opção desconhecida: ' + arg);
    else if (!config.output) config.output = path.resolve(arg);
    else config.runs.push(path.resolve(arg));
  }
  if (!config.output || !config.runs.length) throw Error('Informe --output PASTA --runs EXECUÇÃO [EXECUÇÃO ...]');
  if (config.reference && !fs.existsSync(config.reference)) throw Error('Referência não encontrada: '+config.reference);
  config.reference ||= join(__dirname,'output','inspecao-rds-20261222135726','conferencia.json');
  return config;
}

function inventory(source) {
  if (!fs.existsSync(source)) throw Error('Pasta de originais indisponível: '+source+' (use --source PASTA).');
  return names(source).filter(item=>item.isFile()).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'))
    .map(({name})=>{
      const file = join(source,name);
      const sha256 = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      return {name,file,sha256};
    });
}

const scenarios = ['CT-01','CT-02','CT-03','CT-04','CT-05','CT-07-A','CT-07-B','CT-07-C','CT-07-D'];

function collect(runs) {
  const collected = new Map(), skipped = [], regression = new Map();
  for (const root of new Set(runs)) {
    const run = path.basename(root);
    const native = names(root).filter(item=>item.isDirectory() && scenarios.includes(item.name.toUpperCase()));
    for (const item of native) {
      const dir = join(root,item.name);
      const result = read(join(dir,'resultado.json'));
      if (!result || result.id !== item.name.toUpperCase()) { skipped.push(dir); continue; }
      const list = regression.get(result.id) || [];
      list.push({run,dir,result});
      regression.set(result.id,list);
    }
    const ct = join(root,'ct-06');
    const rounds = names(ct).filter(f => f.isDirectory() && /^round-\d+$/.test(f.name));
    if (!rounds.length && !native.length) skipped.push(root);
    for (const round of rounds) {
      const dir = join(ct, round.name);
      const result = read(join(dir,'resultado.json'));
      const ref = read(join(dir,'original-reference.json')) || result?.ct06?.sourceFingerprint;
      if (!ref?.alias || result?.id !== 'CT-06') {
        skipped.push(dir);
        continue;
      }
      const roman = result.ct06?.editRoman || result.checks.some(c => c.id.startsWith('ct06-edit-'));
      const key = ref.alias + (roman ? '#romana' : '');
      const list = collected.get(key) || [];
      list.push({key,ref,result,dir,root,roman,run});
      collected.set(key,list);
    }
  }
  for (const list of [...collected.values(),...regression.values()]) {
    list.sort((a,b) => a.run.localeCompare(b.run) || (a.result.round || 0)-(b.result.round || 0));
  }
  return {collected,skipped,regression};
}

function sourceSummary(ref) {
  if (!ref) return null;
  const tables = ref.tables || [];
  return [
    ref.dimensions && dimensions(ref.dimensions),
    ref.lines && (ref.lines + ' linhas, ' + ref.blankLines.length + ' vazias'),
    tables.length && (tables.length + ' tabela(s), ' + tables.reduce((n,t) => n+t.cellCount,0) + ' células'),
    ref.bodyImages && (ref.bodyImages.length + ' imagem(ns) no corpo, ' + ref.headerImages.length + ' no cabeçalho')
  ].filter(Boolean);
}

function editorSummary(dir, geometry, comparison) {
  if (!comparison.editor) return ['Sem inspeção do editor'];
  const state = read(join(dir,'after-ct06-paste.json'));
  const tables = state?.tables || [];
  const cells = tables.flatMap(t => t.cells);
  const images = (geometry.items || []).filter(el => el.tag === 'IMG');
  const widths = (geometry.items || []).filter(el => el.tag === 'TABLE').map(el => Math.round(el.width));
  return [
    comparison.editor.pages && (comparison.editor.pages + ' pág.'),
    tables.length && (tables.length + ' tabela(s), ' + cells.length + ' células, ' +
      cells.filter(c => c.rowspan > 1 || c.colspan > 1).length + ' mescladas'),
    widths.length && ('Larguras: ' + widths.join(', ') + ' px'),
    images.length === 1 ? dimensions(images[0]) : images.length + ' imagens',
    geometry.lines && (geometry.lines.length + ' linhas, ' + geometry.lines.filter(l => !l).length + ' vazias'),
    state?.dates?.length && (state.dates.length + ' data(s)'),
    geometry.textFonts?.length && ('CSS: ' + geometry.textFonts.join(', ')),
    ...(geometry.notices || [])
  ].filter(Boolean);
}

function controls(value) {
  return ['\r','\n','\t','\u00a0','\0','\ufffd'].map((c,i) =>
    ['CR','LF','TAB','NBSP','NUL','U+FFFD'][i] + ' ' + (value.split(c).length - 1)).join(' · ');
}

function inputSummary(paste,dir) {
  if (!paste?.present) return ['Evento paste não observado'];
  const m = paste.metrics || {};
  return [
    paste.types.join(', '),
    ...['html','rtf','plain'].filter(k => m[k+'Bytes']).map(k => k + ': ' + num(m[k+'Bytes']) + ' B'),
    ...(paste.files || []).map(f => f.type + ': ' + num(f.size) + ' B'),
    fs.existsSync(join(dir,'ct06-paste-plain.txt')) && controls(fs.readFileSync(join(dir,'ct06-paste-plain.txt'),'utf8'))
  ].filter(Boolean);
}

function classify(result, note, gaps) {
  if (!result) return 'Sem execução';
  if (note.visual === 'reprovado') return 'Divergência visual';
  if (result.status !== 'Aprovado') return result.status;
  if (gaps.length) return 'Inconclusivo por evidência';
  if (note.visual === 'inconclusivo') return 'Inspeção visual inconclusiva';
  return note.visual === 'aprovado' ? 'Aprovado' : 'Inspeção visual pendente';
}

function summarize(attempt, before, manual, local) {
  const {dir,run,result,ref} = attempt;
  const files = names(dir).filter(f => f.isFile() && f.name !== '.DS_Store').map(f => f.name);
  const comparison = read(join(dir,'editor-comparison.json')) || {};
  const geometry = read(join(dir,'editor-geometry.json')) || {};
  const audit = read(join(dir,'auditoria-final','pdf-audit.json')) || read(join(dir,'pdf-audit.json'));
  const pdfPages = files.filter(f => /^pdf-page-\d+\.png$/i.test(f));
  const editorScreens = files.filter(f => /^editor-\d+\.png$/i.test(f));
  const note = manual?.run === run && (!manual.round || manual.round === result.round) ? manual : {};
  const gaps = [];
  if (manual && note !== manual) gaps.push('Nota de outra execução ignorada.');
  if (!ref.sha256) gaps.push('Sem SHA-256 local.');
  if (!local) gaps.push('Original não encontrado na pasta atual.');
  else if (local.sha256 !== ref.sha256) gaps.push('O arquivo atual não corresponde ao original usado na rodada.');
  if (!result.console?.count || !files.includes('console-detalhado.json')) gaps.push('Sem console da colagem.');
  if (!result.recording?.encoded || !files.includes('video-editor-continuo-sem-mascara.mp4')) gaps.push('Sem vídeo.');
  if (!editorScreens.length || !comparison.editor) gaps.push('Editor sem inspeção completa.');
  if (!files.includes('preview.pdf') || !audit?.pageCount || pdfPages.length !== audit.pageCount) gaps.push('Prévia ou páginas renderizadas incompletas.');
  const reasons = [
    ...result.errors.map(e => [e.code,e.message].filter(Boolean).join(': ')),
    ...result.pending.map(p => p.id + ': ' + p.reason),
    ...result.checks.filter(c => c.status === 'Reprovado').map(c => c.id + ': ' + c.message),
    ...(comparison.issues || []).filter(i=>i.id).map(i=>i.id + ' (' + i.category + ')'),
    before?.origemSHA256 && before.origemSHA256 !== ref.sha256 && 'Original diferente do histórico; comparação anterior limitada.',
    ...gaps, note.diferencas
  ].filter(Boolean);
  const metrics = result.pasteEvent?.metrics;
  const treatment = [
    metrics && ('Origem: ' + metrics.source),
    result.console?.count && (result.console.count + ' registro(s) do console'),
    result.console?.prepared && 'HTML preparado registrado',
    result.checks.some(c=>c.id==='ct06-paste-undo' && c.status==='Aprovado') && 'Desfazer conferido',
    result.checks.some(c=>c.id==='ct06-paste-redo' && c.status==='Aprovado') && 'Refazer conferido',
    note.tratamento
  ].filter(Boolean);
  const pdf = [
    audit?.pageCount ? audit.pageCount + ' página(s)' : 'Sem auditoria da prévia',
    pdfPages.length && (pdfPages.length + ' página(s) renderizada(s)'),
    audit?.imageAudit?.count && (audit.imageAudit.count + ' imagem(ns), incluindo institucionais'),
    audit?.embeddedFonts?.length && ('Fontes: '+audit.embeddedFonts.map(f=>f.name+(f.embedded?' (incorporada)':'')).join(', ')),
    result.checks.some(c=>c.id==='preview-return-structure' && c.status==='Aprovado') && 'Retorno conferido',
    note.pdf
  ].filter(Boolean);
  return {
    run, dir, files, editorScreens, pdfPages, sha256:ref.sha256, original:ref.file,
    originalInfo:sourceSummary(ref), input:inputSummary(result.pasteEvent,dir), treatment,
    editor:[...editorSummary(dir,geometry,comparison),geometry.visibleText && controls(geometry.visibleText),note.editor].filter(Boolean), pdf,
    status:classify(result,note,gaps), automation:result.status, visual:note.visual,
    checks:result.checks.length, approved:result.checks.filter(c=>c.status==='Aprovado').length,
    differences:[...new Set(reasons)]
  };
}

function links(output) {
  return function link(target, label, anchor = '') {
    if (!target || !fs.existsSync(target)) return '';
    const relative = path.relative(output,target).split(path.sep).map(encodeURIComponent).join('/');
    return '<a href="' + html(relative+anchor) + '" target="_blank" rel="noopener">' + html(label) + '</a>';
  };
}

function summarizeRegression(id, attempts, manual) {
  if (!attempts?.length) return {id, status:'Sem execução'};
  const {run,dir,result} = attempts.at(-1);
  const note = manual?.run === run ? manual : {};
  const checks = result.checks || [];
  const failures = checks.filter(c=>c.status==='Reprovado');
  const pending = checks.filter(c=>!['Aprovado','Reprovado'].includes(c.status)).map(c=>c.id);
  const errors = (result.errors || []).map(e=>[e.stage,e.code,e.message].filter(Boolean).join(': '));
  const excluded = [];
  for (const item of result.pending || []) {
    if (item.id==='generation-and-joined-pdf' && /ALLOW_GENERATE=true/.test(item.reason)) {
      excluded.push('Juntada desativada e fora da validação.');
    } else if (item.id!=='visual-review' || note.visual!=='aprovado') {
      pending.push(item.id+': '+item.reason);
    }
  }
  const files = names(dir).filter(f=>f.isFile()).map(f=>f.name);
  const pdfDir = id.startsWith('CT-07-') ? join(dir,'pdf') : dir;
  const audit = read(join(pdfDir,'pdf-audit.json'));
  const pages = names(pdfDir).filter(f=>/^pdf-page-\d+\.png$/i.test(f.name)).length;
  const video = 'video-editor-continuo-sem-mascara.mp4';
  if (!files.includes(video) || !result.recording?.encoded || !fs.statSync(join(dir,video)).size)
    pending.push('Sem vídeo completo.');
  if (!files.includes('after-preview-return.png') || !files.includes('preview.png')) pending.push('Capturas incompletas.');
  if (!files.includes('preview.pdf') || !audit?.pageCount || pages!==audit.pageCount) pending.push('Prévia incompleta.');
  if (!checks.length) pending.push('Nenhuma verificação executada.');
  if (!checks.some(c=>c.id==='preview-return-structure' && c.status==='Aprovado'))
    pending.push('Retorno ao editor não confirmado.');
  if (result.status==='Inconclusivo' && !result.pending?.length && !errors.length && !pending.length)
    pending.push('Executor inconclusivo sem motivo discriminado.');
  if (manual && manual!==note) pending.push('Nota de outra execução ignorada.');
  let status;
  if (failures.length || /Reprovado/.test(result.status)) status='Reprovado';
  else if (/Bloqueado/.test(result.status)) status=result.status;
  else if (note.visual==='reprovado') status='Divergência visual';
  else if (pending.length || errors.length || note.visual==='inconclusivo') status='Inconclusivo';
  else if (note.visual!=='aprovado') status='Inspeção visual pendente';
  else status='Aprovado até a prévia e o retorno';
  return {id,run,dir,files,status,automation:result.status,visual:note.visual,
    name:result.name || 'Word desktop · ARESP', sources:result.sources || [],
    pages, checks:checks.length, approved:checks.filter(c=>c.status==='Aprovado').length,
    failures:failures.map(c=>[c.id,c.message].filter(Boolean).join(': ')), errors, pending, excluded,
    notes:[note.editor,note.pdf,note.diferencas].filter(Boolean),
    history:attempts.slice(0,-1).map(a=>a.dir)};
}

function regressionHtml(regression,link) {
  if (!regression.length) return '';
  const rows = regression.map(row=>{
    if (!row.run) return '<tr><td>'+html(row.id)+'</td><td colspan="4">Sem execução</td></tr>';
    const shortcut = (file,label)=>link(join(row.dir,file),label);
    const color = row.status.startsWith('Aprovado')?'pass':/Reprovado|Divergência/.test(row.status)?'fail':'pending';
    const evidence = [
      shortcut('resultado.json','Resultado'),shortcut('video-editor-continuo-sem-mascara.mp4','Vídeo'),
      shortcut('console-detalhado.json','Console'),shortcut('mysharepoint-source.json','Word Online'),
      shortcut('after-mysharepoint.png','Colagem'),shortcut('word.pdf','PDF do Word'),
      shortcut('preview.pdf','Prévia'),shortcut('after-preview-return.png','Retorno'),
      shortcut('page-break-comparison.json','Paginação'),
      '<details><summary>Arquivos</summary>'+row.files.map(f=>shortcut(f,f)).join('<br>')+'</details>',
      ...row.history.map(dir=>link(join(dir,'resultado.json'),'Rodada anterior · '+path.basename(path.dirname(dir))))
    ].filter(Boolean).join(' · ');
    const reasons = [...row.errors,...row.failures,...row.pending,...row.notes,...row.excluded];
    return '<tr id="'+row.id+'"><td><b>'+html(row.id)+'</b><br>'+text([row.name,row.run])+'</td><td>'+
      text([...row.sources.map(s=>s.kind+': '+(s.ok?'copiado':s.code||'bloqueado')),
        row.approved+'/'+row.checks+' verificações aprovadas',row.pages+' páginas renderizadas'])+
      '</td><td><b class="'+color+'">'+html(row.status)+'</b><br>'+
      text(['Executor: '+row.automation,'Visual: '+(row.visual || 'não registrada')])+'</td><td>'+
      (text(reasons) || 'Sem divergência registrada')+'</td><td>'+evidence+'</td></tr>';
  });
  return '<h2 id="regressao">CT-01 a CT-05 e CT-07 A–D</h2>'+
    '<p>O parecer da prévia mantém as falhas, os bloqueios de origem e as pendências de evidência. '+
    'O resultado integral do executor também aparece na coluna de classificação.</p>'+
    '<table><thead><tr><th>Cenário</th><th>Execução</th><th>Classificação</th>'+
    '<th>Falhas, pendências e inspeção</th><th>Evidências</th></tr></thead><tbody>'+rows.join('')+'</tbody></table>';
}

function beforeSummary(before) {
  if (!before) return 'Sem referência histórica';
  if (before?.inspection) return html(before.inspection);
  const list = before?.tabelas || [];
  return text([
    before?.imagens != null && (before.imagens + ' imagem(ns)'),
    list.length && (list.reduce((n,t)=>n+t.celulas,0) + ' células'),
    before?.linhas && ('Linhas: ' + before.linhas.join(' → ')),
    ...(before?.avisos || [])
  ]);
}

// A conferência histórica em JSON contém a grade, mas a avaliação visual foi redigida no HTML.
function previousInspections(dir) {
  const file = join(dir,'matriz-visual-rds.html');
  if (!fs.existsSync(file)) return new Map();
  const inspections = new Map();
  for (const row of fs.readFileSync(file,'utf8').matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<td>([\s\S]*?)<\/td>/gi)];
    const id = /href="#doc(\d+)"/.exec(cells[0]?.[1])?.[1];
    if (id && cells[2]) inspections.set(Number(id),cells[2][1].replace(/<[^>]+>/g,'').trim());
  }
  return inspections;
}

function rowHtml(row, index, refDir, link) {
  const details = (title,body) => body ? '<details><summary>' + html(title) + '</summary>' + body + '</details>' : '';
  const {before,after,history,key,local} = row;
  const prior = link(join(refDir,'matriz-visual-rds.html'),'Inspeção anterior','#doc'+row.doc);
  const originals = (before?.original || []).map((o,i)=>link(path.resolve(refDir,o),'Original '+(i+1))).filter(Boolean).join(' · ');
  const first = '<strong>' + (index+1) + '. ' + html(key.replace('#romana',' · edição romana')) + '</strong><br>' +
    text(after?.originalInfo || []) + '<br>' + link(local?.file,'Arquivo local') + ' ' + originals +
    details('SHA-256','Atual: ' + html(local?.sha256) + '<br>Rodada: ' + html(after?.sha256) +
      '<br>Anterior: ' + html(before?.origemSHA256));
  const old = '<b>Antes</b><br>' + beforeSummary(before) + '<br>' + (before ? prior : '');
  const status = after?.status || 'Sem execução';
  let cells;
  if (!after) {
    cells = [first,'—','—','—','—',old,html(status),'—'];
  } else {
    const current = name => join(after.dir,name);
    const shortcut = (file,label) => link(current(file),label);
    const pages = list => list.sort((a,b)=>a.localeCompare(b,'pt-BR',{numeric:true})).map((file,i)=>shortcut(file,i+1)).join(' · ');
    const evidence = [
      shortcut('resultado.json','Resultado'),shortcut('video-editor-continuo-sem-mascara.mp4','Vídeo'),
      shortcut('editor-comparison.json','Comparação'),shortcut('editor-geometry.json','Geometria'),
      details('Todos os artefatos',after.files.map(f=>shortcut(f,f)).join('<br>')),
      details('Outras tentativas',history.map(dir=>link(join(dir,'resultado.json'),path.relative(join(dir,'../../..'),dir))).join('<br>'))
    ].filter(Boolean).join('<br>');
    const received = [text(after.input),shortcut('clipboard-wait.json','Windows'),
      shortcut('ct06-paste-event.json','Evento paste')].filter(Boolean).join('<br>');
    const treatment = [text(after.treatment),shortcut('console-detalhado.json','Console'),
      shortcut('editor-prepared.html','Preparado')].filter(Boolean).join('<br>') || 'Sem tratamento observado';
    const editor = [text(after.editor),shortcut('editor-after-paste.html','HTML final'),pages(after.editorScreens)].filter(Boolean).join('<br>');
    const pdf = [text(after.pdf),shortcut('preview.pdf','PDF'),shortcut('auditoria-final/pdf-audit.json','Auditoria')||shortcut('pdf-audit.json','Auditoria'),
      shortcut('width-manual-fit/preview.pdf','PDF após autoajuste'),
      shortcut('width-manual-fit/width-restored.json','Largura após Ctrl+Z'),pages(after.pdfPages)].filter(Boolean).join('<br>');
    const diff = old + '<p><b>Agora</b><br>' + (text(after.differences) || 'Sem divergência registrada') + '</p>';
    const cls = status === 'Aprovado' ? 'pass' : /Divergência|Reprovado/.test(status) ? 'fail' : 'pending';
    const verdict = '<b class="'+cls+'">'+html(status)+'</b><br>'+text([
      'CT-06: '+after.automation,after.approved+'/'+after.checks+' verificações',
      'Visual: '+(after.visual || 'não registrada'),after.run
    ]);
    cells = [first,received,treatment,editor,pdf,diff,verdict,evidence];
  }
  return '<tr id="item'+(index+1)+'">'+cells.map(c=>'<td>'+c+'</td>').join('')+'</tr>';
}

function render(report, config) {
  const link = links(config.output), refDir = path.dirname(config.reference);
  const headings = ['Original','Conteúdo recebido','Tratamento aplicado','Resultado no TinyMCE',
    'Resultado na prévia PDF','Diferenças','Classificação','Evidências'];
  const body = report.rows.map((r,i)=>rowHtml(r,i,refDir,link)).join('');
  const summary = Object.entries(report.totals).map(([k,v])=>html(k)+': <b>'+v+'</b>').join(' · ');
  const skipped = report.skipped.map(dir=>link(join(dir,'preflight.json'),path.basename(dir)) || html(path.basename(dir)));
  return '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>CT-06 · Fidelidade RDS</title>' +
    '<style>body{font:14px/1.45 Segoe UI,Arial;margin:22px;color:#173049}table{width:100%;border-spacing:0;table-layout:fixed;min-width:1300px}' +
    'th,td{border:1px solid #ccdae5;padding:10px;vertical-align:top;overflow-wrap:anywhere}th{position:sticky;top:0;background:#164768;color:white}' +
    'tr:nth-child(even){background:#f1f7fb}tr:target{background:#fff4ca}a{color:#075f9c}summary{cursor:pointer;color:#075f9c}' +
    '.pass{color:#136643}.fail{color:#9b1a25}.pending{color:#825008}h1{margin-bottom:0}p{max-width:1150px}tr{scroll-margin-top:70px}</style>' +
    '<h1>CT-06 · Cópia RDS no TinyMCE e na prévia</h1><p>'+html(report.sourceCount)+' arquivos na pasta. '+
    report.rows.length+' entradas na matriz: '+summary+'</p>' +
    (report.regression.length ? '<p><a href="#regressao">Ver regressão CT-01 a CT-05 e CT-07 A–D</a></p>' : '') +
    '<p>Última rodada por arquivo. A edição romana é separada. A classificação exige evidências e conferência visual da mesma execução. ' +
    'O resultado automático anterior e a inspeção anterior não contam como resultados atuais. As larguras de tabela podem exceder o A4.</p>' +
    (skipped.length ? '<p>Sem resultado identificável: '+skipped.join(' · ')+'</p>' : '') +
    '<nav>Ir para: '+report.rows.map((r,i)=>'<a title="'+html(r.key)+'" href="#item'+(i+1)+'">'+(i+1)+'</a>').join(' · ')+'</nav>' +
    '<table><thead><tr>'+headings.map(h=>'<th>'+h+'</th>').join('')+'</tr></thead><tbody>'+body+'</tbody></table>'+
    regressionHtml(report.regression,link)+'</html>';
}

function main() {
  const config = parseArgs(process.argv.slice(2));
  const originals = read(config.reference) || [];
  const sources = inventory(config.source);
  const notes = config.notes ? read(config.notes) : {};
  if (!Array.isArray(originals) || !notes) throw Error('Referência ou notas não encontradas.');
  const prior = previousInspections(path.dirname(config.reference));
  const refs = originals.map((r,i)=>({...r,inspection:prior.get(i+1)}));
  const {collected,skipped,regression} = collect(config.runs);
  const keys = new Set([...sources.map(s=>s.name),...collected.keys()]);
  const rows = [...keys].map(key=>{
    const file = key.replace(/#romana$/,'');
    const local = sources.find(s=>s.name===file);
    const i = refs.findIndex(ref=>ref.arquivo===file);
    const before = refs[i], attempts = collected.get(key) || [];
    const after = attempts.length ? summarize(attempts.at(-1),before,notes[key],local) : null;
    return {key, doc:i+1, local, before, after, history:attempts.slice(0,-1).map(a=>a.dir)};
  });
  const totals = {};
  for (const row of rows) {
    const status = row.after?.status || 'Sem execução';
    totals[status] = (totals[status] || 0) + 1;
  }
  const report = {generatedAt:new Date().toISOString(), sourceCount:sources.length, totals, rows, skipped,
    regression:regression.size ? scenarios.map(id=>summarizeRegression(id,regression.get(id),notes[id])) : []};
  const page = render(report,config);
  fs.mkdirSync(config.output,{recursive:true});
  fs.writeFileSync(join(config.output,'matriz-ct06.json'),JSON.stringify(report,null,2));
  fs.writeFileSync(join(config.output,'matriz-ct06.html'),page);
  console.log(JSON.stringify({output:config.output,totals,skipped},null,2));
}
if (require.main === module) main();
