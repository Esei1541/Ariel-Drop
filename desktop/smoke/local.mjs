// Drives the real app on Linux against the real backend. Started by scripts/test-desktop.sh.
// usage: node desktop/smoke/local.mjs <app built with `smoke`> <out dir>
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [APP, OUT] = process.argv.slice(2);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'ariel-local-'));
const HOME = path.join(WORK, 'home');
const SCRIPTS = path.join(WORK, 'tmp', 'ariel-smoke');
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
/** Types into the field a selector names, replacing what it held. */
const typeInto = (selector, value) =>
  inPage(`const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error('nothing to type into: ' + ${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));`);
/** Types into the tag search letter by letter, as its pills and texts share one editable line. */
const typeTagSearch = (value) =>
  inPage(`const el = document.querySelector('[data-testid=download-search-input]');
    if (!el?.isContentEditable) throw new Error('no tag search to type into');
    el.focus();
    for (const letter of ${JSON.stringify(value)}) document.execCommand('insertText', false, letter);`);
/** Tags of the pills in the tag search. */
const searchPills = () =>
  inPage(`return [...document.querySelectorAll('[data-testid=download-search-input] .search-tag-pill')].map((el) => el.dataset.tag)`);
const chooseSearchCategory = async (category) => {
  await click('[data-testid=search-category-btn]');
  await click(`[data-testid=search-category-${category}]`);
};
/** Titles of the bundles the download screen shows. */
const shownTitles = () =>
  inPage(`return [...document.querySelectorAll('[data-testid^=bundle-card-] .bundle-title')].map((el) => el.textContent)`);
/** Presses Ctrl+V as a keyboard does: the paste event follows unless the page takes the key over. */
const pressPaste = () =>
  inPage(`const target = document.activeElement ?? document.body;
    const init = { bubbles: true, cancelable: true };
    if (target.dispatchEvent(new KeyboardEvent('keydown', { ...init, key: 'v', code: 'KeyV', ctrlKey: true }))) {
      target.dispatchEvent(new ClipboardEvent('paste', init));
    }`);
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

const APP_ENV = {
  ...process.env,
  HOME,
  TMPDIR: path.join(WORK, 'tmp'),
  XDG_CONFIG_HOME: path.join(HOME, '.config'),
  XDG_DATA_HOME: path.join(HOME, '.local/share'),
  WEBKIT_DISABLE_COMPOSITING_MODE: '1',
};

/** Starts the app with a home of its own. */
function startApp() {
  for (const folder of [path.join(HOME, '.config'), path.join(HOME, 'Downloads'), SCRIPTS, OTHER]) {
    fs.mkdirSync(folder, { recursive: true });
  }
  fs.writeFileSync(path.join(HOME, '.config/user-dirs.dirs'), 'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n');
  const log = fs.openSync(path.join(OUT, 'app.log'), 'w');
  return spawn(APP, [], { env: APP_ENV, stdio: ['ignore', log, log] });
}

