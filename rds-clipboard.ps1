param([ValidateSet('snapshot','sequence','wait')]$Action, [uint32]$Before = 0, [int]$Timeout = 0)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class ClipboardReader {
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll")] public static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")] public static extern bool CloseClipboard();
    [DllImport("user32.dll")] public static extern uint EnumClipboardFormats(uint previous);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClipboardFormatName(uint id, StringBuilder name, int capacity);
    [DllImport("user32.dll")] public static extern IntPtr GetClipboardData(uint format);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr handle);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr handle);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)] public static extern uint DragQueryFile(IntPtr drop, uint index, StringBuilder path, uint length);

    public static byte[] Read(uint format) {
        var handle = GetClipboardData(format);
        if (handle == IntPtr.Zero) return null;
        var size = GlobalSize(handle).ToUInt64();
        // O DER enviado pelo Word tem aproximadamente 72 MB em Rich Text Format.
        if (size > 96*1024*1024) throw new InvalidOperationException();
        if (size == 0) return new byte[0];
        var pointer = GlobalLock(handle);
        if (pointer == IntPtr.Zero) return null;
        try {
            var bytes = new byte[size];
            Marshal.Copy(pointer, bytes, 0, bytes.Length);
            return bytes;
        } finally { GlobalUnlock(handle); }
    }
}
'@

function Get-Sequence { [ClipboardReader]::GetClipboardSequenceNumber() }
if ($Action -eq 'sequence') { Get-Sequence; exit }
if ($Action -eq 'wait' -and $Before) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while ((Get-Sequence) -eq $Before) {
        if ($timer.ElapsedMilliseconds -ge $Timeout) { exit 2 }
        Start-Sleep -Milliseconds 250
    }
}

function Format-Name([uint32]$id) {
    switch ($id) {
        1 { return 'Text' }
        2 { return 'Bitmap' }
        3 { return 'MetaFilePict' }
        7 { return 'OEMText' }
        8 { return 'DeviceIndependentBitmap' }
        13 { return 'UnicodeText' }
        14 { return 'EnhancedMetafile' }
        15 { return 'FileDrop' }
        16 { return 'Locale' }
        17 { return 'DIBV5' }
    }
    $name = [Text.StringBuilder]::new(256)
    [void][ClipboardReader]::GetClipboardFormatName($id, $name, $name.Capacity)
    if ($name.Length) { return $name.ToString() }
    return "CF_$id"
}

function Hash-Bytes([byte[]]$data) {
    [BitConverter]::ToString($sha.ComputeHash($data)).Replace('-', '').ToLowerInvariant()
}

function Read-Drop([uint32]$id) {
    # Do not open files or dereference paths supplied by another session.
    $handle = [ClipboardReader]::GetClipboardData($id)
    if (!$handle) { throw 'NO_FILE_LIST' }
    $count = [ClipboardReader]::DragQueryFile($handle, [uint32]::MaxValue, $null, 0)
    for ($i = 0; $i -lt $count; $i++) {
        $name = [Text.StringBuilder]::new(32768)
        [void][ClipboardReader]::DragQueryFile($handle, $i, $name, $name.Capacity)
        $base = [IO.Path]::GetFileName($name.ToString())
        $ext = [IO.Path]::GetExtension($base)
        if ($ext -notmatch '^\.[a-zA-Z0-9]{1,8}$') { $ext = $null }
        @{name = $base; nameHash = Hash-Bytes ([Text.Encoding]::UTF8.GetBytes($base)); extension = $ext; bytes = $null}
    }
}

$sha = [Security.Cryptography.SHA256]::Create()
$images = @()
$files = @()
$formats = @()
$values = @{}
$mime = @{
    PNG='image/png'; 'image/png'='image/png'; JFIF='image/jpeg'; 'image/jpeg'='image/jpeg';
    DeviceIndependentBitmap='image/bmp'; DIBV5='image/bmp'; Bitmap='image/bmp'; GIF='image/gif'
}
$textFormats = @('HTML Format','text/html','Rich Text Format','text/rtf','UnicodeText','Text','text/plain','Csv')
if (![ClipboardReader]::OpenClipboard([IntPtr]::Zero)) { exit 3 }
try {
    $initial = Get-Sequence
    $id = 0
    while (($id = [ClipboardReader]::EnumClipboardFormats($id)) -ne 0) {
        $format = Format-Name $id
        $entry = @{id=$id; name=$format; bytes=$null; sha256=$null}
        $formats += $entry
        try {
            if ($id -eq 15) { $files = @(Read-Drop $id); continue }
            if ($mime.ContainsKey($format)) {
                $entry.mime = $mime[$format]
                $images += $entry
            }
            # CF_BITMAP is an HBITMAP, not a byte buffer. Other opaque formats
            # are enumerated only: no automatic conversion or deserialization.
            if ($id -eq 2 -or (!$entry.mime -and $format -notin $textFormats)) { continue }
            $bytes = [ClipboardReader]::Read($id)
            if ($null -eq $bytes) { throw 'UNAVAILABLE' }
            $entry.bytes = $bytes.Length
            $entry.sha256 = Hash-Bytes $bytes
            if (!$entry.mime -or ($id -eq 8 -and $env:CT06_SOURCE_FILE -match '\.(png|jpe?g)$')) {
                $values[$format] = [Convert]::ToBase64String($bytes)
            }
        } catch { $entry.error = 'FORMAT_UNREADABLE' }
    }
    $sequence = Get-Sequence
} finally {
    [void][ClipboardReader]::CloseClipboard()
    $sha.Dispose()
}
if ($initial -ne $sequence) { exit 3 }
@{sequence=$sequence; formats=$formats; values=$values; files=$files; images=$images} |
    ConvertTo-Json -Depth 5 -Compress
