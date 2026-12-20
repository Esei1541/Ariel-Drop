#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
ANDROID_DIR="$REPO_ROOT/android"
BACKEND_DIR="$REPO_ROOT/backend"

CHANGELOG=""
VERSION_CODE=""
VERSION_NAME=""
RELEASE_DIR="${APK_RELEASE_DIR:-}"
SKIP_BUILD=false
EXPLICIT_APK=""

usage() {
  cat <<'EOF'
Usage: scripts/publish-apk.sh [options]

Options:
  --changelog <text>       Release notes shown in the app
  --version-code <int>     Override Android versionCode for this build
  --version-name <str>     Override Android versionName for this build
  --release-dir <dir>      Output directory (default: APK_RELEASE_DIR or backend/data/releases)
  --skip-build             Publish existing release APK without running Gradle
  --apk <path>             Publish a specific signed APK file (implies --skip-build)
  -h, --help               Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --changelog)
      CHANGELOG="${2:-}"
      shift 2
      ;;
    --version-code)
      VERSION_CODE="${2:-}"
      shift 2
      ;;
    --version-name)
      VERSION_NAME="${2:-}"
      shift 2
      ;;
    --release-dir)
      RELEASE_DIR="${2:-}"
      shift 2
      ;;
    --skip-build)
      SKIP_BUILD=true
      shift
      ;;
    --apk)
      EXPLICIT_APK="${2:-}"
      SKIP_BUILD=true
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "${ANDROID_HOME:-}" && -d "$HOME/Android/Sdk" ]]; then
  export ANDROID_HOME="$HOME/Android/Sdk"
fi
if [[ -z "${ANDROID_SDK_ROOT:-}" && -n "${ANDROID_HOME:-}" ]]; then
  export ANDROID_SDK_ROOT="$ANDROID_HOME"
fi

if [[ -z "$RELEASE_DIR" ]]; then
  RELEASE_DIR="$(node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const backendDir = process.argv[1];
    let dataDir = "./data";
    let apkReleaseDir = "";
    const envPath = path.join(backendDir, ".env");
    if (fs.existsSync(envPath)) {
      for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const idx = trimmed.indexOf("=");
        if (idx <= 0) continue;
        const key = trimmed.slice(0, idx).trim();
        let val = trimmed.slice(idx + 1).trim();
        if ((val.startsWith("\"") && val.endsWith("\"")) || (val.startsWith("\x27") && val.endsWith("\x27"))) {
          val = val.slice(1, -1);
        }
        if (key === "DATA_DIR" && val) dataDir = val;
        if (key === "APK_RELEASE_DIR" && val) apkReleaseDir = val;
      }
    }
    const resolvedData = path.resolve(backendDir, dataDir);
    const resolvedRelease = apkReleaseDir ? path.resolve(backendDir, apkReleaseDir) : path.join(resolvedData, "releases");
    process.stdout.write(resolvedRelease);
  ' "$BACKEND_DIR")"
fi

if [[ "$SKIP_BUILD" == false ]]; then
  GRADLE_ARGS=("-p" "$ANDROID_DIR" ":app:assembleRelease")
  if [[ -n "$VERSION_CODE" ]]; then
    GRADLE_ARGS+=("-ParielVersionCode=$VERSION_CODE")
  fi
  if [[ -n "$VERSION_NAME" ]]; then
    GRADLE_ARGS+=("-ParielVersionName=$VERSION_NAME")
  fi
  "$ANDROID_DIR/gradlew" "${GRADLE_ARGS[@]}"
fi

APK_OUTPUT_DIR="$ANDROID_DIR/app/build/outputs/apk/release"
METADATA_JSON="$APK_OUTPUT_DIR/output-metadata.json"

if [[ -n "$EXPLICIT_APK" ]]; then
  APK_PATH="$(realpath "$EXPLICIT_APK")"
  SIBLING_META="$(dirname "$APK_PATH")/output-metadata.json"
  if [[ -f "$SIBLING_META" ]]; then
    METADATA_JSON="$SIBLING_META"
  else
    METADATA_JSON=""
  fi
else
  if [[ ! -f "$METADATA_JSON" ]]; then
    echo "Error: output-metadata.json not found at $METADATA_JSON" >&2
    exit 1
  fi
  OUTPUT_FILE="$(node -e '
    const fs = require("node:fs");
    const meta = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const elem = meta.elements && meta.elements[0];
    if (!elem || !elem.outputFile) process.exit(1);
    process.stdout.write(String(elem.outputFile));
  ' "$METADATA_JSON")"
  APK_PATH="$APK_OUTPUT_DIR/$OUTPUT_FILE"
fi

if [[ ! -f "$APK_PATH" ]]; then
  echo "Error: APK file not found at $APK_PATH" >&2
  exit 1
fi

if [[ "$(basename "$APK_PATH")" == *unsigned* ]]; then
  echo "Error: refusing to publish unsigned APK ($APK_PATH). Run scripts/init-release-signing.sh first." >&2
  exit 1
fi