async function startProxy(upstreamUrl) {
  const { hostname, port } = new URL(upstreamUrl);
  const sockets = new Set();
  /** Path and range of every request that reached the backend through here. */
  const requests = [];
  let blocked = false;
  const server = net.createServer((client) => {
    if (blocked) {
      client.destroy();
      return;
    }
    const upstream = net.connect(Number(port), hostname);
    sockets.add(client);
    sockets.add(upstream);
    const drop = () => {
      sockets.delete(client);
      sockets.delete(upstream);
      client.destroy();
      upstream.destroy();
    };
    // The app writes the head of a request in one go.
    client.on('data', (data) => {
      const [, target] = /^[A-Z]+ (\S+) HTTP\/1\.1\r\n/.exec(data.subarray(0, 2048).toString('latin1')) ?? [];
      if (!target) return;
      const [head] = data.toString('latin1').split('\r\n\r\n', 1);
      requests.push({ path: target, range: /^range: (.+)$/im.exec(head)?.[1].trim() ?? null });
    });
    client.on('error', drop);
    upstream.on('error', drop);
    client.on('close', drop);
    upstream.on('close', drop);
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    url: `http://127.0.0.1:${addr.port}`,
    /** Ranges the backend was asked for of one path. */
    rangesOf: (path) => requests.filter((request) => request.path === path).map(({ range }) => range),
    cut() {
      blocked = true;
      for (const s of [...sockets]) s.destroy();
      sockets.clear();
    },
    restore() {
      blocked = false;
    },
    close() {
      this.cut();
      server.close();
    },
  };
}

/**
 * Stands in for the login pages of X and Pixiv. The page first tries to reach the app around it and
 * reports what came of that, then it logs in like the real ones: with cookies that scripts cannot read.
 */
async function startLoginPages() {
  const visits = [];
  const server = http.createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url, 'http://127.0.0.1');
    const visit = { pathname, cookies: request.headers.cookie ?? '', probe: searchParams.get('probe') };
    visits.push(visit);
    const loggedIn = {
      '/x/done': ['auth_token=smoke-token-1; HttpOnly; Path=/', 'ct0=smoke-csrf-1; Path=/', 'twid=u%3D42; Path=/'],
      '/pixiv/done': ['PHPSESSID=42_smokesession; HttpOnly; Path=/'],
    }[pathname];
    const visitor = ['ct0=smoke-guest-1; Path=/', 'PHPSESSID=guestsession; HttpOnly; Path=/'];
    response.setHeader('Set-Cookie', loggedIn ?? visitor);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    if (loggedIn) return response.end('<p>done');
    // The window has to stay open for a visitor, who has some of the cookies as well.
    response.end(`<p>login</p><script type="module">
      const attempt = (work) => Promise.resolve().then(work).then((v) => 'reached ' + JSON.stringify(v), () => 'refused');
      const tauri = window.__TAURI_INTERNALS__;
      const probe = [
        await attempt(() => tauri.invoke('get_state')),
        await attempt(() => tauri.invoke('request', { method: 'GET', path: '/api/v1/bundles' })),
        await attempt(async () => {
          const answer = await fetch('ariel://localhost/api/v1/sns/sessions');
          if (!answer.ok) throw new Error(answer.status);
          return answer.status;
        }),
      ];
      await new Promise((resolve) => setTimeout(resolve, 2500));
      location.href = '${pathname}/done?probe=' + encodeURIComponent(probe.join());
    </script>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, visits, close: () => server.close() };
}

const loginPages = await startLoginPages();
APP_ENV.ARIEL_SMOKE_SNS_LOGIN = loginPages.url;
const backend = await startBackend();
const proxy = await startProxy(backend.external);
const app = startApp();
const api = async (url, init) => (await fetch(`${backend.internal}${url}`, init)).json();
const picture = fs.readFileSync(path.join(HERE, '../src-tauri/icons/128x128.png'));
const big = crypto.randomBytes(40 * 1024 * 1024);
const home = () => click('[data-testid=panel-back-home-btn]');
const openUpload = async () => {
  await home();
  await click('[data-testid=pc-nav-upload]');
};
/** Opens a tab of the settings, `general`, `shortcuts` or `server`, from the lobby or any other screen. */
const openSettings = async (tab) => {
  await inPage(`document.querySelector('[data-testid=panel-back-home-btn]')?.click()`);
  await click('[data-testid=pc-nav-settings]');
  const button = `[data-testid=settings-tab-${tab}]`;
  await until('the tabs of the settings', () => inPage(`return document.querySelector('${button}') !== null`));
  await click(button);
  await until(`the tab ${tab}`, () =>
    inPage(`return document.querySelector('${button}').getAttribute('aria-selected') === 'true'`),
  );
};
/** What the shortcuts for the page in the browser do, for the address that page would have. */
const BROWSER_SHORTCUTS = ['smoke_quick_browser_save', 'smoke_quick_browser_send'];
async function pressBrowserShortcut(name, url) {
  await command('smoke_browser_url', { url });
  await command(name);
  return command('smoke_notifications');
}
const { identifier } = JSON.parse(fs.readFileSync(path.join(HERE, '../src-tauri/tauri.conf.json'), 'utf8'));
/** Where the app keeps pasted pictures until the page lets go of them. */
const PASTED = path.join(HOME, '.local/share', identifier, 'clipboard');
/** Uploads the files on the screen and returns them as the server has them, once the download screen opens. */
async function uploadPasted(prefix) {
  await until('the files', () => inPage(`return !document.querySelector('[data-testid=upload-submit-btn]').disabled`));
  await click('[data-testid=upload-submit-btn]');
  const bundle = await until('the upload', async () =>
    (await api('/api/v1/bundles')).items.find(({ files }) => files.some((file) => file.originalName.startsWith(prefix))),
  );
  await until('the download screen after upload', () =>
    inPage(`return document.querySelector('[data-testid=download-panel]') !== null && window.location.pathname === '/download'`),
  );
  return bundle.files;
}
/** Answers the next question for a place to save. Without a folder the dialog is closed. */
const choose = (folder) => command('smoke_answer', { folder });
const finished = (kind) =>
  until(`the end of the download (${kind})`, async () => {
    const last = (await state()).downloads.at(-1);
    return last?.kind === kind && !last.running && last;
  });
const start = Date.now();
/** The backend of the tests answers for this one itself, see `server.mjs`. */
const POST = 'https://bsky.app/profile/artist.example/post/two';

/** Looks at the lobby from the connection screen and comes back. Without an approval none of its buttons work. */
async function checkLobby(locked) {
  await home();
  const buttons = await until('the lobby', () =>
    inPage(`const buttons = [...document.querySelectorAll('[data-testid=pc-lobby-panel] [data-testid^=pc-nav-]')];
      if (${locked}) for (const button of buttons) button.click();
      return buttons.length > 0 && buttons.map((button) =>
        [button.dataset.testid, button.classList.contains('lobby-locked') && button.disabled]);`),
  );
  const names = ['upload', 'download', 'direct', 'transfers', 'settings'];
  assert.deepEqual(buttons, names.map((name) => [`pc-nav-${name}`, locked]));
  await sleep(200);
  assert.equal(await inPage('return window.location.pathname'), '/');
  if (locked) screenshot('lobby-locked');
  await click('[data-testid=desk-status-pill]');
  await until('the connection screen', () =>
    inPage(`return document.querySelector('[data-testid=desk-connection-panel]') !== null`),
  );
}

await step('register and get approved', async () => {
  await until('the first screen', async () => (await text()).includes('먼저 연결할 서버 주소를 입력하세요'), 60);
  await checkLobby(true);
  for (const name of BROWSER_SHORTCUTS) assert.deepEqual(await pressBrowserShortcut(name, POST), []);
  await fill('서버 주소', proxy.url);
  await clickText('기기 등록');
  await until('the registration', async () => (await state()).status === 'PENDING');
  await checkLobby(true);
  const [device] = (await api('/api/v1/admin/devices')).items;
  await api(`/api/v1/admin/devices/${device.id}/approve`, {
    method: 'POST',
    headers: { 'X-Ariel-Admin': '1' },
  });
  await until('the approval', async () => (await state()).status === 'APPROVED');
  await checkLobby(false);
});

await step('upload files from disk', async () => {
  const win = await command('smoke_window');
  assert.equal(Math.round(win.width), 1440, `unexpected default width: ${win.width}`);
  assert.equal(Math.round(win.height), 940, `unexpected default height: ${win.height}`);
  const files = { '여행 사진.png': picture, '큰 파일.bin': big };
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(WORK, name), content);
  await home();
  await click('[data-testid=pc-nav-upload]');
  const emptyMetrics = await inPage(`const form = document.querySelector('.pc-upload-form');
    const last = form.lastElementChild.getBoundingClientRect();
    const box = form.getBoundingClientRect();
    return {
      scrollHeight: form.scrollHeight,
      clientHeight: form.clientHeight,
      slack: Math.round(box.bottom - last.bottom),
    };`);
  assert.ok(
    emptyMetrics.scrollHeight <= emptyMetrics.clientHeight,
    `empty upload form overflows: ${JSON.stringify(emptyMetrics)}`,
  );
  await command('smoke_drop', { paths: Object.keys(files).map((name) => path.join(WORK, name)) });
  await until('the files', () => inPage(`return !document.querySelector('[data-testid=upload-submit-btn]').disabled`));
  const filledMetrics = await inPage(`const form = document.querySelector('.pc-upload-form');
    const last = form.lastElementChild.getBoundingClientRect();
    const box = form.getBoundingClientRect();
    const title = document.querySelector('[data-testid=upload-title-input]').getBoundingClientRect();
    const footer = document.querySelector('.pc-upload-footer').getBoundingClientRect();
    return {
      scrollHeight: form.scrollHeight,
      clientHeight: form.clientHeight,
      slack: Math.round(box.bottom - last.bottom),
      leftDiff: Math.abs(title.left - footer.left),
      rightDiff: Math.abs(title.right - footer.right),
    };`);
  console.log(`  upload metrics: empty=${JSON.stringify(emptyMetrics)} filled=${JSON.stringify(filledMetrics)}`);
  screenshot('upload-filled');
  assert.ok(
    filledMetrics.scrollHeight <= filledMetrics.clientHeight,
    `filled upload form overflows: ${JSON.stringify(filledMetrics)}`,
  );
  assert.ok(filledMetrics.leftDiff <= 1.5, `upload left misaligned: ${JSON.stringify(filledMetrics)}`);
  assert.ok(filledMetrics.rightDiff <= 1.5, `upload right misaligned: ${JSON.stringify(filledMetrics)}`);
  await click('[data-testid=upload-submit-btn]');
  const bundle = await until('the upload', async () => (await api('/api/v1/bundles')).items[0]);
  const hashes = Object.fromEntries(bundle.files.map((file) => [file.originalName, file.sha256]));
  assert.deepEqual(hashes, { '여행 사진.png': sha256(picture), '큰 파일.bin': sha256(big) });
  await until('the download screen with uploaded bundle on top', () =>
    inPage(`return document.querySelector('[data-testid=download-panel]') !== null && document.querySelector('[data-testid^="bundle-card-"]')?.dataset.testid === ${JSON.stringify(`bundle-card-${bundle.id}`)}`),
  );
  // History back from the download screen after upload returns to the lobby, skipping upload.
  await inPage('window.history.back()');
  await until('back in lobby after upload', () =>
    inPage(`return document.querySelector('[data-testid=pc-lobby-panel]') !== null && window.location.pathname === '/'`),
  );
});

await step('save a file into another folder', async () => {
  await click('[data-testid=pc-nav-download]');
  await until('the bundle', async () => (await text()).includes('ZIP으로 다운로드'));
  await choose(OTHER);
  await click('[aria-label="여행 사진.png 다운로드"]');
  await finished('file');
  assert.equal(sha256(fs.readFileSync(path.join(OTHER, '여행 사진.png'))), sha256(picture));
  screenshot('saved');
});

await step('download nothing when the dialog is closed', async () => {
  const before = JSON.stringify((await state()).downloads);
  await choose(null);
  await clickText('ZIP으로 다운로드');
  await sleep(500);
  assert.equal(JSON.stringify((await state()).downloads), before);
});

await step('save all files into one folder', async () => {
  await choose(OTHER);
  await clickText('한 번에 다운로드');
  assert.equal((await finished('all')).savedCount, 2);
  assert.equal(sha256(fs.readFileSync(path.join(OTHER, '큰 파일.bin'))), sha256(big));
  assert.ok(!fs.readdirSync(OTHER).some((name) => name.endsWith('.part')));
});

await step('save a bundle as ZIP', async () => {
  await choose(OTHER);
  await clickText('ZIP으로 다운로드');
  const { name, moved } = await finished('zip');
  assert.equal(fs.statSync(path.join(OTHER, name)).size, moved);
});

await step('paste captured pictures and upload them', async () => {
  const [width, height] = [48, 32];
  const pictures = [1, 2].map(() => crypto.randomBytes(width * height * 4));
  await openUpload();
  for (const [index, pixels] of pictures.entries()) {
    await command('smoke_clipboard', { image: { width, height, rgba: [...pixels] } });
    await pressPaste();
    await until('the picture', () =>
      inPage(`return document.querySelectorAll('[data-testid^=upload-remove-btn-][aria-label^="캡처 "]').length === ${index + 1}`),
    );
  }
  assert.equal(fs.readdirSync(PASTED).length, 2);
  screenshot('pasted');
  const files = await uploadPasted('캡처 ');
  assert.equal(files.length, 2);
  assert.notEqual(files[0].originalName, files[1].originalName);
  for (const [index, file] of files.entries()) {
    assert.match(file.originalName, /^캡처 \d{4}-\d{2}-\d{2} \d{6}( \(2\))?\.png$/);
    assert.equal(file.mimeType, 'image/png');
    const response = await fetch(`${backend.internal}${file.downloadUrl}`);
    const content = Buffer.from(await response.arrayBuffer());
    assert.equal(sha256(content), file.sha256);
    const found = execFileSync('convert-im6.q16', ['png:-', '-depth', '8', 'rgba:-'], { input: content });
    assert.equal(sha256(found), sha256(pictures[index]));
  }
  await until('the deleted copies', () => fs.readdirSync(PASTED).length === 0);
});

await step('paste copied files and upload them', async () => {
  const name = '복사한 파일.bin';
  const content = crypto.randomBytes(300_000);
  fs.writeFileSync(path.join(WORK, name), content);
  await openUpload();
  // The copied folder is left out.
  await command('smoke_clipboard', { paths: [OTHER, path.join(WORK, name)] });
  await pressPaste();
  const files = await uploadPasted(name);
  assert.deepEqual(files.map((file) => [file.originalName, file.sha256]), [[name, sha256(content)]]);
  assert.equal(sha256(fs.readFileSync(path.join(WORK, name))), sha256(content));
});

await step('paste a link to a post, upload its media and keep the connection when a login is missing', async () => {
  const cards = () =>
    inPage(`return [...document.querySelectorAll('[data-testid^=upload-file-block-] img')].map((img) => [img.alt, img.naturalWidth > 0, img.src])`);
  const name = '링크보다 먼저.txt';
  fs.writeFileSync(path.join(WORK, name), 'first');
  await openUpload();
  await command('smoke_clipboard', { text: '링크가 없는 글' });
  await pressPaste();
  await sleep(300);
  assert.ok(await inPage(`return document.querySelector('[data-testid=upload-empty-file-placeholder]') !== null`));
  assert.deepEqual(await command('paste_clipboard'), { files: [], text: null });

  await command('smoke_drop', { paths: [path.join(WORK, name)] });
  await command('smoke_clipboard', { text: `이 그림 봐 ${POST}` });
  await pressPaste();
  const pictures = await until('the pictures of the post', async () => {
    const shown = await cards();
    return shown.length === 2 && shown.every(([, loaded]) => loaded) && shown;
  });
  assert.deepEqual(pictures.map(([alt]) => alt), ['bluesky_artist_example_two_01.png', 'bluesky_artist_example_two_02.png']);
  await click('[aria-label="bluesky_artist_example_two_01.png 미리보기"]');
  await until('the whole picture', () => inPage(`const img = document.querySelector('[data-testid=lightbox-image]');
    return img?.naturalWidth > 0 && decodeURIComponent(img.src).endsWith('/preview')`));
  await click('[data-testid=lightbox-close-btn]');
  screenshot('sns-pasted');

  // Trouble with a post is not trouble with this device.
  await command('smoke_clipboard', { text: 'https://www.pixiv.net/artworks/1' });
  await pressPaste();
  await until('the missing login', async () => (await text()).includes('설정에서 Pixiv 로그인을 연결해 주세요'));
  screenshot('sns-login-needed');
  const { status, online } = await state();
  assert.deepEqual([status, online], ['APPROVED', true]);

  const files = await uploadPasted('bluesky_');
  assert.deepEqual(files.map((file) => file.originalName), [name, ...pictures.map(([alt]) => alt)]);
  assert.equal(files[1].sha256, sha256(picture));
  const staged = decodeURIComponent(new URL(pictures[0][2]).pathname).replace(/^\/+/, '/');
  await until('the end of the extracted media', async () => (await fetch(`${backend.internal}${staged}`)).status === 404);
});

await step('log in to X and Pixiv in a window that knows nothing of the app', async () => {
  const statusOf = (id) => inPage(`return document.querySelector('[data-testid=sns-status-${id}]')?.textContent`);
  const connected = async (id) => (await api('/api/v1/sns/sessions'))[id];
  await openSettings('server');
  await until('the card', async () => (await statusOf('x')) === '미연결');

  // Closed before the login: nothing happens.
  await click('[aria-label="X (Twitter) 로그인"]');
  await until('the login page', () => loginPages.visits.some(({ pathname }) => pathname === '/x'));
  screenshot('sns-login-window');
  await command('smoke_close', { label: 'sns-login-x' });
  await sleep(1500);
  assert.equal(await statusOf('x'), '미연결');
  assert.equal(await inPage(`return document.querySelector('[data-testid=sns-settings-error]')`), null);

  for (const [id, title, hint] of [['x', 'X (Twitter)', 'user_42'], ['pixiv', 'Pixiv', 'user_42']]) {
    loginPages.visits.length = 0;
    await click(`[aria-label="${title} 로그인"]`);
    await until(`the login of ${id}`, async () => (await statusOf(id)) === '연결됨');
    const done = loginPages.visits.find(({ pathname }) => pathname === `/${id}/done`);
    assert.equal(done.probe, 'refused,refused,refused');
    assert.deepEqual([(await connected(id)).connected, (await connected(id)).accountHint], [true, hint]);
    assert.ok(!(await inPage('return document.documentElement.innerHTML')).includes('smoke-token'));
  }
  await inPage(`document.querySelector('[data-testid=sns-settings-card]').scrollIntoView({ block: 'center' })`);
  await sleep(300);
  screenshot('sns-settings');

  // Another login starts without the cookies of the last one.
  await click('[aria-label="X (Twitter) 연결 해제"]');
  await until('the removed login', async () => (await statusOf('x')) === '미연결');
  assert.equal((await connected('x')).connected, false);
  loginPages.visits.length = 0;
  await click('[aria-label="X (Twitter) 로그인"]');
  await until('the login page again', () => loginPages.visits.length > 0);
  assert.equal(loginPages.visits[0].cookies, '');
  await until('the login again', async () => (await statusOf('x')) === '연결됨');
  assert.ok(!fs.readFileSync(path.join(OUT, 'app.log'), 'utf8').includes('smoke-token'));
  await openUpload();
});

await step('upload with tags, search, bookmark and delete several bundles', async () => {
  const bundles = async () => (await api('/api/v1/bundles')).items;
  const before = (await bundles()).map(({ id }) => id).sort();
  const uploadTags = () =>
    inPage(`return [...document.querySelectorAll('[data-testid=upload-tag-list] .tag-chip')].map((el) => el.textContent)`);
  for (const [title, tags] of [['스모크 하나', ['스모크', '바다']], ['스모크 둘', ['스모크']]]) {
    const file = path.join(WORK, `${title}.txt`);
    fs.writeFileSync(file, title);
    await openUpload();
    await command('smoke_drop', { paths: [file] });
    await until('the file', () => inPage(`return !document.querySelector('[data-testid=upload-submit-btn]').disabled`));
    await typeInto('[data-testid=upload-title-input]', title);
    if (title === '스모크 하나') {
      // A blank ends each tag at once.
      for (const [index, tag] of tags.entries()) {
        await typeInto('[data-testid=upload-tag-input]', `${tag} `);
        await until('the tag', async () => (await uploadTags()).length === index + 1);
      }
    } else {
      // The tag of the first bundle is suggested above the field.
      await typeInto('[data-testid=upload-tag-input]', '스모');
      const suggestion = '[data-testid="upload-tag-suggest-스모크"]';
      await until('the suggested tag', () =>
        inPage(`return document.querySelector(${JSON.stringify(suggestion)}) !== null`),
      );
      const menu = await inPage(`const box = (id) => document.querySelector('[data-testid=' + id + ']').getBoundingClientRect();
        const form = document.querySelector('.pc-upload-form');
        return {
          gap: box('upload-tag-input').top - box('upload-tag-suggest-menu').bottom,
          overflows: form.scrollHeight > form.clientHeight,
        };`);
      screenshot('upload-tag-suggest');
      assert.ok(menu.gap >= 0 && !menu.overflows, `tag suggestions misplaced: ${JSON.stringify(menu)}`);
      await click(suggestion);
    }
    assert.deepEqual(await uploadTags(), tags.map((tag) => `#${tag}`));
    assert.equal(await inPage(`return document.querySelector('[data-testid=upload-tag-input]').value`), '');
    await click('[data-testid=upload-submit-btn]');
    const bundle = await until('the tagged upload', async () =>
      (await bundles()).find((item) => item.title === title),
    );
    assert.deepEqual(bundle.tags, tags);
    await until('the download screen with the tagged bundle on top', async () => (await shownTitles())[0] === title);
  }

  await until('the new bundles', async () => (await shownTitles()).includes('스모크 둘'));
  const align = await inPage(`const list = document.querySelector('.pc-panel-scroll');
    const bar = document.querySelector('.download-search-bar').getBoundingClientRect();
    const card = document.querySelector('[data-testid^=bundle-card-]').getBoundingClientRect();
    return {
      overflows: list.scrollHeight > list.clientHeight,
      leftDiff: Math.abs(card.left - bar.left),
      rightDiff: Math.abs(card.right - bar.right),
    };`);
  screenshot('download-scroll');
  assert.ok(align.overflows, `download list should scroll to test scrollbar: ${JSON.stringify(align)}`);
  assert.ok(align.leftDiff <= 1.5, `download card left misaligned: ${JSON.stringify(align)}`);
  assert.ok(align.rightDiff <= 1.5, `download card right misaligned: ${JSON.stringify(align)}`);

  // Every pill of the tag search has to match.
  await chooseSearchCategory('tag');
  await typeTagSearch('#스모크 ');
  await until('both tagged bundles', async () => (await shownTitles()).join() === '스모크 둘,스모크 하나');
  await typeTagSearch('바다 ');
  await until('the bundle with both tags', async () => (await shownTitles()).join() === '스모크 하나');
  assert.deepEqual(await searchPills(), ['스모크', '바다']);
  screenshot('tag-search');

  // The tags of a card add up in the same way.
  await click('[data-testid=search-clear-btn]');
  await until('the whole list', async () => (await shownTitles()).length > 2);
  await click('[aria-label="스모크 태그로 검색"]');
  await until('the tag of the card', async () => (await shownTitles()).join() === '스모크 둘,스모크 하나');
  await click('[aria-label="바다 태그로 검색"]');
  await until('both tags of the card', async () => (await shownTitles()).join() === '스모크 하나');
  assert.deepEqual(await searchPills(), ['스모크', '바다']);
  await click('[data-testid=search-clear-btn]');
  await chooseSearchCategory('all');
  await until('the whole list again', async () => (await shownTitles()).length > 2);

  await typeInto('[data-testid=download-search-input]', '#바다');
  await until('the search result', async () => (await shownTitles()).join() === '스모크 하나');

  await click('[data-testid^=bundle-bookmark-btn-]');
  await until('the bookmark', async () =>
    (await bundles()).some((item) => item.title === '스모크 하나' && item.bookmarked),
  );
  await click('[data-testid=search-clear-btn]');
  await until('the whole list', async () => (await shownTitles()).includes('스모크 둘'));
  await click('[data-testid=bookmark-filter-btn]');
  await until('the bookmarks', async () => (await shownTitles()).join() === '스모크 하나');

  // Edit the bookmarked bundle while bookmarkOnly filter is active: mark old file, add new file, update metadata
  await click('[data-testid^=bundle-more-btn-]');
  await click('[data-testid^=bundle-edit-btn-]');
  await until('the edit screen', async () => (await text()).includes('수정하기'));
  await click('[data-testid^=edit-remove-existing-btn-]');
  await until('marked for delete', async () => (await text()).includes('1개 삭제 예정'));
  const extraFile = path.join(WORK, '추가된 파일.txt');
  fs.writeFileSync(extraFile, 'edited content');
  await command('smoke_drop', { paths: [extraFile] });
  await until('the new badge', () => inPage(`return document.querySelectorAll('.file-badge-new').length === 1`));
  await typeInto('[data-testid=edit-title-input]', '스모크 수정본');
  await typeInto('[data-testid=edit-tag-input]', '수정태그');
  await click('[data-testid=edit-submit-btn]');
  await until('the edited bundle in filtered list', async () => (await shownTitles()).join() === '스모크 수정본');
  const editedOnServer = (await bundles()).find((item) => item.title === '스모크 수정본');
  assert.ok(editedOnServer);
  assert.ok(editedOnServer.tags.includes('수정태그'));
  assert.deepEqual(editedOnServer.files.map((f) => f.originalName), ['추가된 파일.txt']);

  await click('[data-testid=bookmark-filter-btn]');
  await typeInto('[data-testid=download-search-input]', '#스모크');
  await until('both bundles', async () => (await shownTitles()).join() === '스모크 둘,스모크 수정본');

  await click('[data-testid=bulk-delete-mode-btn]');
  await click('[data-testid=select-all-btn]');
  await until('the note about the bookmark', async () => (await text()).includes('북마크 1개 포함'));
  screenshot('delete-mode');
  await clickText('2개 삭제 확인');
  await until('the deletion', async () => {
    const left = (await bundles()).map(({ id }) => id).sort();
    return JSON.stringify(left) === JSON.stringify(before);
  });
  await until('the end of the delete mode', () =>
    inPage(`return document.querySelector('[data-testid=bundle-delete-bar]') === null`),
  );
  // The next step expects the screen that a waiting transfer does not replace.
  await openUpload();
});

