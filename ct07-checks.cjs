'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { isDeepStrictEqual: equal } = require('node:util');
const { auditPdf } = require('./pdf-audit.cjs');
const { normalize } = require('./editor-checks.cjs');
const json = (dir, name, value) => fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(value, null, 2));
const sha = data => createHash('sha256').update(data).digest('hex');
const compact = text => text.replace(/\s/g, '');
const dates = text => text.match(/\b\d{2}\/\d{2}\/\d{4}\b/g) || [];
const slashes = text => text.split(/\s+/).filter(t => t.includes('/'));
const roman = n => 'X'.repeat(Math.floor(n/10)) + ['','I','II','III','IV','V','VI','VII','VIII','IX'][n%10] + '.';
const markers = Array.from({length:36}, (_,i) => roman(i+1));
const words = ['03/05/2011','30/01/2014','17.985/MT','1.034.375/MT','1.863.279/MT','disponibilizados','prevenção','Ministro'];
const python = (file,arg) => execFileSync('python.exe',['-X','utf8',path.join(__dirname,file),arg],
  {encoding:'utf8',windowsHide:true,timeout:60000});

function baseline(file,expectedBlocks=68) {
  const doc = JSON.parse(python('ct07-baseline.py',file));
  const blocks = doc.paragraphs.map(p => normalize(p.text));
  const text = normalize(blocks.join(' '));
  const numbered = doc.paragraphs.flatMap((p,i) => p.numbered ? [i] : []);
  if (blocks.length !== expectedBlocks || numbered.length !== 36 || dates(text).length !== 42 ||
      slashes(text).length !== 169 || doc.tables || doc.media.length || !blocks[numbered[5]].endsWith('03/05/2011;') ||
      !words.every(w => text.includes(w))) throw Error('DOCX_BASELINE_INCOMPATIBLE');
  return {...doc,blocks,text,numbered,markers,dates:dates(text),slashes:slashes(text)};
}

function expected(base,key) {
  const blocks = [...base.blocks];
  if (key === 'C') blocks[base.numbered[5]] = blocks[base.numbered[5]].slice(0,-1);
  return {...base,key,blocks,text:normalize(blocks.join(' ')),size:key==='B'?12:11};
}

function checkFor(result) {
  return (id, passed, details, kind='Reprovado') => {
    const status = passed ? 'Aprovado' : kind;
    result.checks.push({id,status,details});
    return passed;
  };
}

// Comparar o texto real do CF_HTML e do paste, inclusive os marcadores Word ocultados pelo TinyMCE.
async function validateCopy(page,base,plain,html) {
  const labels = [...plain.matchAll(/^([IVXLCDM]+\.)\t/gm)].map(m=>m[1]);
  const rich = await page.evaluate(value=>{
    const doc = new DOMParser().parseFromString(value,'text/html');
    return [...doc.querySelectorAll('p')].map(p=>p.textContent.replace(/\s+/g,' ').trim());
  },html);
  const expectedRich = base.blocks.map((s,i)=>{
    const index = base.numbered.indexOf(i);
    return index<0 ? s : base.markers[index]+' '+s;
  });
  const differences = expectedRich.flatMap((s,i)=>rich[i]!==s?[i+1]:[]);
  return {plain:normalize(plain.replace(/^[IVXLCDM]+\.\t/gm,''))===base.text,
    markers:equal(labels,base.markers),paragraphs:rich.length, differences,
    html:rich.length===expectedRich.length && !differences.length};
}

