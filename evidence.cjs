'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
function ffmpeg() {
  const root = path.join(process.env.LOCALAPPDATA, 'Microsoft/WinGet/Packages');
  const folder = fs.readdirSync(root).find(n => n.startsWith('Gyan.FFmpeg_'));
  if (!folder) throw new Error('FFMPEG_NOT_FOUND');
  const dir = path.join(root, folder);
  return path.join(dir, fs.readdirSync(dir).find(n => n.startsWith('ffmpeg-')), 'bin/ffmpeg.exe');
}
async function startRecording(directory, page) {
  const frames = path.join(directory, 'video-frames');
  fs.mkdirSync(frames, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const events = [];
  let startedAt = new Date().toISOString();
  cdp.on('Page.screencastFrame', async ({ data, sessionId, metadata }) => {
    const file = `frame-${String(events.length).padStart(6, '0')}.jpg`;
    fs.writeFileSync(path.join(frames, file), Buffer.from(data, 'base64'));
    events.push({ file, time: metadata.timestamp, wallTime: Date.now() / 1000 });
    fs.appendFileSync(path.join(frames,'timestamps.jsonl'),JSON.stringify(events[events.length-1])+'\n');
    await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 });
  return {
    async capture(name, sourcePage = page) {
      const image = path.join(directory, `${name}.png`);
      // Browser screenshot evita a falha GetCursorPos/access denied do desktop.
      let timer;
      try {
        const png = await Promise.race([
          sourcePage.screenshot({ fullPage: false, timeout: 10000 }),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('SCREENSHOT_HARD_TIMEOUT_12S')),12000);})
        ]);
        fs.writeFileSync(image, png);
      } catch (error) {
        // A API normal pode ficar esperando fontes; registrar a tela real via CDP.
        const session = await sourcePage.context().newCDPSession(sourcePage);
        try {
          const {data} = await session.send('Page.captureScreenshot', {format:'png', captureBeyondViewport:false});
          fs.writeFileSync(image, Buffer.from(data, 'base64'));
          fs.appendFileSync(path.join(directory, 'screenshot-fallback.jsonl'), JSON.stringify({name, reason:error.message})+'\n');
        } finally { await session.detach(); }
      } finally { clearTimeout(timer); }
      return image;
    },
    async stop() {
      await cdp.send('Page.stopScreencast').catch(() => {});
      await cdp.detach().catch(() => {});
      const finishedAt = new Date().toISOString();
      const manifest = { startedAt, finishedAt, method: 'Chromium Page.startScreencast', masks: false,
        scope: 'aba local real; a captura dos aplicativos desktop depende de permissão do Windows', events };
      const file = path.join(directory, 'video-editor-continuo-sem-mascara.mp4');
      if (events.length) {
        const lines = [];
        for (let i = 0; i < events.length; i++) {
          const delta = i + 1 < events.length ? events[i + 1].time - events[i].time : Math.max(0.04, Date.now() / 1000 - events[i].wallTime);
          lines.push(`file '${events[i].file}'`, `duration ${Math.max(0.04, delta).toFixed(4)}`);
        }
        lines.push(`file '${events[events.length - 1].file}'`);
        fs.writeFileSync(path.join(frames, 'frames.txt'), lines.join('\n'));
        const encoded = spawnSync(ffmpeg(), ['-y', '-f', 'concat', '-safe', '0', '-i', path.join(frames, 'frames.txt'),
          '-vsync', 'vfr', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', file],
        { windowsHide: true, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 });
        manifest.encoded = encoded.status === 0;
        manifest.error = encoded.status === 0 ? null : encoded.stderr.slice(-1000);
      } else { manifest.encoded = false; manifest.error = 'NO_SCREENCAST_FRAMES'; }
      manifest.file = file;
      manifest.bytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
      fs.writeFileSync(path.join(directory, 'video-manifest.json'), JSON.stringify(manifest, null, 2));
      return { ...manifest, events: undefined, frameCount: events.length };
    }
  };
}

module.exports = { startRecording };
