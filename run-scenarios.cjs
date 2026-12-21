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
const {compareSemanticHtml}=require('./semantic-html.cjs');
const clipboardObserver=require('./rds-clipboard-observer.cjs');
const runId=new Date().toISOString().replace(/[:.]/g,'-');
const root=path.resolve(__dirname,'output',runId);
const allowGenerate=process.env.ALLOW_GENERATE==='true';
const ct06Rounds=Math.max(1,Number.parseInt(process.env.CT06_ROUNDS||'1',10)||1);
const ct06SourceFile=process.env.CT06_SOURCE_FILE??'C:/Users/pereirah/OneDrive - STJ- Superior Tribunal de Justiça/AMOSTRA DIAGNOSTICA RDS DEC2026.docx';
const ct06RequestMode=process.env.CT06_REQUEST_MODE||'notepad-clipboard';
const requested=(process.env.SCENARIOS||'CT-01,CT-02,CT-03,CT-04,CT-05').split(',');
const scenarios=[
  {id:'CT-01',name:'Excel direto',sources:['excel']},
  {id:'CT-02',name:'Word desktop direto',sources:['word']},
  {id:'CT-03',name:'MySharePoint direto',sources:['mysharepoint']},
  {id:'CT-04',name:'Bloco de Notas → Excel',sources:['notepad','excel']},
  {id:'CT-05',name:'Bloco de Notas → Excel → MySharePoint',sources:['notepad','excel','mysharepoint']}
  ,{id:'CT-06',name:ct06RequestMode==='manual'?'Documento manual pelo RDS':'Solicitação pelo Notepad via RDS',sources:[],manual:true}
].filter(s=>requested.includes(s.id));
const userParagraph='Bom dia, cara eu ajustei o editor e subi pra hom testa pra min por favor e ve se ficou certo, Hes 22/10/2026  jeito que eu arrumei aindanão e o jeito que precisa e me fala';
const note=Array(5).fill(userParagraph).join('\r\n');
const json=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2));
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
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
function ct06Profile(observation, directory, page) {
  const html=observation?.html||'';
  const plain=observation?.plain||'';
  return page.evaluate(({html,plain})=>{
    const doc=new DOMParser().parseFromString(html,'text/html');
    const norm=node=>String(node?.textContent||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
    const tables=[...doc.querySelectorAll('table')].map(table=>({rows:table.rows.length,columns:Math.max(0,...[...table.rows].map(row=>row.cells.length)),merged:[...table.rows].flatMap(row=>[...row.cells]).filter(cell=>cell.rowSpan>1||cell.colSpan>1).length}));
    return {hasHtml:Boolean(html),hasPlain:Boolean(plain),text:norm(html?doc.body:{textContent:plain}),tables,images:doc.querySelectorAll('img').length,htmlBytes:new TextEncoder().encode(html).length,plainBytes:new TextEncoder().encode(plain).length};
  },{html,plain});
}
function saveCt06Values(directory,prefix,values) {
  const files={};
  for(const [kind,value] of Object.entries(values)) {
    if(!value)continue;
    const file=path.join(directory,`${prefix}-${kind}`);
    fs.writeFileSync(file,value,'utf8');
    files[kind]={file,bytes:Buffer.byteLength(value),hash:hash(value),redacted:false};
  }
  return files;
}
async function attachCt06PasteObserver(page) {
  await page.evaluate(() => {
    const iframe=document.querySelector('iframe[title="Área de texto rico"]');
    if(!iframe?.contentDocument)throw new Error('CT06_EDITOR_IFRAME_NOT_READY');
    window.__ct06PasteObservation=null;
    iframe.contentDocument.addEventListener('paste',event=>{
      const data=event.clipboardData;
      const read=type=>{try{return data?.getData(type)||'';}catch{return '';}};
      window.__ct06PasteObservation={at:new Date().toISOString(),types:data?Array.from(data.types||[]):[],html:read('text/html'),rtf:read('text/rtf'),plain:read('text/plain'),files:data?Array.from(data.files||[]).map(file=>({name:file.name,type:file.type,size:file.size})):[]};
    },true);
  });
}
async function readCt06PasteObservation(page,directory,label) {
  const raw=await page.evaluate(()=>window.__ct06PasteObservation);
  if(!raw)return {present:false,html:'',rtf:'',plain:'',manifest:{present:false}};
  const safe=String(label).replace(/[^a-zA-Z0-9_-]+/g,'-').toLowerCase();
  const values={html:raw.html,rtf:raw.rtf,plain:raw.plain};
  const files=saveCt06Values(directory,`${safe}-paste`,values);
  const metrics=await page.evaluate(value=>{const doc=new DOMParser().parseFromString(value.html||'','text/html');const text=String((value.html?doc.body.textContent:value.plain)||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();const tables=[...doc.querySelectorAll('table')].map(table=>({rows:table.rows.length,columns:Math.max(0,...[...table.rows].map(row=>row.cells.length)),merged:[...table.rows].flatMap(row=>[...row.cells]).filter(cell=>cell.rowSpan>1||cell.colSpan>1).length}));return {textLength:text.length, tables, images:doc.querySelectorAll('img').length,htmlBytes:new TextEncoder().encode(value.html||'').length,rtfBytes:new TextEncoder().encode(value.rtf||'').length,plainBytes:new TextEncoder().encode(value.plain||'').length};},values);
  metrics.textHash=hash(raw.html||raw.plain||'');
  const observedFiles=raw.files.map(file=>({...file,nameHash:hash(file.name)}));
  const manifest={present:true,at:raw.at,types:raw.types,files:observedFiles,values:files,metrics,rawPersisted:Object.keys(files).length>0};
  fs.writeFileSync(path.join(directory,`${safe}-paste-event.json`),JSON.stringify(manifest,null,2),'utf8');
  return {html:raw.html||'',rtf:raw.rtf||'',plain:raw.plain||'',manifest};
}
function ct06SourceFingerprint() {
  if(!fs.existsSync(ct06SourceFile))return {alias:path.basename(ct06SourceFile),exists:false};
  const stat=fs.statSync(ct06SourceFile);
  return {alias:path.basename(ct06SourceFile),exists:true,bytes:stat.size,modifiedAt:stat.mtime.toISOString(),sha256:hash(fs.readFileSync(ct06SourceFile))};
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
async function paste(page,dir,kind,before,response){
  await page.bringToFront();
  const f=await editor.frame(page);
  const position=await editor.positionAtDocumentEnd(page);
  json(path.join(dir,kind+'-cursor.json'),position);
  const residual=position.trailingElements||[];
  if(!position.focused || !position.collapsed || position.insideTable || position.trailingText ||
    residual.some(tag=>tag!=='BR') || residual.length>1){
    throw new Error('CURSOR_NOT_AT_DOCUMENT_END: '+kind);
  }
  if(response)await clipboardObserver.assertResponseUnchanged(response);
  if(kind==='ct06')console.log('CT-06: iniciando Ctrl+V');
  await page.keyboard.press('Control+V');
  const deadline=Date.now()+30000;
  let previous;
  while(Date.now()<deadline){
    const current=await f.evaluate(()=>{
      const host=window.parent.document.querySelector('app-template-editor');
      return document.body.isContentEditable ? window.parent.ng.getComponent(host).obterConteudoDocumento() : null;
    });
    if(current && current!==before.html && current===previous)return;
    previous=current;
    await page.waitForTimeout(250);
  }
  throw new Error('PASTE_NOT_STABLE: '+kind);
}
async function clipboardUndoRedo(page,before,after,dir,kind,capture,check){
  await page.getByRole('button',{name:'Desfazer',exact:true}).click();await page.waitForTimeout(900);
  const undone=await editor.save(page,dir,`${kind}-paste-undone`);check(`${kind}-paste-undo`,()=>editor.assertSame(before,undone));await capture(`${kind}-paste-undone`);
  await page.getByRole('button',{name:'Refazer',exact:true}).click();await page.waitForTimeout(900);
  const redone=await editor.save(page,dir,`${kind}-paste-redone`);check(`${kind}-paste-redo`,()=>editor.assertSame(after,redone));await capture(`${kind}-paste-redone`);
}
async function perform(state,scenario,round=1){
  const dir=scenario.manual?path.join(root,scenario.id.toLowerCase(),`round-${round}`):path.join(root,scenario.id.toLowerCase());fs.mkdirSync(dir,{recursive:true});
  const result={id:scenario.id,...(scenario.manual?{round}:{}),name:scenario.name,process:app.PROCESS_NUMBER,url:app.URL,startedAt:new Date().toISOString(),status:'Em execução',checks:[],errors:[],pending:[],sources:[],directory:dir};
  const check=checkFor(result),page=state.page;
  let recording;
  const capture=async(name,sourcePage=page)=>{
    try{return await recording.capture(name,sourcePage);}catch(e){result.pending.push({id:`capture-${name}`,reason:e.message});}
  };
  try{
    console.log(`${scenario.id}: abrindo modal real`);
    await page.bringToFront();
    recording=await startRecording(dir,page);
    try{await app.openModal(page);}
    catch(error){
      if(!scenario.manual)throw error;
      result.errors.push({category:'automacao',stage:'modal',code:'REAL_MODAL_NOT_OPENED',
        message:'Não foi possível abrir Incluir Informações e confirmar o TinyMCE.'});
      await capture('modal-error');
      return result;
    }
    const empty=await editor.save(page,dir,'initial');check('initial-empty',()=>{assert.equal(empty.text,'');assert.equal(empty.tables.length,0);});
    const label=`AUTOMACAO-${scenario.id}-${runId}`;
    const complement=page.getByPlaceholder('Complemento do Tipo Peça', { exact: true });
    if(await complement.count()!==1)throw new Error('REAL_COMPLEMENT_FIELD_NOT_FOUND');
    await complement.fill(label);
    await capture('01-inicio');
    if(scenario.manual){
      await attachCt06PasteObserver(page);
      const initialClipboard=await clipboardObserver.captureClipboardSnapshot();
      const beforeClipboard={sequence:initialClipboard.sequence,fingerprint:initialClipboard.fingerprint};
      const beforeValues=saveCt06Values(dir,'ct06-before-clipboard',initialClipboard.values);
      json(path.join(dir,'clipboard-before.json'),{capturedAt:new Date().toISOString(),sequence:beforeClipboard,formats:initialClipboard.formats,images:initialClipboard.images,files:initialClipboard.files,htmlPartial:initialClipboard.htmlPartial,values:beforeValues});
      const timeoutMs=Number(process.env.CT06_MANUAL_TIMEOUT_MS||180000);
      const automatic=ct06RequestMode==='notepad-clipboard';
      result.requestMode=ct06RequestMode;
      let waitBaseline=initialClipboard;
      if(automatic){
        if(empty.text||empty.tables.length||empty.images) return result;
        console.log('CT-06: enviando solicitação pelo Notepad');
        const request=await sources.requestRdsCopy(ct06SourceFile);
        result.request=request;
        json(path.join(dir,'rds-request.json'),request);
        if(!request.ok){
          result.errors.push({category:'ambiente',stage:'rds-request',code:request.code,
            message:'Não foi possível confirmar a solicitação no clipboard.'});
          await capture('blocked-rds-request');
          return result;
        }
        // A resposta pode chegar antes de o PowerShell devolver o controle ao Node.
        waitBaseline=request;
        console.log('CT-06: solicitação publicada; aguardando resposta da automação RDS');
        await capture('rds-request-sent');
      }else{
        console.log(`CT-06: aguardando cópia manual pelo RDS (${timeoutMs} ms)`);
      }
      const started=Date.now();
      let waited;
      try {
        waited=await clipboardObserver.waitForClipboardChange({
          before:waitBaseline,timeoutMs,requireResponse:automatic
        });
      } catch(error) {
        const timeout=error.message==='CLIPBOARD_UNCHANGED';
        const code=automatic&&timeout?'RDS_RESPONSE_TIMEOUT':error.message;
        json(path.join(dir,'clipboard-wait.json'),{changed:false,before:beforeClipboard,request:result.request,
          error:code,timeoutMs,waitedMs:Date.now()-started});
        result.errors.push({category:'ambiente',stage:automatic?'rds-response':'manual-clipboard',code,
          message:code==='RDS_REMOTE_ERROR'?'A automação RDS informou falha.':!timeout?'Falha ao observar o clipboard.':automatic?'A automação RDS não entregou uma resposta utilizável no prazo.':'A cópia manual não foi comprovada no prazo.'});
        await capture('blocked-clipboard');
        return result;
      }
      const waitedMs=Date.now()-started;
      const afterClipboard=waited;const afterValues=saveCt06Values(dir,'ct06-after-clipboard',afterClipboard.values);
      json(path.join(dir,'clipboard-wait.json'),{changed:true,before:beforeClipboard,request:result.request,waitedMs,timeoutMs,after:{sequence:afterClipboard.sequence,fingerprint:afterClipboard.fingerprint},formats:afterClipboard.formats,images:afterClipboard.images,files:afterClipboard.files,htmlPartial:afterClipboard.htmlPartial,values:afterValues});
      result.clipboard={before:{...beforeClipboard,values:beforeValues},after:{sequence:afterClipboard.sequence,fingerprint:afterClipboard.fingerprint,formats:afterClipboard.formats,images:afterClipboard.images,files:afterClipboard.files,htmlPartial:afterClipboard.htmlPartial,values:afterValues}};
      console.log(`${scenario.id}: clipboard alterado; formatos detectados`);
      const before=await editor.read(page);
      try {
        await paste(page,dir,'ct06',before,automatic?afterClipboard:null);
      } catch(error) {
        if(error.message!=='RDS_RESPONSE_CHANGED')throw error;
        result.errors.push({category:'ambiente',stage:'rds-response',code:error.message,
          message:'O clipboard mudou antes do Ctrl+V. Colagem cancelada.'});
        await capture('blocked-rds-response');
        return result;
      }
      const pasteEvent=await readCt06PasteObservation(page,dir,'ct06');
      result.pasteEvent=pasteEvent.manifest;
      const after=await editor.save(page,dir,'after-ct06-paste');
      const profile=await ct06Profile(pasteEvent,dir,page);
      result.clipboard.received={...profile,textHash:hash(profile.text),textLength:profile.text.length};
      check('ct06-clipboard-content',()=>assert.ok(profile.hasHtml||profile.hasPlain,'clipboard manual vazio'));
      check('ct06-table-count',()=>assert.equal(after.tables.length-before.tables.length,profile.tables.length));
      check('ct06-image-count',()=>assert.equal(after.images-before.images,profile.images));
      check('ct06-text-received',()=>assert.ok(!profile.text||after.text.includes(profile.text.slice(0,Math.min(profile.text.length,80))), 'texto recebido não localizado no editor'));
      const incomingHtml=pasteEvent.html||'';
      if(incomingHtml){
        const semantic=await compareSemanticHtml(page,incomingHtml,after.html);
        result.comparisons={clipboardToEditor:semantic};json(path.join(dir,'clipboard-editor-semantic-comparison.json'),semantic);
        check('ct06-clipboard-editor-semantic',()=>assert.equal(semantic.equal,true,`clipboard e editor diferem: ${JSON.stringify(semantic.differences)}`));
      } else result.pending.push({id:'ct06-clipboard-editor-semantic',reason:'clipboard manual não forneceu HTML para comparação semântica'});
      await capture('after-ct06-paste');
      await clipboardUndoRedo(page,before,after,dir,'ct06',capture,check);
      result.testLabel=label;result.ct06={source:automatic?'notepad-clipboard':'manual-RDS',sourceFingerprint:automatic?undefined:ct06SourceFingerprint(),clipboardWaitMs:waitedMs,profile:result.clipboard.received};
    }
    let completedSources=scenario.manual?1:0;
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
      await paste(page,dir,kind,before);
      const after=await editor.save(page,dir,`after-${kind}`);
      sourceAssertions(check,kind,profile,before,after);completedSources++;
      await capture(`after-${kind}`);
      if(scenario.id==='CT-05')await clipboardUndoRedo(page,before,after,dir,kind,capture,check);
    }
    if(!completedSources)return result;
    if(!scenario.manual && completedSources!==scenario.sources.length)result.pending.push({id:'full-source-sequence',reason:'não foi possível copiar todas as origens na sequência solicitada'});
    result.testLabel=label;
    let stateBefore=await editor.read(page);
    if(stateBefore.tables.length && !scenario.manual){
      console.log(`${scenario.id}: seleção, divisão e undo/redo pela interface`);
    try{const operations=await editor.exercise(page,dir,capture,check);if(operations?.splitSkipped)result.pending.push({id:'split-cell',reason:operations.reason});}catch(e){result.errors.push({category:e.name==='AssertionError'?'produto':'automacao',stage:'table-operations',message:e.message});}
    }else if(!scenario.manual) result.checks.push({id:'table-required',status:'Reprovado',message:'colagem não contém tabela'});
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
    const previewSemantic=await compareSemanticHtml(page,serialized,preview.requestBody.html);
    json(path.join(dir,'preview-semantic-comparison.json'),previewSemantic);
    check('preview-payload-is-consolidated',()=>assert.equal(previewSemantic.equal,true));
    result.preview=preview.metadata;
    const audit=await auditPdf(preview.pdf,dir,{expectedText:stateBefore.text,expectedDates:[...new Set(stateBefore.dates)],expectedCells:stateBefore.tables.flatMap(t=>t.cells.map(c=>c.text)),expectedTables:stateBefore.tables.map(t=>({rows:t.rows,columns:t.columns}))});
    check('preview-a4',()=>assert.ok(audit.pages.length&&audit.pages.every(p=>p.a4)));
    check('preview-dates-unbroken',()=>{assert.deepEqual(audit.dates.fragmented,[]);assert.deepEqual(audit.dates.missing,[]);for(const d of audit.dates.details)assert.equal(d.preservedCount,d.expectedCount,`contagem da data ${d.date}`);});
    check('preview-no-page-overflow',()=>assert.ok(audit.pages.every(p=>!p.outsidePage.length)));
    result.pdf={pages:audit.pageCount,path:preview.pdf,dates:audit.dates,images:audit.visual.files,visualStatus:'Inconclusivo — inspecionar cada página e comparar com editor'};
    await capture('preview');await app.back(page);
    const after=await editor.save(page,dir,'after-preview-return');await capture('after-preview-return');
    check('preview-return-structure',()=>editor.assertSame(stateBefore,after));
    const returnSemantic=await compareSemanticHtml(page,stateBefore.html,after.html);
    json(path.join(dir,'preview-return-semantic-comparison.json'),returnSemantic);
    check('preview-return-serialized',()=>assert.equal(returnSemantic.equal,true));
    if(allowGenerate && !scenario.manual && completedSources===scenario.sources.length){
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
    }else if(!scenario.manual)result.pending.push({id:'generation-and-joined-pdf',reason:allowGenerate?'sequência de origens incompleta; não gerar conteúdo de cenário diferente':'executar com ALLOW_GENERATE=true para geração/juntada'});
    result.pending.push({id:'visual-review',reason:'não aprovar automaticamente por extração de texto, HTTP 200 ou número de páginas'});
    result.pending.push({id:'native-origin-video',reason:'a gravação contínua cobre a aba real do editor; Excel/Word/Notepad/MySharePoint desktop não foram capturados no mesmo vídeo por limitação do Windows'});
  }catch(e){result.errors.push({category:e.category||(e.name==='AssertionError'?'produto':'automacao'),stage:'scenario',message:e.message});if(recording)await capture('scenario-error');}
  finally{
    if(recording){result.recording=await recording.stop();if(!result.recording.encoded||!result.recording.bytes)result.pending.push({id:'video',reason:result.recording.error||'gravação vazia'});}
    const failures=result.checks.filter(c=>c.status==='Reprovado');
    if(scenario.manual) result.status=failures.length||result.errors.some(e=>e.category==='produto')?'Reprovado por produto':result.errors.some(e=>e.category==='ambiente')?'Bloqueado por origem/ambiente':result.errors.length||result.pending.length?'Inconclusivo por gate pendente':'Aprovado';
    else result.status=failures.length||result.errors.some(e=>e.category==='produto')?'Reprovado':result.errors.some(e=>e.category==='ambiente')?'Bloqueado':result.errors.length||result.pending.length?'Inconclusivo':'Aprovado';
    result.finishedAt=new Date().toISOString();json(path.join(dir,'resultado.json'),result);
    console.log(`${scenario.id}: ${result.status}; ${result.checks.length} verificações, ${failures.length} falhas, ${result.errors.length} erros`);
  }
  return result;
}
async function main(){
  if(requested.some(id=>/^CT-07(?:-|$)/.test(id))){
    // A regressão textual não executa divisão de tabelas nem juntada, mesmo por engano.
    assert.ok(requested.every(id=>/^CT-07(?:-[ABCD])?$/.test(id)),
      'Execute CT-07 separadamente da suíte CT-01 a CT-06.');
    const results=await require('./ct07-pamela.cjs').run(runId,requested);
    process.exitCode=results.length && results.every(r=>r.status==='Aprovado')?0:1;
    return;
  }
  if(requested.includes('CT-06')){
    assert.ok(['manual','notepad-clipboard'].includes(ct06RequestMode),'CT06_REQUEST_MODE inválido');
    const timeout=Number(process.env.CT06_MANUAL_TIMEOUT_MS||180000);
    assert.ok(Number.isSafeInteger(timeout)&&timeout>0&&timeout<=2147468647,'CT06_MANUAL_TIMEOUT_MS inválido');
  }
  fs.mkdirSync(root,{recursive:true});assert.ok(scenarios.length,'nenhum CT selecionado');
  let state;
  try{state=await app.connect();}
  catch(error){
    if(!error.preflight)throw error;
    const file=path.join(root,'preflight.json');
    json(file,{...error.preflight,finishedAt:new Date().toISOString()});
    console.error(`${error.preflight.code}: ${error.preflight.message}\nDiagnóstico: ${file}`);
    process.exitCode=1;
    return;
  }
  json(path.join(root,'preflight.json'),{...state.preflight,finishedAt:new Date().toISOString()});
  json(path.join(root,'session.json'),{session:state.metadata,api:state.api});
  const results=[];for(const scenario of scenarios){const rounds=scenario.manual?ct06Rounds:1;for(let round=1;round<=rounds;round++)results.push(await perform(state,scenario,round));}
  const summary={runId,process:app.PROCESS_NUMBER,url:app.URL,allowGenerate,scenarios:results};json(path.join(root,'summary.json'),summary);
  console.log(JSON.stringify({root,scenarios:results.map(r=>({id:r.id,status:r.status,failures:r.checks.filter(c=>c.status==='Reprovado'),errors:r.errors,pending:r.pending}))},null,2));
  process.exitCode=results.every(r=>r.status==='Aprovado')?0:1;
}
// Encerrar apenas o cliente Node, inclusive em bloqueios com CDP conectado.
main().catch(e=>{console.error(e.message);process.exitCode=2;})
  .finally(()=>setTimeout(()=>process.exit(process.exitCode??0),100));