async function layout(frame) {
  return frame.evaluate(async () => {
    await document.fonts.ready;
    // A folha de paginação é recalculada em requestAnimationFrame.
    const snapshot=()=>[document.body.dataset.documentoPaginas,document.body.scrollHeight,
      ...Array.from(document.body.querySelectorAll('p,li'),b=>b.getBoundingClientRect().bottom)].join(',');
    let previous=snapshot(), stable=0;
    for(let i=0;i<60 && stable<2;i++){
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const current=snapshot();
      stable=current===previous && document.fonts.status==='loaded'?stable+1:0;
      previous=current;
    }
    if(stable<2)throw Error('CT07_LAYOUT_NOT_STABLE');
    const body = document.body, area = body.getBoundingClientRect();
    const height = 297*96/25.4, period = height+24, margin=48;
    const lines=[], overflow=[], fonts=[], blocks=[], numbered=[], hidden=[];
    const range = document.createRange();
    // Medir sem inserir nós no TinyMCE, alterar a seleção ou provocar repaginação.
    const canvas=document.createElement('canvas').getContext('2d');
    const typography={
      browser:navigator.userAgent,devicePixelRatio,viewportScale:window.visualViewport?.scale ?? null,
      bodyZoom:getComputedStyle(body).zoom,rootZoom:getComputedStyle(document.documentElement).zoom,
      browserZoom:null,zoomReason:'O DPR combina escala do sistema e zoom do navegador.',
      fontsStatus:document.fonts.status,blocks:[],lines:[]
    };
    function css(element){
      const s=getComputedStyle(element);
      const keys=['fontFamily','fontSize','fontStyle','fontWeight','fontKerning','fontVariantLigatures',
        'letterSpacing','wordSpacing','lineHeight','whiteSpace','overflowWrap','wordBreak','textAlign',
        'textAlignLast','textIndent','marginLeft','marginRight','paddingLeft','paddingRight','zoom'];
      return {tag:element.tagName,...Object.fromEntries(keys.map(k=>[k,s[k]]))};
    }
    function natural(text,style){
      if(!canvas)return null;
      canvas.font=style.fontStyle+' '+style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
      canvas.fontKerning=style.fontKerning;
      canvas.letterSpacing=style.letterSpacing==='normal'?'0px':style.letterSpacing;
      canvas.wordSpacing=style.wordSpacing==='normal'?'0px':style.wordSpacing;
      return canvas.measureText(text).width;
    }
    for(const block of body.querySelectorAll('p,li')){
      if(block.closest('[data-mce-bogus],[data-documento-paginacao]'))continue;
      const index=blocks.length;
      const rect=block.getBoundingClientRect(), parent=css(block), computed=getComputedStyle(block);
      const left=rect.left-area.left+parseFloat(computed.borderLeftWidth)+parseFloat(parent.paddingLeft);
      const right=rect.right-area.left-parseFloat(computed.borderRightWidth)-parseFloat(parent.paddingRight);
      const indent=parseFloat(parent.textIndent)*(parent.textIndent.endsWith('%')?(right-left)/100:1);
      const children=[];
      typography.blocks.push({index,left,right,parent,container:css(block.parentElement),children});
      let offset=0;
      blocks.push(block.textContent.replace(/\s+/g,' ').trim());
      if(block.tagName==='LI'){
        const list=block.parentElement;
        numbered.push({index,style:getComputedStyle(block).listStyleType,tag:list.tagName,
          start:list.start,value:block.getAttribute('value'),reversed:list.reversed,position:[...list.children].indexOf(block)});
      }
      const walker=document.createTreeWalker(block,NodeFilter.SHOW_TEXT);
      let n;
      while((n=walker.nextNode())){
        const nodeStart=offset;
        offset+=n.length;
        children.push({start:nodeStart,end:offset,style:css(n.parentElement)});
        if(!n.data.trim())continue;
        const style=getComputedStyle(n.parentElement);
        fonts.push({index,family:style.fontFamily,size:parseFloat(style.fontSize)*.75,text:n.data});
        if(style.visibility!=='visible'||style.display==='none'||style.opacity==='0')hidden.push(index);
        for(const match of n.data.matchAll(/\S+/g)){
          range.setStart(n,match.index);
          range.setEnd(n,match.index+match[0].length);
          const rects=[...range.getClientRects()];
          if(!rects.length){hidden.push(index);continue;}
          function append(text,rect,at){
            const x=rect.left-area.left, y=rect.top-area.top, page=1+Math.floor(y/period);
            const top=y-(page-1)*period;
            if(x<margin-1||x+rect.width>area.width-margin+1||top<margin-1||top+rect.height>height-margin+1)
              overflow.push({text,page,x,top,right:x+rect.width});
            let line=lines.at(-1);
            if(!line||Math.abs(y-line.y)>5){
              const first=lines.at(-1)?.index!==index;
              typography.lines.push({index,top,leftPx:x,rightPx:x+rect.width,start:nodeStart+at,
                availablePx:right-left-(first?indent:0),first});
              line={page,y,text:'',index};
              lines.push(line);
            }
            const measure=typography.lines.at(-1);
            measure.leftPx=Math.min(measure.leftPx,x);
            measure.rightPx=Math.max(measure.rightPx,x+rect.width);
            measure.end=nodeStart+at+text.length;
            line.text+=text;
          }
          if(rects.length===1)append(match[0],rects[0],match.index);
          else for(let j=match.index;j<match.index+match[0].length;j++){
            range.setStart(n,j); range.setEnd(n,j+1);
            append(n.data[j],range.getBoundingClientRect(),j);
          }
        }
      }
      const raw=block.textContent;
      function width(start,end){
        if(!canvas)return null;
        let sum=0;
        for(const child of children){
          const text=raw.slice(Math.max(start,child.start),Math.min(end,child.end));
          if(text)sum+=natural(text,child.style);
        }
        return sum;
      }
      for(const measure of typography.lines.filter(m=>m.index===index)){
        const {start,end}=measure;
        const next=raw.slice(end).match(/^\s*(\S+)/);
        const occupiedPx=measure.rightPx-measure.leftPx;
        Object.assign(measure,{raw:raw.slice(start,end),occupiedPx,remainingPx:measure.availablePx-occupiedPx,
          naturalPx:width(start,end),nextWord:next?.[1]??null,
          nextWordPx:next?width(end+next[0].length-next[1].length,end+next[0].length):null,
          withNextPx:next?width(start,end+next[0].length):null,
          nextReason:next?null:'Fim do bloco.'});
      }
    }
    return {blocks,numbered,lines,overflow,hidden,fonts,typography,pages:Number(body.dataset.documentoPaginas),
      left:area.left,top:area.top,width:area.width,height,period};
  });
}

