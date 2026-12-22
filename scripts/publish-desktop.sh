#!/usr/bin/env bash
# Signs the desktop builds of a workflow run on this machine and publishes them to the server.
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
KEY="${ARIEL_DESKTOP_KEY:-$HOME/.config/ariel-drop/desktop-updater.key}"
RELEASE_DIR=""
RUN_ID=""
FROM_DIR=""
CHANGELOG=""

usage() {
  cat <<'EOF'
Usage: scripts/publish-desktop.sh (--run <id> | --from <dir>) --changelog <text> [options]

Options:
  --run <id>           Download the builds of this desktop-build.yml run with gh
  --from <dir>         Use builds that were already downloaded
  --changelog <text>   Release notes shown in the app
  --release-dir <dir>  Output directory (default: "desktop" in the release directory of the server)
  -h, --help           Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --run) RUN_ID="${2:-}"; shift 2 ;;
    --from) FROM_DIR="${2:-}"; shift 2 ;;
    --changelog) CHANGELOG="${2:-}"; shift 2 ;;
    --release-dir) RELEASE_DIR="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [[ -z "$RUN_ID" && -z "$FROM_DIR" ]]; then
  usage >&2
  exit 1
fi
if [[ ! -f "$KEY" ]]; then
  echo "Error: updater signing key not found at $KEY" >&2
  exit 1
fi

if [[ -z "$RELEASE_DIR" ]]; then
  RELEASE_DIR="${APK_RELEASE_DIR:-$(node "$REPO_ROOT/scripts/release-dir.mjs" "$REPO_ROOT/backend")}/desktop"
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
if [[ -n "$RUN_ID" ]]; then
  gh run download "$RUN_ID" -p 'arieldrop-desktop-*-build' -D "$WORK/download"
  FROM_DIR="$WORK/download"
fi

mkdir -p "$WORK/files"
find "$FROM_DIR" -type f \( -name 'SHA256SUMS*.txt' -o -name '*.app.tar.gz' -o -name '*-setup.exe' -o -name '*.dmg' \) \
  -exec cp {} "$WORK/files/" \;
(cd "$WORK/files" && cat SHA256SUMS*.txt | sha256sum --check --strict)

shopt -s nullglob
MAC=("$WORK/files"/ArielDrop_*_aarch64.app.tar.gz)
WINDOWS=("$WORK/files"/ArielDrop_*_x64-setup.exe)
DMG=("$WORK/files"/ArielDrop_*_aarch64.dmg)
shopt -u nullglob
if [[ ${#MAC[@]} -ne 1 || ${#WINDOWS[@]} -ne 1 || ${#DMG[@]} -ne 1 ]]; then
  echo "Error: expected one macOS build with its DMG and one Windows build in $FROM_DIR" >&2
  exit 1
fi
VERSION="$(basename "${MAC[0]}" | sed -E 's/^ArielDrop_([0-9]+\.[0-9]+\.[0-9]+)_.*/\1/')"
if [[ "$(basename "${WINDOWS[0]}")" != "ArielDrop_${VERSION}_x64-setup.exe" ||
  "$(basename "${DMG[0]}")" != "ArielDrop_${VERSION}_aarch64.dmg" ]]; then
  echo "Error: the macOS and Windows builds have different versions" >&2
  exit 1
fi
for file in "${MAC[0]}" "${WINDOWS[0]}" "${DMG[0]}"; do
  if ! cat "$WORK/files"/SHA256SUMS*.txt | awk '{ sub(/^\*/, "", $2); print $2 }' | grep -qxF "$(basename "$file")"; then
    echo "Error: no checksum for $(basename "$file")" >&2
    exit 1
  fi
done

for file in "${MAC[0]}" "${WINDOWS[0]}"; do
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${ARIEL_DESKTOP_KEY_PASSWORD:-}" \
    pnpm --dir "$REPO_ROOT/desktop" exec tauri signer sign \
    --private-key-path "$KEY" --app-version "$VERSION" "$file" >/dev/null
done

mkdir -p "$RELEASE_DIR"
node - "$RELEASE_DIR" "$VERSION" "$CHANGELOG" "${MAC[0]}" "${WINDOWS[0]}" "${DMG[0]}" \
  "$REPO_ROOT/desktop/src-tauri/tauri.conf.json" <<'EOF'
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const [dir, version, changelog, mac, windows, dmgSource, configPath] = process.argv.slice(2);
// Installed apps only accept the key they were built with, so a wrong one must not get published.
const keyId = (encoded) =>
  Buffer.from(Buffer.from(encoded, 'base64').toString('utf8').split('\n')[1], 'base64').toString('hex', 2, 10);
const { pubkey } = JSON.parse(fs.readFileSync(configPath, 'utf8')).plugins.updater;
for (const file of [mac, windows]) {
  if (keyId(fs.readFileSync(`${file}.sig`, 'utf8').trim()) !== keyId(pubkey)) {
    console.error('Error: the signing key does not belong to the public key in tauri.conf.json');
    process.exit(1);
  }
}
const manifestPath = path.join(dir, 'latest.json');
const numbers = (text) => text.split('.').map(Number);
const isOlder = (a, b) => {
  const index = a.findIndex((part, i) => part !== b[i]);
  return index >= 0 && a[index] < b[index];
};
if (fs.existsSync(manifestPath)) {
  const current = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).version;
  if (isOlder(numbers(version), numbers(current))) {
    console.error(`Error: v${version} is older than the published v${current}`);
    process.exit(1);
  }
}

const publish = (source) => {
  const content = fs.readFileSync(source);
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  // The hash keeps a rebuilt file of the same version apart from one being downloaded.
  const fileName = path.basename(source).replace(/^ArielDrop_/, `ArielDrop_${sha256.slice(0, 8)}_`);
  const temp = path.join(dir, `.${fileName}.tmp`);
  fs.writeFileSync(temp, content);
  fs.renameSync(temp, path.join(dir, fileName));
  return { fileName, sha256, size: content.length };
};
const publishSigned = (source) => ({
  ...publish(source),
  signature: fs.readFileSync(`${source}.sig`, 'utf8').trim(),
});
const platforms = { 'darwin-aarch64': publishSigned(mac), 'windows-x86_64': publishSigned(windows) };
// Only for the first installation, which the hub page offers. Installed apps update from `platforms`.
const dmg = publish(dmgSource);
const manifest = { version, changelog: changelog.trim() || null, publishedAt: Date.now(), platforms, dmg };
fs.writeFileSync(`${manifestPath}.tmp`, `${JSON.stringify(manifest, null, 2)}\n`);
fs.renameSync(`${manifestPath}.tmp`, manifestPath);

const kept = new Set([...Object.values(platforms), dmg].map((file) => file.fileName));
for (const name of fs.readdirSync(dir)) {
  const isOldBuild = /^ArielDrop_.*\.(app\.tar\.gz|exe|dmg)$/.test(name) && !kept.has(name);
  if (isOldBuild) fs.rmSync(path.join(dir, name));
}
console.log(`Published ArielDrop desktop v${version} to ${dir}`);
EOF
