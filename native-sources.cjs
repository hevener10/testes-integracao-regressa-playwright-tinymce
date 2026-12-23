'use strict';

/*
 * Fontes nativas usadas pela suíte de integração. Este módulo não cria HTML
 * para substituir uma origem: cada função copia a seleção através do aplicativo
 * real e captura o clipboard do Windows depois da cópia.
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const EXCEL_FILE = 'C:/Users/pereirah/OneDrive - STJ- Superior Tribunal de Justiça/Documentos/Teste tabela no informações.xlsx';
const EXCEL_WORKBOOK_NAME = '1 - Teste tabela no informações.xlsx';
const WORD_URL = 'https://stjjus-my.sharepoint.com/:w:/r/personal/pereirah_stj_jus_br/_layouts/15/doc2.aspx?sourcedoc=%7BECF2D15A-3133-4318-8B45-FB86FA3901DA%7D&file=DER_OS98-2026-10_Erick_Gaspar_SPRINT_01%20-%20Copiar.docx&action=default&mobileredirect=true';

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

function encodedPowerShell(script, options = {}) {
  const prepared = "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'; [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false);\n" + script;
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Sta',
    '-EncodedCommand', Buffer.from(prepared, 'utf16le').toString('base64')
  ], {
    encoding: 'utf8',
    windowsHide: options.windowsHide !== false,
    timeout: options.timeout || 30000,
    maxBuffer: 8 * 1024 * 1024
  });
  const timedOut = result.error?.code === 'ETIMEDOUT';
  return {
    ok: !timedOut && result.status === 0,
    status: timedOut ? null : result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: timedOut ? 'POWERSHELL_TIMEOUT' : (result.error ? String(result.error.message || result.error) : null)
  };
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function clipboardScript(directory, label) {
  const dir = psQuote(directory);
  const safe = String(label).replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase();
  return `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RawClipboardHtml {
  [DllImport("user32.dll")] public static extern bool OpenClipboard(IntPtr owner);
  [DllImport("user32.dll")] public static extern bool CloseClipboard();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern uint RegisterClipboardFormat(string name);
  [DllImport("user32.dll")] public static extern IntPtr GetClipboardData(uint format);
  [DllImport("kernel32.dll")] public static extern IntPtr GlobalLock(IntPtr handle);
  [DllImport("kernel32.dll")] public static extern bool GlobalUnlock(IntPtr handle);
  [DllImport("kernel32.dll")] public static extern UIntPtr GlobalSize(IntPtr handle);
}
'@
$dir = ${dir}
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$data = [Windows.Forms.Clipboard]::GetDataObject()
$formats = @($data.GetFormats())
$manifest = [ordered]@{ label=${psQuote(label)}; formats=$formats; capturedAt=(Get-Date).ToUniversalTime().ToString('o'); files=@{} }
function Save-ClipboardValue([string]$format, [string]$fileName, [string]$encodingName) {
  if (-not $formats -or -not ($formats -contains $format)) { return }
  try {
    if ($format -eq 'HTML Format') {
      if (-not [RawClipboardHtml]::OpenClipboard([IntPtr]::Zero)) { throw 'CLIPBOARD_OPEN_FAILED' }
      try {
        $formatId = [RawClipboardHtml]::RegisterClipboardFormat('HTML Format')
        $memory = [RawClipboardHtml]::GetClipboardData($formatId)
        $pointer = [RawClipboardHtml]::GlobalLock($memory)
        try {
          $size = [int][RawClipboardHtml]::GlobalSize($memory).ToUInt64()
          $bytes = New-Object byte[] $size
          [Runtime.InteropServices.Marshal]::Copy($pointer, $bytes, 0, $size)
          $value = [Text.Encoding]::UTF8.GetString($bytes).TrimEnd([char]0)
        } finally { [RawClipboardHtml]::GlobalUnlock($memory) | Out-Null }
      } finally { [RawClipboardHtml]::CloseClipboard() | Out-Null }
    } else { $value = $data.GetData($format) }
    if ($null -eq $value) { return }
    if ($value -is [System.IO.Stream]) {
      $reader = New-Object System.IO.StreamReader($value)
      $text = $reader.ReadToEnd()
      $reader.Dispose()
    } elseif ($value -is [byte[]]) {
      $text = [Text.Encoding]::Unicode.GetString($value)
    } else { $text = [string]$value }
    [IO.File]::WriteAllText((Join-Path $dir $fileName), $text, [Text.UTF8Encoding]::new($false))
    $manifest.files[$fileName] = @{ format=$format; length=$text.Length }
  } catch { $manifest.files[$fileName] = @{ format=$format; error=$_.Exception.Message } }
}
Save-ClipboardValue 'HTML Format' '${safe}-clipboard.html' 'utf8'
Save-ClipboardValue 'text/html' '${safe}-clipboard-text-html.html' 'utf8'
Save-ClipboardValue 'UnicodeText' '${safe}-clipboard.txt' 'utf8'
Save-ClipboardValue 'Text' '${safe}-clipboard-text.txt' 'utf8'
Save-ClipboardValue 'Csv' '${safe}-clipboard.csv' 'utf8'
$json = $manifest | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText((Join-Path $dir '${safe}-clipboard-manifest.json'), $json, [Text.UTF8Encoding]::new($false))
Write-Output ($json -replace "\\r?\\n", ' ')
`;
}

function captureClipboard(directory, label) {
  const result = encodedPowerShell(clipboardScript(directory, label));
  let manifest = null;
  const file = path.join(directory, `${String(label).replace(/[^a-zA-Z0-9_-]+/g, '-').toLowerCase()}-clipboard-manifest.json`);
  if (fs.existsSync(file)) {
    try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { manifest = { parseError: true }; }
  }
  return { ...result, manifest };
}

function copyExcel(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$path = ${psQuote(EXCEL_FILE)}
$name = [IO.Path]::GetFileName($path)
$expectedNames = @($name, ${psQuote(EXCEL_WORKBOOK_NAME)})
$excel = $null
try { $excel = [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application') } catch { throw 'EXCEL_APPLICATION_NOT_FOUND' }
$book = @($excel.Workbooks | Where-Object { $expectedNames -contains $_.Name -or $_.FullName -eq $path }) | Select-Object -First 1
if (-not $book) { throw 'EXCEL_WORKBOOK_NOT_OPEN' }
$book.Activate()
$sheet = $book.Worksheets.Item(1)
$sheet.Activate()
$range = $sheet.Range('A1:S44')
$range.Select()
$range.Copy()
Start-Sleep -Milliseconds 350
$meta = [ordered]@{ source='Excel desktop'; workbookName=$book.Name; workbookFullName=$book.FullName; worksheet=$sheet.Name; range='A1:S44'; rows=$range.Rows.Count; columns=$range.Columns.Count; copiedAt=(Get-Date).ToUniversalTime().ToString('o') }
$json = $meta | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText((Join-Path ${psQuote(directory)} 'excel-source.json'), $json, [Text.UTF8Encoding]::new($false))
Write-Output ($json -replace "\\r?\\n", ' ')
`;
  const result = encodedPowerShell(script, { windowsHide: false });
  const captured = result.ok ? captureClipboard(directory, 'excel') : null;
  return { ...result, captured, source: 'Excel desktop', range: 'A1:S44' };
}

function copyNotepad(directory, text) {
  const sourceFile = path.join(directory, 'notepad-source.txt');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(sourceFile, text, 'utf8');
  // Usa uma aba própria, confirma o foco e confere o texto copiado antes de fechar.
  const helper = path.join(__dirname, 'rds-notepad.ps1');
  const result = encodedPowerShell(`& ${psQuote(helper)} -SourceFile ${psQuote(sourceFile)}
exit $LASTEXITCODE`);
  const captured = result.ok ? captureClipboard(directory, 'notepad') : null;
  const clipboardFile = path.join(directory, 'notepad-clipboard.txt');
  const actual = fs.existsSync(clipboardFile) ? fs.readFileSync(clipboardFile, 'utf8') : null;
  const matches = actual !== null && actual.replace(/\r\n/g, '\n') === text.replace(/\r\n/g, '\n');
  return { ...result, ok: result.ok && matches, code: result.ok ? (!matches ? 'NOTEPAD_CLIPBOARD_MISMATCH' : null) : (result.error || 'NOTEPAD_COPY_FAILED'), captured, source: 'Bloco de Notas', sourceFile, expectedText: text };
}

// O arquivo pertence à máquina remota. Só o nome faz parte do protocolo.
async function requestRdsCopy(sourceFile) {
  const file = path.win32.basename(sourceFile);
  if (!file.trim() || file.length > 255 || /[<>:"|?*\x00-\x1f]|[. ]$/.test(file)) {
    return { ok: false, code: 'RDS_INVALID_FILENAME' };
  }
  const command = 'Copiar Conteudo do arquivo ' + file;
  const { execFile } = require('node:child_process');
  const args = ['-NoProfile', '-NonInteractive', '-Sta', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'rds-notepad.ps1')];
  return new Promise(resolve => {
    execFile('powershell.exe', args, {
      windowsHide: true, timeout: 20000, env: { ...process.env, CT06_COMMAND: command }
    }, (error, stdout) => {
      if (!error) {
        try {
          const { beforeCopy, sentAt, requestTime } = JSON.parse(stdout);
          if (Number.isInteger(beforeCopy) && beforeCopy >= 0 && sentAt && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(requestTime)) {
            const request = `${requestTime} - ${command}`;
            return resolve({
              ok: true, beforeCopy, sentAt, requestTime, requestLength: request.length,
              requestHash: require('node:crypto').createHash('sha256').update(request).digest('hex')
            });
          }
        } catch { /* Não registrar a saída do processo ou o nome do arquivo. */ }
      }
      const codes = { 2: 'RDS_NOTEPAD_NOT_FOUND', 3: 'RDS_NOTEPAD_FOCUS_LOST' };
      resolve({ ok: false, code: codes[error?.code] || 'RDS_REQUEST_FAILED' });
    });
  });
}

