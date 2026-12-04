const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron: electron } = require('playwright');

(async () => {
  const root = path.resolve(__dirname, '..');
  const executablePath = path.join(root, `dist/TubeMaker-darwin-${process.arch}/TubeMaker.app/Contents/MacOS/TubeMaker`);
  assert.ok(fs.existsSync(executablePath), '起動できる.appパッケージが必要です');
  const bundle = path.resolve(executablePath, '../../..');
  function checkLinks(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        assert.equal(path.isAbsolute(fs.readlinkSync(file)), false, `絶対パスへのリンク: ${file}`);
        assert.ok(fs.realpathSync(file).startsWith(bundle + path.sep), `アプリ外へのリンク: ${file}`);
      } else if (entry.isDirectory()) checkLinks(file);
    }
  }
  checkLinks(bundle);
  const workspace = fs.mkdtempSync(path.join(root, 'output/package-test-'));
  const source = path.join(workspace, 'source');
  fs.mkdirSync(source);
  for (const [index, frequency] of [440, 880].entries()) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=1.2`, path.join(source, `${index}.wav`)]);
  }
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=320x180:r=25:d=0.4',
    '-c:v', 'libx264', path.join(source, 'loop.mp4')]);
  const desktop = await electron.launch({ executablePath, args: [], env: {
    ...process.env, PATH: '/usr/bin:/bin', TUBEMAKER_TEST: '1', TUBEMAKER_WORKSPACE: workspace,
  } });
  try {
    const page = await desktop.firstWindow();
    await page.locator('#render:not([disabled])').waitFor({ timeout: 30000 });
    assert.equal(await desktop.evaluate(({ app }) => app.isPackaged), true);
    assert.equal(await page.locator('.track').count(), 2);
    await page.locator('#filename').fill('packaged-test.mp4');
    await page.locator('#render').click();
    await page.waitForFunction(() => ['COMPLETE', '書き出しエラー'].includes(document.getElementById('job-status').textContent), null, { timeout: 30000 });
    assert.equal(await page.locator('#job-status').textContent(), 'COMPLETE', await page.locator('#job-message').textContent());
    const file = path.join(workspace, 'output', 'packaged-test.mp4');
    const info = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_format', '-of', 'json', file]));
    assert.ok(Math.abs(Number(info.format.duration) - 1.9) < 0.12);
    await page.locator('#play-result').click();
    await page.waitForFunction(() => document.getElementById('video-preview').currentTime > 0.1);
    await page.locator('#video-preview').evaluate(v => v.pause());
    assert.ok(fs.existsSync(path.join(workspace, '.electron-test/.tubemaker-settings.json')));
    await page.screenshot({ path: path.join(root, 'output/playwright/packaged.png'), fullPage: true });
    console.log('PASS: パッケージ版起動・外部制作フォルダ・同梱Python/FFmpeg・クロスフェード書き出し・再生');
  } finally { await desktop.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
