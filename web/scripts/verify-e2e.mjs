import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { chromium } from 'playwright';
import { loadConfig } from '../../backend/dist/config.js';
import { createArielDropServer } from '../../backend/dist/server.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const WORKTREE_DIR = path.resolve(WEB_DIR, '..');
const EXPLICIT_SCREENSHOT_DIR = process.env.ARIEL_SCREENSHOT_DIR || null;

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createSamplePng(width = 240, height = 160) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = 218;
      raw[px + 1] = 165;
      raw[px + 2] = 64;
      raw[px + 3] = 255;
    }
  }

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function assertNoForbiddenChars(text, label) {
  const match = /[·•—–]/.exec(text);
  assert.equal(match, null, `${label} contains forbidden character: ${match?.[0] ?? ''}`);
}

async function registerSampleDevice(externalBaseUrl, name, model) {
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const res = await fetch(`${externalBaseUrl}/api/v1/devices/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, model, publicKey: pem }),
  });
  assert.equal(res.status, 201, `Failed to register device ${name}`);
  const data = await res.json();
  return data.device;
}

async function verifyRenderedChecks(page, label) {
  // Cards that just came back may still be loading their pictures. What stays broken fails below.
  await page
    .waitForFunction(
      () => Array.from(document.images).every((img) => img.complete && img.naturalWidth > 0),
      undefined,
      { timeout: 5000 },
    )
    .catch(() => {});
  const check = await page.evaluate(() => {
    const text = document.body.innerText;
    const horizOverflow = document.documentElement.scrollWidth > window.innerWidth + 1;
    const brokenImages = Array.from(document.querySelectorAll('img')).filter(
      (img) => !img.complete || img.naturalWidth === 0,
    ).map((img) => img.alt || img.src);
    return { text, horizOverflow, brokenImages };
  });
  assertNoForbiddenChars(check.text, label);
  assert.equal(check.horizOverflow, false, `${label}: horizontal overflow detected`);
  assert.deepEqual(check.brokenImages, [], `${label}: broken images detected`);
}

/** A finished upload opens the download screen with the new bundle on top and announces itself. */
async function waitForUploadDone(page, expectedTitle) {
  await page.waitForSelector('[data-testid="download-panel"]');
  assert.equal(new URL(page.url()).pathname, '/download', 'Upload completion must navigate to /download');
  await page.waitForFunction(() =>
    document.querySelector('[data-testid="pc-speech-bubble"]')?.textContent?.includes('업로드했어요'),
  );
  if (expectedTitle) {
    await page.waitForFunction(
      (title) =>
        document
          .querySelector('[data-testid^="bundle-card-"] .bundle-title')
          ?.textContent?.includes(title) ?? false,
      expectedTitle,
    );
  }
}

async function run() {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'arieldrop-web-e2e-'));
  const SCREENSHOT_DIR = EXPLICIT_SCREENSHOT_DIR ?? path.join(tempRoot, 'screenshots');
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const fixtureDir = path.join(tempRoot, 'fixtures');
  const dataDir = path.join(tempRoot, 'data');
  await fs.mkdir(fixtureDir, { recursive: true });

  const pngPath = path.join(fixtureDir, '아름다운 사진.png');
  const txtPath = path.join(fixtureDir, '한글 메모.txt');
  const zeroPath = path.join(fixtureDir, 'empty.bin');
  const svgPath = path.join(fixtureDir, 'vector.svg');
  const mediumAPath = path.join(fixtureDir, 'fifo-part-a.bin');
  const mediumBPath = path.join(fixtureDir, 'fifo-part-b.bin');
  const oversizedPath = path.join(fixtureDir, 'too-big.bin');

  await fs.writeFile(pngPath, createSamplePng(240, 160));
  await fs.writeFile(txtPath, '안녕하세요 ArielDrop E2E 테스트 파일입니다.', 'utf8');
  await fs.writeFile(zeroPath, Buffer.alloc(0));
  await fs.writeFile(
    svgPath,
    '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><circle cx="40" cy="40" r="30" fill="#BE8925"/></svg>',
    'utf8',
  );
  await fs.writeFile(mediumAPath, Buffer.alloc(160 * 1024, 0x41));
  await fs.writeFile(mediumBPath, Buffer.alloc(160 * 1024, 0x42));
  await fs.writeFile(oversizedPath, Buffer.alloc(280 * 1024, 0x43));

  const config = loadConfig(
    {
      INTERNAL_HOST: '127.0.0.1',
      INTERNAL_PORT: '0',
      EXTERNAL_HOST: '127.0.0.1',
      EXTERNAL_PORT: '0',
      DATA_DIR: dataDir,
      MAX_STORAGE_BYTES: String(256 * 1024),
      WEB_DIST_DIR: path.join(WEB_DIR, 'dist'),
      SHARE_PAGE_DIR: path.join(WEB_DIR, 'dist-share'),
      LOG_LEVEL: 'silent',
    },
    path.join(WORKTREE_DIR, 'backend'),
  );

  // Nothing outside is asked whether the domain of the links leads here.
  const server = await createArielDropServer(config, { shareProbe: async () => null });
  let browser;
  const pageErrors = [];
  const consoleErrors = [];
  const unexpectedResponses = [];
  let allow413 = false;

  try {
    const { internalAddress, externalAddress } = await server.start();
    const device1 = await registerSampleDevice(externalAddress, 'Pixel 9 Pro', 'Pixel 9 Pro');
    const device2 = await registerSampleDevice(externalAddress, 'Galaxy Tab S9', 'SM-X710');

    browser = await chromium.launch({
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    // 1. PC 1280x800 Full Interactive Flow
    const pcContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      acceptDownloads: true,
    });
    const page = await pcContext.newPage();
    page.on('pageerror', (err) => pageErrors.push(`PC pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`PC console.error: ${msg.text()}`);
    });
    page.on('response', (res) => {
      if (res.status() >= 500 || (res.status() === 404 && !res.url().includes('/thumb'))) {
        unexpectedResponses.push(`${res.status()} ${res.url()}`);
      }
      if (res.status() === 413 && !allow413) {
        unexpectedResponses.push(`Unexpected 413 ${res.url()}`);
      }
    });

    await page.goto(internalAddress, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="pc-lobby-panel"]');

    // Check badges, alignment, bubble vs standing separation
    const pcLobbyMetrics = await page.evaluate(() => {
      const pendingBadge = document.querySelector('[data-testid="pc-pending-badge"]').getBoundingClientRect();
      const devicesBtn = document.querySelector('[data-testid="pc-nav-devices"]').getBoundingClientRect();
      const bubble = document.querySelector('[data-testid="pc-speech-bubble"]').getBoundingClientRect();
      const standing = document.querySelector('[data-testid="pc-ariel-standing-btn"] img').getBoundingClientRect();
      const headerDevices = document.querySelector('[data-testid="mobile-header-devices-btn"]');
      const headerDevicesVisible = headerDevices
        ? getComputedStyle(headerDevices).display !== 'none' && headerDevices.offsetParent !== null
        : false;
      const hasDownloadBadge = document.querySelector('[data-testid="pc-download-badge"]') !== null;
      const pendingText = document.querySelector('[data-testid="pc-pending-badge"]').textContent?.trim();
      const bubbleText = document.querySelector('[data-testid="pc-speech-bubble"]').textContent ?? '';
      return {
        pendingBadge,
        devicesBtn,
        bubble,
        standing,
        headerDevicesVisible,
        hasDownloadBadge,
        pendingText,
        bubbleText,
      };
    });

    assert.equal(pcLobbyMetrics.headerDevicesVisible, false, 'PC header must not show duplicate devices button');
    assert.equal(pcLobbyMetrics.hasDownloadBadge, false, 'Nothing is unseen on an empty server');
    assert.equal(pcLobbyMetrics.pendingText, '2', 'Pending badge must show pending count');
    assert.ok(
      pcLobbyMetrics.pendingBadge.right >= pcLobbyMetrics.devicesBtn.right - 16 &&
        pcLobbyMetrics.pendingBadge.top <= pcLobbyMetrics.devicesBtn.top + 16,
      'Pending floating badge must sit at top-right corner of devices button',
    );
    assert.ok(
      pcLobbyMetrics.bubble.bottom <= pcLobbyMetrics.standing.top + 36,
      'PC speech bubble must stay clear above Ariel standing sprite',
    );
    await verifyRenderedChecks(page, 'pc-1280-lobby');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-lobby.png') });

    // Tap Ariel to verify dialogue updates
    const beforeTapText = await page.locator('[data-testid="pc-speech-bubble"] p').textContent();
    await page.click('[data-testid="pc-ariel-standing-btn"]');
    const afterTapText = await page.locator('[data-testid="pc-speech-bubble"] p').textContent();
    assert.notEqual(afterTapText, beforeTapText, 'Tapping Ariel must cycle dialogue');

    // Navigate to Upload
    await page.click('[data-testid="pc-nav-upload"]');
    await page.waitForSelector('[data-testid="upload-panel"]');
    assert.equal(
      await page.isDisabled('[data-testid="upload-submit-btn"]'),
      true,
      'Upload must stay disabled without files',
    );
    await verifyRenderedChecks(page, 'pc-1280-upload-empty');

    // Upload real multi-file bundle (PNG + Korean text + 0-byte + SVG)
    await page.setInputFiles('[data-testid="upload-file-input"]', [pngPath, txtPath, zeroPath, svgPath]);
    await page.fill('[data-testid="upload-title-input"]', '테스트 묶음');
    await page.fill('[data-testid="upload-memo-input"]', 'E2E 검증 메모');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-upload.png') });
    await page.click('[data-testid="upload-submit-btn"]');
    await waitForUploadDone(page, '테스트 묶음');

    // Browser back from the download screen after upload must land on the lobby, not upload.
    await page.goBack();
    await page.waitForSelector('[data-testid="pc-lobby-panel"]');
    assert.equal(new URL(page.url()).pathname, '/', 'Browser back after upload must return to lobby');

    // Upload oversized single file (> 256 KB) -> client blocks or 413 error banner
    await page.click('[data-testid="pc-nav-upload"]');
    await page.waitForSelector('[data-testid="upload-panel"]');
    allow413 = true;
    await page.setInputFiles('[data-testid="upload-file-input"]', [oversizedPath]);
    await page.waitForSelector('[data-testid="upload-error-banner"]');
    allow413 = false;

    // Upload mediumA (160KB) then mediumB (160KB) to have the automatic cleanup confirmed
    await page.click('[data-testid="upload-clear-btn"]');
    await page.setInputFiles('[data-testid="upload-file-input"]', [mediumAPath]);
    await page.fill('[data-testid="upload-title-input"]', 'FIFO 유지 묶음');
    await page.click('[data-testid="upload-submit-btn"]');
    await waitForUploadDone(page, 'FIFO 유지 묶음');

    await page.click('[data-testid="panel-back-home-btn"]');
    await page.waitForSelector('[data-testid="pc-lobby-panel"]');
    await page.click('[data-testid="pc-nav-upload"]');
    await page.waitForSelector('[data-testid="upload-panel"]');
    await page.setInputFiles('[data-testid="upload-file-input"]', [mediumBPath]);
    await page.fill('[data-testid="upload-title-input"]', 'FIFO 트리거 묶음');
    await page.click('[data-testid="upload-submit-btn"]');
    await page.waitForSelector('[data-testid="alert-dialog"]');
    assert.match(
      await page.locator('[data-testid="alert-dialog"]').innerText(),
      /용량 상한을 넘어 묶음 2개, [\d.]+ KB가 삭제됩니다/,
    );
    await verifyRenderedChecks(page, 'pc-1280-eviction');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-eviction.png') });
    await page.click('[data-testid="alert-confirm-btn"]');
    await waitForUploadDone(page, 'FIFO 트리거 묶음');

    // Back home and re-upload sample image bundle (160KB + ~2KB <= 256KB, uploads directly without FIFO)
    await page.click('[data-testid="panel-back-home-btn"]');
    await page.waitForSelector('[data-testid="pc-lobby-panel"]');
    await page.click('[data-testid="pc-nav-upload"]');
    await page.waitForSelector('[data-testid="upload-panel"]');
    await page.setInputFiles('[data-testid="upload-file-input"]', [pngPath, txtPath, svgPath]);
    await page.fill('[data-testid="upload-title-input"]', '다운로드 검수 묶음');
    await page.fill('[data-testid="upload-tag-input"]', '#검수');
    await page.press('[data-testid="upload-tag-input"]', 'Enter');
    await page.fill('[data-testid="upload-tag-input"]', '바다');
    await page.click('[data-testid="upload-tag-add-btn"]');
    assert.equal(
      await page.locator('[data-testid="upload-tag-list"]').innerText().then((text) => text.replace(/\s/g, '')),
      '#검수#바다',
      'Added tags must be listed as chips',
    );
    await verifyRenderedChecks(page, 'pc-1280-upload-tags');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-upload-tags.png') });
    await page.click('[data-testid="upload-submit-btn"]');
    await waitForUploadDone(page, '다운로드 검수 묶음');
    await page.waitForSelector('img');
    await verifyRenderedChecks(page, 'pc-1280-download');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-download.png') });

    // Image Lightbox preview
    const previewBtn = page.locator('[data-testid^="file-preview-btn-"]').first();
    await previewBtn.click();
    await page.waitForSelector('[data-testid="lightbox-modal"]');
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid="lightbox-image"]');
      return img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0;
    });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-lightbox.png') });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="lightbox-modal"]', { state: 'detached' });

    // Individual download + Save All Originals + ZIP download
    const firstFileDownloadPromise = page.waitForEvent('download');
    await page.locator('[data-testid^="file-download-link-"]').first().click();
    const firstFileDownload = await firstFileDownloadPromise;
    assert.ok(firstFileDownload.suggestedFilename().length > 0);

    const saveAllDownloads = [];
    const onSaveAllDownload = (dl) => saveAllDownloads.push(dl.suggestedFilename());
    page.on('download', onSaveAllDownload);
    await page.locator('[data-testid^="bundle-save-all-btn-"]').first().click();
    await page.waitForTimeout(900);
    page.off('download', onSaveAllDownload);
    assert.ok(saveAllDownloads.length >= 2, `Save All expected >= 2 downloads, got ${saveAllDownloads.length}`);

    const zipDownloadPromise = page.waitForEvent('download');
    await page.locator('[data-testid^="bundle-zip-link-"]').first().click();
    const zipDownload = await zipDownloadPromise;
    assert.ok(zipDownload.suggestedFilename().endsWith('.zip'));

    // The list now holds '다운로드 검수 묶음' (tagged) and 'FIFO 트리거 묶음'.
    const cards = page.locator('[data-testid^="bundle-card-"]');
    const waitForCards = (count) =>
      page.waitForFunction(
        (expected) => document.querySelectorAll('[data-testid^="bundle-card-"]').length === expected,
        count,
      );
    await waitForCards(2);

    // Search by text, then by a suggested tag
    await page.fill('[data-testid="download-search-input"]', 'fifo');
    await waitForCards(1);
    assert.match(await cards.first().innerText(), /FIFO 트리거 묶음/);
    await page.fill('[data-testid="download-search-input"]', '없는 묶음');
    await page.waitForSelector('[data-testid="download-no-results"]');
    await verifyRenderedChecks(page, 'pc-1280-no-results');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-no-results.png') });
    await page.click('[data-testid="search-reset-btn"]');
    await waitForCards(2);

    await page.click('[data-testid="search-category-btn"]');
    await page.click('[data-testid="search-category-tag"]');
    await page.click('[data-testid="download-search-input"]');
    await page.waitForSelector('[data-testid="search-suggest-menu"]');
    await verifyRenderedChecks(page, 'pc-1280-tag-suggest');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-tag-suggest.png') });
    await page.click('[data-testid="search-suggest-검수"]');
    await waitForCards(1);
    assert.match(await cards.first().innerText(), /다운로드 검수 묶음/);

    // Bookmark it, show bookmarks only, and go back to the whole list
    await page.locator('[data-testid^="bundle-bookmark-btn-"]').first().click();
    await page.waitForSelector('[data-testid^="bundle-bookmark-btn-"][aria-pressed="true"]');
    await page.click('[data-testid="search-clear-btn"]');
    await waitForCards(2);
    await page.click('[data-testid="bookmark-filter-btn"]');
    await waitForCards(1);
    await verifyRenderedChecks(page, 'pc-1280-bookmarks');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-bookmarks.png') });

    // Verify browser back from edit screen returns to download preserving bookmark filter
    await page.locator('[data-testid^="bundle-more-btn-"]').first().click();
    await page.locator('[data-testid^="bundle-edit-btn-"]').first().click();
    await page.waitForSelector('[data-testid="bundle-edit-panel"]');
    await page.goBack();
    await page.waitForSelector('[data-testid="download-panel"]');
    assert.equal(
      await page.getAttribute('[data-testid="bookmark-filter-btn"]', 'aria-pressed'),
      'true',
      'Bookmark filter must remain active after browser back from bundle edit',
    );

    // Edit bookmarked bundle (title, tag, mark file for delete then undo, add new file, save) while preserving bookmark filter
    await page.locator('[data-testid^="bundle-more-btn-"]').first().click();
    await page.locator('[data-testid^="bundle-edit-btn-"]').first().click();
    await page.waitForSelector('[data-testid="bundle-edit-panel"]');
    await page.locator('[data-testid^="edit-remove-existing-btn-"]').first().click();
    await page.waitForSelector('[data-testid="edit-removed-count"]');
    await page.locator('[data-testid^="edit-restore-btn-"]').first().click();
    await page.fill('[data-testid="edit-title-input"]', '다운로드 검수 묶음 수정');
    await page.fill('[data-testid="edit-tag-input"]', '수정완료');
    await page.setInputFiles('[data-testid="edit-file-input"]', [zeroPath]);
    await verifyRenderedChecks(page, 'pc-1280-edit');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-edit.png') });
    await page.click('[data-testid="edit-submit-btn"]');
    await page.waitForSelector('[data-testid="download-panel"]');
    await waitForCards(1);
    assert.match(await cards.first().innerText(), /다운로드 검수 묶음 수정/);
    assert.match(await cards.first().innerText(), /#수정완료/);
    assert.equal(
      await page.getAttribute('[data-testid="bookmark-filter-btn"]', 'aria-pressed'),
      'true',
      'Bookmark filter must remain active after returning from bundle edit',
    );

    await page.click('[data-testid="bookmark-filter-btn"]');
    await waitForCards(2);

    // Delete mode: cancel once, then delete everything that is picked
    await page.click('[data-testid="bulk-delete-mode-btn"]');
    await page.waitForSelector('[data-testid="bundle-delete-bar"]');
    assert.equal(await page.isDisabled('[data-testid="bulk-delete-confirm-btn"]'), true);
    assert.equal(await page.locator('[data-testid^="bundle-actions-"]').count(), 0);
    await page.click('[data-testid="delete-mode-cancel-btn"]');
    await page.waitForSelector('[data-testid="bundle-delete-bar"]', { state: 'detached' });

    await page.click('[data-testid="bulk-delete-mode-btn"]');
    await page.click('[data-testid="select-all-btn"]');
    await page.waitForSelector('[data-testid="delete-bookmark-note"]');
    assert.equal(
      (await page.locator('[data-testid="bulk-delete-confirm-btn"]').innerText()).trim(),
      '2개 삭제 확인',
    );
    // Only the bundle without a bookmark goes. The other one stays for the mobile screens.
    await page.locator('[data-testid^="bundle-card-"]', { hasText: '다운로드 검수 묶음' }).click();
    await page.waitForSelector('[data-testid="delete-bookmark-note"]', { state: 'detached' });
    await verifyRenderedChecks(page, 'pc-1280-delete-mode');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-delete-mode.png') });
    await page.click('[data-testid="bulk-delete-confirm-btn"]');
    await page.waitForSelector('[data-testid="bundle-delete-bar"]', { state: 'detached' });
    await waitForCards(1);
    assert.match(await cards.first().innerText(), /다운로드 검수 묶음/);

    // Go home -> Devices Panel
    await page.click('[data-testid="panel-back-home-btn"]');
    await page.click('[data-testid="pc-nav-devices"]');
    await page.waitForSelector('[data-testid="devices-panel"]');
    await verifyRenderedChecks(page, 'pc-1280-devices');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-devices.png') });

    // Approve device1, revoke device2, delete device2
    await page.click(`[data-testid="device-approve-btn-${device1.id}"]`);
    await page.waitForTimeout(150);
    await page.click(`[data-testid="device-revoke-btn-${device2.id}"]`);
    await page.waitForTimeout(150);
    await page.click(`[data-testid="device-delete-btn-${device2.id}"]`);
    await page.click(`[data-testid="device-delete-confirm-btn-${device2.id}"]`);
    await page.waitForSelector(`[data-testid="device-card-${device2.id}"]`, { state: 'detached' });
    await page.click('[data-testid="panel-back-home-btn"]');

    // Settings: add a storage, use it, move a bundle there and delete it again
    await page.click('[data-testid="pc-nav-settings"]');
    await page.click('[data-testid="storage-add-btn"]');
    await page.fill('[data-testid="storage-name-input"]', '업무');
    await page.fill('[data-testid="storage-gb-input"]', '1');
    await page.click('[data-testid="storage-save-btn"]');
    await page.waitForSelector('[data-testid^="storage-delete-"] >> nth=1');
    await verifyRenderedChecks(page, 'pc-1280-settings');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-settings.png') });

    await page.click('[data-testid="panel-back-home-btn"]');
    await page.click('[data-testid="pc-storage-gauge"]');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-storage-menu.png') });
    await page.click('[role="option"]:has-text("업무")');
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="pc-storage-gauge"]').textContent.includes('업무'),
    );
    await page.click('[data-testid="pc-nav-download"]');
    await page.waitForSelector('[data-testid="download-empty"]');
    // Only this screen goes back to the first storage.
    await page.click('[data-testid="storage-title-btn"]');
    await page.click('[role="option"]:has-text("기본")');
    await waitForCards(1);
    await page.locator('[data-testid^="bundle-more-btn-"]').first().click();
    await page.locator('[data-testid^="bundle-edit-btn-"]').first().click();
    await page.click('[data-testid="storage-title-btn"]');
    await page.click('[role="option"]:has-text("업무")');
    await verifyRenderedChecks(page, 'pc-1280-move');
    await page.click('[data-testid="edit-submit-btn"]');
    await page.waitForSelector('[data-testid="download-empty"]');
    await page.click('[data-testid="panel-back-home-btn"]');
    await page.click('[data-testid="pc-nav-download"]');
    await waitForCards(1);
    await page.locator('[data-testid^="bundle-more-btn-"]').first().click();
    await page.locator('[data-testid^="bundle-edit-btn-"]').first().click();
    await page.click('[data-testid="storage-title-btn"]');
    await page.click('[role="option"]:has-text("기본")');
    await page.click('[data-testid="edit-submit-btn"]');
    await page.waitForSelector('[data-testid="download-empty"]');
    await page.click('[data-testid="panel-back-home-btn"]');
    await page.click('[data-testid="pc-nav-settings"]');
    await page.locator('[data-testid^="storage-delete-"]').last().click();
    await page.click('[data-testid="alert-confirm-btn"]');
    await page.waitForSelector('[data-testid^="storage-delete-"]', { state: 'detached' });
    await page.click('[data-testid="panel-back-home-btn"]');

    // Shares: enter a domain, make a link, download through it, and close it again
    await page.click('[data-testid="pc-nav-settings"]');
    await page.click('[data-testid="share-address-custom"]');
    await page.fill('[data-testid="share-address-input"]', 'https://files.example.com/share/');
    await page.click('[data-testid="share-address-save"]');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="share-address-status"]')?.textContent === '연결됨',
    );
    await verifyRenderedChecks(page, 'pc-1280-share-address');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-share-address.png') });
    await page.click('[data-testid="panel-back-home-btn"]');
    await page.click('[data-testid="pc-nav-download"]');
    await waitForCards(1);
    // Bundle direct transfer via more menu -> enters Step 2 with bundle files pre-populated, sends without deleting bundle, returns to download
    await page.locator('[data-testid^="bundle-more-btn-"]').first().click();
    await page.locator('[data-testid^="bundle-direct-btn-"]').first().click();
    await page.waitForSelector('[data-testid="direct-slide-track"].step-2');
    await page.click('[data-testid="direct-prev-step-btn"]');
    await page.waitForSelector('[data-testid="direct-slide-track"].step-1');
    assert.ok((await page.locator('[data-testid^="direct-bundle-file-block-"]').count()) >= 1);
    await page.click('[data-testid="direct-next-step-btn"]');
    await page.waitForSelector('[data-testid="direct-send-btn"]:not([disabled])');
    await page.click('[data-testid="direct-send-btn"]');
    await page.waitForSelector('[data-testid="direct-success-view"]');
    await page.click('[data-testid="direct-success-confirm-btn"]');
    await page.waitForSelector('[data-testid="download-panel"]');
    await waitForCards(1);

    await page.locator('[data-testid^="bundle-more-btn-"]').first().click();
    await page.locator('[data-testid^="bundle-share-btn-"]').first().click();
    await page.click('[data-testid="share-count-5"]');
    await page.click('[data-testid="share-pass-toggle"]');
    await page.fill('[data-testid="share-pass-input"]', '열려라');
    await verifyRenderedChecks(page, 'pc-1280-share-form');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-share-form.png') });
    await page.click('[data-testid="share-submit-btn"]');
    const shareUrl = (await page.locator('[data-testid="share-url"]').innerText()).trim();
    assert.match(shareUrl, /^https:\/\/files\.example\.com\/share\/[A-Za-z0-9]+$/);
    await page.click('[data-testid="share-close-btn"]');

    const visitorContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      acceptDownloads: true,
    });
    const visitor = await visitorContext.newPage();
    visitor.on('pageerror', (err) => pageErrors.push(`Share pageerror: ${err.message}`));
    visitor.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`Share console.error: ${msg.text()}`);
    });
    visitor.on('response', (res) => {
      if (res.status() >= 400) unexpectedResponses.push(`Share ${res.status()} ${res.url()}`);
    });
    const visitUrl = `${externalAddress}${new URL(shareUrl).pathname}`;
    await visitor.goto(visitUrl, { waitUntil: 'networkidle' });
    await visitor.waitForSelector('[data-testid="public-locked"]');
    assert.equal(await visitor.title(), 'ARIELDROP');
    assert.doesNotMatch(await visitor.content(), /검수 묶음/, 'A locked link must not name its bundle');
    await verifyRenderedChecks(visitor, 'mobile-390-share-locked');
    await visitor.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-share-locked.png') });
    await visitor.fill('[data-testid="public-password"]', '열려라');
    await visitor.click('[data-testid="public-unlock"]');
    await visitor.waitForSelector('[data-testid="public-open"]');
    assert.match(await visitor.locator('[data-testid="public-open"]').innerText(), /다운로드 검수 묶음 수정/);
    const sharedDownloadPromise = visitor.waitForEvent('download');
    await visitor.click('[data-testid="public-download"]');
    const sharedDownload = await sharedDownloadPromise;
    assert.ok(sharedDownload.suggestedFilename().endsWith('.zip'));
    assert.ok((await fs.stat(await sharedDownload.path())).size > 0);
    assert.equal(await visitor.locator('[data-testid="public-remaining"]').innerText(), '4회');
    await verifyRenderedChecks(visitor, 'mobile-390-share-open');
    await visitor.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-share-open.png') });

    await page.click('[data-testid="panel-back-home-btn"]');
    await page.click('[data-testid="pc-nav-transfers"]');
    await page.waitForSelector('[data-testid^="share-card-"]');
    assert.match(await page.locator('[data-testid^="share-card-"]').innerText(), /4 \/ 5회/);
    await verifyRenderedChecks(page, 'pc-1280-transfers');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1280-transfers.png') });
    await page.locator('[data-testid^="share-revoke-"]').click();
    await page.click('[data-testid="alert-confirm-btn"]');
    await page.waitForSelector('[data-testid="shares-empty"]');
    await visitor.reload({ waitUntil: 'networkidle' });
    await visitor.waitForSelector('[data-testid="public-closed"]');
    await visitor.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-share-closed.png') });
    await visitorContext.close();
    await page.click('[data-testid="panel-back-home-btn"]');

    // A bundle from elsewhere, which no browser has seen yet
    const otherUpload = new FormData();
    otherUpload.append('files', new Blob(['elsewhere']), 'elsewhere.txt');
    await fetch(`${internalAddress}/api/v1/bundles`, { method: 'POST', body: otherUpload });

    // Re-register a pending device so mobile lobby shows pending badge too
    await registerSampleDevice(externalAddress, 'Galaxy S25 Ultra', 'SM-S938N');

    // 2. PC 1024x768 layout and DOM coordinate check
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid="pc-download-badge"]');
    assert.equal(await page.textContent('[data-testid="pc-download-badge"]'), '1');
    const pc1024Metrics = await page.evaluate(() => {
      const bubble = document.querySelector('[data-testid="pc-speech-bubble"]').getBoundingClientRect();
      const standing = document.querySelector('[data-testid="pc-ariel-standing-btn"] img').getBoundingClientRect();
      const downloadBtn = document.querySelector('[data-testid="pc-nav-download"]').getBoundingClientRect();
      const downloadBadge = document.querySelector('[data-testid="pc-download-badge"]').getBoundingClientRect();
      return { bubble, standing, downloadBtn, downloadBadge };
    });
    assert.ok(
      pc1024Metrics.bubble.bottom <= pc1024Metrics.standing.top + 36,
      'PC 1024x768: speech bubble must not overlap Ariel standing sprite',
    );
    assert.ok(
      pc1024Metrics.downloadBadge.right >= pc1024Metrics.downloadBtn.right - 16 &&
        pc1024Metrics.downloadBadge.top <= pc1024Metrics.downloadBtn.top + 16,
      'PC 1024x768: download badge must align cleanly at top-right corner',
    );
    await verifyRenderedChecks(page, 'pc-1024-lobby');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'pc-1024-lobby.png') });
    await pcContext.close();

    // 3. Mobile 390x844 layout & portrait dock check
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const mPage = await mobileContext.newPage();
    mPage.on('pageerror', (err) => pageErrors.push(`Mobile pageerror: ${err.message}`));
    mPage.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(`Mobile console.error: ${msg.text()}`);
    });
    mPage.on('response', (res) => {
      if (res.status() >= 500 || (res.status() === 404 && !res.url().includes('/thumb'))) {
        unexpectedResponses.push(`Mobile ${res.status()} ${res.url()}`);
      }
    });

    await mPage.goto(internalAddress, { waitUntil: 'networkidle' });
    await mPage.waitForSelector('[data-testid="mobile-download-badge"]');
    assert.equal(await mPage.textContent('[data-testid="mobile-download-badge"]'), '2');

    const mobileLobbyMetrics = await mPage.evaluate(() => {
      const privateBadge = document.querySelector('[data-testid="mobile-private-badge"]').getBoundingClientRect();
      const gauge = document.querySelector('[data-testid="mobile-storage-gauge"]').getBoundingClientRect();
      const upload = document.querySelector('[data-testid="mobile-nav-upload"]').getBoundingClientRect();
      const download = document.querySelector('[data-testid="mobile-nav-download"]').getBoundingClientRect();
      const dlBadge = document.querySelector('[data-testid="mobile-download-badge"]').getBoundingClientRect();
      const bubble = document.querySelector('[data-testid="mobile-lobby-bubble"]').getBoundingClientRect();
      const standing = document.querySelector('[data-testid="mobile-ariel-standing-btn"]').getBoundingClientRect();
      return { privateBadge, gauge, upload, download, dlBadge, bubble, standing };
    });

    assert.ok(
      mobileLobbyMetrics.privateBadge.right <= mobileLobbyMetrics.gauge.left,
      'Mobile lobby: Private badge must be left of storage gauge',
    );
    assert.ok(
      Math.abs(mobileLobbyMetrics.upload.top - mobileLobbyMetrics.download.top) < 4 &&
        mobileLobbyMetrics.upload.left < mobileLobbyMetrics.download.left,
      'Mobile lobby: Upload and Download must be 2 columns at top',
    );
    assert.ok(
      mobileLobbyMetrics.dlBadge.right >= mobileLobbyMetrics.download.right - 12 &&
        mobileLobbyMetrics.dlBadge.top <= mobileLobbyMetrics.download.top + 12,
      'Mobile download badge must overlap top-right corner',
    );
    assert.ok(mobileLobbyMetrics.bubble.width >= 144, 'Mobile speech bubble min-width >= 144px');
    assert.ok(
      mobileLobbyMetrics.standing.top >= mobileLobbyMetrics.upload.bottom,
      'Mobile standing sprite must sit below top 2-column menu without overlap',
    );

    await verifyRenderedChecks(mPage, 'mobile-390-lobby');
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-lobby.png') });

    // Mobile Sub-screens + Circular Portrait Dock check (and verify portrait tap cycles expressions)
    await mPage.click('[data-testid="mobile-nav-download"]');
    await mPage.waitForSelector('[data-testid="mobile-portrait-dock"]');
    const dockMetrics = await mPage.evaluate(() => {
      const btn = document.querySelector('[data-testid="mobile-portrait-btn"]');
      const rect = btn.getBoundingClientRect();
      const style = getComputedStyle(btn);
      const bubbleRect = document.querySelector('[data-testid="mobile-dock-bubble"]').getBoundingClientRect();
      return {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        overflow: style.overflow,
        borderRadius: style.borderRadius,
        childCount: btn.children.length,
        bubbleLeft: bubbleRect.left,
        portraitRight: rect.right,
      };
    });
    assert.equal(dockMetrics.width, 58, 'Portrait frame width must be 58px');
    assert.equal(dockMetrics.height, 58, 'Portrait frame height must be 58px');
    assert.equal(dockMetrics.overflow, 'hidden', 'Portrait frame must clip overflow');
    assert.equal(dockMetrics.childCount, 1, 'Portrait frame must only have image, no mini badges');
    assert.ok(dockMetrics.bubbleLeft > dockMetrics.portraitRight, 'Dock bubble must sit right of portrait');

    const beforePortraitText = await mPage.locator('[data-testid="mobile-dock-bubble"] p').textContent();
    await mPage.click('[data-testid="mobile-portrait-btn"]');
    const afterPortraitText = await mPage.locator('[data-testid="mobile-dock-bubble"] p').textContent();
    assert.notEqual(afterPortraitText, beforePortraitText, 'Tapping mobile portrait must cycle dialogue');

    await mPage.waitForSelector('[data-testid^="bundle-card-"]');
    await verifyRenderedChecks(mPage, 'mobile-390-download');
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-download.png') });

    await mPage.click('[data-testid="bulk-delete-mode-btn"]');
    await mPage.click('[data-testid="select-all-btn"]');
    await mPage.waitForSelector('[data-testid="delete-bookmark-note"]');
    await verifyRenderedChecks(mPage, 'mobile-390-delete-mode');
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-delete-mode.png') });
    await mPage.click('[data-testid="delete-mode-cancel-btn"]');

    await mPage.click('[data-testid="panel-back-home-btn"]');
    await mPage.click('[data-testid="mobile-nav-upload"]');
    await mPage.waitForSelector('[data-testid="upload-panel"]');
    await verifyRenderedChecks(mPage, 'mobile-390-upload');
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-upload.png') });

    await mPage.click('[data-testid="panel-back-home-btn"]');
    await mPage.waitForSelector('[data-testid="mobile-download-badge"]', { state: 'detached' });
    await mPage.click('[data-testid="mobile-nav-settings"]');
    await mPage.waitForSelector('[data-testid="storage-server"]');
    await verifyRenderedChecks(mPage, 'mobile-390-settings');
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-settings.png') });

    await mPage.click('[data-testid="panel-back-home-btn"]');
    await mPage.click('[data-testid="mobile-nav-transfers"]');
    await mPage.waitForSelector('[data-testid="shares-empty"]');
    await verifyRenderedChecks(mPage, 'mobile-390-transfers');
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-transfers.png') });

    await mPage.click('[data-testid="panel-back-home-btn"]');
    await mPage.click('[data-testid="mobile-header-devices-btn"]');
    await mPage.waitForSelector('[data-testid="devices-panel"]');
    await verifyRenderedChecks(mPage, 'mobile-390-devices');
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-devices.png') });

    await mPage.click('[data-testid="panel-back-home-btn"]');
    await mPage.click('[data-testid="mobile-nav-direct"]');
    await mPage.waitForSelector('[data-testid="direct-panel-mobile"]');
    await mPage.click('[data-testid="direct-next-step-btn"]');
    await mPage.waitForSelector(`[data-testid="direct-target-${device1.id}"]`);
    await verifyRenderedChecks(mPage, 'mobile-390-direct');
    await mPage.screenshot({ path: path.join(SCREENSHOT_DIR, 'mobile-390-direct.png') });

    await mobileContext.close();

    assert.deepEqual(pageErrors, [], `Page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join('; ')}`);
    assert.deepEqual(unexpectedResponses, [], `Unexpected HTTP errors: ${unexpectedResponses.join('; ')}`);

    console.log('E2E_ALL_PASSED', { screenshots: SCREENSHOT_DIR });
  } finally {
    if (browser) await browser.close();
    await server.stop();
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
