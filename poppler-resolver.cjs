'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const bin = 'dependencies/native/poppler/Library/bin';
const options = { encoding: 'utf8', windowsHide: true, timeout: 10000 };

function appxPackages(attempts) {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "Get-AppxPackage -Name '*CodexPrimaryRuntime*' -ErrorAction Stop |",
    'Select-Object InstallLocation,Version | ConvertTo-Json -Compress'
  ];
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    command[0] + '; ' + command.slice(1).join(' ')], options);
  if (result.status !== 0) {
    attempts.push({ source: 'AppX', error: result.error?.code || 'APPX_QUERY_FAILED' });
    return [];
  }
  try {
    return [].concat(JSON.parse(result.stdout.trim() || '[]'))
      .filter(item => item?.InstallLocation && item.Version);
  } catch {
    attempts.push({ source: 'AppX', error: 'APPX_INVALID_JSON' });
    return [];
  }
}

function windowsAppsPackages(attempts) {
  const packages = [];
  const roots = new Set([process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]);
  for (const root of roots) {
    if (!root) continue;
    const directory = path.join(root, 'WindowsApps');
    try {
      for (const name of fs.readdirSync(directory)) {
        const match = /^OpenAI\.CodexPrimaryRuntime[^_]*_(\d+\.\d+\.\d+\.\d+)_/i.exec(name);
        if (match) packages.push({ InstallLocation: path.join(directory, name), Version: match[1] });
      }
    } catch (error) {
      attempts.push({ source: 'WindowsApps', directory, error: error.code });
    }
  }
  return packages;
}

function* candidates(attempts) {
  if (process.env.POPPLER_BIN) yield ['POPPLER_BIN', process.env.POPPLER_BIN];
  for (const entry of (process.env.PATH || '').split(path.delimiter)) yield ['PATH', entry];
  if (process.platform !== 'win32') return;
  for (const [source, discover] of [['AppX', appxPackages], ['WindowsApps', windowsAppsPackages]]) {
    const packages = discover(attempts);
    packages.sort((a, b) => String(b.Version).localeCompare(String(a.Version), 'en', { numeric: true }));
    for (const item of packages) yield [source, path.join(item.InstallLocation, bin)];
  }
}

function versionOf(file, name) {
  if (!fs.existsSync(file)) return null;
  const result = spawnSync(file, ['-v'], options);
  if (result.status !== 0 || result.error) return null;
  const match = /^(\w+) version (\d+(?:\.\d+)+)/im.exec(result.stdout + '\n' + result.stderr);
  return match?.[1].toLowerCase() === name ? match[2] : null;
}

function resolvePopplerRuntime() {
  const attempts = [];
  const seen = new Set();
  for (const [source, entry] of candidates(attempts)) {
    const base = entry.trim().replace(/^"|"$/g, '');
    if (!base || (source === 'PATH' && !path.isAbsolute(base))) continue;
    const directory = path.resolve(base);
    const key = process.platform === 'win32' ? directory.toLowerCase() : directory;
    if (seen.has(key)) continue;
    seen.add(key);
    const executable = name => path.join(directory, name + (process.platform === 'win32' ? '.exe' : ''));
    const pdfinfo = executable('pdfinfo');
    const pdftoppm = executable('pdftoppm');
    const pdffonts = executable('pdffonts');
    const version = versionOf(pdfinfo, 'pdfinfo');
    const ppmVersion = versionOf(pdftoppm, 'pdftoppm');
    attempts.push({ source, directory, pdfinfo: version, pdftoppm: ppmVersion });
    if (!version || version !== ppmVersion) continue;
    return { source, directory, version, pdfinfo, pdftoppm, attempts,
      pdffonts: versionOf(pdffonts, 'pdffonts') === version ? pdffonts : null };
  }
  return { source: null, directory: null, version: null, pdfinfo: null, pdftoppm: null,
    pdffonts: null, attempts, error: 'POPPLER_NOT_FOUND' };
}

module.exports = { resolvePopplerRuntime };
