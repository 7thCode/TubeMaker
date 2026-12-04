const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require('playwright');

(async () => {
  const root = path.resolve(__dirname, '..');
  assert.ok(fs.existsSync(path.join(root, 'electron/main.cjs')), 'Electronの起動処理が必要です');
  const app = await electron.launch({ args: [root], env: { ...process.env, TUBEMAKER_TEST: '1' } });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.locator('#render:not([disabled])').waitFor({ timeout: 30000 });
    assert.equal(await page.title(), 'TubeMaker');
    assert.equal(await page.locator('.track').count(), 10);
    assert.equal(await page.locator('#fade').inputValue(), '0.5');
    assert.equal(await page.locator('#video-preview').evaluate(v => v.videoWidth), 1920);
    await page.locator('#video-preview').evaluate(v => v.play());
    await page.waitForFunction(() => document.getElementById('video-preview').currentTime > 0.1);
    await page.locator('#video-preview').evaluate(v => v.pause());
    const originalFirst = await page.locator('.track-name').first().textContent();
    await page.locator('.track').first().getByRole('button', { name: /を下へ$/ }).click();
    assert.notEqual(await page.locator('.track-name').first().textContent(), originalFirst);
    await page.getByRole('button', { name: 'ファイル名順に戻す' }).click();
    assert.equal(await page.locator('.track-name').first().textContent(), originalFirst);
    const previousDuration = await page.locator('#total-duration').textContent();
    await page.locator('#fade').fill('1.0');
    assert.notEqual(await page.locator('#total-duration').textContent(), previousDuration);
    await page.locator('#fade').fill('0.5');
    await page.locator('.track').first().getByRole('checkbox').uncheck();
    assert.equal(await page.locator('#track-count').textContent(), '9 曲');
    await page.locator('.track').first().getByRole('checkbox').check();
    await page.locator('.track').first().getByRole('button', { name: /を試聴$/ }).click();
    await page.waitForFunction(() => !document.getElementById('audio-preview').paused);
    await page.locator('.track').first().getByRole('button', { name: /を試聴$/ }).click();
    await page.waitForTimeout(150);
    assert.equal(await page.locator('#notice').isVisible(), false, '試聴の停止をエラー表示しない');
    const outputDir = path.join(root, 'output', 'playwright');
    fs.mkdirSync(outputDir, { recursive: true });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(outputDir, 'desktop.png'), fullPage: true });
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    if (process.env.TUBEMAKER_RENDER === '1') {
      await page.locator('#filename').fill('After-Hours-01.mp4');
      await page.locator('#folder').fill('');
      await page.locator('#render').click();
      await page.locator('#cancel').waitFor({ state: 'visible' });
      await page.locator('#cancel').click();
      await page.waitForFunction(() => document.getElementById('job-status').textContent === '中止済み', null, { timeout: 15000 });
      assert.equal(fs.existsSync(path.join(root, 'output', 'After-Hours-01.mp4')), false);
      await page.locator('#render').click();
      await page.waitForFunction(() => ['COMPLETE', '書き出しエラー'].includes(document.getElementById('job-status').textContent), null, { timeout: 180000 });
      assert.equal(await page.locator('#job-status').textContent(), 'COMPLETE', await page.locator('#job-message').textContent());
      assert.equal((await page.locator('#chapters').inputValue()).split('\n').length, 10);
      fs.writeFileSync(path.join(root, 'output', 'After-Hours-01-chapters.txt'), await page.locator('#chapters').inputValue());
      await page.locator('#play-result').click();
      await page.waitForFunction(() => document.getElementById('video-preview').currentTime > 0.1);
      await page.locator('#video-preview').evaluate(v => v.pause());
      assert.equal(await page.locator('#notice').isVisible(), false);
      await page.screenshot({ path: path.join(outputDir, 'completed.png'), fullPage: true });
      console.log('PASS: 実素材10曲の書き出し・キャンセル・チャプター生成・完成動画再生');
    }
    console.log('PASS: Electron起動・素材10曲・映像プレビュー・曲順・フェード・選択・試聴・画面描画');
  } finally {
    await app.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
