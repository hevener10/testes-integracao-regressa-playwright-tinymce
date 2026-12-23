param([string]$SourceFile)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RequestWindow {
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
}
'@

$command = $env:CT06_COMMAND
if (!$SourceFile) {
    if ($command -cnotmatch '^Copiar Conteudo do arquivo [^\r\n]+$') { exit 1 }
    Remove-Item Env:CT06_COMMAND
}

# O Notepad do Windows 11 pode reutilizar o processo mesmo em outra janela.
function Get-NotepadEditors {
    $root = [Windows.Automation.AutomationElement]::RootElement
    $filter = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ClassNameProperty, 'Notepad')
    foreach ($window in $root.FindAll([Windows.Automation.TreeScope]::Children, $filter)) {
        if ((Get-Process -Id $window.Current.ProcessId).ProcessName -ne 'Notepad') { continue }
        $children = $window.FindAll([Windows.Automation.TreeScope]::Descendants,
            [Windows.Automation.Condition]::TrueCondition)
        foreach ($control in $children) {
            if ($control.Current.ClassName -notin 'Edit','RichEditD2DPT') { continue }
            [pscustomobject]@{ Window=$window.Current.NativeWindowHandle; Editor=$control
                Handle=$control.Current.NativeWindowHandle }
        }
    }
}

function Close-RequestTab {
    # Ctrl+W fecha a aba atual; Alt+F4 fecharia a janela com todas as abas.
    if ([RequestWindow]::GetForegroundWindow().ToInt64() -ne $target.Window -or
        !$target.Editor.Current.HasKeyboardFocus) { return }
    $current = $value.Current.Value
    if ($current.Length -and ($current -replace '\r\n?', "`n") -cne ($request -replace '\r\n?', "`n")) { return }
    if ($current.Length) { $value.SetValue('') }
    if ($value.Current.Value.Length -or !$target.Editor.Current.HasKeyboardFocus -or
        [RequestWindow]::GetForegroundWindow().ToInt64() -ne $target.Window) { return }
    [Windows.Forms.SendKeys]::SendWait('^w')
}

function Wait-NewEditor($previous) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        Start-Sleep -Milliseconds 150
        $targets = @(Get-NotepadEditors | Where-Object {
            $_.Handle -and $_.Handle -notin $previous -and !$_.Editor.Current.IsOffscreen
        })
    } while (!$targets.Count -and $timer.ElapsedMilliseconds -lt 6500)
    if ($targets.Count -ne 1) { exit 2 }
    return $targets[0]
}

function Assert-RequestFocus {
    $deadline = [DateTime]::UtcNow.AddSeconds(3)
    do {
        $foreground = [RequestWindow]::GetForegroundWindow().ToInt64()
        if ($foreground -eq $target.Window -and $target.Editor.Current.HasKeyboardFocus) { return }
        [void][RequestWindow]::SetForegroundWindow([IntPtr]$target.Window)
        $target.Editor.SetFocus()
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    exit 3
}

$previous = @(Get-NotepadEditors | ForEach-Object { $_.Handle })
Start-Process -FilePath notepad.exe -WindowStyle Normal
$target = Wait-NewEditor $previous
$value = $target.Editor.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
# O Windows 11 pode restaurar uma aba antiga ao iniciar o Notepad.
# Preserve seu conteudo e crie uma aba em branco para a nova solicitacao.
if ($value.Current.IsReadOnly -or $value.Current.Value.Length) {
    $previous = @(Get-NotepadEditors | ForEach-Object { $_.Handle })
    Assert-RequestFocus
    [Windows.Forms.SendKeys]::SendWait('^n')
    $target = Wait-NewEditor $previous
    $value = $target.Editor.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
    if ($value.Current.IsReadOnly -or $value.Current.Value.Length) { exit 2 }
}
try {
    Assert-RequestFocus
    $requestTime = [DateTime]::Now.ToString('HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
    $request = if ($SourceFile) { [IO.File]::ReadAllText($SourceFile) } else { "$requestTime - $command" }
    $value.SetValue($request)
    Assert-RequestFocus
    [Windows.Forms.SendKeys]::SendWait('^a')
    Assert-RequestFocus
    # A resposta pode substituir o comando durante o Ctrl+C ou ao fechar a aba.
    $beforeCopy = [RequestWindow]::GetClipboardSequenceNumber()
    [Windows.Forms.SendKeys]::SendWait('^c')
    if ($SourceFile) {
        $deadline = [DateTime]::UtcNow.AddSeconds(4)
        do {
            Start-Sleep -Milliseconds 100
            $actual = [Windows.Forms.Clipboard]::GetText()
            if ([RequestWindow]::GetClipboardSequenceNumber() -ne $beforeCopy -and
                ($actual -replace '\r\n?', "`n") -ceq ($request -replace '\r\n?', "`n")) { break }
        } while ([DateTime]::UtcNow -lt $deadline)
        if (($actual -replace '\r\n?', "`n") -cne ($request -replace '\r\n?', "`n") -or
            [RequestWindow]::GetClipboardSequenceNumber() -eq $beforeCopy) { throw 'NOTEPAD_CLIPBOARD_TIMEOUT' }
    }
    @{beforeCopy=$beforeCopy; requestTime=$requestTime; sentAt=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json -Compress
} finally {
    try { Close-RequestTab }
    catch { [Console]::Error.WriteLine('RDS_NOTEPAD_CLOSE_FAILED') }
}