function copyWord(directory, options = {}) {
  fs.mkdirSync(directory, { recursive: true });
  const url = options.url || WORD_URL;
  const localPath = options.localPath || process.env.WORD_SOURCE_FILE || null;
  const openTarget = localPath || url;
  if (!localPath) {
    return { ok: false, status: null, stdout: '', stderr: '', code: 'WORD_NATIVE_DOCX_REQUIRED', source: 'Word desktop', target: openTarget };
  }
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$target = [IO.Path]::GetFullPath(${psQuote(openTarget)})
$word = $null
try { $word = [Runtime.InteropServices.Marshal]::GetActiveObject('Word.Application') } catch { $word = New-Object -ComObject Word.Application; $word.Visible = $true }
$doc = $null
if ($word.Documents.Count -gt 0) { $doc = @($word.Documents | Where-Object { $_.FullName -eq $target }) | Select-Object -First 1 }
if (-not $doc) {
  try { $doc = $word.Documents.Open($target, $false, $true) } catch { throw ('WORD_DOCUMENT_OPEN_FAILED:' + $_.Exception.Message) }
}
$word.Visible = $true
$doc.Activate()
if (($doc.Name -notmatch '\\.docx$') -and ($doc.FullName -notmatch '\\.docx($|[?#])')) { throw 'WORD_DOCUMENT_NOT_DOCX' }
$doc.Content.Select()
$doc.Content.Copy()
Start-Sleep -Milliseconds 450
$meta = [ordered]@{ source='Word desktop'; documentName=$doc.Name; documentFullName=$doc.FullName; target=$target; selection='Document.Content'; copiedAt=(Get-Date).ToUniversalTime().ToString('o') }
$json = $meta | ConvertTo-Json -Depth 4
[IO.File]::WriteAllText((Join-Path ${psQuote(directory)} 'word-source.json'), $json, [Text.UTF8Encoding]::new($false))
Write-Output ($json -replace "\\r?\\n", ' ')
`;
  const result = encodedPowerShell(script, { windowsHide: false, timeout: 60000 });
  const captured = result.ok ? captureClipboard(directory, 'word') : null;
  return { ...result, captured, source: 'Word desktop', target: openTarget };
}

const onlineFile = 'DER_OS98-2026-10_Erick_Gaspar_SPRINT_01 - Copiar.docx';

async function loadWordPages(frame, directory) {
  const pages = frame.locator('#PagesContainer > .Page');
  const count = await pages.count();
  if (!count || count > 100) throw Error('MYSHAREPOINT_PAGE_COUNT_UNPROVEN');
  const loaded = [];
  for (let i = 0; i < count; i++) {
    const current = pages.nth(i);
    await current.evaluate(p=>p.scrollIntoView({block:'center'}));
    await current.locator('.PageContent').first().waitFor({state:'attached',timeout:10000});
    await frame.page().waitForTimeout(400);
    const metrics = await current.evaluate(async p=>{
      const images = [...p.querySelectorAll('img')];
      await Promise.race([Promise.all(images.map(img=>img.decode())),new Promise((_,reject)=>
        setTimeout(()=>reject(Error('MYSHAREPOINT_IMAGE_TIMEOUT')),10000))]);
      return {characters:p.innerText.length, images:images.length};
    });
    loaded.push(metrics);
    await frame.page().screenshot({path:path.join(directory,'word-online-'+(i+1)+'.png')});
  }
  await pages.first().evaluate(p=>p.scrollIntoView({block:'start'}));
  await frame.page().waitForTimeout(500);
  return loaded;
}

function verifyOnlineSource(reference, snapshot) {
  const normalize = s=>s.normalize('NFC').replace(/\s+/g,' ').trim();
  const {plain,html} = snapshot.values;
  const text = normalize(plain);
  let offset = 0;
  const missing = [];
  for (const [index,paragraph] of reference.paragraphs.entries()) {
    const part = normalize(paragraph);
    const start = text.indexOf(part,offset);
    if (start < 0) missing.push(index);
    else offset = start + part.length;
  }
  const tables = (html.match(/<table\b/gi)||[]).length;
  const cells = (html.match(/<t[dh]\b/gi)||[]).length;
  const images = (html.match(/<img\b[^>]*\bsrc="data:image\/(?:png|jpeg|gif);base64,/gi)||[]).length;
  const complete = !missing.length && tables===reference.tables.length &&
    cells===reference.tables.reduce((n,t)=>n+t.cellCount,0) && images===reference.bodyImages.length;
  return {complete,missing,tables,cells,images,characters:plain.length,htmlCharacters:html.length};
}

async function copySharePoint(page, directory) {
  const source='MySharePoint/Word Online';
  const fail=code=>({ok:false,source,code});
  const expectedId='ecf2d15a-3133-4318-8b45-fb86fa3901da';
  if(!decodeURIComponent(page.url()).toLowerCase().includes(expectedId))return fail('MYSHAREPOINT_WRONG_DOCUMENT');
  const reference=require('./ct06-reference.cjs').sourceReference(onlineFile);
  if(!reference.paragraphs?.length||!reference.tables?.length||!reference.bodyImages?.length)
    return fail('MYSHAREPOINT_REFERENCE_UNAVAILABLE');
  writeJson(path.join(directory,'word-online-reference.json'),reference);
  const observer=require('./rds-clipboard-observer.cjs');
  await page.bringToFront();
  let frame;
  for(const candidate of page.frames()){
    if(await candidate.locator('#PagesContainer').count()===1){frame=candidate;break;}
  }
  if(!frame)return fail('MYSHAREPOINT_DOCUMENT_SURFACE_NOT_FOUND');
  const body=await frame.locator('body').innerText();
  if(/A sessão\s+Expirou/i.test(body))return fail('MYSHAREPOINT_SESSION_EXPIRED');
  const pageCount=Number(body.match(/Página\s+\d+\s+de\s+(\d+)/i)?.[1]);
  if(!pageCount)return fail('MYSHAREPOINT_PAGE_COUNT_UNPROVEN');
  // A seleção DOM alcança somente as páginas materializadas. Ctrl+A do
  // Word inclui o documento todo, mas só copia as figuras já carregadas.
  try {
    const loaded=await loadWordPages(frame,directory);
    if(loaded.length!==pageCount)return fail('MYSHAREPOINT_PAGE_COUNT_MISMATCH');
    const surface=frame.locator('#PagesContainer');
    await surface.click({position:{x:90,y:120}});
    const sequence=await observer.getSequence();
    if(!sequence)return fail('MYSHAREPOINT_SEQUENCE_UNAVAILABLE');
    await page.keyboard.press('Control+a');
    await page.waitForTimeout(900);
    await page.screenshot({path:path.join(directory,'word-online-selecao.png')});
    await page.keyboard.press('Control+c');
    // Word prepara as imagens de modo assíncrono antes de liberar o clipboard.
    await page.waitForTimeout(4200);
    let snapshot;
    try {
      snapshot=await observer.waitForClipboardChange({before:{sequence},timeoutMs:12000});
    } catch(error) {
      if(error.message!=='CLIPBOARD_UNCHANGED')throw error;
      const copied=await frame.evaluate(()=>document.execCommand('copy'));
      if(!copied)throw error;
      snapshot=await observer.waitForClipboardChange({before:{sequence},timeoutMs:30000});
    }
    const completeness=verifyOnlineSource(reference,snapshot);
    const result={ok:completeness.complete&&!snapshot.htmlPartial,source,copyMethod:'Word Online Ctrl+A/C',
      pageCount,loaded,completeness,clipboardIdentity:{sequence:snapshot.sequence,fingerprint:snapshot.fingerprint}};
    if(!result.ok)result.code='MYSHAREPOINT_COMPLETENESS_UNPROVEN';
    writeJson(path.join(directory,'mysharepoint-source.json'),result);
    if(result.ok){
      fs.writeFileSync(path.join(directory,'mysharepoint-clipboard.html'),snapshot.values.html);
      fs.writeFileSync(path.join(directory,'mysharepoint-clipboard.txt'),snapshot.values.plain);
      writeJson(path.join(directory,'mysharepoint-clipboard-manifest.json'),{formats:snapshot.formats,plainInfo:snapshot.values.plainInfo});
    }
    return result;
  } catch(error) {
    return fail(error.message==='CLIPBOARD_UNCHANGED'?'MYSHAREPOINT_CLIPBOARD_UNCHANGED':
      /^MYSHAREPOINT_\w+$/.test(error.message)?error.message:'MYSHAREPOINT_COPY_FAILED');
  }
}

module.exports = {
  EXCEL_FILE,
  WORD_URL,
  runPowerShell: encodedPowerShell,
  captureClipboard,
  copyExcel,
  copyNotepad,
  requestRdsCopy,
  copyWord,
  copySharePoint
};
