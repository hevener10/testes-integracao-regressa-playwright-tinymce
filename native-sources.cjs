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
    if ($text -match '(?is)<input[^>]*name\\s*=\\s*["'']?(access_token|refresh_token)["'']?[^>]*value\\s*=\\s*["'']?[A-Za-z0-9._-]{80}|bearer\\s+eyJ[A-Za-z0-9._-]{80}') {
      $redacted = $fileName + '.redacted.txt'
      [IO.File]::WriteAllText((Join-Path $dir $redacted), '[REDACTED_SENSITIVE_CLIPBOARD]', [Text.UTF8Encoding]::new($false))
      $manifest.files[$fileName] = @{ format=$format; redacted=$true; reason='SENSITIVE_TOKEN_PATTERN' }
      return
    }
    [IO.File]::WriteAllText((Join-Path $dir $fileName), $text, [Text.UTF8Encoding]::new($false))
    $manifest.files[$fileName] = @{ format=$format; length=$text.Length; redacted=$false }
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

function copySharePointWithNativeKeys(windowTitle) {
  const script = `
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class NativeClipboardKeys {
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }
  [StructLayout(LayoutKind.Explicit, Size=32)] public struct InputUnion { [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint nInputs, INPUT[] inputs, int size);
  static void Key(ushort vk, bool up) {
    var input=new INPUT{type=1};
    input.U.ki=new KEYBDINPUT{wVk=vk,dwFlags=up?2u:0u};
    if(SendInput(1,new[]{input},Marshal.SizeOf(typeof(INPUT)))!=1) throw new Win32Exception();
  }
  public static void CopyAll() {
    Key(0x11,false); Key(0x41,false); Key(0x41,true); Key(0x11,true);
    System.Threading.Thread.Sleep(250);
    Key(0x11,false); Key(0x43,false); Key(0x43,true); Key(0x11,true);
  }
}
'@
$targetTitle = ${psQuote(windowTitle || '')}
$processes = @(Get-Process -Name chrome,chromium -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 })
$process = $processes | Where-Object { $_.MainWindowTitle -like ('*' + $targetTitle + '*') } | Select-Object -First 1
if (-not $process) { $process = $processes | Select-Object -First 1 }
if (-not $process) { throw 'CHROMIUM_WINDOW_NOT_FOUND' }
$shell = New-Object -ComObject WScript.Shell
if (-not $shell.AppActivate($process.Id)) { throw 'CHROMIUM_WINDOW_ACTIVATE_FAILED' }
Start-Sleep -Milliseconds 250
[NativeClipboardKeys]::CopyAll()
Start-Sleep -Milliseconds 900
Write-Output ('COPIED_SHAREPOINT_NATIVE_KEYS:' + $process.MainWindowTitle)
`;
  return encodedPowerShell(script, { windowsHide: true, timeout: 15000 });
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
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$file = ${psQuote(sourceFile)}
$p = Get-Process -Name notepad -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { $p = Start-Process notepad.exe -PassThru; Start-Sleep -Milliseconds 1400 }
$ws = New-Object -ComObject WScript.Shell
$activated = $ws.AppActivate($p.Id)
if (-not $activated) { throw 'NOTEPAD_WINDOW_NOT_FOUND' }
$pathText = [Windows.Forms.Clipboard]::GetText()
[Windows.Forms.Clipboard]::SetText($file)
$ws.SendKeys('^o')
Start-Sleep -Milliseconds 400
$ws.SendKeys('^v')
$ws.SendKeys('{ENTER}')
$expected = ([IO.File]::ReadAllText($file)).Replace(([string][char]13 + [string][char]10), [string][char]10)
$deadline = [DateTime]::UtcNow.AddSeconds(12)
$copied = $false
while ([DateTime]::UtcNow -lt $deadline) {
  Start-Sleep -Milliseconds 300
  $ws.AppActivate($p.Id) | Out-Null
  $ws.SendKeys('^a')
  Start-Sleep -Milliseconds 100
  $ws.SendKeys('^c')
  Start-Sleep -Milliseconds 250
  $actual = [Windows.Forms.Clipboard]::GetText().Replace(([string][char]13 + [string][char]10), [string][char]10)
  if ($actual -eq $expected) { $copied = $true; break }
}
if (-not $copied) { throw 'NOTEPAD_CLIPBOARD_TIMEOUT' }
Write-Output 'COPIED_NOTEPAD_TEXT'
`;
  const result = encodedPowerShell(script, { windowsHide: false });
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
          const { sequence, sentAt, requestTime } = JSON.parse(stdout);
          if (sequence > 0 && sentAt && /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(requestTime)) {
            const request = `${requestTime} - ${command}`;
            return resolve({
              ok: true, sequence, sentAt, requestTime, requestLength: request.length,
              requestHash: require('node:crypto').createHash('sha256').update(request).digest('hex')
            });
          }
        } catch { /* Não registrar a saída do processo ou o nome do arquivo. */ }
      }
      const codes = { 2: 'RDS_NOTEPAD_NOT_FOUND', 3: 'RDS_NOTEPAD_FOCUS_LOST',
        4: 'RDS_REQUEST_CLIPBOARD_NOT_CONFIRMED', 5: 'RDS_NOTEPAD_TEXT_MISMATCH' };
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

async function copySharePoint(page, directory) {
  const expectedId='ecf2d15a-3133-4318-8b45-fb86fa3901da';
  if(!decodeURIComponent(page.url()).toLowerCase().includes(expectedId))return {ok:false,code:'MYSHAREPOINT_WRONG_DOCUMENT'};
  const frames = page.frames();
  let documentFrame = null;
  let textSample = '';
  for (const frame of frames) {
    try {
      const body = frame.locator('body');
      const text = await body.innerText({ timeout: 2500 });
      if (/Documento de Especificação|Controle de Mudanças|DER/i.test(text)) {
        documentFrame = frame;
        textSample = text.slice(0, 5000);
        break;
      }
    } catch { /* frame transitório */ }
  }
  if (!documentFrame) {
    return { ok: false, code: 'MYSHAREPOINT_DOCUMENT_SURFACE_NOT_FOUND', source: 'MySharePoint/Word Online' };
  }
  const body = documentFrame.locator('body');
  if (/A sessão\s+Expirou/i.test(textSample)) {
    const result = {
      ok: false,
      code: 'MYSHAREPOINT_SESSION_EXPIRED',
      source: 'MySharePoint/Word Online',
      frameUrl: documentFrame.url(),
      textLengthBeforeCopy: textSample.length,
      expectedSurfaceTextSample: textSample
    };
    writeJson(path.join(directory, 'mysharepoint-source.json'), result);
    return result;
  }
  const expectedText=await documentFrame.locator('#PagesContainer').innerText({timeout:5000}).catch(()=> '');
  const normalizeText=value=>String(value||'').replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();
  if(!normalizeText(expectedText))return {ok:false,code:'MYSHAREPOINT_COMPLETENESS_UNPROVEN'};
  const pageCount=Number((textSample.match(/Página\s+1\s+de\s+(\d+)/i)||[])[1])||null;
  const sequenceScript="Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class ClipboardSequence { [DllImport(\"user32.dll\")] public static extern uint GetClipboardSequenceNumber(); }'; Write-Output ([ClipboardSequence]::GetClipboardSequenceNumber())";
  const beforeSequence=encodedPowerShell(sequenceScript).stdout.trim();
  let nativeCopy=null;
  let copyMethod='document.execCommand';
  let copyResult=null;
  try {
    await page.bringToFront();
    const surface = documentFrame.locator('#PagesContainer');
    if(await surface.count()!==1)return {ok:false,code:'MYSHAREPOINT_DOCUMENT_SURFACE_NOT_FOUND',source:'MySharePoint/Word Online'};
    await surface.click({ position: { x: 80, y: 120 } });
    copyResult=await documentFrame.evaluate(()=>{
      const container=document.querySelector('#PagesContainer');
      if(!container)return {ok:false,reason:'PAGES_CONTAINER_NOT_FOUND'};
      container.focus();
      const selection=window.getSelection();
      const range=document.createRange();
      range.selectNodeContents(container);
      selection.removeAllRanges();
      selection.addRange(range);
      return {ok:document.execCommand('copy'),selectedCharacters:(selection.toString()||'').length};
    });
    if(!copyResult.ok){
      copyMethod='native-input-fallback';
      nativeCopy=copySharePointWithNativeKeys(await page.title().catch(()=>''));
      if(!nativeCopy.ok){
        return {ok:false,code:'MYSHAREPOINT_NATIVE_COPY_FAILED',copyResult,nativeCopy,source:'MySharePoint/Word Online'};
      }
    }
  } catch (error) {
    return { ok: false, code: 'MYSHAREPOINT_COPY_FAILED', error: String(error?.message || error), source: 'MySharePoint/Word Online' };
  }
  const captured = captureClipboard(directory, 'mysharepoint');
  const afterSequence=encodedPowerShell(sequenceScript).stdout.trim();
  const plainFile=path.join(directory,'mysharepoint-clipboard.txt');
  const copiedText=fs.existsSync(plainFile)?fs.readFileSync(plainFile,'utf8'):'';
  const changed=Boolean(beforeSequence&&afterSequence&&beforeSequence!==afterSequence);
  const expectedVisibleText=normalizeText(expectedText);
  const copiedNormalized=normalizeText(copiedText);
  const clipboardHtmlFile=path.join(directory,'mysharepoint-clipboard.html');
  const clipboardHtml=fs.existsSync(clipboardHtmlFile)?fs.readFileSync(clipboardHtmlFile,'utf8'):'';
  const anchors=['Documento de Especificação de Requisitos','Controle de Mudanças'];
  const matchedAnchors=anchors.filter(anchor=>copiedNormalized.includes(normalizeText(anchor)));
  const visibleContentMatches=matchedAnchors.length===anchors.length&&copiedNormalized.length>=1000&&/<(?:html|table|div|p)\b/i.test(clipboardHtml);
  const result = {
    ok: Boolean(captured?.ok&&changed&&visibleContentMatches),
    code: !changed?'MYSHAREPOINT_CLIPBOARD_UNCHANGED':!visibleContentMatches?'MYSHAREPOINT_COMPLETENESS_UNPROVEN':null,
    source: 'MySharePoint/Word Online',
    frameUrl: documentFrame.url(),
    selection: 'document surface via Ctrl+A/C',
    copyMethod,
    copyResult,
    nativeCopy,
    textLengthBeforeCopy: textSample.length,
    captured,
    completeness:{clipboardChanged:changed,visibleContentMatches,expectedVisibleCharacters:expectedVisibleText.length,copiedCharacters:copiedText.length,clipboardHtmlCharacters:clipboardHtml.length,pageCount,matchedAnchors},
    expectedSurfaceTextSample: textSample
  };
  writeJson(path.join(directory, 'mysharepoint-source.json'), result);
  return result;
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
