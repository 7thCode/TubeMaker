const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron: electron } = require('playwright');

(async () => {
  const root = path.resolve(__dirname, '..');
  const base = fs.mkdtempSync(path.join(root, 'output/path-ui-'));
  const workspace = path.join(base, 'project');
  const input = path.join(base, '入力 素材');
  const output = path.join(base, '出力 動画');
  fs.mkdirSync(input); fs.mkdirSync(workspace);
  for (const [i, frequency] of [440, 880].entries()) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=1.2`, path.join(input, `${i}.wav`)]);
  }
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=320x180:r=25:d=0.4', '-c:v', 'libx264', path.join(input, 'loop.mp4')]);
  const launch = () => electron.launch({
    ...(process.env.TUBEMAKER_PACKAGED ? {
      executablePath: path.join(root, `dist/TubeMaker-darwin-${process.arch}/TubeMaker.app/Contents/MacOS/TubeMaker`), args: [],
    } : { args: [root] }),
    env: { ...process.env, TUBEMAKER_TEST: '1', TUBEMAKER_WORKSPACE: workspace },
  });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    assert.equal(await page.locator('#choose-input').count(), 1, '入力パス選択ボタンが必要です');
    await page.waitForFunction(() => document.getElementById('input-dir').value.length > 0);
    const original = await page.locator('#input-dir').inputValue();
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
    await page.locator('#choose-input').click();
    assert.equal(await page.locator('#input-dir').inputValue(), original);
    await app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = async (_window, options) => ({ canceled: false,
        filePaths: [options.title.includes('入力') ? paths.input : paths.output] });
    }, { input, output });
    await page.locator('#choose-input').click();
    await page.waitForFunction(() => document.querySelectorAll('.track').length === 2);
    await page.locator('#choose-output').click();
    await page.waitForFunction(expected => document.getElementById('output-dir').value === expected && !document.getElementById('render').disabled, output);
    await page.locator('#filename').fill('custom.mp4');
    assert.ok((await page.locator('#output-path').textContent()).includes(path.join(output, 'custom.mp4')));
    await page.locator('#render').click();
    await page.waitForFunction(() => ['COMPLETE', '書き出しエラー'].includes(document.getElementById('job-status').textContent));
    assert.equal(await page.locator('#job-status').textContent(), 'COMPLETE', await page.locator('#job-message').textContent());
    assert.ok(fs.existsSync(path.join(output, 'custom.mp4')));
    await app.evaluate(({ shell }) => { shell.showItemInFolder = file => { global.revealedFile = file; }; });
    await page.locator('#reveal-result').click();
    assert.equal(await app.evaluate(() => global.revealedFile), path.join(output, 'custom.mp4'));
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.locator('#render:not([disabled])').waitFor();
    assert.equal(await page.locator('#input-dir').inputValue(), input);
    assert.equal(await page.locator('#output-dir').inputValue(), output);
    assert.equal(await page.locator('.track').count(), 2);
    await page.screenshot({ path: path.join(root, 'output/playwright/paths.png'), fullPage: true });
    console.log('PASS: 入出力フォルダ選択・選択キャンセル・外部パス書き出し・Finder連携・再起動後の復元');
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