await step('add a storage, use it, move a bundle there and delete it', async () => {
  const card = () => inPage(`return document.querySelector('[data-testid=pc-storage-gauge]').textContent`);
  const pickStorage = async (button, id) => {
    await click(`[data-testid=${button}]`);
    await click(`[data-testid="storage-option-${id}"]`);
  };
  const inStorage = async (id) =>
    (await api(`/api/v1/bundles?storageId=${id}`)).items.map(({ title }) => title);
  await openSettings('server');
  await until('the storages', () => inPage(`return document.querySelector('[data-testid=storage-server]') !== null`));
  await click('[data-testid=storage-add-btn]');
  await typeInto('[data-testid=storage-name-input]', '업무');
  await typeInto('[data-testid=storage-gb-input]', '1');
  screenshot('storage-form');
  await click('[data-testid=storage-save-btn]');
  const work = await until('the new storage', async () => (await api('/api/v1/storages')).items[1]?.id);
  await until('its row', () => inPage(`return document.querySelector('[data-testid="storage-delete-${work}"]') !== null`));

  await home();
  await pickStorage('pc-storage-gauge', work);
  assert.match(await card(), /^업무/);
  screenshot('storage-lobby');
  await click('[data-testid=pc-nav-upload]');
  const file = path.join(WORK, '업무 자료.txt');
  fs.writeFileSync(file, 'work');
  await command('smoke_drop', { paths: [file] });
  await until('the picked file', async () => (await text()).includes('업무 자료.txt'));
  await typeInto('[data-testid=upload-title-input]', '업무 묶음');
  await click('[data-testid=upload-submit-btn]');
  await until('the upload', async () => (await inStorage(work)).join() === '업무 묶음');
  await until('the download screen on the uploaded storage', async () =>
    (await shownTitles()).join() === '업무 묶음' &&
    (await inPage(`return document.querySelector('[data-testid=storage-title]')?.textContent?.trim()`)) === '업무',
  );
  await click('[data-testid^=bundle-more-btn-]');
  await click('[data-testid^=bundle-edit-btn-]');
  await pickStorage('storage-title-btn', 'default');
  await click('[data-testid=edit-submit-btn]');
  await until('the move', async () => (await inStorage('default')).includes('업무 묶음'));
  assert.deepEqual(await inStorage(work), []);
  await until('the empty list', async () => (await text()).includes('저장된 파일 묶음이 없어요'));

  await openSettings('server');
  await click(`[data-testid="storage-delete-${work}"]`);
  await until('the question', async () => (await text()).includes("'업무' 스토리지를 삭제할까요?"));
  await click('[data-testid=alert-confirm-btn]');
  await until('the deletion', async () => (await api('/api/v1/storages')).items.length === 1);
  await until('the first storage', async () => /^STORAGE/.test(await card()));
  const [moved] = (await api('/api/v1/bundles')).items.filter(({ title }) => title === '업무 묶음');
  await api(`/api/v1/bundles/${moved.id}`, { method: 'DELETE' });
  await openUpload();
});

