#requires -Version 5.1
# CT-07: uma pasta exclusiva por rodada. O executor libera o Word após a colagem.
param([Parameter(Mandatory = $true)][string]$Directory)

$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $utf8

function Initialize-Windows {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class Ct07Windows {
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] public static extern IntPtr GetClipboardOwner();
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(
        IntPtr hwnd, int attribute, [Out] int[] bounds, int size);

    public static uint ProcessId(IntPtr hwnd) {
        uint pid;
        GetWindowThreadProcessId(hwnd, out pid);
        return pid;
    }
}
'@
}

function Save-WordWindow([IntPtr]$Handle, [string]$Path) {
    Add-Type -AssemblyName System.Drawing
    $shell = New-Object -ComObject WScript.Shell
    [void]$shell.AppActivate([int][Ct07Windows]::ProcessId($Handle))
    [void][Ct07Windows]::SetForegroundWindow($Handle)
    Start-Sleep -Milliseconds 400
    if ([Ct07Windows]::IsIconic($Handle) -or [Ct07Windows]::GetForegroundWindow() -ne $Handle) {
        throw 'A janela do documento não está visível em primeiro plano.'
    }

    # Os limites visuais do DWM e a captura devem usar pixels físicos.
    $previous = [Ct07Windows]::SetThreadDpiAwarenessContext([IntPtr](-4))
    if ($previous -eq [IntPtr]::Zero) { throw 'Não foi possível ajustar a escala da captura.' }
    $bitmap = $graphics = $null
    try {
        $bounds = [int[]]::new(4)
        if ([Ct07Windows]::DwmGetWindowAttribute($Handle, 9, $bounds, 16) -ne 0) {
            throw 'O Windows não informou os limites da janela.'
        }
        $width = $bounds[2] - $bounds[0]
        $height = $bounds[3] - $bounds[1]
        $bitmap = [Drawing.Bitmap]::new($width, $height)
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        $graphics.CopyFromScreen($bounds[0], $bounds[1], 0, 0, $bitmap.Size)
        if ([Ct07Windows]::GetForegroundWindow() -ne $Handle) {
            throw 'A janela perdeu o foco durante a captura.'
        }
        $bitmap.Save($Path, [Drawing.Imaging.ImageFormat]::Png)
    } finally {
        if ($graphics) { $graphics.Dispose() }
        if ($bitmap) { $bitmap.Dispose() }
        [void][Ct07Windows]::SetThreadDpiAwarenessContext($previous)
    }
}

function Get-WordPages($Document, [int]$Count) {
    # Posições do corpo no Word: início inclusivo, fim exclusivo.
    $start = $Document.Content.Start
    $limit = $Document.Content.End
    for ($number = 1; $number -le $Count; $number++) {
        $end = $limit
        if ($number -lt $Count) {
            # wdGoToPage, wdGoToAbsolute
            $end = $Document.GoTo(1, 1, ($number + 1)).Start
        }
        if ($end -lt $start -or $end -gt $limit) {
            throw "Limites inválidos na página $number."
        }
        # Medidas em pontos da seção no início da página.
        $setup = $Document.Range($start, $start).PageSetup
        [ordered]@{
            page = $number
            start = $start
            end = $end
            widthPt = [double]$setup.PageWidth
            heightPt = [double]$setup.PageHeight
            marginsPt = [ordered]@{
                top = [double]$setup.TopMargin
                right = [double]$setup.RightMargin
                bottom = [double]$setup.BottomMargin
                left = [double]$setup.LeftMargin
            }
        }
        $start = $end
    }
}

function Get-RomanMarker([string]$Label, [string]$Text) {
    # ListString contém a numeração automática, ausente de Range.Text.
    $roman = '(?i)(?=[MDCLXVI])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})'
    if ($Label.Trim() -match "^($roman)\.?$") { return $Matches[1] + '.' }
    if ($Text -match "^\s*($roman\.)(?=\s|$)") { return $Matches[1] }
    return ''
}

