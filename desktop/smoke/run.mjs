// Installs the real app, drives it against the real backend and lets it update itself.
// usage: node desktop/smoke/run.mjs <old package> <new package> <new package signature> <out dir>
// Packages are the NSIS installer on Windows and the .app.tar.gz on macOS, built with `smoke`.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [oldPackage, newPackage, signatureFile, outDir] = process.argv.slice(2).map((p) => path.resolve(p));
const isMac = process.platform === 'darwin';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = isMac
  ? path.join(os.homedir(), 'Applications/ArielDrop.app/Contents/MacOS/ArielDrop')
  : path.join(process.env.LOCALAPPDATA ?? '', 'ArielDrop', 'ArielDrop.exe');
const SAVED = path.join(os.homedir(), 'Downloads', 'ArielDrop');
let SCRIPTS = path.join(os.tmpdir(), 'ariel-smoke');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'ariel-work-'));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const failures = [];
/** Runs one part. A build takes long, so the parts after a failed one still get their try. */
async function step(text, run) {
  console.log(`- ${text}`);
  try {
    await run();
  } catch (err) {
    failures.push(text);
    console.error(err);
    screenshot(`failed-${failures.length}`);
  }
}

async function until(what, check, seconds = 60) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try {
      const result = await check();
      if (result) return result;
    } catch (err) {
      last = err;
    }
    await sleep(300);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
}

let lastScript = 0;
/** Runs the body of an async function in the page of the app. */
async function inPage(body, seconds = 20) {
  lastScript += 1;
  const file = path.join(SCRIPTS, `s${process.pid}-${lastScript}`);
  fs.writeFileSync(`${file}.tmp`, body);
  fs.renameSync(`${file}.tmp`, `${file}.js`);
  const end = Date.now() + seconds * 1000;
  while (!fs.existsSync(`${file}.out`)) {
    if (Date.now() > end) {
      fs.rmSync(`${file}.js`, { force: true });
      throw new Error(`no answer from the page: ${body.slice(0, 80)}`);
    }
    await sleep(50);
  }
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
const home = () => inPage(`document.querySelector('[data-testid=panel-back-home-btn]')?.click();`);
const loaded = (alt) =>
  until(`the picture ${alt}`, () =>
    inPage(`const img = document.querySelector('img[alt="${alt}"]'); return Boolean(img?.naturalWidth)`),
  );
const fill = (label, value) =>
  inPage(`const el = document.querySelector('[aria-label="${label}"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));`);

function screenshot(name) {
  const file = path.join(outDir, `${name}.png`);
  try {
    if (isMac) execFileSync('screencapture', ['-x', file]);
    else {
      execFileSync('powershell', [
        '-NoProfile',
        '-Command',
        `Add-Type -AssemblyName System.Windows.Forms, System.Drawing;
         $s = [System.Windows.Forms.SystemInformation]::VirtualScreen;
         $b = New-Object System.Drawing.Bitmap $s.Width, $s.Height;
         [System.Drawing.Graphics]::FromImage($b).CopyFromScreen($s.Location, [System.Drawing.Point]::Empty, $s.Size);
         $b.Save('${file}')`,
      ]);
    }
  } catch (err) {
    console.log(`  (no screenshot ${name}: ${err.message.split('\n')[0]})`);
  }
}

/** Tells what the system did with the notification, as the runner may keep it off the screen. */
function describeNotification() {
  const [program, args] = isMac
    ? ['log', ['show', '--last', '20', '--style', 'compact', '--predicate', 'eventMessage CONTAINS[c] "com.arieldrop.desktop" AND (process == "usernoted" OR process == "NotificationCenter" OR process == "ArielDrop")']]
    : ['reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings', '/s', '/f', 'ariel']];
  try {
    const lines = execFileSync(program, args, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n');
    console.log(lines.slice(0, 30).map((line) => `  ${line.slice(0, 300)}`).join('\n'));
  } catch (err) {
    console.log(`  (nothing known about the notification: ${err.message.split('\n')[0]})`);
  }
}

function install(file) {
  if (!isMac) {
    execFileSync(file, ['/S'], { stdio: 'inherit' });
    return;
  }
  const folder = path.join(os.homedir(), 'Applications');
  fs.mkdirSync(folder, { recursive: true });
  execFileSync('tar', ['-xzf', file, '-C', folder]);
}

const launch = (...args) => spawn(APP, args, { detached: true, stdio: 'ignore' }).unref();

const quoted = (value) => `'${value.replaceAll("'", "''")}'`;
const powershell = (script) =>
  execFileSync('powershell', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    `$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; . ${quoted(path.join(HERE, 'windows.ps1'))}; ${script}`,
  ])
    .toString()
    .trim();

