// Drives the real app on Linux against the real backend. Started by scripts/test-desktop.sh.
// usage: node desktop/smoke/local.mjs <app built with `smoke`> <out dir>
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [APP, OUT] = process.argv.slice(2);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'ariel-local-'));
const HOME = path.join(WORK, 'home');
const SCRIPTS = path.join(WORK, 'tmp', 'ariel-smoke');
const OPENED = path.join(WORK, 'opened');
const OTHER = path.join(WORK, '다른 폴더');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

async function until(what, check, seconds = 20) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try {
      const result = await check();
      if (result) return result;
    } catch (err) {
      last = err;
    }
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
}

let lastScript = 0;
/** Runs the body of an async function in the page of the app. */
async function inPage(body) {
  lastScript += 1;
  const file = path.join(SCRIPTS, `s${lastScript}`);
  fs.writeFileSync(`${file}.tmp`, body);
  fs.renameSync(`${file}.tmp`, `${file}.js`);
  await until('the page', () => fs.existsSync(`${file}.out`));
  const { ok, value } = JSON.parse(fs.readFileSync(`${file}.out`, 'utf8'));
  if (!ok) throw new Error(value);
  return value;
}
const command = (name, args = {}) =>
  inPage(`return window.__TAURI_INTERNALS__.invoke(${JSON.stringify(name)}, ${JSON.stringify(args)})`);
const state = () => command('get_state');
const text = () => inPage('return document.body.innerText');
const click = (selector) =>
  inPage(`const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('nothing to click: ' + ${JSON.stringify(selector)}); el.click();`);
const clickText = (label) =>
  inPage(`const el = [...document.querySelectorAll('button, a')].find((b) => b.textContent.trim() === ${JSON.stringify(label)});
    if (!el || el.disabled) throw new Error('no button: ' + ${JSON.stringify(label)}); el.click();`);
const fill = (label, value) =>
  inPage(`const el = document.querySelector('[aria-label="${label}"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));`);
const screenshot = (name) =>
  execFileSync('import-im6.q16', ['-window', 'root', path.join(OUT, `${name}.png`)]);

const failures = [];
async function step(name, run) {
  const start = Date.now();
  try {
    await run();
    console.log(`ok   ${((Date.now() - start) / 1000).toFixed(1)}s ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL ${name}\n     ${err.message}`);
    screenshot(`failed-${failures.length}`);
  }
}

async function startBackend() {
  const server = path.join(HERE, '../src-tauri/core/tests/server.mjs');
  const child = spawn(process.execPath, [server, path.join(WORK, 'server')], { stdio: ['pipe', 'pipe', 'inherit'] });
  const line = await new Promise((resolve) => createInterface({ input: child.stdout }).once('line', resolve));
  return { child, ...JSON.parse(line) };
}