# Verify APK is signed (v2/v3-aware) before publishing.
APKSIGNER=""
if command -v apksigner >/dev/null 2>&1; then
  APKSIGNER="$(command -v apksigner)"
elif [[ -n "${ANDROID_HOME:-}" && -d "$ANDROID_HOME/build-tools" ]]; then
  APKSIGNER="$(find "$ANDROID_HOME/build-tools" -maxdepth 2 -type f -name apksigner 2>/dev/null | sort -V | tail -n 1 || true)"
fi
if [[ -z "$APKSIGNER" || ! -x "$APKSIGNER" ]]; then
  echo "Error: apksigner is required to verify APK signatures (set ANDROID_HOME or install Android build-tools)." >&2
  exit 1
fi
"$APKSIGNER" verify --min-sdk-version 26 "$APK_PATH" >/dev/null

# Refuse an APK whose name-loaded classes lost their constructors in R8: it crashes on launch.
node "$SCRIPT_DIR/verify-apk-classes.mjs" "$APK_PATH"

if [[ -n "$METADATA_JSON" && -f "$METADATA_JSON" ]]; then
  META_VERSION_CODE="$(node -e '
    const fs = require("node:fs");
    const meta = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(String(meta.elements[0].versionCode));
  ' "$METADATA_JSON")"
  META_VERSION_NAME="$(node -e '
    const fs = require("node:fs");
    const meta = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(String(meta.elements[0].versionName));
  ' "$METADATA_JSON")"

  if [[ -n "$VERSION_CODE" && "$VERSION_CODE" != "$META_VERSION_CODE" ]]; then
    echo "Error: --version-code ($VERSION_CODE) does not match built APK metadata ($META_VERSION_CODE)." >&2
    exit 1
  fi
  if [[ -n "$VERSION_NAME" && "$VERSION_NAME" != "$META_VERSION_NAME" ]]; then
    echo "Error: --version-name ($VERSION_NAME) does not match built APK metadata ($META_VERSION_NAME)." >&2
    exit 1
  fi
  VERSION_CODE="${VERSION_CODE:-$META_VERSION_CODE}"
  VERSION_NAME="${VERSION_NAME:-$META_VERSION_NAME}"
fi

if ! [[ "$VERSION_CODE" =~ ^[1-9][0-9]*$ ]]; then
  echo "Error: valid positive integer --version-code is required (got: '$VERSION_CODE')" >&2
  exit 1
fi
if [[ -z "$VERSION_NAME" ]]; then
  echo "Error: non-empty --version-name is required" >&2
  exit 1
fi

mkdir -p "$RELEASE_DIR"

APK_SHA256="$(node -e '
  const crypto = require("node:crypto");
  const fs = require("node:fs");
  const hash = crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex");
  process.stdout.write(hash);
' "$APK_PATH")"
SHORT_SHA="${APK_SHA256:0:8}"

SAFE_VERSION_NAME="$(printf '%s' "$VERSION_NAME" | tr -cs 'A-Za-z0-9._-' '_' | sed 's/^_//;s/_$//')"
TARGET_FILENAME="arieldrop-v${VERSION_CODE}-${SAFE_VERSION_NAME:-release}-${SHORT_SHA}.apk"
TARGET_APK="$RELEASE_DIR/$TARGET_FILENAME"
TMP_APK="$RELEASE_DIR/.${TARGET_FILENAME}.tmp.$$"
TMP_MANIFEST="$RELEASE_DIR/.latest.json.tmp.$$"

cleanup_tmp() {
  rm -f "$TMP_APK" "$TMP_MANIFEST"
}
trap cleanup_tmp EXIT

if [[ ! -f "$TARGET_APK" ]]; then
  cp "$APK_PATH" "$TMP_APK"
  mv -f "$TMP_APK" "$TARGET_APK"
fi

node -e '
  const fs = require("node:fs");
  const [apkPath, tmpManifest, versionCodeRaw, versionName, fileName, hash, changelog] = process.argv.slice(1);
  const stat = fs.statSync(apkPath);
  const manifest = {
    versionCode: Number(versionCodeRaw),
    versionName,
    fileName,
    sha256: hash,
    size: stat.size,
    changelog: changelog.trim().length > 0 ? changelog.trim() : null,
    publishedAt: Date.now(),
  };
  fs.writeFileSync(tmpManifest, JSON.stringify(manifest, null, 2) + "\n", "utf8");
' "$TARGET_APK" "$TMP_MANIFEST" "$VERSION_CODE" "$VERSION_NAME" "$TARGET_FILENAME" "$APK_SHA256" "$CHANGELOG"

mv -f "$TMP_MANIFEST" "$RELEASE_DIR/latest.json"

# Remove stale APK files in the release directory.
shopt -s nullglob
for existing in "$RELEASE_DIR"/*.apk; do
  if [[ "$(basename "$existing")" != "$TARGET_FILENAME" ]]; then
    rm -f "$existing"
  fi
done
shopt -u nullglob

echo "Published ArielDrop v${VERSION_NAME} (code ${VERSION_CODE})"
echo "  APK:      $TARGET_APK"
echo "  Manifest: $RELEASE_DIR/latest.json"
