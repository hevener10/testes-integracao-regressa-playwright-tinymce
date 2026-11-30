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

function copyExcel(directory) {
  fs.mkdirSync(directory, { recursive: true });
  const script = `
Add-Type -AssemblyName System.Windows.Forms
$path = ${psQuote(EXCEL_FILE)}
$name = [IO.Path]::GetFileName($path)
$excel = $null
try { $excel = [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application') } catch { throw 'EXCEL_APPLICATION_NOT_FOUND' }
$book = @($excel.Workbooks | Where-Object { $_.Name -eq $name -or $_.FullName -eq $path }) | Select-Object -First 1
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
Start-Sleep -Milliseconds 1200
$ws.SendKeys('^a')
Start-Sleep -Milliseconds 100
$ws.SendKeys('^c')
Start-Sleep -Milliseconds 350
Write-Output 'COPIED_NOTEPAD_TEXT'
`;
  const result = encodedPowerShell(script, { windowsHide: false });
  const captured = result.ok ? captureClipboard(directory, 'notepad') : null;
  const clipboardFile = path.join(directory, 'notepad-clipboard.txt');
  const actual = fs.existsSync(clipboardFile) ? fs.readFileSync(clipboardFile, 'utf8') : null;
  const matches = actual !== null && actual.replace(/\r\n/g, '\n') === text.replace(/\r\n/g, '\n');
  return { ...result, ok: result.ok && matches, code: result.ok && !matches ? 'NOTEPAD_CLIPBOARD_MISMATCH' : null, captured, source: 'Bloco de Notas', sourceFile, expectedText: text };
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
  const sequenceScript="Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class ClipboardSequence { [DllImport(\"user32.dll\")] public static extern uint GetClipboardSequenceNumber(); }'; Write-Output ([ClipboardSequence]::GetClipboardSequenceNumber())";
  const beforeSequence=encodedPowerShell(sequenceScript).stdout.trim();
  try {
    await page.bringToFront();
    const canvas = documentFrame.locator('canvas.CanvasParagraph').first();
    if (await canvas.count() && await canvas.isVisible().catch(() => false)) {
      const box=await canvas.boundingBox();
      await canvas.click({position:{x:Math.min(80,box.width/2),y:Math.min(10,box.height/2)},timeout:10000});
    } else {
      const surface = documentFrame.locator('#PagesContainer, #WACViewPanel_EditingElement').first();
      await surface.click({ position: { x: 80, y: 120 } });
    }
    // Manter o foco no documento; body.press pode levar o foco à página.
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Control+C');
    await new Promise(resolve => setTimeout(resolve, 500));
  } catch (error) {
    return { ok: false, code: 'MYSHAREPOINT_COPY_FAILED', error: String(error?.message || error), source: 'MySharePoint/Word Online' };
  }
  const captured = captureClipboard(directory, 'mysharepoint');
  const afterSequence=encodedPowerShell(sequenceScript).stdout.trim();
  const plainFile=path.join(directory,'mysharepoint-clipboard.txt');
  const copiedText=fs.existsSync(plainFile)?fs.readFileSync(plainFile,'utf8'):'';
  const changed=Boolean(beforeSequence&&afterSequence&&beforeSequence!==afterSequence);
  const complete=normalizeText(copiedText)===normalizeText(expectedText);
  const result = {
    ok: Boolean(captured?.ok&&changed&&complete),
    code: !changed?'MYSHAREPOINT_CLIPBOARD_UNCHANGED':!complete?'MYSHAREPOINT_COMPLETENESS_UNPROVEN':null,
    source: 'MySharePoint/Word Online',
    frameUrl: documentFrame.url(),
    selection: 'document surface via Ctrl+A/C',
    textLengthBeforeCopy: textSample.length,
    captured,
    completeness:{clipboardChanged:changed,fullTextMatches:complete,expectedCharacters:expectedText.length,copiedCharacters:copiedText.length},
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
  copyWord,
  copySharePoint
};