/** Starts the app with a home of its own. Folders it opens are written down instead. */
function startApp() {
  const bin = path.join(WORK, 'bin');
  for (const folder of [path.join(HOME, '.config'), path.join(HOME, 'Downloads'), SCRIPTS, bin, OTHER]) {
    fs.mkdirSync(folder, { recursive: true });
  }
  fs.writeFileSync(path.join(HOME, '.config/user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n');
  fs.writeFileSync(path.join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> "${OPENED}"\n`, { mode: 0o755 });
  const log = fs.openSync(path.join(OUT, 'app.log'), 'w');
  const env = {
    ...process.env,
    HOME,
    TMPDIR: path.join(WORK, 'tmp'),
    PATH: `${bin}:${process.env.PATH}`,
    XDG_CONFIG_HOME: path.join(HOME, '.config'),
    XDG_DATA_HOME: path.join(HOME, '.local/share'),
    WEBKIT_DISABLE_COMPOSITING_MODE: '1',
  };
  return spawn(APP, [], { env, stdio: ['ignore', log, log] });
}

const backend = await startBackend();
const app = startApp();
const api = async (url, init) => (await fetch(`${backend.internal}${url}`, init)).json();
const picture = fs.readFileSync(path.join(HERE, '../src-tauri/icons/128x128.png'));
const big = crypto.randomBytes(40 * 1024 * 1024);
const home = () => click('[data-testid=panel-back-home-btn]');
/** Answers the next question for a place to save. Without a folder the dialog is closed. */
const choose = (folder) => command('smoke_answer', { folder });
const finished = (kind) =>
  until(`the end of the download (${kind})`, async () => {
    const last = (await state()).downloads.at(-1);
    return last?.kind === kind && !last.running && last;
  });
const start = Date.now();

await step('register and get approved', async () => {
  await until('the first screen', async () => (await text()).includes('먼저 연결할 서버 주소를 입력하세요'), 60);
  await fill('서버 주소', backend.external);
  await clickText('기기 등록');
  await until('the registration', async () => (await state()).status === 'PENDING');
  const [device] = (await api('/api/v1/admin/devices')).items;
  await api(`/api/v1/admin/devices/${device.id}/approve`, { method: 'POST' });
  await until('the approval', async () => (await state()).status === 'APPROVED');
});

await step('upload files from disk', async () => {
  const files = { '여행 사진.png': picture, '큰 파일.bin': big };
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(WORK, name), content);
  await home();
  await click('[data-testid=pc-nav-upload]');
  await command('smoke_drop', { paths: Object.keys(files).map((name) => path.join(WORK, name)) });
  await until('the files', () => inPage(`return !document.querySelector('[data-testid=upload-submit-btn]').disabled`));
  await click('[data-testid=upload-submit-btn]');
  const bundle = await until('the upload', async () => (await api('/api/v1/bundles')).items[0]);
  const hashes = Object.fromEntries(bundle.files.map((file) => [file.originalName, file.sha256]));
  assert.deepEqual(hashes, { '여행 사진.png': sha256(picture), '큰 파일.bin': sha256(big) });
});

await step('save a file into another folder and tell where it is', async () => {
  await home();
  await click('[data-testid=pc-nav-download]');
  await until('the bundle', async () => (await text()).includes('ZIP으로 다운로드'));
  await choose(OTHER);
  await click('[aria-label="여행 사진.png 다운로드"]');
  const { location } = await finished('file');
  assert.equal(sha256(fs.readFileSync(path.join(OTHER, '여행 사진.png'))), sha256(picture));
  await until('the place on the screen', async () => (await text()).includes(location));
  screenshot('saved');
});

await step('download nothing when the dialog is closed', async () => {
  const before = JSON.stringify((await state()).downloads);
  await choose(null);
  await clickText('ZIP으로 다운로드');
  await sleep(500);
  assert.equal(JSON.stringify((await state()).downloads), before);
});

await step('save all files into one folder and open it', async () => {
  await choose(OTHER);
  await clickText('한 번에 다운로드');
  assert.equal((await finished('all')).savedCount, 2);
  assert.equal(sha256(fs.readFileSync(path.join(OTHER, '큰 파일.bin'))), sha256(big));
  assert.ok(!fs.readdirSync(OTHER).some((name) => name.endsWith('.part')));
  await clickText('폴더 열기');
  await until('the opened folder', () => fs.readFileSync(OPENED, 'utf8').trim() === OTHER);
});

await step('save a bundle as ZIP', async () => {
  await choose(OTHER);
  await clickText('ZIP으로 다운로드');
  const { name, moved } = await finished('zip');
  assert.equal(fs.statSync(path.join(OTHER, name)).size, moved);
});

await step('receive a direct transfer', async () => {
  const [device] = (await api('/api/v1/admin/devices')).items;
  const form = new FormData();
  form.append('targetDeviceId', device.id);
  form.append('files', new Blob(['hello']), '직접.txt');
  await api('/api/v1/direct-transfers', { method: 'POST', body: form });
  const [transfer] = await until('the request', async () => {
    const { pending } = await state();
    return pending.length === 1 && pending;
  });
  await command('accept_transfer', { id: transfer.id });
  assert.equal(fs.readFileSync(path.join(HOME, 'Downloads/ArielDrop/직접.txt'), 'utf8'), 'hello');
});

const seconds = ((Date.now() - start) / 1000).toFixed(1);
console.log(failures.length > 0 ? `failed: ${failures.join(', ')}` : `all steps passed in ${seconds}s`);
app.kill();
backend.child.kill();
await sleep(300);
fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(failures.length > 0 ? 1 : 0);