/** A Windows account of its own, as the one of the workflow always has administrator rights. */
const USER = 'arielsmoke';
const PASSWORD = `Aa1!${crypto.randomBytes(5).toString('hex')}`;
/** Windows answers questions for an administrator by itself: yes for an administrator, no for others. */
function setAdministrator(isAdministrator) {
  powershell(`
    $members = @(Get-LocalGroupMember Administrators | Where-Object Name -like '*\\${USER}');
    if ($members.Count -ne ${isAdministrator ? 1 : 0}) {
      ${isAdministrator ? 'Add' : 'Remove'}-LocalGroupMember Administrators -Member ${USER}
    }`);
}
const asUser = (file, args, wait) =>
  Number(
    powershell(
      `[Smoke]::Run('${USER}', '${PASSWORD}', ${quoted(`"${file}" ${args}`)}, $${wait})`,
    ),
  );
/** Runs a program with the rights of the user until it ends and returns its exit code. */
const runAsUser = (file, args) => asUser(file, args, true);
const startAsUser = (file) => asUser(file, '', false);

function pressMacKey(code) {
  const script = `tell application "System Events"
    set frontmost of process "ArielDrop" to true
    key code ${code}
  end tell`;
  execFileSync('osascript', ['-e', script], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 20_000 });
}

let macKeysWork;
/** Whether macOS lets this script press keys in the app. */
function canPressMacKeys() {
  if (macKeysWork === undefined) {
    try {
      pressMacKey(63); // The fn key does nothing by itself.
      macKeysWork = true;
    } catch (err) {
      macKeysWork = false;
      console.log(`  (no keys on this system, so the dialogs are skipped: ${err.message})`);
    }
  }
  return macKeysWork;
}

/**
 * Presses a button that asks where to save and answers the dialog. `place` is the file or folder to choose,
 * or null to close it. Returns what was chosen: on macOS a script only takes what the dialog offers.
 */
async function choosePlace(press, { place, offered, shot }) {
  const skipped = isMac && !canPressMacKeys();
  if (skipped) await command('smoke_answer', { folder: place && SAVED });
  await press();
  await sleep(3000);
  if (skipped) return offered;
  screenshot(shot);
  if (isMac) {
    pressMacKey(place === null ? 53 : 36); // Escape or Return
    return offered;
  }
  const answer = () =>
    powershell(
      `Answer-Dialog ${quoted(place ?? '')} $${place !== null}`,
    );
  console.log(`  dialog: ${await until('the dialog', answer)}`);
  await until('the closed dialog', async () => {
    await sleep(1000);
    return answer() === '';
  });
  return place;
}

