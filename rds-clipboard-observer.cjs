'use strict';

const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

function readWindows(action, { before = 0, timeoutMs = 0, signal } = {}) {
  const args = ['-NoProfile', '-NonInteractive', '-Sta', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'rds-clipboard.ps1'), action, String(before || 0), String(timeoutMs)];
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', args, {
      encoding: 'utf8', signal, windowsHide: true, timeout: 15000 + timeoutMs, maxBuffer: 192 * 1024 * 1024
    }, (error, stdout) => {
      if (signal?.aborted) return reject(new Error('MANUAL_CANCELLED'));
      if (error?.code === 2) return reject(new Error('CLIPBOARD_UNCHANGED'));
      if (error?.code === 3) return reject(new Error('CLIPBOARD_BUSY'));
      if (!error) {
        try { return resolve(JSON.parse(stdout)); } catch { /* Não propagar o conteúdo bruto. */ }
      }
      reject(new Error('CLIPBOARD_READ_FAILED'));
    });
  });
}

function htmlFragment(bytes) {
  // Os offsets de CF_HTML são em bytes, não em caracteres UTF-16.
  const header = bytes.subarray(0, 1024).toString('ascii');
  const offset = name => Number(new RegExp(name + ':\\s*(-?\\d+)', 'i').exec(header)?.[1]);
  const start = offset('StartFragment'), end = offset('EndFragment');
  const partial = end > bytes.length || offset('EndHTML') > bytes.length ||
    (start >= 0 && end >= 0 && end < start);
  const fragment = start >= 0 && end >= start && end <= bytes.length
    ? bytes.subarray(start, end) : bytes;
  const html = fragment.toString('utf8').replace(/\0+$/, '');
  const marked = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i.exec(html);
  return { html: marked?.[1] ?? html.replace(/^[\s\S]*?(?=<!doctype|<html\b)/i, ''), partial };
}

const hash = data => createHash('sha256').update(data).digest('hex');

function normalize({ sequence, formats, values: encoded, files, images }) {
  const bytes = (...names) => {
    const key = names.find(name => encoded[name]);
    return Buffer.from(encoded[key] || '', 'base64');
  };
  const { html, partial } = htmlFragment(bytes('HTML Format', 'text/html'));
  const rtf = bytes('Rich Text Format', 'text/rtf').toString('latin1').replace(/\0+$/, '');
  const format = encoded.UnicodeText ? 'UnicodeText' : encoded['text/plain'] ? 'text/plain' : 'Text';
  const raw = bytes(format);
  const decoded = format === 'Text' ? new TextDecoder('windows-1252').decode(raw)
    : raw.toString(format === 'UnicodeText' ? 'utf16le' : 'utf8');
  // GlobalSize pode incluir bytes além do terminador de CF_UNICODETEXT/CF_TEXT.
  // Procurar o terminador depois da decodificação, nunca byte a byte em UTF-16.
  const firstNul = decoded.indexOf('\0');
  const plain = format !== 'text/plain' && firstNul >= 0
    ? decoded.slice(0, firstNul) : decoded.replace(/\0+$/, '');
  const plainInfo = {format, bytes: raw.length, rawLength: decoded.length, firstNul, logicalLength: plain.length};
  const fingerprint = hash(JSON.stringify([
    formats.map(f => [f.name, f.bytes, f.sha256, f.error]).sort(),
    files.map(f => f.nameHash).sort()
  ]));
  return {
    sequence: sequence || null, fingerprint, formats, files, images,
    values: { html, plain, rtf, rawPlain: raw, plainInfo, dib: bytes('DeviceIndependentBitmap') },
    htmlPartial: partial, capturedAt: new Date().toISOString()
  };
}

async function getSequence() {
  const value = await readWindows('sequence');
  return value || null;
}

async function captureClipboardSnapshot({ signal } = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try { return normalize(await readWindows('snapshot', { signal })); }
    catch (error) {
      if (error.message !== 'CLIPBOARD_BUSY') throw error;
      await delay(250);
    }
  }
  throw new Error('CLIPBOARD_READ_FAILED');
}

function isResponse(snapshot) {
  const { plain, html, rtf } = snapshot.values;
  // O redirecionamento RDS pode republicar o próprio pedido com outra sequência.
  const visible = [plain, html.replace(/<[^>]*>/g, ''), rtf];
  if (visible.some(value => /Copiar\s+Conteudo\s+do\s+arquivo\b/i.test(value))) return false;
  if (visible.some(value => /^RDS_ERROR:/im.test(value.trim()))) throw new Error('RDS_REMOTE_ERROR');
  return Boolean(plain.trim() || html.trim() || rtf.trim() || snapshot.images.length);
}

async function assertResponseUnchanged(expected) {
  const current = await captureClipboardSnapshot();
  if (!isResponse(current) || current.sequence !== expected.sequence ||
      current.fingerprint !== expected.fingerprint) throw new Error('RDS_RESPONSE_CHANGED');
}

async function waitForClipboardChange({ before, timeoutMs = 180000, signal, requireResponse = false }) {
  const deadline = Date.now() + timeoutMs;
  let baseline = before;
  let candidate;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error('MANUAL_CANCELLED');
    const remaining = deadline - Date.now();
    let current;
    try {
      if (baseline.sequence && !candidate) {
        current = normalize(await readWindows('wait', { before: baseline.sequence, timeoutMs: remaining, signal }));
      } else {
        await delay(Math.min(250, remaining));
        current = await captureClipboardSnapshot({ signal });
      }
    } catch (error) {
      if (error.message !== 'CLIPBOARD_BUSY') throw error;
      current = await captureClipboardSnapshot({ signal });
    }
    if (signal?.aborted) throw new Error('MANUAL_CANCELLED');
    if (requireResponse && (!current.sequence || !isResponse(current))) {
      baseline = current;
      candidate = null;
      continue;
    }
    const changed = baseline.sequence && current.sequence ? current.sequence !== baseline.sequence :
      current.fingerprint !== baseline.fingerprint;
    if (!changed) { candidate = null; continue; }
    if (candidate?.sequence === current.sequence && candidate.fingerprint === current.fingerprint) return current;
    candidate = current;
  }
  throw new Error('CLIPBOARD_UNCHANGED');
}

module.exports = { captureClipboardSnapshot, waitForClipboardChange, getSequence, assertResponseUnchanged };