function Get-WordParagraphs($Document) {
    foreach ($paragraph in $Document.Content.Paragraphs) {
        $range = $paragraph.Range
        $text = ([string]$range.Text).TrimEnd([char[]]@(13, 7))
        $label = [string]$range.ListFormat.ListString
        $font = $range.Font
        $name = [string]$font.Name
        $size = [double]$font.Size
        # Em trechos mistos o Word devolve nome vazio ou wdUndefined.
        $mixed = !$name -or $size -lt 0 -or $size -eq 9999999
        if ($mixed) {
            $first = $range.Characters.First.Font
            $name = [string]$first.Name
            $size = [double]$first.Size
        }
        $position = $range.Duplicate
        [void]$position.Collapse(1) # wdCollapseStart
        [ordered]@{
            text = $text
            marker = Get-RomanMarker $label $text
            style = [string]$paragraph.Style.NameLocal
            font = $name
            size = $size
            mixedFont = $mixed
            page = [int]$position.Information(3) # wdActiveEndPageNumber, sem reinício por seção
            start = $range.Start
            end = $range.End
        }
    }
}

function Assert-WordSource($Document, [string]$Target) {
    $opened = [IO.Path]::GetFullPath([string]$Document.FullName)
    if (!$Document.ReadOnly -or ![String]::Equals($opened, $Target, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'O Word não abriu o original.docx esperado em modo somente leitura.'
    }
}

function Copy-WordSource($Document, [uint32]$WordProcess) {
    $before = [Ct07Windows]::GetClipboardSequenceNumber()
    if (!$before) { throw 'Sequência inicial da área de transferência indisponível.' }
    [void]$Document.Content.Copy()
    $copiedAt = [DateTime]::UtcNow.ToString('o')
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $after = [Ct07Windows]::GetClipboardSequenceNumber()
        $owner = [Ct07Windows]::ProcessId([Ct07Windows]::GetClipboardOwner())
        if ($after -and $after -ne $before -and $owner -eq $WordProcess) {
            return @{beforeSequence = $before; sequence = $after; copiedAt = $copiedAt}
        }
        Start-Sleep -Milliseconds 50
    } while ($timer.ElapsedMilliseconds -lt 3000)
    throw 'Não foi possível comprovar a mudança da sequência pelo processo do Word.'
}

function Wait-WordRelease([string]$Path) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (![IO.File]::Exists($Path)) {
        if ($timer.Elapsed.TotalSeconds -ge 150) {
            throw 'Tempo de 150 s esgotado aguardando release-word.signal.'
        }
        Start-Sleep -Milliseconds 100
    }
}

function Publish-WordSource($Document, [uint32]$WordProcess, [string]$Target, [string]$Folder) {
    $pdf = [IO.Path]::Combine($Folder, 'word.pdf')
    $Document.Repaginate()
    $Document.ExportAsFixedFormat($pdf, 17) # wdExportFormatPDF
    if (![IO.File]::Exists($pdf) -or [IO.FileInfo]::new($pdf).Length -eq 0) {
        throw 'O Word não exportou o PDF de referência.'
    }
    $count = [int]$Document.ComputeStatistics(2) # wdStatisticPages
    if ($count -lt 1) { throw 'O Word não informou a quantidade de páginas.' }
    $meta = [ordered]@{
        source = 'Word desktop'
        documentFullName = [string]$Document.FullName
        documentName = [string]$Document.Name
        readOnly = [bool]$Document.ReadOnly
        wordProcessId = $WordProcess
        selection = 'Document.Content'
        pageCount = $count
        pages = @(Get-WordPages $Document $count)
        paragraphs = @(Get-WordParagraphs $Document)
        windowCaptured = $false
        windowError = $null
    }
    try {
        $Document.Activate()
        Save-WordWindow ([IntPtr]$Document.ActiveWindow.Hwnd) ([IO.Path]::Combine($Folder, 'word-window.png'))
        $meta.windowCaptured = $true
    } catch {
        $meta.windowError = $_.Exception.Message
        [Console]::Error.WriteLine("CT-07: aviso de captura: $($meta.windowError)")
    }

    Assert-WordSource $Document $Target
    $copy = Copy-WordSource $Document $WordProcess
    $meta.copiedAt = $copy.copiedAt
    $meta.beforeSequence = $copy.beforeSequence
    $meta.sequence = $copy.sequence
    $json = ConvertTo-Json -InputObject $meta -Depth 6
    [IO.File]::WriteAllText([IO.Path]::Combine($Folder, 'word-source.json'), $json, $utf8)
    if ([IO.File]::Exists([IO.Path]::Combine($Folder, 'release-word.signal'))) {
        throw 'A liberação chegou antes do sinal de prontidão do Word.'
    }
    if ([Ct07Windows]::GetClipboardSequenceNumber() -ne $copy.sequence) {
        throw 'A área de transferência mudou antes da publicação do sinal.'
    }
    [IO.File]::WriteAllText([IO.Path]::Combine($Folder, 'word-ready.signal'), '', $utf8)
}