async function startBackend() {
  const child = spawn(
    process.execPath,
    [path.join(HERE, '../src-tauri/core/tests/server.mjs'), path.join(WORK, 'server')],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const [line] = await new Promise((resolve) =>
    createInterface({ input: child.stdout }).once('line', (first) => resolve([first])),
  );
  return { child, ...JSON.parse(line) };
}

async function main() {
  fs.rmSync(SCRIPTS, { recursive: true, force: true });
  fs.mkdirSync(SCRIPTS, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });
  const backend = await startBackend();
  const api = async (url, init) => (await fetch(`${backend.internal}${url}`, init)).json();
  const sendToApp = async (name, content) => {
    const form = new FormData();
    const [device] = (await api('/api/v1/admin/devices')).items;
    form.append('targetDeviceId', device.id);
    form.append('files', new Blob([content]), name);
    const sent = await api('/api/v1/direct-transfers', { method: 'POST', body: form });
    assert.equal(sent.transfer?.status, 'PENDING', JSON.stringify(sent));
  };
  const register = async () => {
    await fill('서버 주소', backend.external);
    await clickText('기기 등록');
    await until('the registration', async () => (await state()).status === 'PENDING');
    const [device] = (await api('/api/v1/admin/devices')).items;
    assert.equal(device.model, (await state()).osName);
    await api(`/api/v1/admin/devices/${device.id}/approve`, { method: 'POST' });
    await until('the approval', async () => (await state()).status === 'APPROVED');
  };
  const publishNewVersion = () => {
    const releases = path.join(WORK, 'server/releases/desktop');
    fs.mkdirSync(releases, { recursive: true });
    const fileName = isMac ? 'new.app.tar.gz' : 'new-setup.exe';
    fs.copyFileSync(newPackage, path.join(releases, fileName));
    const content = fs.readFileSync(newPackage);
    const platform = {
      fileName,
      sha256: sha256(content),
      size: content.length,
      signature: fs.readFileSync(signatureFile, 'utf8').trim(),
    };
    fs.writeFileSync(
      path.join(releases, 'latest.json'),
      JSON.stringify({
        version: process.env.NEW_VERSION,
        changelog: '흐름 시험',
        publishedAt: Date.now(),
        platforms: { [isMac ? 'darwin-aarch64' : 'windows-x86_64']: platform },
      }),
    );
  };
  const installUpdate = async () => {
    await clickText('지금 업데이트');
    await until('the download', async () => (await state()).update.phase === 'ready');
    await clickText('설치하기');
    return until('the new version', async () => {
      const now = await state();
      return now.appVersion === process.env.NEW_VERSION && now;
    }, 180);
  };
  const waitingOnServer = async () => (await api('/api/v1/direct-transfers/storage')).pendingCount;
  const saved = (name) => path.join(SAVED, name);
  const picture = fs.readFileSync(path.join(HERE, '../src-tauri/icons/128x128.png'));
  const big = crypto.randomBytes(40 * 1024 * 1024);

  await step('install and start: the first run asks for the server', async () => {
    install(oldPackage);
    launch();
    await until('the first screen', async () => (await text()).includes('먼저 연결할 서버 주소를 입력하세요'));
    const before = await state();
    console.log(`  ${before.deviceName}, ${before.osName}, v${before.appVersion}`);
    assert.match(before.osName, isMac ? /^macOS \d+$/ : /^Windows \d+$/);
    const size = await command('smoke_window');
    console.log(`  window ${JSON.stringify(size)}`);
    // Windows does not let a window grow beyond a small screen.
    const fits = size.width >= Math.min(1180, size.screenWidth) && size.height >= Math.min(760, size.screenHeight - 80);
    assert.ok(size.visible && fits);
    screenshot('1-first-run');
  });

  await step('register and get approved', async () => {
    await register();
    await click('[data-testid=panel-back-home-btn]');
    await until('the lobby', async () => (await text()).includes('연결됨'));
    await sleep(1500);
    screenshot('2-lobby');
  });

  await step('upload files from disk and show their pictures', async () => {
    fs.writeFileSync(path.join(WORK, '여행 사진.png'), picture);
    fs.writeFileSync(path.join(WORK, '큰 파일.bin'), big);
    await home();
    await click('[data-testid=pc-nav-upload]');
    await command('smoke_drop', { paths: ['여행 사진.png', '큰 파일.bin'].map((name) => path.join(WORK, name)) });
    await loaded('여행 사진.png');
    screenshot('3-upload');
    await click('[data-testid=upload-submit-btn]');
    const bundle = await until('the upload', async () => (await api('/api/v1/bundles')).items[0]);
    const hashes = Object.fromEntries(bundle.files.map((file) => [file.originalName, file.sha256]));
    assert.deepEqual(hashes, { '여행 사진.png': sha256(picture), '큰 파일.bin': sha256(big) });
  });

  let chosen = path.join(WORK, '고른 곳');
  const downloads = async () => (await state()).downloads;
  const finishedDownload = (kind) =>
    until('the end of the download', async () => {
      const last = (await downloads()).at(-1);
      return last?.kind === kind && !last.running && last;
    });

  await step('ask where to save a file and tell where it is', async () => {
    fs.mkdirSync(chosen);
    chosen = fs.realpathSync.native(chosen); // The folder of temporary files may have a short name.
    await home();
    await click('[data-testid=pc-nav-download]');
    await loaded('여행 사진.png');
    screenshot('4-download');
    const file = await choosePlace(() => click('[aria-label="여행 사진.png 다운로드"]'), {
      place: path.join(chosen, '내 사진.png'),
      offered: saved('여행 사진.png'),
      shot: '4a-save-dialog',
    });
    const done = await finishedDownload('file');
    assert.equal(done.error, null);
    assert.equal(sha256(fs.readFileSync(file)), sha256(picture));
    // macOS hands out Korean names in decomposed form.
    assert.ok(done.location.normalize().endsWith(path.basename(file).normalize()), done.location);
    await until('the place on the screen', async () => (await text()).includes(done.location));
    screenshot('4b-saved');
  });

  await step('download nothing when the dialog is closed', async () => {
    const before = JSON.stringify(await downloads());
    await choosePlace(() => clickText('ZIP으로 다운로드'), { place: null, offered: null, shot: '4c-zip-dialog' });
    await sleep(2000);
    assert.equal(JSON.stringify(await downloads()), before);
  });

  await step('save all files into one folder and open it', async () => {
    const folder = await choosePlace(() => clickText('한 번에 다운로드'), {
      place: chosen,
      offered: SAVED,
      shot: '4d-folder-dialog',
    });
    const done = await finishedDownload('all');
    assert.deepEqual([done.savedCount, done.failedCount], [2, 0]);
    assert.equal(sha256(fs.readFileSync(path.join(folder, '큰 파일.bin'))), sha256(big));
    assert.ok(!fs.readdirSync(folder).some((name) => name.endsWith('.part')));
    await clickText('폴더 열기');
    if (!isMac) {
      const selected = `@((New-Object -ComObject Shell.Application).Windows() | ForEach-Object { $_.Document.SelectedItems() } | ForEach-Object Path)`;
      const file = quoted(path.join(folder, '여행 사진.png'));
      await until('the file selected in Explorer', () => powershell(`${selected} -contains ${file}`) === 'True');
    }
    await sleep(2000);
    screenshot('4e-folder');
    assert.ok(!(await text()).includes('저장한 파일을 찾을 수 없습니다'));
    launch(); // Brings the app back to the front.
  });

  await step('receive a direct transfer after asking', async () => {
    await home();
    await command('smoke_close');
    await until('the hidden window', async () => !(await command('smoke_window')).visible);
    await sendToApp('물어보고.txt', 'ask');
    await until('the request', async () => (await state()).pending.length === 1);
    await sleep(1500);
    screenshot('5-notification');
    describeNotification();
    launch(); // A second start only brings the running app back.
    await until('the window', async () => (await command('smoke_window')).visible);
    await until('the receive screen', async () => (await text()).includes('물어보고.txt'));
    await sleep(1000);
    screenshot('6-receive');
    await clickText('수신하기');
    await until('the file', () => fs.existsSync(saved('물어보고.txt')));
    await until('the confirmation', async () => (await waitingOnServer()) === 0);
  });

  await step('receive by itself while the window is closed', async () => {
    await home();
    await click('[data-testid=pc-nav-settings]');
    await click('[role=switch][aria-label="직접 전송 자동 수신"]');
    await until('the setting', async () => (await api('/api/v1/admin/devices')).items[0].directReceiveEnabled);
    await click('[role=switch][aria-label="시스템 시작 시 실행"]');
    await until('the startup entry', async () => (await state()).launchAtStartup);
    if (isMac) {
      const agents = path.join(os.homedir(), 'Library/LaunchAgents');
      const entry = fs.readdirSync(agents).find((name) => /ariel/i.test(name));
      assert.match(fs.readFileSync(path.join(agents, entry), 'utf8'), /--hidden/);
    } else {
      // An app with administrator rights, like here, registers for all users.
      const entries = ['HKCU', 'HKLM'].map((root) =>
        execFileSync('reg', ['query', `${root}\\Software\\Microsoft\\Windows\\CurrentVersion\\Run`]).toString(),
      );
      assert.match(entries.join(), /ArielDrop\.exe.*--hidden/);
    }
    screenshot('7-settings');
    await command('smoke_close');
    await sendToApp('알아서.txt', 'auto');
    await until('the file', () => fs.existsSync(saved('알아서.txt')));
    await until('the confirmation', async () => (await waitingOnServer()) === 0);
  });

  await step('update to the new version', async () => {
    publishNewVersion();
    launch();
    await home();
    await click('[data-testid=pc-nav-settings]');
    await until('the offer', async () => (await state()).update.release?.version === process.env.NEW_VERSION);
    screenshot('8-update');
    const after = await installUpdate();
    assert.equal(after.status, 'APPROVED');
    assert.equal(after.autoReceive, true);
    await until('its window', async () => (await command('smoke_window')).visible);
    await until('the connection', async () => (await text()).includes('연결됨'));
    await sendToApp('업데이트 뒤.txt', 'after');
    await until('a file for the new version', () => fs.existsSync(saved('업데이트 뒤.txt')));
    screenshot('9-updated');
  });

  await step('forget a device that the server deleted', async () => {
    const [device] = (await api('/api/v1/admin/devices')).items;
    await api(`/api/v1/admin/devices/${device.id}`, { method: 'DELETE' });
    await until('the missing registration', async () => (await state()).status === 'UNREGISTERED');
  });

  if (!isMac) {
    const folder = path.join(process.env.ProgramFiles, 'ArielDrop');
    const inFolder = path.join(folder, 'ArielDrop.exe');
    const cmd = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
    const shared = path.join(process.env.PUBLIC, 'ariel-smoke');
    const setup = path.join(shared, 'old-setup.exe');
    const acl = (target) => execFileSync('icacls', [target]).toString();
    const userMayChange = new RegExp(`${USER}:\\(OI\\)\\(CI\\)\\(M\\)`, 'i');
    const version = (file) => powershell(`(Get-Item ${quoted(file)}).VersionInfo.ProductVersion`);
    let userData = '';
    const closeApp = async () => {
      try {
        execFileSync('taskkill', ['/F', '/T', '/IM', 'ArielDrop.exe'], { stdio: 'ignore' });
      } catch {
        // It was not running.
      }
      await sleep(2000);
    };
    const findUpdate = async () => {
      await home();
      await click('[data-testid=pc-nav-settings]');
      await until('the offer', async () => (await state()).update.release?.version === process.env.NEW_VERSION);
    };

    await step('prepare an account without administrator rights', async () => {
      await closeApp();
      execFileSync('net', ['user', USER, PASSWORD, '/add'], { stdio: 'ignore' });
      powershell(`
        $policies = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
        Set-ItemProperty $policies ConsentPromptBehaviorAdmin 0;
        Set-ItemProperty $policies ConsentPromptBehaviorUser 0`);
      fs.mkdirSync(shared, { recursive: true });
      fs.copyFileSync(oldPackage, setup);
      execFileSync('icacls', [shared, '/grant', `${USER}:(OI)(CI)M`], { stdio: 'ignore' });
      const answer = path.join(shared, 'folder.txt');
      runAsUser(cmd, `/c echo %LOCALAPPDATA%>${answer}`);
      userData = fs.readFileSync(answer, 'utf8').trim();
      assert.match(userData, new RegExp(USER, 'i'));
      SCRIPTS = path.join(userData, 'Temp', 'ariel-smoke');
      fs.mkdirSync(SCRIPTS, { recursive: true });

      const probe = path.join(process.env.ProgramFiles, 'ariel-probe');
      for (const isAdministrator of [false, true]) {
        setAdministrator(isAdministrator);
        assert.notEqual(runAsUser(cmd, `/c mkdir "${probe}"`), 0);
        assert.ok(!fs.existsSync(probe), 'the account must not write to Program Files by itself');
      }
    });

    await step('install into the default folder without an administrator', async () => {
      setAdministrator(false);
      assert.equal(runAsUser(setup, '/S'), 0);
      assert.ok(fs.existsSync(path.join(userData, 'ArielDrop', 'ArielDrop.exe')));
    });

    await step('do not install into Program Files when the administrator refuses', async () => {
      setAdministrator(false);
      assert.equal(runAsUser(setup, `/S /D=${folder}`), 2);
      assert.ok(!fs.existsSync(folder));
    });

    await step('install into Program Files when the administrator allows it', async () => {
      setAdministrator(true);
      const before = acl(process.env.ProgramFiles);
      assert.equal(runAsUser(setup, `/S /D=${folder}`), 0);
      assert.ok(fs.existsSync(inFolder));
      assert.match(acl(folder), userMayChange);
      assert.equal(acl(process.env.ProgramFiles), before);
    });

    await step('update in Program Files without an administrator', async () => {
      setAdministrator(false);
      startAsUser(inFolder);
      await until('the first screen', async () => (await text()).includes('먼저 연결할 서버 주소를 입력하세요'), 120);
      await register();
      startAsUser(inFolder); // Brings the running app back, which looks for an update then.
      await findUpdate();
      await installUpdate();
      assert.ok(version(inFolder).startsWith(process.env.NEW_VERSION));
      screenshot('10-program-files');
    });

    await step('keep the old version when the administrator refuses an update', async () => {
      await closeApp();
      fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
      powershell(`Start-Process -Wait ${quoted(setup)} ${quoted(`/S /D=${folder}`)}`);
      assert.doesNotMatch(acl(folder), userMayChange);
      setAdministrator(false);
      startAsUser(inFolder);
      await until('the app', async () => (await state()).status === 'APPROVED', 120);
      await findUpdate();
      await clickText('지금 업데이트');
      await until('the download', async () => (await state()).update.phase === 'ready');
      await clickText('설치하기');
      await sleep(5000);
      screenshot('11-refused');
      const message = await until('the message', () => powershell("[Smoke]::CloseMessage('관리자 권한을 얻지 못해')"));
      console.log(`  ${message.replaceAll(/\s+/g, ' ')}`);
      await until('the old version', async () => (await state()).appVersion === '0.0.1', 120);
      assert.doesNotMatch(acl(folder), userMayChange);
    });

    await step('update an app that an administrator installed, asking once', async () => {
      await closeApp();
      setAdministrator(true);
      startAsUser(inFolder);
      await until('the app', async () => (await state()).status === 'APPROVED', 120);
      await findUpdate();
      await installUpdate();
      assert.ok(version(inFolder).startsWith(process.env.NEW_VERSION));
      assert.match(acl(folder), userMayChange);
    });

    await step('leave a folder with other files alone', async () => {
      await closeApp();
      const other = path.join(process.env.ProgramFiles, 'ariel-other');
      fs.mkdirSync(other, { recursive: true });
      fs.writeFileSync(path.join(other, 'keep.txt'), 'keep');
      const before = acl(other);
      assert.equal(runAsUser(setup, `/S /D=${other}`), 2);
      assert.equal(acl(other), before);
      assert.deepEqual(fs.readdirSync(other), ['keep.txt']);
    });
  }
  backend.child.kill();
  if (failures.length > 0) throw new Error(`failed: ${failures.join(', ')}`);
  console.log('all steps passed');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
