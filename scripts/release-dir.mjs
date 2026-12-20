// Prints the directory the server reads app releases from, following backend/.env.
import fs from 'node:fs';
import path from 'node:path';

const backendDir = process.argv[2];
const settings = { DATA_DIR: './data', APK_RELEASE_DIR: '' };
const envPath = path.join(backendDir, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || !(match[1] in settings)) continue;
    const value = match[2].replace(/^(["'])(.*)\1$/, '$2');
    if (value) settings[match[1]] = value;
  }
}
process.stdout.write(
  settings.APK_RELEASE_DIR
    ? path.resolve(backendDir, settings.APK_RELEASE_DIR)
    : path.join(path.resolve(backendDir, settings.DATA_DIR), 'releases'),
);
