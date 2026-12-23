'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const auth = require('C:/Users/pereirah/.codex/skills/login-judiciaria-local/scripts/auth-session.cjs');
const PROCESS_NUMBER='202304017207';
const URL='http://localhost:4200/processo/59520/202304017207';
const json=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2));
const target=new globalThis.URL(URL);
const apiPath='/api/judiciaria/tipo-documento/listar';
function targetPage(page){
  const pageUrl=page.url();
  if(!globalThis.URL.canParse(pageUrl))return false;
  const current=new globalThis.URL(pageUrl);
  return !current.username && !current.password && current.origin===target.origin
    && current.pathname.replace(/\/$/,'')===target.pathname;
}
function blocked(code,message){
  return Object.assign(new Error(message),{code,category:'ambiente'});
}
function checkTarget(page){
  if(page.isClosed()||!targetPage(page))
    throw blocked('LOCAL_TARGET_OPEN_FAILED','a aba foi fechada ou redirecionada para fora do processo esperado.');
}
async function preparePage(context,report,existing){
  let page=existing;
  report.angularShell=false;
  try{
    if(!page){
      page=await context.newPage();
      report.pageOpenedByRunner=true;
    }
    if(!existing||report.transferred){
      const options={waitUntil:'domcontentloaded',timeout:30000};
      const response=existing?await page.reload(options):await page.goto(URL,options);
      report.frontendStatus=response?.status()??null;
      checkTarget(page);
      if(!response?.ok())throw blocked('LOCAL_FRONTEND_UNAVAILABLE','o frontend local não retornou uma página HTTP válida.');
    }
  }catch(error){
    if(error.category==='ambiente')throw error;
    if(/net::ERR_CONNECTION_(REFUSED|RESET|TIMED_OUT)/.test(error.message))
      throw blocked('LOCAL_FRONTEND_UNAVAILABLE','verifique o frontend em http://localhost:4200.');
    throw blocked('LOCAL_TARGET_OPEN_FAILED','não foi possível abrir a aba do processo local.');
  }
  page.setDefaultTimeout(10000);page.setDefaultNavigationTimeout(10000);
  try{await page.locator('app-root[ng-version]').waitFor({state:'attached',timeout:15000});}
  catch{
    checkTarget(page);
    throw blocked('LOCAL_TARGET_SHELL_NOT_READY','o Angular não inicializou na aba do processo em 15 s.');
  }
  checkTarget(page);
  report.angularShell=true;
  return page;
}
async function inspectLocal(page,report){
  checkTarget(page);
  let meta;
  try{meta=await auth.inspect(page);}
  catch{throw blocked('LOCAL_SESSION_INSPECTION_FAILED','verifique a sessão local e a configuração de login.');}
  const {hasToken,accessValid,issuerMatches,clientMatches,loginMatches,localMatches}=meta;
  report.localSession={hasToken,accessValid,issuerMatches,clientMatches,loginMatches,localMatches};
  report.localSessionReady=meta.ready;
  return meta;
}
async function prepareSession(context,page,report){
  const meta=await inspectLocal(page,report);
  if(meta.ready)return meta;
  const sources=context.pages().filter(p=>p.url().startsWith(auth.HOM+'/'));
  report.homologPageFound=sources.length>0;
  if(!sources.length)throw blocked('HOMOLOG_SESSION_NOT_FOUND','abra o portal de homologação e autentique-se no local configurado.');
  report.homologReady=false;
  for(const source of sources){
    let origin;
    try{origin=await auth.inspect(source);}
    catch{report.homologInspectionFailed=true;continue;}
    if(!origin.ready)continue;
    report.homologReady=true;
    checkTarget(page);
    try{await auth.transfer(source,page);}
    catch{throw blocked('LOCAL_SESSION_TRANSFER_FAILED','falha ao preparar a sessão local a partir da homologação.');}
    report.transferred=true;
    await preparePage(context,report,page);
    const updated=await inspectLocal(page,report);
    if(updated.ready)return updated;
    break;
  }
  const local=report.localSession;
  let reason='sessão ausente, expirada ou incompatível';
  if(local.accessValid&&local.issuerMatches&&local.clientMatches){
    if(!local.loginMatches)reason='login divergente';
    else if(!local.localMatches)reason='local de atividade divergente';
  }
  throw blocked('LOCAL_SESSION_NOT_READY',reason+' em localhost. Confira o login e o local de atividade configurados em homologação.');
}
async function connect(){
  const report={targetUrl:URL,cdpConnected:false,pageOpenedByRunner:false,frontendStatus:null,
    angularShell:false,localSessionReady:null,homologPageFound:null,homologReady:null,transferred:false,authenticatedGet:null};
  try{
    const session=await auth.connect();
    report.cdpConnected=true;
    const {context}=session;
    const page=await preparePage(context,report,context.pages().find(targetPage));
    const metadata=await prepareSession(context,page,report);
    checkTarget(page);
    let api;
    try{api=await auth.verifyApi(page,apiPath);}
    catch{throw blocked('AUTHENTICATED_LOCAL_GET_FAILED','não foi possível validar o GET autenticado local.');}
    report.authenticatedGet={path:apiPath,status:api.status,json:api.json,bearerSent:api.bearerSent};
    if(!api.ok||!api.bearerSent)throw blocked('AUTHENTICATED_LOCAL_GET_FAILED','GET local sem confirmação de Bearer e JSON HTTP 200. HTTP recebido: '+api.status);
    checkTarget(page);
    return {...session,page,metadata,api,preflight:{...report,status:'ready',code:null}};
  }catch(error){
    let failure=error;
    if(!report.cdpConnected){
      failure=error.code==='BROWSER_CONTEXT_AMBIGUOUS'
        ?blocked('BROWSER_CONTEXT_AMBIGUOUS','o Chromium deve ter exatamente um contexto.')
        :blocked('CDP_CONNECTION_FAILED','verifique a conexão com o Chromium em 127.0.0.1:9222.');
    }else if(error.category!=='ambiente'){
      failure=blocked('AUTOMATION_START_FAILED','falha ao preparar o navegador para a execução.');
    }
    failure.preflight={...report,status:'blocked',code:failure.code,message:failure.message};
    throw failure;
  }
}
async function openModal(page){
  const back=page.getByRole('button',{name:'Voltar a editar documento',exact:true});
  if(await back.count() && await back.isVisible())await back.click();
  const close=page.locator('modal-modelo-documento-sjd').getByRole('button',{name:'Fechar',exact:true}).filter({has:page.locator('.mat-button-wrapper')});
  if(await close.count() && await close.isVisible())await close.click();
  await page.locator('[mattooltip="Abrir Opções de Documentos do Processo (Alt + 3)"]').click();
  await page.getByRole('menu').last().getByText('Incluir Informações',{exact:true}).click();
  const modal=page.locator('[role=dialog]').last();
  await modal.locator('iframe[title="Área de texto rico"]').waitFor({state:'visible'});
  await page.waitForFunction(()=>!!window.tinymce?.activeEditor?.initialized);
  return modal;
}
async function payloadContent(page){
  return page.evaluate(()=>{
    const host=document.querySelector('modal-modelo-documento-sjd');
    const component=host && window.ng?.getComponent(host);
    if(!component?.getTxtAsHtml)throw new Error('REAL_MODAL_SERIALIZER_NOT_AVAILABLE');
    return component.getTxtAsHtml();
  });
}
async function requestFromButton(page,name,endpoint,directory,label,timeout=30000){
  const { URL: NodeURL } = require('node:url');
  const timing={click:new Date().toISOString(),timeout};
  const record=()=>json(path.join(directory,label+'-timing.json'),timing);
  const requestPromise=page.waitForRequest(r=>r.method()==='POST'&&new NodeURL(r.url()).pathname===endpoint,{timeout:30000})
    .then(request=>{timing.request=new Date().toISOString();return request;},()=>null);
  await page.getByRole('button',{name,exact:true}).click();
  const request=await requestPromise;
  if(!request){
    const notifications=await page.locator('.tox-notification,.mat-snack-bar-container,.p-toast-message').allTextContents();
    json(path.join(directory,`${label}-blocked.json`),{endpoint,notifications,body:(await page.locator('body').innerText()).slice(-1800)});
    record();
    const error=new Error(`NO_REQUEST_FROM_${name}: ${notifications.join(' ')||'nenhum POST em 30 s'}`);
    error.category=notifications.some(n=>/tabela|conteúdo|dimens|imagem|área útil/i.test(n))?'produto':'automacao';
    throw error;
  }
  let timer;
  const deadline=new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(blocked('PREVIEW_RESPONSE_TIMEOUT','Tempo excedido aguardando o PDF.')),timeout);
  });
  let response,bytes;
  try{
    timing.requestBytes=request.postDataBuffer()?.length;
    response=await Promise.race([request.response(),deadline]);
    if(!response)throw blocked('REQUEST_FAILED',request.failure()?.errorText||'Falha de rede.');
    timing.response=new Date().toISOString();
    bytes=await Promise.race([response.body(),deadline]);
    timing.responseBytes=bytes.length;
  }finally{
    clearTimeout(timer);
    timing.finished=new Date().toISOString();
    record();
  }
  let requestBody;try{requestBody=request.postDataJSON();}catch{requestBody={raw:request.postData()};}
  json(path.join(directory,`${label}-request.json`),{method:request.method(),url:request.url(),body:requestBody});
  const metadata={method:request.method(),url:response.url(),status:response.status(),contentType:response.headers()['content-type']||'',bytes:bytes.length,signature:bytes.subarray(0,8).toString('ascii')};
  json(path.join(directory,`${label}-response.json`),metadata);
  return {metadata,bytes,requestBody};
}
async function preview(page,dir){
  const endpoint=`/api/judiciaria/documentos/visualizar/${PROCESS_NUMBER}`;
  // Permite validar o jar local sem interromper o serviço aberto na IDE.
  const url=target.origin+endpoint;
  const local=process.env.PREVIEW_LOCAL_18097==='true';
  const forward=async route=>{
    const response=await route.fetch({url:'http://127.0.0.1:18097'+endpoint,timeout:120000,maxRedirects:0});
    await route.fulfill({response});
  };
  if(local)await page.route(url,forward);
  let result;
  try{
    result=await requestFromButton(page,'Visualizar documento',endpoint,dir,'preview',
      process.env.SCENARIOS==='CT-06'?120000:30000);
  }finally{
    if(local)await page.unroute(url,forward);
  }
  if(local)json(path.join(dir,'preview-local.json'),{backend:'127.0.0.1:18097',endpoint});
  assert.equal(result.metadata.status,200,'prévia HTTP diferente de 200');
  assert.match(result.metadata.contentType,/application\/pdf/i,'prévia não retornou PDF');
  assert.ok(result.metadata.signature.startsWith('%PDF-'),'assinatura PDF inválida');
  result.pdf=path.join(dir,'preview.pdf');fs.writeFileSync(result.pdf,result.bytes);
  await page.getByRole('button',{name:'Voltar a editar documento',exact:true}).waitFor({state:'visible'});
  return result;
}
async function back(page){await page.getByRole('button',{name:'Voltar a editar documento',exact:true}).click();await page.waitForTimeout(1000);}
async function generate(page,dir){
  const r=await requestFromButton(page,'Gerar Documento','/api/judiciaria/documentos/gerar-documento-por-modelo',dir,'generation');
  assert.ok(r.metadata.status>=200&&r.metadata.status<300,`geração HTTP ${r.metadata.status}`);
  await page.waitForTimeout(1500);return r;
}
/** O identificador exclusivo do complemento liga o POST à peça que se abre no índice. */
async function joinedPdf(session,page,label,dir,capture){
  const viewers=session.context.pages().filter(p=>p.url().includes('/visualizador/visualizar-processo/'+PROCESS_NUMBER));
  if(!viewers.length)throw new Error('JOINED_VIEWER_NOT_OPEN');

  // Há duas abas do visualizador em alguns perfis. A aba correta é aquela que
  // contém o rótulo exclusivo desta execução; escolher a primeira aba por
  // posição permitia salvar o PDF de outra peça/execução.
  let viewer=null;
  for(const candidate of viewers){
    try{
      if(await candidate.locator('.item.can-be-activated').filter({hasText:label}).count()){viewer=candidate;break;}
    }catch{}
  }
  // Uma peça recém-gerada só aparece após atualizar o índice.
  viewer=viewer||viewers[0];
  await viewer.bringToFront();
  const received=[];
  const pending=new Set();
  const listener=response=>{
    const pathname=new globalThis.URL(response.url()).pathname;
    if(!new RegExp(`/api/visualizador/visualizador/processos/${PROCESS_NUMBER}/peca/\\d+/?$`).test(pathname))return;
    const task=response.body().then(bytes=>received.push({url:response.url(),pathname,status:response.status(),bytes}))
      .catch(error=>received.push({url:response.url(),pathname,error:error.message}));
    pending.add(task);task.finally(()=>pending.delete(task));
  };
  viewer.on('response',listener);
  try{
  // A seleção anterior pode ser reaberta durante a carga. Escutar antes da
  // recarga permite distinguir esse PDF da resposta da peça alvo.
  await viewer.reload({waitUntil:'domcontentloaded',timeout:30000});
  const row=viewer.locator('.item.can-be-activated').filter({hasText:label});
  try{await row.waitFor({state:'visible',timeout:15000});}
  catch(error){
    json(path.join(dir,'joined-document-missing.json'),{label,url:viewer.url(),body:(await viewer.locator('body').innerText()).slice(-5000)});
    throw new Error('JOINED_DOCUMENT_NOT_FOUND_BY_EXACT_TEST_LABEL',{cause:error});
  }
  assert.equal(await row.count(),1,'rótulo da peça não é único no índice');
  const rowMeta=await row.evaluate(element=>({
    id:element.id,
    text:element.innerText,
    pageRange:element.querySelector('.item-right')?.innerText||''
  }));
  const pieceId=(rowMeta.id||'').match(/app-tree-item-(\d+)$/)?.[1];
  assert.ok(pieceId,'id da peça não encontrado no item do índice');
  const startPage=Number((rowMeta.pageRange.match(/\d+/)||[])[0]);
  assert.ok(Number.isFinite(startPage),'folha inicial da peça não encontrada');

  // Capturar a resposta da API da peça, e não o blob que o visualizador pode
  // manter de uma seleção anterior. O endpoint contém o identificador da
  // peça, o que torna a correlação verificável.
  const endpoint=new RegExp(`/api/visualizador/visualizador/processos/${PROCESS_NUMBER}/peca/${pieceId}/?$`);
  await row.scrollIntoViewIfNeeded({timeout:10000});
  // Se a aplicação restaura a última peça automaticamente, clicar no mesmo
  // item não dispara nova requisição. Forçar uma troca de seleção garante que
  // a resposta capturada pertence ao item alvo desta execução.
  const other=viewer.locator('.item.can-be-activated').filter({hasNotText:label}).first();
  if(await other.count()){
    await other.scrollIntoViewIfNeeded({timeout:10000});
    await other.click({timeout:10000});
    await viewer.waitForTimeout(500);
    await row.scrollIntoViewIfNeeded({timeout:10000});
  }
  await row.click({timeout:10000});
  const deadline=Date.now()+30000;
  while(!received.some(item=>endpoint.test(item.pathname))&&Date.now()<deadline)await viewer.waitForTimeout(250);
  await Promise.all([...pending]);
  let source='api-response';
  let candidate=received.find(item=>endpoint.test(item.pathname));
  // Quando a peça já estava em cache, o visualizador pode não emitir uma
  // segunda resposta HTTP. Nesse caso, ler os bytes do PDF que o componente
  // real está exibindo mantém a correlação verificável e evita capturar outra
  // peça pelo blob anterior.
  if(!candidate){
    const displayed=await viewer.evaluate(async()=>{
      const app=window.PDFViewerApplication;
      if(!app?.pdfDocument?.getData)return null;
      const data=await app.pdfDocument.getData();
      return {bytes:Array.from(data),pages:app.pdfDocument.numPages,currentPage:app.page||null,url:app.url||null};
    }).catch(()=>null);
    if(displayed?.bytes?.length){
      const expectedPages=Number((rowMeta.pageRange.match(/(\d+)\s*-\s*(\d+)/)||[])[2])-startPage+1;
      assert.equal(displayed.pages,expectedPages,'PDF exibido não corresponde ao intervalo da peça selecionada');
      candidate={url:displayed.url||'PDFViewerApplication.pdfDocument',pathname:'',status:200,bytes:Buffer.from(displayed.bytes),pages:displayed.pages};
      source='pdf-viewer-document';
    }
  }
  const candidateRecords=received.map(item=>({
    url:item.url,status:item.status,bytes:item.bytes?.length,error:item.error,label,pieceId,pageRange:rowMeta.pageRange,matched:endpoint.test(item.pathname),source
  }));
  if(candidate && !received.includes(candidate))candidateRecords.push({
    url:candidate.url,status:candidate.status,bytes:candidate.bytes?.length,error:candidate.error,label,pieceId,pageRange:rowMeta.pageRange,matched:true,source
  });
  json(path.join(dir,'joined-pdf-candidates.json'),candidateRecords);
  assert.ok(candidate,'resposta da API da peça selecionada não foi capturada');
  assert.ok(candidate.bytes,'não foi possível ler os bytes da peça selecionada');
  const bytes=candidate.bytes;
  assert.equal(candidate.status,200,'falha ao buscar PDF juntado');
  assert.ok(bytes.subarray(0,8).toString('ascii').startsWith('%PDF-'),'resposta da peça não é PDF');
  await viewer.waitForTimeout(1200);
  const pageInput=viewer.locator('input[type="number"]').first();
  if(await pageInput.count())assert.equal(Number(await pageInput.inputValue()),startPage,'visualizador não abriu a folha inicial da peça selecionada');
  await capture('joined-document-open',viewer);
  const file=path.join(dir,'joined.pdf');fs.writeFileSync(file,bytes);
  await page.bringToFront();return file;
  }finally{viewer.off('response',listener);}
}
module.exports={connect,openModal,payloadContent,preview,back,generate,joinedPdf,URL,PROCESS_NUMBER};
