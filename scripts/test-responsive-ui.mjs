import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const port = Number.parseInt(process.env.DEMI_UI_TEST_PORT || '4176', 10);
const url = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [
  'node_modules/vite/bin/vite.js',
  '--host',
  '127.0.0.1',
  '--port',
  String(port),
  '--strictPort',
  '--bypass-lock',
], {
  stdio: 'inherit',
  env: {
    ...process.env,
    DISABLE_HMR: 'true',
    GITHUB_ACTIONS: 'false',
    GITHUB_REPOSITORY: '',
  },
});

let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (server.exitCode !== null) throw new Error('Máy chủ Vite đã dừng trước khi sẵn sàng.');
    try {
      const response = await fetch(url);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // Máy chủ đang khởi động; thử lại sau.
    }
    await delay(500);
  }
  assert.equal(ready, true, 'Hết thời gian chờ máy chủ Vite.');

  const defaultExecutable = chromium.executablePath();
  const fallbackExecutable = '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell';
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    || (existsSync(defaultExecutable) ? defaultExecutable : (existsSync(fallbackExecutable) ? fallbackExecutable : undefined));
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });
  const failures = [];
  const reports = [];

  for (const width of [320, 375, 768, 1024, 1440, 1920]) {
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      deviceScaleFactor: 1,
      isMobile: width < 768,
      hasTouch: width < 768,
    });
    page.on('pageerror', (error) => failures.push(`[${width}px] ${error.message}`));
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Nhập câu hỏi cho trợ lý AI Demi').waitFor({ state: 'visible' });
    await page.getByRole('heading', { name: 'Trợ lý AI đa lĩnh vực - Demi' }).waitFor();

    const dimensions = await page.evaluate(() => ({
      viewport: globalThis.window.innerWidth,
      document: globalThis.document.documentElement.scrollWidth,
      body: globalThis.document.body.scrollWidth,
      main: globalThis.document.querySelector('main')?.scrollWidth ?? 0,
      mainClient: globalThis.document.querySelector('main')?.clientWidth ?? 0,
      composer: globalThis.document.querySelector('#chat-message-input')?.getBoundingClientRect().toJSON(),
    }));
    assert.ok(dimensions.document <= dimensions.viewport, `Tràn ngang tài liệu ở ${width}px: ${JSON.stringify(dimensions)}`);
    assert.ok(dimensions.body <= dimensions.viewport, `Tràn ngang body ở ${width}px: ${JSON.stringify(dimensions)}`);
    assert.ok(dimensions.main <= dimensions.mainClient + 1, `Tràn ngang vùng chat ở ${width}px: ${JSON.stringify(dimensions)}`);
    assert.ok(dimensions.composer.left >= 0 && dimensions.composer.right <= width + 1,
      `Ô nhập vượt khỏi màn hình ở ${width}px: ${JSON.stringify(dimensions.composer)}`);

    if (width < 1024) {
      await page.getByRole('button', { name: 'Mở danh sách chủ đề gợi ý' }).click();
      const mobileDialog = page.getByRole('dialog', { name: 'Menu gợi ý câu hỏi' });
      await mobileDialog.waitFor({ state: 'visible' });
      const closeSidebarButton = mobileDialog.getByRole('button', { name: 'Đóng thanh bên' });
      const lastFocusableButton = mobileDialog.getByRole('button', { name: 'Mở quản lý tri thức' });
      await closeSidebarButton.waitFor({ state: 'visible' });
      await lastFocusableButton.waitFor({ state: 'visible' });
      await page.waitForFunction(() => {
        const dialog = globalThis.document.querySelector('[role="dialog"][aria-label="Menu gợi ý câu hỏi"]');
        const closeButton = dialog?.querySelector('button[aria-label="Đóng thanh bên"]');
        return Boolean(closeButton && globalThis.document.activeElement === closeButton);
      }, null, { timeout: 5000 });

      await lastFocusableButton.focus();
      assert.equal(
        await lastFocusableButton.evaluate((element) => element === globalThis.document.activeElement),
        true,
        'Phần tử focus cuối cùng của menu phải nhận được focus.'
      );
      await page.keyboard.press('Tab');
      assert.equal(
        await closeSidebarButton.evaluate((element) => element === globalThis.document.activeElement),
        true,
        'Focus phải quay về nút Đóng thanh bên khi Tab tại phần tử cuối.'
      );

      await page.keyboard.press('Shift+Tab');
      assert.equal(
        await lastFocusableButton.evaluate((element) => element === globalThis.document.activeElement),
        true,
        'Focus phải quay về phần tử cuối khi Shift+Tab tại nút Đóng thanh bên.'
      );

      await page.keyboard.press('Escape');
      await mobileDialog.waitFor({ state: 'detached' });
      assert.equal(
        await page.evaluate(() => globalThis.document.activeElement?.getAttribute('aria-label')),
        'Mở danh sách chủ đề gợi ý',
        'Khi đóng menu, focus phải quay lại nút mở menu.'
      );

      await page.getByRole('button', { name: 'Mở danh sách chủ đề gợi ý' }).click();
      await mobileDialog.getByRole('button', { name: 'Đóng thanh bên' }).click();
      await mobileDialog.waitFor({ state: 'detached' });
    } else {
      await page.getByRole('complementary', { name: 'Thanh điều hướng trợ lý AI' }).waitFor({ state: 'visible' });
    }

    await page.getByRole('button', { name: 'Quản lý kiến thức đã học' }).click();
    await page.getByRole('dialog', { name: 'Quản lý kiến thức học được' }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'Đóng', exact: true }).click();
    await page.getByRole('dialog', { name: 'Quản lý kiến thức học được' }).waitFor({ state: 'detached' });

    await page.getByRole('button', { name: 'Chuyển sang chế độ sáng' }).click();
    assert.equal(await page.locator('#root > div[data-theme]').getAttribute('data-theme'), 'light');
    await page.getByRole('button', { name: 'Chuyển sang chế độ tối' }).click();
    assert.equal(await page.locator('#root > div[data-theme]').getAttribute('data-theme'), 'dark');

    reports.push({
      viewport: `${width}x900`,
      horizontalOverflow: false,
      composerWithinViewport: true,
      navigation: width < 1024 ? 'mobile-drawer' : 'desktop-sidebar',
      learningDialog: 'passed',
      themeToggle: 'passed',
    });
    await page.close();
  }

  // Real Chromium 2-device Import/Export & conflict-resolution E2E test
  const deviceA = await browser.newContext();
  const pageA = await deviceA.newPage();
  pageA.on('pageerror', (error) => failures.push(`[deviceA] ${error.message}`));
  pageA.on('dialog', async (dialog) => {
    await dialog.accept();
  });
  await pageA.goto(url, { waitUntil: 'domcontentloaded' });
  const composerA = pageA.getByLabel('Nhập câu hỏi cho trợ lý AI Demi');
  await composerA.waitFor({ state: 'visible' });
  await pageA.locator('button:has-text("Dạy /learn"):not([disabled])').waitFor({ state: 'visible' });

  await composerA.fill('/learn Bảng chữ cái tiếng Anh có mấy chữ? | Bảng chữ cái tiếng Anh gồm 26 chữ cái từ A đến Z và phiên âm.');
  await pageA.getByRole('button', { name: 'Gửi tin nhắn' }).click();
  await pageA.getByText(/Đã học câu hỏi mới thành công!/).waitFor({ state: 'visible' });

  await pageA.getByRole('button', { name: 'Quản lý kiến thức đã học' }).click();
  await pageA.getByRole('dialog', { name: 'Quản lý kiến thức học được' }).waitFor({ state: 'visible' });
  await pageA.getByRole('button', { name: 'Export JSON' }).click();
  await pageA.getByRole('region', { name: 'Giải quyết xung đột Export' }).waitFor({ state: 'visible' });

  await pageA.locator('[data-conflict-index="0"]').selectOption('keep_separate');
  await pageA.locator('[data-conflict-delete-old="0"]').check();
  const [download] = await Promise.all([
    pageA.waitForEvent('download'),
    pageA.getByRole('button', { name: 'Áp dụng và tải JSON' }).click(),
  ]);
  const downloadStream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of downloadStream) chunks.push(chunk);
  const exportedJsonText = Buffer.concat(chunks).toString('utf8');
  const exportedData = JSON.parse(exportedJsonText);
  assert.equal(exportedData.demiResolution?.algorithm, 'SHA-256');
  assert.equal(exportedData.demiResolution?.resolutions?.[0]?.action, 'keep_separate');
  assert.equal(exportedData.demiResolution?.resolutions?.[0]?.deleteOld, true);

  const deviceB = await browser.newContext();
  const pageB = await deviceB.newPage();
  pageB.on('pageerror', (error) => failures.push(`[deviceB] ${error.message}`));
  pageB.on('dialog', async (dialog) => {
    await dialog.accept();
  });
  await pageB.goto(url, { waitUntil: 'domcontentloaded' });
  await pageB.getByLabel('Nhập câu hỏi cho trợ lý AI Demi').waitFor({ state: 'visible' });
  await pageB.locator('button:has-text("Dạy /learn"):not([disabled])').waitFor({ state: 'visible' });

  await pageB.locator('#demi-knowledge-import-input').setInputFiles({
    name: 'demi-knowledge.json',
    mimeType: 'application/json',
    buffer: Buffer.from(exportedJsonText, 'utf8'),
  });
  await pageB.getByText(/Đã nhập \d+ mục, đã xác minh và khôi phục quyết định xử lý xung đột/).waitFor({ state: 'visible' });

  // Repeated import on Device B succeeds cleanly without errors
  await pageB.locator('#demi-knowledge-import-input').setInputFiles({
    name: 'demi-knowledge.json',
    mimeType: 'application/json',
    buffer: Buffer.from(exportedJsonText, 'utf8'),
  });
  await pageB.getByText(/Đã nhập \d+ mục, đã xác minh và khôi phục quyết định xử lý xung đột/).nth(1).waitFor({ state: 'visible' });

  await deviceA.close();
  await deviceB.close();

  // Scale E2E check: 450 learned entries export cleanly via Web Worker + in-app confirmation without browser freeze
  const deviceScale = await browser.newContext();
  const pageScale = await deviceScale.newPage();
  pageScale.on('pageerror', (error) => failures.push(`[deviceScale] ${error.message}`));
  await pageScale.addInitScript(() => {
    if (!globalThis.window.localStorage.getItem('custom_learned')) {
      const syllables = ['ba', 'ca', 'da', 'fa', 'ga', 'ha', 'ka', 'la', 'ma', 'na', 'pa', 'ra', 'sa', 'ta', 'va', 'xa', 'be', 'ce', 'de', 'fe', 'ge', 'he', 'ke', 'le', 'me', 'ne', 'pe', 're', 'se', 'te', 've', 'xe'];
      const hashWord = (n) => `${syllables[n & 31]}${syllables[(n >> 5) & 31]}${syllables[(n >> 10) & 31]}`;
      const entries = Array.from({ length: 450 }, (_, index) => {
        const w1 = hashWord(index * 37 + 3);
        const w2 = hashWord(index * 73 + 11);
        const w3 = hashWord(index * 131 + 29);
        const w4 = hashWord(index * 257 + 61);
        return {
          id: `e2e-scale-${index}`,
          question: `${w1} ${w2} ${w3} ${w4}`,
          keywords: [`${w2} ${w4}`],
          answer: `Nội dung trả lời chi tiết cho câu hỏi thứ ${index}.`,
          status: 'approved',
        };
      });
      globalThis.window.localStorage.setItem('custom_learned', JSON.stringify(entries));
    }
  });
  await pageScale.goto(url, { waitUntil: 'domcontentloaded' });
  await pageScale.getByLabel('Nhập câu hỏi cho trợ lý AI Demi').waitFor({ state: 'visible' });
  await pageScale.locator('button:has-text("Dạy /learn"):not([disabled])').waitFor({ state: 'visible' });
  await pageScale.getByRole('button', { name: 'Quản lý kiến thức đã học' }).click();
  await pageScale.getByRole('dialog', { name: 'Quản lý kiến thức học được' }).waitFor({ state: 'visible' });

  const scaleExportStart = Date.now();
  await pageScale.getByRole('button', { name: 'Export JSON' }).click();
  await pageScale.getByRole('region', { name: 'Xác nhận tải JSON Export' }).waitFor({ state: 'visible', timeout: 10000 });
  const scaleExportMs = Date.now() - scaleExportStart;
  assert.ok(scaleExportMs < 5000, `450-entry browser export took ${scaleExportMs}ms`);

  const [scaleDownload] = await Promise.all([
    pageScale.waitForEvent('download'),
    pageScale.getByRole('button', { name: 'Tải demi-knowledge.json' }).click(),
  ]);
  const scaleStream = await scaleDownload.createReadStream();
  const scaleChunks = [];
  for await (const chunk of scaleStream) scaleChunks.push(chunk);
  const scaleJson = JSON.parse(Buffer.concat(scaleChunks).toString('utf8'));
  assert.ok(scaleJson.qaData.length >= 450, `Expected >= 450 records, got ${scaleJson.qaData.length}`);
  await deviceScale.close();

  assert.deepEqual(failures, [], `Lỗi JavaScript trên trình duyệt: ${failures.join(' | ')}`);
  process.stdout.write(`${JSON.stringify({ suite: 'Demi responsive + cross-device + 450-entry Export E2E test', browser: 'Chromium', reports, crossDeviceImportExport: 'passed', scale450ExportMs: scaleExportMs }, null, 2)}\n`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (server.exitCode === null && server.signalCode === null) {
    const stopped = new Promise((resolve) => server.once('exit', resolve));
    server.kill('SIGTERM');
    if (await Promise.race([stopped.then(() => true), delay(5000).then(() => false)]) === false) {
      server.kill('SIGKILL');
      await stopped;
    }
  }
}
