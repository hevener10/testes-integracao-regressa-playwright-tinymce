'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const app=require('./application.cjs');
const editor=require('./editor-checks.cjs');
const sources=require('./native-sources.cjs');
const {startRecording}=require('./evidence.cjs');
const {auditPdf}=require('./pdf-audit.cjs');
const runId=new Date().toISOString().replace(/[:.]/g,'-');
const root=path.resolve(__dirname,'output',runId);
const allowGenerate=process.env.ALLOW_GENERATE==='true';
const requested=(process.env.SCENARIOS||'CT-01,CT-02,CT-03,CT-04,CT-05').split(',');
const scenarios=[
  {id:'CT-01',name:'Excel direto',sources:['excel']},
  {id:'CT-02',name:'Word desktop direto',sources:['word']},
  {id:'CT-03',name:'MySharePoint direto',sources:['mysharepoint']},
  {id:'CT-04',name:'Bloco de Notas → Excel',sources:['notepad','excel']},
  {id:'CT-05',name:'Bloco de Notas → Excel → MySharePoint',sources:['notepad','excel','mysharepoint']}
].filter(s=>requested.includes(s.id));
const userParagraph='Bom dia, cara eu ajustei o editor e subi pra hom testa pra min por favor e ve se ficou certo, Hes 22/10/2026  jeito que eu arrumei aindanão e o jeito que precisa e me fala';
const note=Array(5).fill(userParagraph).join('\r\n');
const json=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2));
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const canonicalHtml=value=>String(value||'')
  .replace(/\s+xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/gi,'')
  .replace(/<([a-z][\w-]*)([^>]*?)\s*\/>/gi,'<$1$2>')
  .replace(/&nbsp;/gi,'\u00a0')
  .replace(/\r\n/g,'\n');