await step('receive a direct transfer in the transfer list and check read-only history', async () => {
  const [device] = (await api('/api/v1/admin/devices')).items;
  const form = new FormData();
  form.append('targetDeviceId', device.id);
  form.append('files', new Blob(['hello']), '직접.txt');
  await api('/api/v1/direct-transfers', { method: 'POST', body: form });
  const [transfer] = await until('the request', async () => {
    const { pending } = await state();
    return pending.length === 1 && pending;
  });
  await home();
  await until('the transfer list and its badge in the lobby', async () =>
    inPage(`return document.querySelector('[data-testid=pc-nav-transfers]') !== null && document.querySelector('[data-testid=pc-inbox-badge]')?.textContent === '1'`),
  );
  await click('[data-testid=pc-nav-transfers]');
  // A waiting transfer opens its tab first.
  await until('the pending inbox card', async () =>
    inPage(`return document.querySelector('[data-testid="inbox-pending-card-${transfer.id}"]') !== null`),
  );
  screenshot('inbox-pending');
  await click(`[data-testid="inbox-accept-btn-${transfer.id}"]`);
  await until('the received history card', async () =>
    inPage(`return document.querySelector('[data-testid="inbox-history-card-${transfer.id}"]') !== null && (document.body.innerText || '').includes('수신 완료')`),
  );
  assert.equal(fs.readFileSync(path.join(HOME, 'Downloads/ArielDrop/직접.txt'), 'utf8'), 'hello');
  await click(`[data-testid="inbox-history-card-${transfer.id}"]`);
  await until('the expanded history file row', async () =>
    inPage(`return document.querySelector('[data-testid="inbox-history-card-${transfer.id}"].open .inbox-file-row')?.textContent?.includes('직접.txt')`),
  );
  screenshot('inbox-history');
});