function Get-RoundFolder([string]$Path) {
    if ($Path -notmatch '^[a-z]:[\\/]' -or ![IO.Directory]::Exists($Path)) {
        throw 'Informe em -Directory o caminho absoluto de uma pasta local existente.'
    }
    $folder = [IO.Path]::GetFullPath($Path)
    if (![IO.File]::Exists([IO.Path]::Combine($folder, 'original.docx'))) {
        throw 'original.docx não encontrado na pasta da rodada.'
    }
    foreach ($name in 'word-ready.signal', 'release-word.signal', 'word-source.json', 'word.pdf', 'word-window.png') {
        if (Test-Path -LiteralPath ([IO.Path]::Combine($folder, $name))) {
            throw "A pasta já contém $name. Use uma pasta exclusiva para a rodada."
        }
    }
    return $folder
}

$word = $doc = $null
$exclusive = $false
$exitCode = 0
try {
    if ([Threading.Thread]::CurrentThread.GetApartmentState() -ne 'STA') {
        throw 'Execute o Windows PowerShell com -Sta -File.'
    }
    $folder = Get-RoundFolder $Directory
    $target = [IO.Path]::Combine($folder, 'original.docx')
    Initialize-Windows

    # Word.Application via COM cria uma instância separada. Não anexar ao Word ativo.
    $existing = @(Get-Process -Name WINWORD -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
    $word = New-Object -ComObject Word.Application
    if ($word.Visible -or $word.Documents.Count -ne 0 -or $word.ProtectedViewWindows.Count -ne 0) {
        throw 'O Word não disponibilizou uma instância exclusiva.'
    }
    $exclusive = $true
    $word.DisplayAlerts = 0
    $word.AutomationSecurity = 3 # msoAutomationSecurityForceDisable
    # ConfirmConversions = false, ReadOnly = true, AddToRecentFiles = false.
    $doc = $word.Documents.Open($target, $false, $true, $false)
    Assert-WordSource $doc $target
    $word.Visible = $true
    # O identificador da janela pertence a Word.Window, obtido pelo documento.
    $wordProcess = [Ct07Windows]::ProcessId([IntPtr]$doc.ActiveWindow.Hwnd)
    if (!$wordProcess -or $wordProcess -in $existing) {
        $exclusive = $false
        throw 'Não foi possível identificar um novo processo do Word.'
    }
    Publish-WordSource $doc $wordProcess $target $folder
    Wait-WordRelease ([IO.Path]::Combine($folder, 'release-word.signal'))
} catch {
    [Console]::Error.WriteLine("CT-07: $($_.Exception.Message)")
    $exitCode = 1
} finally {
    try {
        if ($null -ne $doc) { $doc.Close(0) } # wdDoNotSaveChanges
    } catch {
        [Console]::Error.WriteLine("CT-07: falha ao fechar o documento: $($_.Exception.Message)")
        $exitCode = 1
    }
    try {
        if ($exclusive -and $null -ne $word -and $word.Documents.Count -eq 0 -and $word.ProtectedViewWindows.Count -eq 0) {
            $saveChanges = 0
            $word.Quit([ref]$saveChanges)
        }
    } catch {
        [Console]::Error.WriteLine("CT-07: falha ao encerrar o Word: $($_.Exception.Message)")
        $exitCode = 1
    }
    if ($null -ne $doc) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($doc) }
    if ($null -ne $word) { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($word) }
}
exit $exitCode
