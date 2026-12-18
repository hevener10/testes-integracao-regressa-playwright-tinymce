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
if ($command -cnotmatch '^Copiar Conteudo do arquivo [^\r\n]+$') { exit 5 }
Remove-Item Env:CT06_COMMAND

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

$previous = @(Get-NotepadEditors | ForEach-Object { $_.Handle })
Start-Process -FilePath notepad.exe -WindowStyle Normal
$timer = [Diagnostics.Stopwatch]::StartNew()
do {
    Start-Sleep -Milliseconds 150
    $targets = @(Get-NotepadEditors | Where-Object {
        $_.Handle -and $_.Handle -notin $previous -and !$_.Editor.Current.IsOffscreen
    })
} while (!$targets.Count -and $timer.ElapsedMilliseconds -lt 8000)
if ($targets.Count -ne 1) { exit 2 }
$target = $targets[0]
$value = $target.Editor.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
if ($value.Current.IsReadOnly -or $value.Current.Value.Length) { exit 5 }
[void][RequestWindow]::SetForegroundWindow([IntPtr]$target.Window)
$target.Editor.SetFocus()
Start-Sleep -Milliseconds 350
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
Assert-RequestFocus
# Texto literal, inclusive acentos, +, ^, % e parenteses. Sem Ctrl+V intermediario.
$requestTime = [DateTime]::Now.ToString('HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
$request = "$requestTime - $command"
$value.SetValue($request)
if ($value.Current.Value -cne $request) { exit 5 }
[Windows.Forms.SendKeys]::SendWait('^a')
Assert-RequestFocus
$selection = $target.Editor.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).GetSelection()
if ($selection.Count -ne 1 -or $selection[0].GetText(-1).TrimEnd([char]13,[char]10) -cne $request) { exit 5 }
Assert-RequestFocus
$before = [RequestWindow]::GetClipboardSequenceNumber()
[Windows.Forms.SendKeys]::SendWait('^c')
$timer.Restart()
do {
    $sequence = [RequestWindow]::GetClipboardSequenceNumber()
    if ($sequence -and $sequence -ne $before) {
        $text = [Windows.Forms.Clipboard]::GetText()
        if ($text -ceq $request -and $sequence -eq [RequestWindow]::GetClipboardSequenceNumber()) {
            @{sequence=$sequence; requestTime=$requestTime; sentAt=[DateTime]::UtcNow.ToString('o')} | ConvertTo-Json -Compress
            exit 0
        }
    }
    Start-Sleep -Milliseconds 15
} while ($timer.ElapsedMilliseconds -lt 2000)
exit 4