await step('share a bundle, find its link in the transfer list and close it', async () => {
  const has = (selector) => inPage(`return document.querySelector(${JSON.stringify(selector)}) !== null`);
  const domain = 'https://files.example.com/share';
  await home();
  await click('[data-testid=pc-nav-download]');
  await until('the bundles', () => has('[data-testid^=bundle-more-btn-]'));
  const [title] = await shownTitles();
  await click('[data-testid^=bundle-more-btn-]');
  await click('[data-testid^=bundle-share-btn-]');
  // This server is only known by its http address, which links do not use.
  await until('the question for an address', async () => (await text()).includes('외부 공유 주소를 먼저 정해 주세요'));
  screenshot('share-no-address');
  await click('[data-testid=alert-confirm-btn]');
  // The question leads to the tab that has the field.
  await until('the domain field', () => has('[data-testid=share-address-input]'));
  assert.ok(await has('[data-testid=settings-tab-server][aria-selected=true]'));
  await typeInto('[data-testid=share-address-input]', domain);
  await click('[data-testid=share-address-save]');
  await until('the failed check', () => has('[data-testid=share-address-keep]'));
  screenshot('share-address-failed');
  await clickText('그대로 저장');
  await until('the saved domain', async () => (await api('/api/v1/share-address')).url === domain);
  await until('its state', async () => (await text()).includes('확인 불가'));

  await home();
  await click('[data-testid=pc-nav-download]');
  await until('the bundles', () => has('[data-testid^=bundle-more-btn-]'));
  await click('[data-testid^=bundle-more-btn-]');
  await click('[data-testid^=bundle-share-btn-]');
  await until('the form', () => has('[data-testid=share-submit-btn]'));
  await clickText('링크 만들기');
  await until('the link', () => has('[data-testid=share-url]'));
  screenshot('share-made');
  const [share] = (await api('/api/v1/shares')).items;
  assert.equal(await inPage(`return document.querySelector('[data-testid=share-url]').textContent`), share.url);
  assert.equal(share.url, `${domain}/${share.code}`);
  assert.equal(share.maxDownloads, 1);
  await clickText('닫기');

  await home();
  await click('[data-testid=pc-nav-transfers]');
  const card = `[data-testid="share-card-${share.id}"]`;
  await until('the link in the list', () => has(card));
  assert.ok((await inPage(`return document.querySelector(${JSON.stringify(card)}).textContent`)).includes(title));
  screenshot('share-list');
  await click(`[data-testid="share-revoke-${share.id}"]`);
  await click('[data-testid=alert-confirm-btn]');
  await until('the closed link', async () => (await api('/api/v1/shares')).items.length === 0);
  await until('the empty list', async () => (await text()).includes('공유 중인 링크가 없어요'));
});