async function canonicalHtmlText(page,html){
  return page.evaluate(markup=>{
    const doc=new DOMParser().parseFromString(markup,'text/html');
    const clone=doc.body.cloneNode(true);
    clone.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6').forEach(block=>block.appendChild(doc.createTextNode(' ')));
    clone.querySelectorAll('br').forEach(br=>br.replaceWith(doc.createTextNode(' ')));
    return (clone.textContent||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
  },html);
}
function checkFor(result){return (id,action)=>{
  try{action();result.checks.push({id,status:'Aprovado'});return true;}
  catch(e){result.checks.push({id,status:'Reprovado',message:e.message});return false;}
};}
async function clipboardProfile(page,dir,label){
  const file=path.join(dir,`${label}-clipboard.html`),txt=path.join(dir,`${label}-clipboard.txt`);
  const html=fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';
  const plain=fs.existsSync(txt)?fs.readFileSync(txt,'utf8'):'';
  const profile=await page.evaluate(({html,plain})=>{
    const start=html.search(/<!doctype|<html/i);
    const doc=new DOMParser().parseFromString(start>=0?html.slice(start):html,'text/html');
    const rules=[];
    doc.querySelectorAll('style').forEach(style=>{try{const sheet=new CSSStyleSheet();sheet.replaceSync(style.textContent);for(const rule of sheet.cssRules){if(rule.selectorText)rules.push(rule);}}catch{}});
    const effectiveFont=cell=>{
      let size='';for(const rule of rules){try{if(cell.matches(rule.selectorText)&&rule.style.fontSize)size=rule.style.fontSize;}catch{}}
      return cell.style.fontSize||size;
    };
    doc.querySelectorAll('script,style').forEach(e=>e.remove());
    const norm=e=>{
      const clone=e.cloneNode(true);
      clone.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6').forEach(block=>block.appendChild(doc.createTextNode(' ')));
      clone.querySelectorAll('br').forEach(br=>br.replaceWith(doc.createTextNode(' ')));
      return (clone.textContent||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
    };
    const tables=[...doc.querySelectorAll('table')].map(table=>{
      const rows=[...table.rows],grid=[],cells=[];
      rows.forEach((row,r)=>{grid[r]||=[];let c=0;[...row.cells].forEach(cell=>{
        while(grid[r][c])c++;
        const entry={row:r,col:c,rowspan:cell.rowSpan,colspan:cell.colSpan,text:norm(cell),fontSize:effectiveFont(cell)};cells.push(entry);
        for(let rr=r;rr<r+cell.rowSpan;rr++){grid[rr]||=[];for(let cc=c;cc<c+cell.colSpan;cc++)grid[rr][cc]=true;}c+=cell.colSpan;
      });});
      return{rows:rows.length,columns:Math.max(0,...grid.map(r=>r.length)),cells};
    });
    return{tables,text:html?norm(doc.body):plain.replace(/\s+/g,' ').trim(),images:doc.querySelectorAll('img').length,hasHtml:!!html,hasPlain:!!plain};
  },{html,plain});
  json(path.join(dir,`${label}-source-profile.json`),profile);return profile;
}
function sourceAssertions(check,kind,profile,before,after){
  check(`${kind}-clipboard-content`,()=>assert.ok(profile.hasHtml||profile.hasPlain,'clipboard da origem vazio'));
  if(kind==='notepad'){
    check('notepad-real-text',()=>assert.equal(profile.text,editor.normalize(note)));
    check('notepad-pasted-text',()=>assert.ok(after.text.includes(editor.normalize(note))));return;
  }
  check(`${kind}-table-count`,()=>assert.equal(after.tables.length-before.tables.length,profile.tables.length));
  check(`${kind}-native-tables-exist`,()=>assert.ok(profile.tables.length>0,'origem não forneceu tabela HTML'));
  const normalizeSourceText=value=>{
    const normalized=editor.normalize(value);
    return kind==='mysharepoint'?normalized.replace(/\s+/g,'').replace(/(?:\d+\.)+(?=[A-ZÁÉÍÓÚÀ-Ü])/g,''):normalized;
  };
  check(`${kind}-complete-document-text`,()=>assert.equal(normalizeSourceText(after.text),normalizeSourceText([before.text,profile.text].filter(Boolean).join(' '))));
  check(`${kind}-image-count`,()=>assert.equal(after.images-before.images,profile.images));
  const canonical=value=>normalizeSourceText(value);
  profile.tables.forEach((expected,i)=>check(`${kind}-grid-${i}`,()=>{
    const actual=after.tables[before.tables.length+i];assert.ok(actual,'tabela não inserida');
    assert.equal(actual.rows,expected.rows);assert.equal(actual.columns,expected.columns);
    assert.deepEqual(actual.cells.map(c=>({row:c.row,col:c.col,rowspan:c.rowspan,colspan:c.colspan,text:canonical(c.text)})),expected.cells.map(c=>({row:c.row,col:c.col,rowspan:c.rowspan,colspan:c.colspan,text:canonical(c.text)})));
  }));
  profile.tables.forEach((expected,i)=>check(`${kind}-explicit-font-sizes-${i}`,()=>{
    const actual=after.tables[before.tables.length+i];
    expected.cells.forEach((cell,index)=>{
      const match=/^([\d.]+)(pt|px)$/.exec(cell.fontSize||'');if(!match)return;
      const px=Number(match[1])*(match[2]==='pt'?96/72:1);
      assert.ok(Math.abs(parseFloat(actual.cells[index].style.fontSize)-px)<0.1,`fonte alterada na célula ${cell.row}:${cell.col}`);
    });
  }));
  if(kind==='excel')check('excel-reference-44x19',()=>{assert.equal(profile.tables[0].rows,44);assert.equal(profile.tables[0].columns,19);});
}
async function copy(kind,state,dir){
  if(kind==='excel')return sources.copyExcel(dir);
  if(kind==='word')return sources.copyWord(dir,{localPath:process.env.WORD_SOURCE_FILE||'C:/Users/pereirah/OneDrive - STJ- Superior Tribunal de Justiça/DER_OS98-2026-10_Erick_Gaspar_SPRINT_01 - Copiar.docx'});
  if(kind==='notepad')return sources.copyNotepad(dir,note);
  const expectedDocumentId='ecf2d15a-3133-4318-8b45-fb86fa3901da';
  let page=state.context.pages().find(p=>decodeURIComponent(p.url()).toLowerCase().includes(expectedDocumentId));
  let openedByRunner=false;
  if(!page){
    page=await state.context.newPage();
    openedByRunner=true;
    try{
      await page.goto(sources.WORD_URL,{waitUntil:'domcontentloaded',timeout:30000});
      await page.waitForTimeout(2500);
    }catch(error){
      return {ok:false,code:'MYSHAREPOINT_OPEN_FAILED',openedByRunner,target:sources.WORD_URL,error:error.message};
    }
  }
  const result=await sources.copySharePoint(page,dir);
  return {...result,openedByRunner,pageUrl:page.url()};
}
async function paste(page,notFirst){
  await page.bringToFront();
  const f=await editor.frame(page),body=f.locator('body');
  await body.click({position:{x:10,y:10}});await body.press('Control+End');
  if(notFirst)await body.press('ArrowDown');
  await body.press('Control+V');await page.waitForTimeout(1800);
}
async function clipboardUndoRedo(page,before,after,dir,kind,capture,check){
  await page.getByRole('button',{name:'Desfazer',exact:true}).click();await page.waitForTimeout(900);
  const undone=await editor.save(page,dir,`${kind}-paste-undone`);check(`${kind}-paste-undo`,()=>editor.assertSame(before,undone));await capture(`${kind}-paste-undone`);
  await page.getByRole('button',{name:'Refazer',exact:true}).click();await page.waitForTimeout(900);
  const redone=await editor.save(page,dir,`${kind}-paste-redone`);check(`${kind}-paste-redo`,()=>editor.assertSame(after,redone));await capture(`${kind}-paste-redone`);
}
async function perform(state,scenario){
  const dir=path.join(root,scenario.id.toLowerCase());fs.mkdirSync(dir,{recursive:true});
  const result={id:scenario.id,name:scenario.name,process:app.PROCESS_NUMBER,url:app.URL,startedAt:new Date().toISOString(),status:'Em execução',checks:[],errors:[],pending:[],sources:[],directory:dir};
  const check=checkFor(result),page=state.page;
  let recording;
  const capture=async(name,sourcePage=page)=>{
    try{return await recording.capture(name,sourcePage);}catch(e){result.pending.push({id:`capture-${name}`,reason:e.message});}
  };
  try{
    console.log(`${scenario.id}: abrindo modal real`);
    await page.bringToFront();recording=await startRecording(dir,page);
    await app.openModal(page);
    const empty=await editor.save(page,dir,'initial');check('initial-empty',()=>{assert.equal(empty.text,'');assert.equal(empty.tables.length,0);});
    const label=`AUTOMACAO-${scenario.id}-${runId}`;
    const complement=page.getByPlaceholder('Complemento do Tipo Peça', { exact: true });
    if(await complement.count()!==1)throw new Error('REAL_COMPLEMENT_FIELD_NOT_FOUND');
    await complement.fill(label);
    await capture('01-inicio');
    let completedSources=0;
    for(const kind of scenario.sources){
      console.log(`${scenario.id}: cópia nativa ${kind}`);
      const before=await editor.read(page);
      const copied=await copy(kind,state,dir);json(path.join(dir,`${kind}-copy-result.json`),copied);
      result.sources.push({kind,ok:copied.ok,code:copied.code||copied.error||null});
      if(!copied.ok){
        result.errors.push({category:'ambiente',stage:`copy-${kind}`,code:copied.code||copied.error||'NATIVE_COPY_FAILED',message:copied.stderr?.slice(-900)});
        await capture(`blocked-${kind}`);break;
      }
      const profile=await clipboardProfile(page,dir,kind);
      await paste(page,completedSources>0);
      const after=await editor.save(page,dir,`after-${kind}`);
      sourceAssertions(check,kind,profile,before,after);completedSources++;
      await capture(`after-${kind}`);
      if(scenario.id==='CT-05')await clipboardUndoRedo(page,before,after,dir,kind,capture,check);
    }
    if(!completedSources)return result;
    if(completedSources!==scenario.sources.length)result.pending.push({id:'full-source-sequence',reason:'não foi possível copiar todas as origens na sequência solicitada'});
    result.testLabel=label;
    let stateBefore=await editor.read(page);
    if(stateBefore.tables.length){
      console.log(`${scenario.id}: seleção, divisão e undo/redo pela interface`);
    try{const operations=await editor.exercise(page,dir,capture,check);if(operations?.splitSkipped)result.pending.push({id:'split-cell',reason:operations.reason});}catch(e){result.errors.push({category:e.name==='AssertionError'?'produto':'automacao',stage:'table-operations',message:e.message});}
    }else result.checks.push({id:'table-required',status:'Reprovado',message:'colagem não contém tabela'});
    stateBefore=await editor.save(page,dir,'before-preview');
    check('consolidated-no-transient-markers',()=>assert.deepEqual(stateBefore.markers,[]));
    let serialized=await app.payloadContent(page);fs.writeFileSync(path.join(dir,'modal-serialized.html'),serialized);
    console.log(`${scenario.id}: prévia PDF real`);
    let preview;
    try{preview=await app.preview(page,dir);check('preview-allowed-after-split',()=>assert.ok(true));}
    catch(e){
      if(e.category!=='produto')throw e;
      check('preview-allowed-after-split',()=>assert.fail(e.message));
      await capture('preview-blocked-after-split');
      // Diagnóstico complementar pela UI real: o defeito anterior continua reprovado.
      const f=await editor.frame(page);
      await f.locator('table').first().locator('td,th').first().click({noWaitAfter:true});
      await page.getByRole('button',{name:'Ajustar as colunas da tabela',exact:true}).click();
      const auto=page.getByRole('menu').last().getByText('Ajustar à largura do documento',{exact:true});
      await auto.click();await page.waitForTimeout(1000);
      stateBefore=await editor.save(page,dir,'after-auto-fit-recovery');
      const recoveredSerialized=await app.payloadContent(page);fs.writeFileSync(path.join(dir,'modal-serialized-after-auto-fit.html'),recoveredSerialized);
      serialized=recoveredSerialized;
      preview=await app.preview(page,dir);
    }
    const previewPayloadMatches=scenario.id==='CT-03'
      ? await canonicalHtmlText(page,preview.requestBody.html)===await canonicalHtmlText(page,serialized)
      : canonicalHtml(preview.requestBody.html)===canonicalHtml(serialized);
    check('preview-payload-is-consolidated',()=>assert.equal(previewPayloadMatches,true));
    result.preview=preview.metadata;
    const audit=await auditPdf(preview.pdf,dir,{expectedText:stateBefore.text,expectedDates:[...new Set(stateBefore.dates)],expectedCells:stateBefore.tables.flatMap(t=>t.cells.map(c=>c.text)),expectedTables:stateBefore.tables.map(t=>({rows:t.rows,columns:t.columns}))});
    check('preview-a4',()=>assert.ok(audit.pages.length&&audit.pages.every(p=>p.a4)));
    check('preview-dates-unbroken',()=>{assert.deepEqual(audit.dates.fragmented,[]);assert.deepEqual(audit.dates.missing,[]);for(const d of audit.dates.details)assert.equal(d.preservedCount,d.expectedCount,`contagem da data ${d.date}`);});
    check('preview-no-page-overflow',()=>assert.ok(audit.pages.every(p=>!p.outsidePage.length)));
    result.pdf={pages:audit.pageCount,path:preview.pdf,dates:audit.dates,images:audit.visual.files,visualStatus:'Inconclusivo — inspecionar cada página e comparar com editor'};
    await capture('preview');await app.back(page);
    const after=await editor.save(page,dir,'after-preview-return');await capture('after-preview-return');
    check('preview-return-structure',()=>editor.assertSame(stateBefore,after));
    const previewReturnMatches=scenario.id==='CT-03'
      ? await canonicalHtmlText(page,stateBefore.html)===await canonicalHtmlText(page,after.html)
      : canonicalHtml(stateBefore.html)===canonicalHtml(after.html);
    check('preview-return-serialized',()=>assert.equal(previewReturnMatches,true));
    if(allowGenerate && completedSources===scenario.sources.length){
      console.log(`${scenario.id}: geração e juntada autorizada`);
      const generation=await app.generate(page,dir);result.generation=generation.metadata;
      check('generation-payload-test-label',()=>assert.equal(generation.requestBody.complementoTipoPeca,label));
      check('preview-generation-html-parity',()=>assert.equal(generation.requestBody.texto,preview.requestBody.html));
      try{
        const finalPdf=await app.joinedPdf(state,page,label,dir,capture);
        const finalDir=path.join(dir,'joined');fs.mkdirSync(finalDir,{recursive:true});
        const finalAudit=await auditPdf(finalPdf,finalDir,{expectedText:stateBefore.text,expectedDates:[...new Set(stateBefore.dates)]});
        result.joined={file:finalPdf,pages:finalAudit.pageCount,hash:hash(fs.readFileSync(finalPdf))};
        check('joined-dates-unbroken',()=>{assert.deepEqual(finalAudit.dates.fragmented,[]);assert.deepEqual(finalAudit.dates.missing,[]);for(const d of finalAudit.dates.details)assert.equal(d.preservedCount,d.expectedCount,`contagem da data ${d.date}`);});
        check('joined-a4',()=>assert.ok(finalAudit.pages.length&&finalAudit.pages.every(p=>p.a4)));
        check('joined-no-page-overflow',()=>assert.ok(finalAudit.pages.every(p=>!p.outsidePage.length)));
      }catch(e){result.pending.push({id:'joined-pdf',reason:e.message});}
    }else result.pending.push({id:'generation-and-joined-pdf',reason:allowGenerate?'sequência de origens incompleta; não gerar conteúdo de cenário diferente':'executar com ALLOW_GENERATE=true para geração/juntada'});
    result.pending.push({id:'visual-review',reason:'não aprovar automaticamente por extração de texto, HTTP 200 ou número de páginas'});
    result.pending.push({id:'native-origin-video',reason:'a gravação contínua cobre a aba real do editor; Excel/Word/Notepad/MySharePoint desktop não foram capturados no mesmo vídeo por limitação do Windows'});
  }catch(e){result.errors.push({category:e.category||(e.name==='AssertionError'?'produto':'automacao'),stage:'scenario',message:e.message});await capture('scenario-error');}
  finally{
    if(recording){result.recording=await recording.stop();if(!result.recording.encoded||!result.recording.bytes)result.pending.push({id:'video',reason:result.recording.error||'gravação vazia'});}
    const failures=result.checks.filter(c=>c.status==='Reprovado');
    result.status=failures.length||result.errors.some(e=>e.category==='produto')?'Reprovado':result.errors.some(e=>e.category==='ambiente')?'Bloqueado':result.errors.length||result.pending.length?'Inconclusivo':'Aprovado';
    result.finishedAt=new Date().toISOString();json(path.join(dir,'resultado.json'),result);
    console.log(`${scenario.id}: ${result.status}; ${result.checks.length} verificações, ${failures.length} falhas, ${result.errors.length} erros`);
  }
  return result;
}
async function main(){
  fs.mkdirSync(root,{recursive:true});assert.ok(scenarios.length,'nenhum CT selecionado');
  const state=await app.connect();json(path.join(root,'session.json'),{session:state.metadata,api:state.api});
  const results=[];for(const scenario of scenarios)results.push(await perform(state,scenario));
  const summary={runId,process:app.PROCESS_NUMBER,url:app.URL,allowGenerate,scenarios:results};json(path.join(root,'summary.json'),summary);
  console.log(JSON.stringify({root,scenarios:results.map(r=>({id:r.id,status:r.status,failures:r.checks.filter(c=>c.status==='Reprovado'),errors:r.errors,pending:r.pending}))},null,2));
  // Desconectar apenas o cliente Node; nunca encerrar o Chromium do usuário.
  process.exitCode=results.every(r=>r.status==='Aprovado')?0:1;
  setTimeout(()=>process.exit(process.exitCode),100);
}
main().catch(e=>{console.error(e.message);setTimeout(()=>process.exit(2),100);});
