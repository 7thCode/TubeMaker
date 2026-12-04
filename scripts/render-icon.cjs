// Run with Electron to render the editable SVG without extra graphics libraries.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.whenReady().then(async () => {
  const root = path.resolve(__dirname, '..');
  const assets = path.join(root, 'assets');
  const window = new BrowserWindow({ width: 1024, height: 1024, useContentSize: true,
    show: true, title: 'TubeMaker Icon', transparent: true, backgroundColor: '#00000000',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
  await window.loadFile(path.join(assets, 'icon.svg'));
  await window.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const screenshot = await window.webContents.capturePage();
  fs.writeFileSync(path.join(assets, 'icon.png'), screenshot.toPNG());
  const iconset = path.join(root, 'build', 'TubeMaker.iconset');
  fs.mkdirSync(iconset, { recursive: true });
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = size * scale;
      const target = path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`);
      execFileSync('/usr/bin/sips', ['-z', String(pixels), String(pixels), path.join(assets, 'icon.png'), '--out', target], { stdio: 'ignore' });
    }
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', path.join(assets, 'icon.icns')]);
  console.log('Generated assets/icon.png and assets/icon.icns');
  window.destroy(); app.quit();
}).catch(error => { console.error(error); app.exit(1); });