await step('settings SYSTEM kicker, open save folder, and download bundle direct transfer', async () => {
  await openSettings('general');
  await until('the system kicker', () =>
    inPage(`return document.querySelector('[data-testid=desk-system-card] .section-kicker')?.textContent === 'SYSTEM'`),
  );
  await click('[data-testid=desk-open-save-folder-btn]');
  const openedFolders = await command('smoke_opened_folders');
  assert.equal(openedFolders.length, 1);
  assert.ok(fs.existsSync(openedFolders[0]));

  // Register a second approved target device to receive the bundle direct transfer
  const peerKeys = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const peerPub = peerKeys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const peerReg = await (await fetch(`${backend.external}/api/v1/devices/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '스모크 폰', model: 'SM-S928N', publicKey: peerPub }),
  })).json();
  await api(`/api/v1/admin/devices/${peerReg.device.id}/approve`, {
    method: 'POST',
    headers: { 'x-ariel-admin': '1' },
  });

  await home();
  await click('[data-testid=pc-nav-download]');
  await until('the bundle more button', () =>
    inPage(`return document.querySelector('[data-testid^=bundle-more-btn-]') !== null`),
  );
  const beforeCount = (await api('/api/v1/bundles')).items.length;
  await click('[data-testid^=bundle-more-btn-]');
  await click('[data-testid^=bundle-direct-btn-]');
  await until('direct transfer step 2', () =>
    inPage(`return document.querySelector('[data-testid=direct-slide-track].step-2') !== null`),
  );
  await click('[data-testid=direct-prev-step-btn]');
  await until('bundle file card in step 1', () =>
    inPage(`return document.querySelectorAll('[data-testid^=direct-bundle-file-block-]').length >= 1`),
  );
  await click('[data-testid=direct-next-step-btn]');
  await until('send button enabled', () =>
    inPage(`const b = document.querySelector('[data-testid=direct-send-btn]'); return b && !b.disabled;`),
  );
  await click('[data-testid=direct-send-btn]');
  await until('direct transfer success', () =>
    inPage(`return document.querySelector('[data-testid=direct-success-view]') !== null`),
  );
  await click('[data-testid=direct-success-confirm-btn]');
  await until('returned to download screen', () =>
    inPage(`return document.querySelector('[data-testid=download-panel]') !== null`),
  );
  assert.equal((await api('/api/v1/bundles')).items.length, beforeCount);
  await api(`/api/v1/admin/devices/${peerReg.device.id}`, {
    method: 'DELETE',
    headers: { 'x-ariel-admin': '1' },
  });
});

await step('recover connection automatically after network outage', async () => {
  await home();
  await click('[data-testid=pc-nav-download]');
  await until('the download screen', async () => (await text()).includes('ZIP으로 다운로드'));
  proxy.cut();
  await click('[data-testid=panel-refresh-btn]');
  await until('offline status', async () => {
    const current = await state();
    return current.online === false && (await text()).includes('미연결');
  });
  const form = new FormData();
  form.append('title', '회복 확인 묶음');
  form.append('files', new Blob(['recovered']), '회복.txt');
  await api('/api/v1/bundles', { method: 'POST', body: form });
  proxy.restore();
  await until('automatic recovery and refreshed list', async () => {
    const current = await state();
    return current.online === true && (await text()).includes('연결됨') && (await text()).includes('회복 확인 묶음');
  }, 15);
  screenshot('recovered');
});

// No `<video>` here: whether it plays depends on the GStreamer codecs of this computer.
await step('stream a video through the app', async () => {
  const chunk = 4 * 1024 * 1024;
  const clip = path.join(WORK, '영상.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', clip]);
  // A box that players skip, so that the file is larger than one piece.
  const padding = Buffer.alloc(6 * 1024 * 1024);
  padding.writeUInt32BE(padding.length, 0);
  padding.write('free', 4, 'ascii');
  fs.appendFileSync(clip, padding);
  const content = fs.readFileSync(clip);
  const size = content.length;

  await openUpload();
  await command('smoke_drop', { paths: [clip] });
  const [file] = await uploadPasted('영상');

  /** Asks as a player does, from the page. */
  const fetchIn = (address, range, method = 'GET') =>
    inPage(`const response = await fetch(${address}, ${JSON.stringify({ method, cache: 'no-store', headers: range ? { Range: range } : {} })});
      const bytes = await response.arrayBuffer();
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      return {
        status: response.status,
        type: response.headers.get('content-type'),
        range: response.headers.get('content-range'),
        length: response.headers.get('content-length'),
        size: bytes.byteLength,
        first: new Uint8Array(bytes)[0],
        sha256: [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join(''),
        text: (response.headers.get('content-type') ?? '').includes('mpegurl') ? new TextDecoder().decode(bytes) : null,
      };`);
  const src = (url) => `window.__TAURI_INTERNALS__.convertFileSrc(${JSON.stringify(url.slice(1))}, 'ariel')`;
  /** The form that keeps its slashes, which HLS playlists need. */
  const playlistSrc = (url) => `window.__TAURI_INTERNALS__.convertFileSrc('', 'ariel') + ${JSON.stringify(url.slice(1))}`;
  const assertPiece = (answer, first, last) => {
    assert.equal(answer.status, 206);
    assert.equal(answer.type, 'video/mp4');
    assert.equal(answer.range, `bytes ${first}-${last}/${size}`);
    assert.equal(answer.sha256, sha256(content.subarray(first, last + 1)));
  };

  const manifest = await command('request', { method: 'GET', path: `${file.videoManifestUrl}?prefer=360p` });
  assert.deepEqual(manifest.qualities.map(({ id }) => id), ['original', '360p']);
  const playlistUrl = manifest.qualities[1].url;

  // The local proxy, which the page knows from its first moment on.
  const base = await inPage('return window.__ARIEL_MEDIA_BASE__');
  assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/m\/[0-9a-f]{64}$/);
  assert.equal((await state()).mediaProxyUrl, base);
  const proxied = (url) => JSON.stringify(`${base}${url}`);
  const http = proxied(file.videoStreamUrl);
  const asked = () => proxy.rangesOf(file.videoStreamUrl);
  assert.deepEqual(asked(), []);
  // Many at once share a request, and later ones need none.
  const together = await inPage(`const answers = await Promise.all(Array.from({ length: 6 }, () =>
      fetch(${http}, { cache: 'no-store', headers: { Range: 'bytes=0-1' } })));
    return answers.map((answer) => answer.status);`);
  assert.deepEqual(together, Array(6).fill(206));
  for (let again = 0; again < 5; again += 1) assertPiece(await fetchIn(http, 'bytes=0-1'), 0, 1);
  assertPiece(await fetchIn(http), 0, chunk - 1);
  assertPiece(await fetchIn(http, 'bytes=0-'), 0, chunk - 1);
  assertPiece(await fetchIn(http, `bytes=${chunk}-`), chunk, size - 1);
  assertPiece(await fetchIn(http, `bytes=${chunk - 10}-${chunk + 9}`), chunk - 10, chunk + 9);
  assertPiece(await fetchIn(http, 'bytes=-100'), size - 100, size - 1);
  const past = await fetchIn(http, `bytes=${size}-`);
  assert.deepEqual([past.status, past.range, past.size], [416, `bytes */${size}`, 0]);
  const head = await fetchIn(http, null, 'HEAD');
  assert.deepEqual([head.status, head.type, head.length, head.size], [200, 'video/mp4', String(size), 0]);
  const blocks = [`bytes=0-${chunk - 1}`, `bytes=${chunk}-${2 * chunk - 1}`];
  assert.deepEqual(asked(), blocks);

  // A playlist grows while the server encodes, so each look at it has to reach the server.
  for (let look = 1; look <= 2; look += 1) {
    const list = await fetchIn(proxied(playlistUrl));
    assert.equal(list.status, 200);
    assert.match(list.text, /^#EXTM3U[\s\S]*seg_0000\.ts/);
    assert.equal(proxy.rangesOf(playlistUrl).length, look);
  }
  const relative = JSON.stringify(new URL('seg_0000.ts', `${base}${playlistUrl}`).href);
  const part = await fetchIn(relative);
  assert.deepEqual([part.status, part.type, part.first], [200, 'video/mp2t', 0x47]);

  const wrong = base.replace(/[0-9a-f]{64}$/, '0'.repeat(64));
  assert.equal((await fetch(`${wrong}${file.videoStreamUrl}`)).status, 404);
  assert.equal((await fetch(`${new URL(base).origin}${file.videoStreamUrl}`)).status, 404);
  assert.equal((await fetchIn(proxied('/api/v1/devices/me'))).status, 404);
  assert.equal((await fetch(`${base}${file.videoStreamUrl}`, { method: 'POST' })).status, 405);

  // `ariel://` still answers, from the same blocks.
  const stream = src(file.videoStreamUrl);
  assertPiece(await fetchIn(stream), 0, chunk - 1);
  assertPiece(await fetchIn(stream, 'bytes=0-'), 0, chunk - 1);
  assertPiece(await fetchIn(stream, `bytes=${chunk}-`), chunk, size - 1);
  const beyond = await fetchIn(stream, `bytes=${size}-`);
  assert.deepEqual([beyond.status, beyond.range, beyond.size], [416, `bytes */${size}`, 0]);
  assert.deepEqual(asked(), blocks);

  const playlist = await fetchIn(playlistSrc(playlistUrl));
  assert.equal(playlist.status, 200);
  assert.match(playlist.text, /^#EXTM3U[\s\S]*seg_0000\.ts/);
  const segment = await fetchIn(src(playlistUrl.replace('index.m3u8', 'seg_0000.ts')));
  assert.deepEqual([segment.status, segment.type, segment.first], [200, 'video/mp2t', 0x47]);
  assert.equal((await fetchIn(src('/api/v1/devices/me'))).status, 404);

  // A picked video that was not sent yet comes from the disk, in the same pieces.
  await command('smoke_clipboard', { paths: [clip] });
  const [picked] = await command('paste_files');
  const local = `window.__TAURI_INTERNALS__.convertFileSrc('local/${picked.id}', 'ariel')`;
  assertPiece(await fetchIn(local), 0, chunk - 1);
  assertPiece(await fetchIn(local, 'bytes=100-199'), 100, 199);
  const localHttp = proxied(`/local/${picked.id}`);
  assertPiece(await fetchIn(localHttp), 0, chunk - 1);
  assertPiece(await fetchIn(localHttp, 'bytes=100-199'), 100, 199);
  assertPiece(await fetchIn(localHttp, `bytes=${chunk}-`), chunk, size - 1);
  await command('forget_files', { ids: [picked.id] });
  assert.equal((await fetchIn(localHttp)).status, 404);

  await openSettings('general');
  await until('the video settings', () =>
    inPage(`return document.querySelector('[data-testid=desk-video-card]')?.textContent.includes('VIDEO STREAMING')`),
  );
  screenshot('video-settings');
});

await step('open documents in the viewer', async () => {
  const samples = path.join(HERE, '../../backend/tests/fixtures/documents');
  const canConvert = (() => {
    try {
      execFileSync('python3', ['-c', 'import shutil, sys, uno; sys.exit(shutil.which("soffice") is None)'], { stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  })();
  if (!canConvert) console.log('  skipped: office files, as LibreOffice is not installed here');
  const names = ['plan.pdf', 'locked.pdf', ...(canConvert ? ['plan.docx', 'locked.docx', 'table.hwp'] : [])];
  const notes = path.join(WORK, '메모.md');
  fs.writeFileSync(notes, '# 메모\n\n본문 <script>window.hacked = 1</script> [링크](https://example.com)\n');
  const page = path.join(WORK, 'page.html');
  fs.writeFileSync(page, '<!doctype html>\n<p class="a">가</p>\n');

  const has = (selector) => inPage(`return document.querySelector(${JSON.stringify(selector)}) !== null`);
  const pageNumber = () => inPage(`return document.querySelector('[data-testid=document-page-number]')?.textContent`);
  const open = (name) =>
    inPage(`const cards = [...document.querySelectorAll('.file-block')];
      const button = cards.find((card) => card.textContent.includes(${JSON.stringify(name)}))?.querySelector('.file-preview-btn');
      if (!button) throw new Error('cannot open ' + ${JSON.stringify(name)});
      button.click();`);
  const close = () => click('[data-testid=lightbox-close-btn]');
  const drawn = (what) =>
    until(what, () => inPage(`return [...document.querySelectorAll('.docv-pages canvas')].some((canvas) => {
      if (canvas.width < 10) return false;
      const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 0; i < data.length; i += 4) if (data[i] < 100) return true;
      return false;
    })`), 60);
  const unlock = async (password) => {
    await typeInto('[data-testid=document-password]', password);
    await inPage(`document.querySelector('.docv-pass').requestSubmit()`);
  };
  /** PDFs the app keeps for the page. */
  const kept = () => {
    const folder = path.join(HOME, '.local/share', identifier, 'documents');
    return fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  };
  const look = async () => {
    await open('plan.pdf');
    await drawn('the PDF');
    assert.equal(await pageNumber(), '1 / 2');
    await click('[aria-label="다음 쪽"]');
    await until('the second page', async () => (await pageNumber()) === '2 / 2');
    await click('[data-testid=document-fullscreen]');
    await until('the full screen', () => has('.docv.full .docv-thumbs'));
    await drawn('the page in the full screen');
    await until('the small pages', () => inPage(`return [...document.querySelectorAll('.docv-thumb canvas')].every((canvas) => canvas.width > 10)`));
    const overflow = await inPage(`const el = document.querySelector('.docv-scroll'); return el.scrollWidth - el.clientWidth`);
    assert.equal(overflow, 0, 'a fitting page scrolls sideways');
    screenshot('document-full');
    await click('[aria-label="전체화면 종료"]');
    await close();

    await open('locked.pdf');
    await until('the question for a password', () => has('[data-testid=document-password]'));
    await unlock('wrong');
    await until('the refusal', async () => (await text()).includes('암호가 맞지 않습니다.'));
    await unlock('ariel');
    await drawn('the unlocked PDF');
    await close();
    if (!canConvert) return;

    await open('table.hwp');
    await drawn('the Hangul document');
    screenshot('document-hangul');
    await close();
    await open('locked.docx');
    await until('the question for a password', () => has('[data-testid=document-password]'), 60);
    await unlock('ariel');
    await drawn('the unlocked document');
    assert.equal(kept().length, 1);
    await close();
    await until('the PDF to be gone', () => kept().length === 0);
    assert.equal((await state()).online, true);
  };

  // Picked, but not sent yet.
  await openUpload();
  await command('smoke_drop', { paths: [...names.map((name) => path.join(samples, name)), notes, page] });
  await until('the files', () => has('.file-block .file-preview-btn'));
  await look();
  if (canConvert) {
    // Converting takes longer than the two seconds in which it has to be over.
    const isConverting = () => spawnSync('pgrep', ['-f', `soffice.bin.*${WORK}`]).status === 0;
    await open('table.hwp');
    await until('the conversion', isConverting);
    await close();
    await until('the end of a conversion that nobody waits for', () => !isConverting(), 2);
    assert.equal(kept().length, 0);
  }
  await open('page.html');
  await until('the code', () => has('.tk-tag'));
  await close();
  await uploadPasted('plan.pdf');

  // Stored on the server (already on the download screen after upload).
  await until('the bundle', async () => (await text()).includes('메모.md'));
  await look();
  await open('메모.md');
  await until('the formatted text', () => has('.docv-md h1'));
  assert.equal(await inPage('return window.hacked ?? null'), null);
  await close();

  const [bundle] = (await api('/api/v1/bundles')).items;
  const pdf = bundle.files.find((file) => file.originalName === 'plan.pdf');
  const status = (url) =>
    inPage(`return (await fetch(window.__TAURI_INTERNALS__.convertFileSrc(${JSON.stringify(url)}, 'ariel'))).status`);
  assert.equal(await status(pdf.documentUrl.slice(1)), 206);
  assert.equal(await status(`${pdf.documentUrl.slice(1)}/unlock`), 404);
  assert.equal(await status('opened/none'), 404);
  await assert.rejects(command('open_link', { url: 'file:///etc/passwd' }));
});

await step('switch to mobile layout when resized to portrait', async () => {
  const has = (selector) => inPage(`return Boolean(document.querySelector(${JSON.stringify(selector)}))`);
  await home();
  await command('smoke_resize', { width: 700, height: 960 });
  await until('wide portrait mobile lobby', () => has('[data-testid=mobile-lobby-top]'));
  const widePortraitWin = await command('smoke_window');
  assert.ok(widePortraitWin.width >= 600 && widePortraitWin.width < widePortraitWin.height, `expected wide portrait window: ${JSON.stringify(widePortraitWin)}`);
  const wideScale = await inPage(`return getComputedStyle(document.documentElement).getPropertyValue('--ms').trim()`);
  assert.equal(wideScale, '1.08', `expected 600px+ portrait --ms scale: ${wideScale}`);
  assert.equal(await has('[data-testid=desk-status-pill]'), true);
  assert.equal(await has('[data-testid=mobile-private-badge]'), false);

  await command('smoke_resize', { width: 500, height: 860 });
  await until('narrow portrait mobile lobby', () => has('[data-testid=mobile-lobby-top]'));
  const portraitWin = await command('smoke_window');
  assert.ok(portraitWin.width < 600 && portraitWin.width < portraitWin.height, `expected narrow portrait window: ${JSON.stringify(portraitWin)}`);
  screenshot('portrait-lobby');

  await click('[data-testid=mobile-nav-settings]');
  await until('portrait mobile settings', () => has('[data-testid=desk-settings-panel].mobile-panel'));
  screenshot('portrait-settings');

  await home();
  await click('[data-testid=mobile-nav-transfers]');
  await until('portrait mobile transfers', () => has('[data-testid=transfer-tab-receive]'));
  await click('[data-testid=transfer-tab-receive]');
  await until('portrait mobile inbox list', () => has('[data-testid=desk-inbox-panel].mobile-panel [data-testid=desk-inbox-list]'));
  screenshot('portrait-inbox');

  await command('smoke_resize', { width: 1440, height: 940 });
  await until('landscape pc inbox', () => has('[data-testid=desk-inbox-panel].pc-panel-card'));
  await home();
  await until('landscape pc lobby', () => has('[data-testid=pc-lobby-panel]'));
});

const SHORTCUTS = {
  shortcut: 'CommandOrControl+Alt+O',
  saveShortcut: 'CommandOrControl+Alt+P',
  browserSendShortcut: 'CommandOrControl+Alt+G',
  browserSaveShortcut: 'CommandOrControl+Alt+Y',
};

await step('change a shortcut while the shortcuts are off', async () => {
  const savedShortcuts = async () => {
    const { enabled, shortcut, saveShortcut, browserSendShortcut, browserSaveShortcut } = (await state()).quickSend;
    return { enabled, shortcut, saveShortcut, browserSendShortcut, browserSaveShortcut };
  };
  assert.deepEqual(await savedShortcuts(), { enabled: false, ...SHORTCUTS });
  await openSettings('shortcuts');
  screenshot('settings-shortcuts');
  const button = '[data-testid=desk-browser-save-record]';
  await click(button);
  await until('the wait for a key', () =>
    inPage(`return document.querySelector('${button}').textContent.trim() === '입력 대기'`),
  );
  await inPage(`window.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'k', code: 'KeyK', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }))`);
  const changed = { enabled: false, ...SHORTCUTS, browserSaveShortcut: 'CommandOrControl+Alt+K' };
  await until('the new shortcut', async () =>
    (await savedShortcuts()).browserSaveShortcut === changed.browserSaveShortcut,
  );
  assert.deepEqual(await savedShortcuts(), changed);
  await until('the new shortcut on the screen', () =>
    inPage(`return document.querySelector('[data-testid=desk-browser-save-shortcut]').textContent === 'Ctrl + Alt + K'`),
  );
  const file = JSON.parse(fs.readFileSync(path.join(HOME, '.local/share', identifier, 'state.json'), 'utf8'));
  assert.equal(file.quick_send.browserSaveShortcut, changed.browserSaveShortcut);

  // None of the four may be the same as another one, whether they are on or not.
  const target = { enabled: false, targetDeviceId: null, targetDeviceName: null };
  const names = Object.keys(SHORTCUTS);
  for (const [index, name] of names.entries()) {
    for (const other of names.slice(index + 1)) {
      await assert.rejects(
        command('set_quick_send', { ...target, ...SHORTCUTS, [other]: SHORTCUTS[name] }),
        /다르게 설정해 주세요/,
      );
    }
  }
  assert.deepEqual(await savedShortcuts(), changed);
  await command('set_quick_send', { ...target, ...SHORTCUTS });
  assert.deepEqual(await savedShortcuts(), { enabled: false, ...SHORTCUTS });
  await home();
});

await step('receive external context-menu intake and run global shortcut clipboard quick send', async () => {
  const f1 = path.join(WORK, '우클릭1.txt');
  const f2 = path.join(WORK, '우클릭2.txt');
  const f3 = path.join(WORK, '직접1.txt');
  fs.writeFileSync(f1, 'one');
  fs.writeFileSync(f2, 'two');
  fs.writeFileSync(f3, 'three');

  // Register a second approved peer device so quick-send has a real direct-transfer target.
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubBase64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const registered = await (
    await fetch(`${backend.external}/api/v1/devices/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '테스트 폰', model: 'Android', publicKey: pubBase64 }),
    })
  ).json();
  const peerId = registered.device.id;
  await api(`/api/v1/admin/devices/${peerId}/approve`, {
    method: 'POST',
    headers: { 'X-Ariel-Admin': '1' },
  });

  // Hide the window, then invoke the real binary with a folder-only arg: window must stay hidden.
  await command('smoke_close');
  await until('window hidden', async () => (await command('smoke_window')).visible === false);
  spawnSync(APP, ['--upload', WORK], { env: APP_ENV, cwd: OTHER, timeout: 10_000 });
  await sleep(400);
  assert.equal((await command('smoke_window')).visible, false, 'folder-only intake must not open the window');

  // Invoke the real binary twice (absolute + relative path from caller cwd) via single-instance handoff.
  const first = spawn(APP, ['--upload', f1], { env: APP_ENV, cwd: OTHER, stdio: 'ignore' });
  const second = spawn(APP, ['--upload', './우클릭2.txt'], { env: APP_ENV, cwd: WORK, stdio: 'ignore' });
  await Promise.all([
    new Promise((resolve) => first.once('exit', resolve)),
    new Promise((resolve) => second.once('exit', resolve)),
  ]);
  await until('batched upload intake', async () => {
    const win = await command('smoke_window');
    const body = await text();
    return win.visible && body.includes('우클릭1.txt') && body.includes('우클릭2.txt');
  });

  // Clear the upload draft by returning home, then invoke the real binary in --direct mode.
  await home();
  await until('lobby before direct intake', () =>
    inPage(`return Boolean(document.querySelector('[data-testid=pc-lobby-panel]'))`),
  );
  spawnSync(APP, ['--direct', f3], { env: APP_ENV, cwd: OTHER, timeout: 10_000 });
  await until('direct intake target step', () =>
    inPage(`return Boolean(document.querySelector('[data-testid="direct-target-${peerId}"]'))`),
  );

  // Duplicate shortcuts must be refused before changing registration.
  await assert.rejects(
    command('set_quick_send', {
      enabled: false,
      ...SHORTCUTS,
      browserSendShortcut: SHORTCUTS.shortcut,
      targetDeviceId: peerId,
      targetDeviceName: '테스트 폰',
    }),
    /다르게 설정해 주세요/,
  );

  // Configure quick-send target in Settings (disabled OS hotkey registration under headless Xvfb is safe).
  await command('set_quick_send', {
    enabled: false,
    ...SHORTCUTS,
    targetDeviceId: peerId,
    targetDeviceName: '테스트 폰',
  });
  await command('smoke_notifications');

  // 1) Empty clipboard notifies without sending.
  await command('smoke_clipboard', { paths: [] });
  await command('smoke_quick_send');
  const emptyNotices = await command('smoke_notifications');
  assert.ok(
    emptyNotices.some((n) => n.body.includes('파일이나 캡처 이미지가 클립보드에 없어요')),
    `unexpected empty-clipboard notices: ${JSON.stringify(emptyNotices)}`,
  );

  // 2) Clipboard file sends immediately in the background and notifies completion.
  await command('smoke_clipboard', { paths: [f1] });
  await command('smoke_quick_send');
  const fileNotices = await command('smoke_notifications');
  assert.ok(
    fileNotices.some((n) => n.title === '클립보드 직접 전송 완료' && n.body.includes('테스트 폰')),
    `unexpected file quick-send notices: ${JSON.stringify(fileNotices)}`,
  );

  // 3) Captured image encodes to PNG, sends, and removes the temporary PNG afterward.
  await command('smoke_clipboard', {
    image: { width: 2, height: 2, rgba: [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255] },
  });
  await command('smoke_quick_send');
  const imgNotices = await command('smoke_notifications');
  assert.ok(
    imgNotices.some((n) => n.title === '클립보드 직접 전송 완료'),
    `unexpected image quick-send notices: ${JSON.stringify(imgNotices)}`,
  );

  // 4) A copied link to a post sends all of its media and leaves none of them on the server.
  const pendingBefore = (await api('/api/v1/direct-transfers/storage')).pendingCount;
  await command('smoke_clipboard', { text: POST });
  await command('smoke_quick_send');
  const linkNotices = await command('smoke_notifications');
  assert.deepEqual(
    linkNotices.map((n) => n.body),
    ['Bluesky 미디어를 불러와 테스트 폰으로 보내는 중...', 'Bluesky 미디어 2개를 테스트 폰으로 보냈어요'],
  );
  assert.equal((await api('/api/v1/direct-transfers/storage')).pendingCount, pendingBefore + 1);

  // 5) A post without media and any other text send nothing and say why.
  for (const [copied, reason] of [
    [POST.replace('two', 'none'), '가져올 이미지나 영상이 없어요'],
    ['그냥 글', 'SNS 게시물 링크가 없어'],
  ]) {
    await command('smoke_clipboard', { text: copied });
    await command('smoke_quick_send');
    const notices = await command('smoke_notifications');
    assert.ok(notices.at(-1).body.includes(reason), `unexpected notices: ${JSON.stringify(notices)}`);
  }
  assert.equal((await api('/api/v1/direct-transfers/storage')).pendingCount, pendingBefore + 1);

  const leftovers = fs.existsSync(PASTED) ? fs.readdirSync(PASTED) : [];
  assert.deepEqual(leftovers, [], `temporary quick-send PNG was not cleaned up: ${JSON.stringify(leftovers)}`);

  // 6) Direct save shortcut extracts copied SNS media into the save folder and clicking its completion notice opens that folder.
  const saveDir = path.join(HOME, 'Downloads/ArielDrop');
  await command('smoke_opened_folders');
  await command('smoke_clipboard', { text: POST });
  await command('smoke_quick_save');
  const saveNotices = await command('smoke_notifications');
  assert.deepEqual(
    saveNotices.map((n) => n.body),
    ['Bluesky 미디어를 불러와 저장하는 중...', 'Bluesky 미디어 2개를 저장했어요.'],
  );
  const saveDoneNotice = saveNotices.at(-1);
  assert.equal(saveDoneNotice.title, 'SNS 미디어 저장 완료');
  assert.ok(saveDoneNotice.id > 0, `expected actionable notification id: ${JSON.stringify(saveDoneNotice)}`);
  assert.ok(fs.existsSync(path.join(saveDir, 'bluesky_artist_example_two_01.png')));
  assert.ok(fs.existsSync(path.join(saveDir, 'bluesky_artist_example_two_02.png')));
  await command('smoke_click_notification', { id: saveDoneNotice.id });
  assert.deepEqual(await command('smoke_opened_folders'), [saveDir]);

  // 7) Direct save refuses non-SNS text and empty clipboard without writing files.
  for (const [clipArgs, reason] of [
    [{ text: '그냥 글' }, 'SNS 게시물 링크가 없어 저장하지 않았어요'],
    [{ paths: [] }, '저장할 SNS 게시물 링크가 클립보드에 없어요'],
  ]) {
    await command('smoke_clipboard', clipArgs);
    await command('smoke_quick_save');
    const notices = await command('smoke_notifications');
    assert.ok(notices.at(-1).body.includes(reason), `unexpected save notices: ${JSON.stringify(notices)}`);
  }

  // 8) The shortcuts for the page in the browser stay silent unless that page is a post.
  const savedBefore = fs.readdirSync(saveDir);
  const pendingBeforePage = (await api('/api/v1/direct-transfers/storage')).pendingCount;
  for (const url of [null, 'https://example.com/hello', 'https://bsky.app/profile/artist.example', 'about:blank']) {
    for (const name of BROWSER_SHORTCUTS) {
      assert.deepEqual(await pressBrowserShortcut(name, url), [], `${name} is not silent for ${url}`);
    }
  }
  assert.deepEqual(fs.readdirSync(saveDir), savedBefore);

  const pageSaved = await pressBrowserShortcut('smoke_quick_browser_save', POST);
  assert.deepEqual(
    pageSaved.map((n) => [n.title, n.body]),
    [
      ['SNS 미디어 저장', 'Bluesky 미디어를 불러와 저장하는 중...'],
      ['SNS 미디어 저장 완료', 'Bluesky 미디어 2개를 저장했어요.'],
    ],
  );
  const pageFiles = fs.readdirSync(saveDir).filter((name) => !savedBefore.includes(name));
  assert.equal(pageFiles.length, 2, `unexpected saved files: ${JSON.stringify(pageFiles)}`);
  for (const name of pageFiles) assert.equal(sha256(fs.readFileSync(path.join(saveDir, name))), sha256(picture));
  await command('smoke_click_notification', { id: pageSaved.at(-1).id });
  assert.deepEqual(await command('smoke_opened_folders'), [saveDir]);
  assert.equal((await api('/api/v1/direct-transfers/storage')).pendingCount, pendingBeforePage);

  // An address bar leaves out the scheme.
  const pageSent = await pressBrowserShortcut('smoke_quick_browser_send', POST.replace('https://', ''));
  assert.deepEqual(
    pageSent.map((n) => [n.title, n.body]),
    [
      ['현재 페이지 직접 전송', 'Bluesky 미디어를 불러와 테스트 폰으로 보내는 중...'],
      ['현재 페이지 직접 전송 완료', 'Bluesky 미디어 2개를 테스트 폰으로 보냈어요'],
    ],
  );
  assert.equal((await api('/api/v1/direct-transfers/storage')).pendingCount, pendingBeforePage + 1);
  const pageFailed = await pressBrowserShortcut('smoke_quick_browser_send', POST.replace('two', 'none'));
  assert.equal(pageFailed.at(-1).title, '현재 페이지 직접 전송 실패');
  assert.ok(pageFailed.at(-1).body.includes('가져올 이미지나 영상이 없어요'));

  // 9) Auto-received direct transfer completion notice also opens the save folder on banner click.
  await command('set_auto_receive', { enabled: true });
  await command('smoke_notifications');
  await command('smoke_opened_folders');
  const selfDevice = (await api('/api/v1/admin/devices')).items.find((d) => d.id !== peerId);
  assert.ok(selfDevice, 'could not locate desktop self device');
  const autoForm = new FormData();
  autoForm.append('targetDeviceId', selfDevice.id);
  autoForm.append('files', new Blob(['auto-received']), '자동수신.txt');
  await api('/api/v1/direct-transfers', { method: 'POST', body: autoForm });
  const receivedNotice = await until('auto-receive completion notification', async () => {
    const notices = await command('smoke_notifications');
    return notices.find((n) => n.title === '직접 전송 수신 완료');
  });
  assert.ok(receivedNotice.id > 0, `expected actionable auto-receive notice: ${JSON.stringify(receivedNotice)}`);
  assert.equal(fs.readFileSync(path.join(saveDir, '자동수신.txt'), 'utf8'), 'auto-received');
  await command('smoke_click_notification', { id: receivedNotice.id });
  assert.deepEqual(await command('smoke_opened_folders'), [saveDir]);
  await command('set_auto_receive', { enabled: false });

  await click('[data-testid=direct-pc-back-home-btn]');
  await until('back in lobby', () => inPage(`return Boolean(document.querySelector('[data-testid=pc-lobby-panel]'))`));
});

const seconds = ((Date.now() - start) / 1000).toFixed(1);
console.log(failures.length > 0 ? `failed: ${failures.join(', ')}` : `all steps passed in ${seconds}s`);
app.kill();
proxy.close();
loginPages.close();
backend.child.kill();
await sleep(300);
fs.rmSync(WORK, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(failures.length > 0 ? 1 : 0);
