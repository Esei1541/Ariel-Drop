// Verifies platform-specific install, startup registration, self-update, and Windows permissions.
// usage: node desktop/smoke/run.mjs <old package> <new package> <new package signature>
// Packages are the NSIS installer on Windows and the .app.tar.gz on macOS, built with `smoke`.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const [oldPackage, newPackage, signatureFile] = process.argv.slice(2).map((p) => path.resolve(p));
const isMac = process.platform === 'darwin';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = isMac
  ? path.join(os.homedir(), 'Applications/ArielDrop.app/Contents/MacOS/ArielDrop')
  : path.join(process.env.LOCALAPPDATA ?? '', 'ArielDrop', 'ArielDrop.exe');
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
const fill = (label, value) =>
  inPage(`const el = document.querySelector('[aria-label="${label}"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event('input', { bubbles: true }));`);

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
  const backend = await startBackend();
  const api = async (url, init) => (await fetch(`${backend.internal}${url}`, init)).json();
  const register = async () => {
    await fill('서버 주소', backend.external);
    await clickText('기기 등록');
    await until('the registration', async () => (await state()).status === 'PENDING');
    const [device] = (await api('/api/v1/admin/devices')).items;
    assert.equal(device.model, (await state()).osName);
    await api(`/api/v1/admin/devices/${device.id}/approve`, {
      method: 'POST',
      headers: { 'X-Ariel-Admin': '1' },
    });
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
        changelog: '플랫폼 설치 및 업데이트 확인',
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

  await step('install and start: the first run asks for the server', async () => {
    install(oldPackage);
    launch();
    await until('the first screen', async () => (await text()).includes('먼저 연결할 서버 주소를 입력하세요'));
    const before = await state();
    console.log(`  ${before.deviceName}, ${before.osName}, v${before.appVersion}`);
    assert.match(before.osName, isMac ? /^macOS \d+$/ : /^Windows \d+$/);
    const size = await command('smoke_window');
    console.log(`  window ${JSON.stringify(size)}`);
    // Small screens clamp the default window to the usable area, so check the minimum window size.
    const fits = size.width >= Math.min(400, size.screenWidth) && size.height >= Math.min(600, size.screenHeight);
    assert.ok(size.visible && fits);
  });

  await step('register, approve, and enable launch at startup', async () => {
    await register();
    await home();
    await until('the lobby', async () => (await text()).includes('연결됨'));
    await click('[data-testid=pc-nav-settings]');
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
  });

  await step('update to the new version', async () => {
    publishNewVersion();
    await command('smoke_close');
    await until('the hidden window', async () => !(await command('smoke_window')).visible);
    launch();
    await until('the window', async () => (await command('smoke_window')).visible);
    await home();
    await click('[data-testid=pc-nav-settings]');
    await until('the offer', async () => (await state()).update.release?.version === process.env.NEW_VERSION);
    const after = await installUpdate();
    assert.equal(after.status, 'APPROVED');
    await until('its window', async () => (await command('smoke_window')).visible);
    await until('the connection', async () => (await text()).includes('연결됨'));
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
