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
const {compareSemanticHtml,comparePreviewHtml}=require('./semantic-html.cjs');
const clipboardObserver=require('./rds-clipboard-observer.cjs');
const pasteObserver=require('./ct06-paste-observer.cjs');
const ct06Visual=require('./ct06-visual.cjs');
const {sourceReference,wordImages,matchesSource}=require('./ct06-reference.cjs');
const {profileRtf,checkRtfVerticalMerge}=require('./rtf-profile.cjs');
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
  const profile=await htmlProfile(page,html,plain);
  json(path.join(dir,`${label}-source-profile.json`),profile);return profile;
}
async function htmlProfile(page,html,plain,includeCounters=false){
  return page.evaluate(({html,plain,includeCounters})=>{
    const start=html.search(/<!doctype|<html/i);
    const doc=new DOMParser().parseFromString(start>=0?html.slice(start):html,'text/html');
    const rules=[];
    doc.querySelectorAll('style').forEach(style=>{try{const sheet=new CSSStyleSheet();sheet.replaceSync(style.textContent);for(const rule of sheet.cssRules){if(rule.selectorText)rules.push(rule);}}catch{}});
    const effectiveFont=cell=>{
      let size='';for(const rule of rules){try{if(cell.matches(rule.selectorText)&&rule.style.fontSize)size=rule.style.fontSize;}catch{}}
      return cell.style.fontSize||size;
    };
    doc.querySelectorAll('script,style').forEach(e=>e.remove());
    // O Word Online traz títulos numerados como texto. O filtro do editor
    // converte esses números em marcadores de lista, ausentes no textContent.
    if(includeCounters)for(const list of doc.querySelectorAll('ol')){
      if(list.type && list.type!=='1' || list.style.listStyleType && list.style.listStyleType!=='decimal')continue;
      let number=list.start;
      for(const item of list.querySelectorAll(':scope > li')){
        if(item.hasAttribute('value'))number=item.value;
        item.prepend(doc.createTextNode(number++ + '. '));
      }
    }
    const norm=e=>{
      const clone=e.cloneNode(true);
      clone.querySelectorAll('p,div,li,tr,td,th,h1,h2,h3,h4,h5,h6').forEach(block=>block.appendChild(doc.createTextNode(' ')));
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
  },{html,plain,includeCounters});
}
function sourceAssertions(check,kind,profile,before,after,comparedText){
  check(`${kind}-clipboard-content`,()=>assert.ok(profile.hasHtml||profile.hasPlain,'clipboard da origem vazio'));
  if(kind==='notepad'){
    check('notepad-real-text',()=>assert.equal(profile.text,editor.normalize(note)));
    check('notepad-pasted-text',()=>assert.ok(after.text.includes(editor.normalize(note))));return;
  }
  check(`${kind}-table-count`,()=>assert.equal(after.tables.length-before.tables.length,profile.tables.length));
  check(`${kind}-native-tables-exist`,()=>assert.ok(profile.tables.length>0,'origem não forneceu tabela HTML'));
  const normalizeSourceText=editor.normalize;
  const expectedText=normalizeSourceText([before.text,profile.text].filter(Boolean).join(' '));
  check(`${kind}-complete-document-text`,()=>assert.ok(comparedText===expectedText,
    'Texto ou espaçamento divergente: esperado '+expectedText.length+', recebido '+comparedText.length+' caracteres.'));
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
function saveCt06Values(dir,prefix,values) {
  const files={};
  if(values.dib?.length){
    const file=path.join(dir,prefix+'.dib');
    fs.writeFileSync(file,values.dib);
    files.dib={file,bytes:values.dib.length,hash:hash(values.dib)};
  }
  if(values.rawPlain?.length){
    const file=path.join(dir,prefix+'-plain-raw.bin');
    fs.writeFileSync(file,values.rawPlain);
    files.rawPlain={file,...values.plainInfo,hash:hash(values.rawPlain)};
  }
  for(const [kind,extension] of Object.entries({html:'html',rtf:'rtf',plain:'txt'})){
    const value=values[kind];
    if(!value)continue;
    // O leitor Win32 empacota os bytes do RTF em latin1. O evento do
    // navegador fornece strings Unicode, que devem ser gravadas em UTF-8.
    const encoding=kind==='rtf'&&prefix!=='ct06-paste'?'latin1':'utf8';
    const bytes=Buffer.from(value,encoding);
    const file=path.join(dir,`${prefix}-${kind}.${extension}`);
    fs.writeFileSync(file,bytes);
    files[kind]={file,encoding,bytes:bytes.length,hash:hash(bytes)};
  }
  return files;
}
const normalized=value=>editor.normalize(value).normalize('NFC');
const logicalText=value=>value.replace(/\r\n?/g,'\n');
async function matchesHtmlSource(page,reference,clipboard,html) {
  if(!reference.html||!html||!clipboard.hasHtml)return false;
  const local=await htmlProfile(page,reference.html,'');
  const received=await htmlProfile(page,html,'');
  const images=value=>[...value.matchAll(/<img\b[^>]*?\bsrc=["']data:image\/[^;]+;base64,([^"']+)["']/gi)]
    .map(m=>hash(Buffer.from(m[1],'base64')));
  const expected=images(reference.html);
  return local.text===received.text && local.text.includes('[MARCADOR-SINTETICO]') &&
    local.text.includes('PROC-SINT-001') && local.tables.length>0 &&
    JSON.stringify(local.tables.map(grid))===JSON.stringify(received.tables.map(grid)) &&
    expected.length===local.images && expected.length>0 && received.images===local.images &&
    JSON.stringify(expected)===JSON.stringify(images(html));
}
function grid(table){
  return table.cells.map(({row,col,rowspan,colspan,text})=>({row,col,rowspan,colspan,text:normalized(text)}));
}
function metrics(profile){
  const {text,tables,...other}=profile;
  return {...other,text,textHash:text==null?null:hash(text),textLength:text?.length??null,
    tables:tables?.map(({rows,columns,cells})=>({rows,columns,cells,cellCount:cells.length,
      merged:cells.filter(c=>c.rowspan>1||c.colspan>1).length,gridHash:hash(JSON.stringify(grid({cells}))) }))??null};
}
async function profileInput(page,values,files,saved){
  const {html,rtf,plain}=values;
  const hasHtml=!!html.trim(),hasRtf=!!rtf.trim(),hasPlain=!!plain.trim();
  const rich=hasRtf?profileRtf(rtf):null;
  const imageFiles=files.filter(f=>f.type?.startsWith('image/')&&f.size>0);
  const source=hasHtml?'html':hasRtf?'rtf':hasPlain?'plain':imageFiles.length?'image':'files';
  const parsed=hasHtml?await htmlProfile(page,html,plain):rich;
  const text=hasHtml && parsed?.images && parsed.text!=null ? normalized(parsed.text)
    : hasPlain ? normalized(plain) : parsed?.text==null?null:normalized(parsed.text);
  const images=parsed?parsed.images:source==='image'?imageFiles.length:null;
  return {source,hasHtml,hasRtf,hasPlain,htmlBytes:saved.html?.bytes??0,rtfBytes:saved.rtf?.bytes??0,
    plainBytes:saved.plain?.bytes??0,text,tables:parsed?.tables??null,images,fileCount:files.length,
    rtf:rich?metrics(rich):null};
}
async function recordPaste(page,dir,raw,windows){
  const file=path.join(dir,'ct06-paste-event.json');
  if(!raw){
    json(file,{present:false});
    return {manifest:{present:false},error:'CT06_PASTE_EVENT_NOT_OBSERVED'};
  }
  const {html,rtf,plain,...metadata}=raw;
  const values=saveCt06Values(dir,'ct06-paste',{html,rtf,plain});
  const profile=await profileInput(page,raw,raw.files,values);
  const manifest={present:true,...metadata,values,metrics:metrics(profile),rawPersisted:Object.keys(values).length>0};
  json(file,manifest);
  console.log('CT-06: paste real; HTML '+profile.htmlBytes+' B, RTF '+profile.rtfBytes+' B, texto '+profile.plainBytes+' B, arquivos '+profile.fileCount);
  let error;
  if(raw.errors.length)error='CT06_PASTE_READ_FAILED';
  else if(!profile.hasHtml&&!profile.hasRtf&&!profile.hasPlain&&profile.source!=='image')
    error=raw.files.length?'CT06_UNSUPPORTED_FILES':'CT06_BROWSER_CLIPBOARD_EMPTY';
  else if(profile.rtf&&!profile.rtf.valid)error='CT06_RTF_INVALID';
  else if(windows.values.plain&&logicalText(windows.values.plain)!==logicalText(plain))
    error='CT06_BROWSER_TEXT_MISMATCH';
  else if(!profile.hasHtml&&!profile.hasRtf&&(windows.values.html||windows.values.rtf))
    error='CT06_RICH_FORMAT_NOT_DELIVERED';
  return {manifest,profile,html,plain,error};
}
async function textWithRomanMarkers(page,after){
  if(!/<ol\b/i.test(after.html))return after.text;
  return page.evaluate(html=>{
    const body=new DOMParser().parseFromString(html,'text/html').body;
    for(const list of body.querySelectorAll('ol')){
      const style=list.style.listStyleType;
      if(!['upper-roman','lower-roman'].includes(style))continue;
      let number=list.start;
      for(const item of list.children){
        if(item.tagName!=='LI')continue;
        if(item.hasAttribute('value'))number=item.value;
        if(number<1||number>3999)throw Error('CT06_ROMAN_OUT_OF_RANGE');
        let n=number++, label='';
        for(const [value,symbol] of [[1000,'M'],[900,'CM'],[500,'D'],[400,'CD'],[100,'C'],[90,'XC'],[50,'L'],[40,'XL'],[10,'X'],[9,'IX'],[5,'V'],[4,'IV'],[1,'I']]){
          while(n>=value){label+=symbol;n-=value;}
        }
        item.prepend((style==='lower-roman'?label.toLowerCase():label)+'. ');
      }
    }
    body.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6').forEach(block=>block.append(' '));
    body.querySelectorAll('br').forEach(br=>br.replaceWith(' '));
    return body.textContent;
  },after.html);
}
async function checkCt06Input(page,result,check,profile,before,after,reference){
  const pending=(id,reason)=>result.pending.push({id,reason});
  check('ct06-clipboard-content',()=>assert.ok(profile.hasHtml||profile.hasRtf||profile.hasPlain||profile.source==='image'));
  if(profile.text){
    const text=profile.source==='rtf'&&profile.hasPlain?await textWithRomanMarkers(page,after):after.text;
    check('ct06-text-received',()=>assert.ok(normalized(text)===profile.text,'texto integral normalizado diverge do evento paste'));
  }else if(profile.source!=='image')pending('ct06-text-received','Texto de referência indisponível.');
  // O perfil de texto RTF ignora cabeçalhos. O DOCX inclui a imagem extra no início do corpo.
  const expectedImages=reference?.headerImages?.length?wordImages(reference).length:profile.images;
  if(expectedImages!==null){
    check('ct06-image-count',()=>assert.equal(after.images-before.images,expectedImages));
  }else if(profile.source!=='plain')pending('ct06-image-count','Imagens do corpo não mensuráveis.');
  if(profile.tables!==null){
    checkRtfVerticalMerge(check,profile,before,after);
    check('ct06-table-count',()=>assert.equal(after.tables.length-before.tables.length,profile.tables.length));
    profile.tables.forEach((expected,index)=>check('ct06-grid-'+index,()=>{
      const actual=after.tables[before.tables.length+index];
      assert.ok(actual,'tabela esperada não inserida');
      assert.equal(actual.rows,expected.rows);
      assert.equal(actual.columns,expected.columns);
      assert.ok(JSON.stringify(grid(actual))===JSON.stringify(grid(expected)),'posição, mesclagem ou texto das células diverge');
      console.log('CT-06: tabela '+(index+1)+': '+actual.rows+' x '+actual.columns+', '+actual.cells.length+' células conferidas');
    }));
  }else if(profile.hasHtml||profile.hasRtf)pending('ct06-table-count','Grade de referência não mensurável.');
  if(profile.rtf?.warnings.length)pending('ct06-rtf',profile.rtf.warnings.join(', '));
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
  return {...result,openedByRunner};
}
async function paste(page,dir,kind,before,response,observer){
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
  if(observer){
    if(!await observer.evaluate(o=>o.arm()))throw new Error('CT06_PASTE_OBSERVER_NOT_READY');
    console.log('CT-06: iniciando Ctrl+V');
  }
  await page.keyboard.press('Control+V');
  let event;
  if(observer){
    const raw=await observer.evaluate(o=>o.take());
    event=await recordPaste(page,dir,raw,response);
    if(event.error)return event;
  }
  const deadline=Date.now()+30000;
  let previous;
  while(Date.now()<deadline){
    const current=await f.evaluate(()=>{
      const host=window.parent.document.querySelector('app-template-editor');
      return document.body.isContentEditable ? window.parent.ng.getComponent(host).obterConteudoDocumento() : null;
    });
    if(current && current!==before.html && current===previous &&
       await f.evaluate(()=>document.fonts.status==='loaded' && [...document.images].every(i=>i.complete)))return event;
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
  const formatting=scenario.manual&&/^ARESP 3364812MT \(202602953590\)\.docx$/i.test(path.win32.basename(ct06SourceFile))
    ?require('./ct06-formatting.cjs'):null;
  const dir=scenario.manual?path.join(root,scenario.id.toLowerCase(),`round-${round}`):path.join(root,scenario.id.toLowerCase());fs.mkdirSync(dir,{recursive:true});
  const result={id:scenario.id,...(scenario.manual?{round}:{}),name:scenario.name,process:app.PROCESS_NUMBER,url:app.URL,startedAt:new Date().toISOString(),status:'Em execução',checks:[],errors:[],pending:[],sources:[],directory:dir};
  const check=checkFor(result),page=state.page;
  let recording,observer,reference,finishConsole;
  const capture=async(name,sourcePage=page)=>{
    try{return await recording.capture(name,sourcePage);}catch(e){result.pending.push({id:`capture-${name}`,reason:e.message});}
  };
  try{
    if(scenario.manual){
      reference=sourceReference(ct06SourceFile);
      json(path.join(dir,'original-reference.json'),reference);
      const {alias,exists,bytes,modifiedAt,sha256}=reference;
      result.ct06={source:ct06RequestMode==='manual'?'manual-RDS':'notepad-clipboard',editRoman:process.env.CT06_EDIT_ROMAN==='true',sourceFingerprint:{alias,exists,bytes,modifiedAt,sha256}};
    }
    finishConsole=ct06Visual.attach(page,dir);
    console.log(`${scenario.id}: abrindo modal real`);
    await page.bringToFront();
    recording=await startRecording(dir,page);
    if(scenario.manual){
      console.log('CT-06: preparando observador do TinyMCE');
      observer=await pasteObserver.prepare(page);
    }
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
      if(!await observer.evaluate(o=>o.current()))throw new Error('CT06_PASTE_OBSERVER_NOT_READY');
      console.log('CT-06: observador confirmado no iframe ativo');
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
            message:'Não foi possível enviar a solicitação pelo Bloco de Notas.'});
          await capture('blocked-rds-request');
          return result;
        }
        // Observar desde antes do Ctrl+C para aceitar inclusive uma resposta imediata.
        if(request.beforeCopy)waitBaseline={sequence:request.beforeCopy};
        console.log('CT-06: Ctrl+C enviado; aguardando resposta da automação RDS');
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
      // Esta amostra começa com o próprio título. Uma cópia alheia também
      // muda a sequência do Windows e pode ficar estável durante a espera.
      const sampleTitle='AMOSTRA DIAGNOSTICA RDS DEC2026';
      const diagnostic=automatic&&path.win32.basename(ct06SourceFile).toUpperCase()===sampleTitle+'.DOCX';
      const localCopy=automatic&&afterClipboard.formats.some(f=>f.name==='Chromium internal source RFH token');
      const windows=await profileInput(page,afterClipboard.values,afterClipboard.images.map(i=>({type:i.mime,size:i.bytes})),afterValues);
      result.clipboard.after.profile=metrics(windows);
      console.log(`CT-06: Windows em ${waitedMs} ms; HTML ${windows.htmlBytes} B, RTF ${windows.rtfBytes} B, texto ${windows.plainBytes} B`);
      // O Excel remoto pode anunciar formatos sem entregar os respectivos bytes.
      // Texto tabulado não comprova as mesclagens e não deve substituir a planilha.
      if(automatic && /\.xlsx$/i.test(ct06SourceFile) && !windows.hasHtml && !windows.hasRtf){
        result.errors.push({category:'ambiente',stage:'rds-response',code:'RDS_SPREADSHEET_FORMATS_MISSING',
          message:'Planilha sem HTML ou RTF utilizável no Windows. Repetir a solicitação ao RDS.'});
        await capture('blocked-rds-formats');
        return result;
      }
      const htmlMatch=automatic&&reference.html?await matchesHtmlSource(page,reference,windows,afterClipboard.values.html):false;
      if((localCopy&&!htmlMatch)||(automatic&&reference.html&&!htmlMatch)||
        (diagnostic&&!windows.text?.startsWith(sampleTitle))||(automatic&&reference.exists&&!matchesSource(reference,afterClipboard.values))){
        result.errors.push({category:'ambiente',stage:'rds-response',code:'RDS_SOURCE_MISMATCH',
          message:'Cópia local ou resposta incompatível com a amostra. Colagem cancelada.'});
        await capture('blocked-rds-source');
        return result;
      }
      const before=await editor.read(page);
      const requestedCommand=result.request?.requestTime
        ? `${result.request.requestTime} - Copiar Conteudo do arquivo ${path.win32.basename(ct06SourceFile)}`
        : '';
      const editorChangedDuringWait=Boolean(before.text||before.tables.length||before.images);
      if(editorChangedDuringWait){
        const commandDetected=requestedCommand&&normalized(before.text).includes(normalized(requestedCommand));
        result.errors.push({category:'automacao',stage:'editor-before-paste',code:commandDetected?'RDS_REQUEST_IN_EDITOR':'EDITOR_CHANGED_DURING_WAIT',
          message:commandDetected
            ?'O comando publicado pelo Notepad apareceu no editor antes da colagem do documento.'
            :'O editor foi alterado enquanto o runner aguardava a resposta do RDS.'});
        await capture(commandDetected?'blocked-rds-request-in-editor':'blocked-editor-changed');
        return result;
      }
      let event;
      try {
        event=await paste(page,dir,'ct06',before,afterClipboard,observer);
      } catch(error) {
        if(error.message!=='RDS_RESPONSE_CHANGED')throw error;
        result.errors.push({category:'ambiente',stage:'rds-response',code:error.message,
          message:'O clipboard mudou antes do Ctrl+V. Colagem cancelada.'});
        await capture('blocked-rds-response');
        return result;
      }
      result.pasteEvent=event.manifest;
      if(event.error){
        const observationFailure=['CT06_PASTE_EVENT_NOT_OBSERVED','CT06_PASTE_READ_FAILED'].includes(event.error);
        result.errors.push({category:observationFailure?'automacao':'ambiente',stage:'paste',code:event.error,
          message:observationFailure?'O observador não conseguiu ler a colagem.':'A entrada do navegador não permite uma comparação confiável.'});
        await capture('paste-unavailable');
        return result;
      }
      const after=await editor.save(page,dir,'after-ct06-paste');
      result.clipboard.received=event.manifest.metrics;
      result.ct06={...result.ct06,clipboardWaitMs:waitedMs,profile:result.clipboard.received};
      try{
        await ct06Visual.inspect(page,dir,capture,result,reference,event,before,after,check);
      }catch(error){
        result.errors.push({category:'automacao',stage:'editor-visual',code:'CT06_INSPECTION_FAILED',message:error.message});
      }
      await checkCt06Input(page,result,check,event.profile,before,after,reference);
      if(event.profile.hasHtml){
        const semantic=await compareSemanticHtml(page,event.html,after.html);
        const textEquivalent=normalized(after.text)===event.profile.text;
        const comparison={equal:textEquivalent,mode:'normalized-text-and-structure-checks',
          strictMarkupEqual:semantic.equal,differences:semantic.differences};
        result.comparisons={clipboardToEditor:comparison};
        json(path.join(dir,'clipboard-editor-semantic-comparison.json'),comparison);
        check('ct06-clipboard-editor-semantic',()=>assert.equal(textEquivalent,true,'texto HTML normalizado do clipboard difere do editor.'));
      }
      await capture('after-ct06-paste');
      if(formatting)await formatting.validate(page,dir,check,after);
      await clipboardUndoRedo(page,before,after,dir,'ct06',capture,check);
      if(formatting&&process.env.CT06_EDIT_ROMAN==='true')await formatting.edit(page,dir,check,capture);
      result.testLabel=label;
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
      await paste(page,dir,kind,before,copied.clipboardIdentity);
      const after=await editor.save(page,dir,`after-${kind}`);
      const rendered=await htmlProfile(page,after.html,'',kind==='mysharepoint');
      const previous=await htmlProfile(page,before.html,'',kind==='mysharepoint');
      sourceAssertions(check,kind,profile,{...before,text:previous.text},after,rendered.text);completedSources++;
      if(kind==='mysharepoint'){
        const images=html=>Array.from(html.matchAll(/<img\b[^>]*\bsrc="(data:image\/[^"]+)"/gi),m=>hash(m[1]));
        const sourceHtml=fs.readFileSync(path.join(dir,'mysharepoint-clipboard.html'),'utf8');
        check('mysharepoint-image-sequence',()=>assert.deepEqual(images(after.html),[...images(before.html),...images(sourceHtml)]));
      }
      if(kind==='mysharepoint')await ct06Visual.captureScreens(page,await editor.frame(page),dir,capture,result);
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
    const previewSemantic=await comparePreviewHtml(page,serialized,preview.requestBody.html);
    json(path.join(dir,'preview-semantic-comparison.json'),previewSemantic);
    check('preview-payload-is-consolidated',()=>assert.equal(previewSemantic.equal,true));
    result.preview=preview.metadata;
    const audit=await auditPdf(preview.pdf,dir,{expectedText:stateBefore.text,expectedDates:[...new Set(stateBefore.dates)],expectedCells:stateBefore.tables.flatMap(t=>t.cells.map(c=>c.text)),expectedTables:stateBefore.tables.map(t=>({rows:t.rows,columns:t.columns}))});
    check('preview-a4',()=>assert.ok(audit.pages.length&&audit.pages.every(p=>p.a4)));
    if(result.sources.some(s=>s.kind==='mysharepoint'&&s.ok)){
      check('mysharepoint-pdf-images',()=>assert.equal(audit.imageAudit.documentImages,stateBefore.images));
      check('mysharepoint-pdf-spacing',()=>assert.ok(editor.normalize(audit.text).includes('Documento de Especificação de Requisitos')));
      check('mysharepoint-pdf-numbering',()=>assert.match(editor.normalize(audit.text),/1\.\s*IDENTIFICAÇÃO.*2\.\s*DETALHAMENTO DAS HISTÓRIAS/));
    }
    const usableWidth=(210-2*12.7)*96/25.4;
    const wideTables=stateBefore.tables.filter(t=>t.rect?.width>usableWidth+2);
    const wideTable=wideTables.length>0;
    const outsideCells=wideTables.flatMap(t=>t.cells.filter(c=>c.rect.left-t.rect.left>=usableWidth));
    check('preview-dates-unbroken',()=>{
      assert.deepEqual(audit.dates.fragmented,[]);
      for(const d of audit.dates.details){
        const outside=outsideCells.reduce((count,c)=>count+c.text.split(d.date).length-1,0);
        assert.ok(d.preservedCount>=d.expectedCount-outside&&d.preservedCount<=d.expectedCount,
          `contagem da data ${d.date}: ${d.preservedCount}/${d.expectedCount}; fora da área útil: ${outside}`);
      }
    });
    if(wideTable)result.tableOverflow=audit.pages.map(p=>p.outsidePage.length);
    const cellText=wideTables.flatMap(t=>t.cells.filter(c=>c.rect.right-t.rect.left>usableWidth).map(c=>normalized(c.text)));
    check('preview-no-page-overflow',()=>assert.ok(audit.pages.every(p=>p.outsidePage.every(item=>
      wideTable && item.y>=0 && item.y<=p.heightPt && item.x>=0 && cellText.some(t=>t.includes(normalized(item.str)))))));
    if(!audit.visual.rendered||audit.visual.files.length!==audit.pageCount)
      result.pending.push({id:'preview-render',reason:audit.visual.error||'Rasterização incompleta.'});
    if(reference?.dimensions)check('ct06-pdf-image-within-content',()=>{
      const images=audit.images.filter(i=>i.width===reference.dimensions.width&&i.height===reference.dimensions.height);
      assert.equal(images.length,1);
      const {page:pg,bounds:b,clipped}=images[0];
      assert.ok(!clipped&&b.left>=35&&b.bottom>=35&&b.right<=audit.pages[pg-1].widthPt-35&&b.top<=audit.pages[pg-1].heightPt-35);
    });
    result.pdf={pages:audit.pageCount,path:preview.pdf,dates:audit.dates,images:audit.visual.files};
    if(formatting)await formatting.preview(page,dir,check,preview,audit);
    await capture('preview');await app.back(page);
    const after=await editor.save(page,dir,'after-preview-return');await capture('after-preview-return');
    check('preview-return-structure',()=>editor.assertSame(stateBefore,after));
    const returnSemantic=await compareSemanticHtml(page,stateBefore.html,after.html);
    json(path.join(dir,'preview-return-semantic-comparison.json'),returnSemantic);
    check('preview-return-serialized',()=>assert.equal(returnSemantic.equal,true));
    if(scenario.manual&&reference.cellFonts&&stateBefore.tables[0]?.columns===19)
      result.width=await require('./ct06-width.cjs').validate(page,dir,check,capture,stateBefore);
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
  }catch(e){
    if(scenario.manual&&e.message==='CT06_PASTE_OBSERVER_NOT_READY'){
      result.errors.push({category:'automacao',stage:'paste-observer',code:e.message,message:'Observador ausente ou iframe incorreto.'});
    }else result.errors.push({category:e.category||(e.name==='AssertionError'?'produto':'automacao'),stage:'scenario',message:e.message});
    if(recording)await capture('scenario-error');
  }
  finally{
    if(finishConsole)await finishConsole(result).catch(error=>result.errors.push({category:'automacao',stage:'console',message:error.message}));
    if(observer)await pasteObserver.release(observer).catch(()=>result.pending.push({id:'observer-cleanup',reason:'Falha ao remover o observador.'}));
    if(recording){result.recording=await recording.stop();if(!result.recording.encoded||!result.recording.bytes)result.pending.push({id:'video',reason:result.recording.error||'gravação vazia'});}
    const failures=result.checks.filter(c=>c.status==='Reprovado');
    if(scenario.manual) result.status=failures.length||result.errors.some(e=>e.category==='produto')?'Reprovado por produto':result.errors.some(e=>e.category==='ambiente')?'Bloqueado por origem/ambiente':result.errors.length?'Inconclusivo por falha da automação':result.pending.length?'Inconclusivo por gate pendente':'Aprovado';
    else result.status=failures.length||result.errors.some(e=>e.category==='produto')?'Reprovado':result.errors.some(e=>e.category==='ambiente')?'Bloqueado':result.errors.length||result.pending.length?'Inconclusivo':'Aprovado';
    if(scenario.manual&&!result.visual){
      const classification=result.errors.some(e=>e.category==='ambiente')?'rds':result.errors.length?'automacao':'gate';
      json(path.join(dir,'editor-comparison.json'),{classification,source:result.ct06?.sourceFingerprint,issues:result.errors,pending:result.pending,editor:null});
    }
    result.finishedAt=new Date().toISOString();json(path.join(dir,'resultado.json'),result);
    console.log(`${scenario.id}: resultado funcional: ${result.status}; ${result.checks.length} verificações, ${failures.length} falhas, ${result.errors.length} erros`);
  }
  return result;
}
async function main(){
  const isCt07=requested.some(id=>/^CT-07(?:-|$)/.test(id));
  const directory=isCt07?path.resolve(__dirname,'output','pamela-local','ct-07',runId):root;
  fs.mkdirSync(directory,{recursive:true});
  const runtime=require('./poppler-resolver.cjs').resolvePopplerRuntime();
  json(path.join(directory,'poppler-runtime.json'),runtime);
  if(!runtime.pdfinfo || !runtime.pdftoppm){
    const error={category:'ambiente',code:'POPPLER_NOT_FOUND',status:'blocked',
      message:'Não foi possível executar pdfinfo e pdftoppm da mesma instalação.'};
    json(path.join(directory,'preflight.json'),error);
    console.error(error.code, directory);
    process.exitCode=1;
    return;
  }
  // Reutilizar a instalação validada no processo, inclusive na segunda prévia do CT-06.
  process.env.POPPLER_BIN=runtime.directory;
  if(isCt07){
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