function checkLayout(check,geo,expected,prefix,options={}) {
  const ordered=geo.numbered.map(item=>item.index);
  const labels=geo.numbered.map(item=>roman((Number(item.start)||1)+item.position));
  check(prefix+'-paragrafos', equal(geo.blocks,expected.blocks), {total:geo.blocks.length,
    divergentes:expected.blocks.flatMap((p,i)=>geo.blocks[i]!==p?[i+1]:[])});
  check(prefix+'-lista', equal(ordered,expected.numbered) && equal(labels,markers) &&
    geo.numbered.every(x=>x.tag==='OL' && !x.reversed && x.value===null && x.style==='upper-roman'),labels);
  check(prefix+'-margens', !geo.overflow.length && !geo.hidden.length,{overflow:geo.overflow,hidden:geo.hidden});
  const allowed=options.allowedFonts || ['Arial'];
  const changed=geo.fonts.filter(f=>{
    const family=String(f.family||'').replace(/^['"]|['"]$/g,'').split(',')[0].trim().toLowerCase();
    return !allowed.some(font=>family===font.toLowerCase()) || Math.abs(f.size-expected.size)>.1;
  });
  check(prefix+'-fonte',geo.fonts.length>0 && !changed.length,{expectedPt:expected.size,changed});
}

async function pdf(file,dir,text) {
  const result=await auditPdf(file,dir,{expectedText:text,expectedDates:dates(text)});
  if (!result.pageCount)throw Error('PDF_INVALIDO');
  if (!result.visual.rendered) throw Error(result.visual.error || 'PDF_RENDER_FAILED');
  return result;
}

// Os marcadores têm coordenadas próprias no PDF da Judiciária. O Word também
// pode agrupá-los no mesmo trecho de texto do item.
function pdfLines(audit,word=false) {
  const labels=[],lines=[],outside=[],fonts=[],spaces=[];
  for(const p of audit.pages){
    for(const line of p.lines){
      const items=line.items.filter(i=>i.str.trim());
      if(!items.length)continue;
      const raw=normalize(line.text);
      const marker=raw.match(/^([IVXLCDM]+\.)(?=\s|$)/)?.[1];
      if(marker)labels.push(marker);
      const text=marker?raw.slice(marker.length).trim():raw;
      if(!text)continue;
      const y=p.heightPt-line.y;
      lines.push({page:p.number,y,text,items});
      if(!word)for(const item of items){
        if(item.x<35||item.x+item.width>p.widthPt-35||y<35||y>p.heightPt-35)
          outside.push({page:p.number,y,x:item.x,right:item.x+item.width,text:item.str});
      }
    }
  }
  return {lines,labels,outside,fonts,spaces};
}

function bodyOf(preview,base,processNumber) {
  const all=preview.lines;
  const start=all.findIndex((line,i)=>line.text===base.blocks[0] && all[i+1]?.text.startsWith('AGRAVO EM RECURSO'));
  const finish=all.findIndex((line,i)=>i>=start && line.text===base.blocks.filter(Boolean).at(-1));
  const header=all.slice(0,start),footer=all.slice(finish+1);
  const recognized=start===2 && finish>start && header[0].text.replace(/\D/g,'').endsWith(processNumber)
    && header[1].text===base.blocks[0] && footer.length===3 && /^Brasília, .+\d{4}\.$/.test(footer[0].text)
    && /^COORDENADORIA /.test(footer[1].text) && /^SISTEMA JUSTIÇA/.test(footer[2].text);
  return {recognized,header,footer,lines:recognized?all.slice(start,finish+1):all};
}

// A posição compacta serve apenas para localizar transições. A integridade
// textual é conferida separadamente, preservando os espaços entre palavras.
function boundaries(lines,expected) {
  const legal=new Set(), tokens=[],pageEnds=[],lineEnds=[],splits=[],punctuation=[];
  let offset=0;
  for(const word of expected.split(' ')){
    offset+=word.length; legal.add(offset);tokens.push({word,end:offset});
  }
  let text='';
  for(const line of lines){
    const value=compact(line.text);
    text+=value;
    const end=text.length;
    if(!legal.has(end))splits.push({page:line.page,y:line.y,end,token:tokens.find(t=>t.end>end)?.word});
    if(/^[,;:.)\]!?/]|[(“\[]$/.test(value)||/(?:^|\s)[,;:.!?]$/.test(line.text))
      punctuation.push({page:line.page,y:line.y,text:line.text});
    pageEnds[line.page-1]=end;
    lineEnds.push(end);
  }
  return {pageEnds,lineEnds,splits,punctuation,aligned:text===compact(expected)};
}

function compareBreaks(base,word,editor,pdf) {
  const all=[word,editor,pdf];
  const rows=Array.from({length:Math.max(...all.map(x=>x.pageEnds.length))-1},(_,i)=>{
    const [w,e,p]=all.map(x=>i+1<x.pageEnds.length?x.pageEnds[i]:null);
    const context=k=>k==null?null:compact(base).slice(k-24,k)+' | '+compact(base).slice(k,k+24);
    return {afterPage:i+1,word:w,editor:e,pdf:p,wordEditor:w===e,wordPdf:w===p,editorPdf:e===p,
      context:{word:context(w),editor:context(e),pdf:context(p)}};
  });
  const diff=(a,b)=>a.lineEnds.filter(n=>!b.lineEnds.includes(n));
  return {rows,editorOnly:diff(editor,pdf),pdfOnly:diff(pdf,editor),wordOnly:diff(word,editor),
    aligned:all.every(x=>x.aligned)};
}

function wordPagination(base,wordMeta,expected,breaks) {
  const mm=pt=>pt*25.4/72;
  const dimensions=s=>[s.widthPt,s.heightPt,...['top','right','bottom','left'].map(k=>s.marginsPt?.[k])];
  const sections=base.sections.map(dimensions);
  const pages=wordMeta.pages.map(dimensions);
  const near=(a,b)=>a.every((v,i)=>Math.abs(v-b[i])<=.1);
  const info={sections:base.sections,pages:wordMeta.pages.length,edited:expected.key!=='A',
    operation:{A:'original',B:'font-12pt',C:'delete-semicolon',D:'restore-and-retype'}[expected.key]};
  if(!sections.length || !pages.length || pages.length!==wordMeta.pageCount ||
    [...sections,...pages].some(a=>!a.every(Number.isFinite)||a[0]<=0||a[1]<=0) ||
    pages.some(page=>!sections.some(s=>near(page.map(mm),s.map(mm)))) ||
    sections.some(s=>!pages.some(page=>near(page.map(mm),s.map(mm)))))
    return {...info,comparable:null,reason:'WORD_GEOMETRY_UNCONFIRMED'};
  const margins=pages.some(page=>!near(page.slice(2).map(mm),[12.7,12.7,12.7,12.7]));
  const paper=pages.some(page=>!near(page.slice(0,2).map(mm),[210,297]));
  const changed=expected.size!==11 || expected.text!==base.text;
  const reason=paper?'DIFFERENT_PAGE_SIZE':margins?'DIFFERENT_PAGE_MARGINS':changed?'EDITED_CONTENT':null;
  return {...info,comparable:!reason,reason,matching:breaks.rows.every(r=>r.wordEditor&&r.wordPdf)};
}

function verifyPdf(dir,check,base,expected,geo,wordMeta,original,preview,processNumber) {
  const source=pdfLines(original,true),target=pdfLines(preview);
  const body=bodyOf(target,base,processNumber);
  const lines=body.lines;
  const normalized=normalize(lines.map(l=>l.text).join(' '));
  const w=boundaries(source.lines,base.text),e=boundaries(geo.lines,expected.text),p=boundaries(lines,expected.text);
  const breaks=compareBreaks(expected.text,w,e,p);
  const geometry=wordPagination(base,wordMeta,expected,breaks);
  const comparison=require('./ct07-typography.cjs').writeTypography({
    dir,base,expected,geo,wordMeta,original,preview,source,body,breaks
  });
  json(dir,'page-break-comparison',{...breaks,word:w,editor:e,pdf:p,wordPagination:geometry});
  const size=expected.size;
  const fonts=lines.flatMap(l=>l.items.filter(i=>!markers.includes(i.str.trim())).map(i=>({
    page:l.page,font:i.font,pt:i.height,text:i.str
  })));
  const names=[...fs.readFileSync(path.join(dir,'preview.pdf')).toString('latin1')
    .matchAll(/\/BaseFont\s*\/([^/\s>]+)/g)].map(m=>m[1]);
  json(dir,'font-comparison',{word:wordMeta.paragraphs.map(({font,size,mixedFont})=>({font,size,mixedFont})),
    editor:geo.fonts,pdf:fonts,pdfNames:names});
  check('word-paginacao',original.pageCount===wordMeta.pageCount && w.aligned &&
    equal(source.labels,markers),{word:wordMeta.pageCount,exported:original.pageCount,aligned:w.aligned,
      markers:source.labels},'Inconclusivo');
  check('pdf-template',body.recognized,{header:body.header.map(l=>l.text),footer:body.footer.map(l=>l.text)},'Inconclusivo');
  check('pdf-a4',preview.pages.every(page=>page.a4) && preview.pageCount===geo.pages,preview.pageCount);
  check('pdf-paginas-renderizadas',preview.visual.files.length===preview.pageCount &&
    original.visual.files.length===original.pageCount,null,'Inconclusivo');
  check('pdf-lista',equal(target.labels,markers),target.labels);
  check('pdf-margens',!target.outside.length && preview.pages.every(page=>!page.outsidePage.length),target.outside);
  check('pdf-tamanho',fonts.length>0 && fonts.every(i=>Math.abs(i.pt-size)<.1),[...new Set(fonts.map(f=>f.pt))]);
  const used=fonts.filter(f=>f.text.trim()).map(f=>preview.pages[f.page-1].fonts.find(item=>item.id===f.font));
  check('pdf-arial',body.recognized && used.some(f=>/^Arial/i.test(f?.name)) &&
    used.every(f=>f?.embedded && /^(Arial|Aptos)/i.test(f.name)),[...new Set(used.map(f=>f?.name))],'Inconclusivo');
  if(!body.recognized)return;
  check('pdf-conteudo-ordenado',p.aligned,{expected:compact(expected.text).length,actual:compact(normalized).length});
  // O extrator pode separar fragmentos contíguos. Jamais dispensar a revisão se os espaços mudarem.
  check('pdf-espacos',normalized===expected.text,{expected:expected.text.length,actual:normalized.length},'Inconclusivo');
  check('pdf-datas',equal(dates(normalized),expected.dates) && !preview.dates.missing.length &&
    !preview.dates.fragmented.length,dates(normalized).length);
  check('pdf-barras',equal(slashes(normalized),slashes(expected.text)),slashes(normalized).length,'Inconclusivo');
  for(const [name,info] of [['editor',e],['pdf',p]]){
    check(name+'-sem-fragmentacao',info.aligned && !info.splits.length,info.splits);
    check(name+'-pontuacao',!info.punctuation.length,info.punctuation);
  }
  const measurable=comparison.comparable && normalized===expected.text && e.aligned && p.aligned;
  const verdict=measurable?'Reprovado':'Inconclusivo';
  check('editor-pdf-paginas',measurable && equal(e.pageEnds,p.pageEnds),breaks.rows,verdict);
  const known=geometry.comparable!==null && w.aligned && original.pageCount===wordMeta.pageCount;
  check('word-editor-pdf-paginas',known && (!geometry.comparable || geometry.matching),
    geometry,known?'Reprovado':'Inconclusivo');
  check('editor-pdf-finais-de-linha',measurable && comparison.differentEndings===0 && equal(e.lineEnds,p.lineEnds),
    {editor:breaks.editorOnly,pdf:breaks.pdfOnly},verdict);
  json(dir,'trechos',words.map(term=>({term,word:source.lines.filter(l=>l.text.includes(term)),
    editor:geo.lines.filter(l=>l.text.includes(term)),pdf:lines.filter(l=>l.text.includes(term))})));
  return {measurable,ends:p.lineEnds,pages:p.pageEnds};
}

function verifyReturn(dir,check,expected,geo,reference){
  const actual=boundaries(geo.lines,expected.text);
  const measurable=reference?.measurable && actual.aligned;
  json(dir,'return-geometry',{lines:geo.lines,boundaries:actual});
  check('retorno-pdf-quebras',!!measurable && equal(actual.lineEnds,reference.ends) &&
    equal(actual.pageEnds,reference.pages),{lines:actual.lineEnds.length,pages:actual.pageEnds.length},
    measurable?'Reprovado':'Inconclusivo');
}
module.exports={json,sha,baseline,expected,checkFor,validateCopy,layout,checkLayout,pdf,verifyPdf,verifyReturn,python,equal};
