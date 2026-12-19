#!/usr/bin/env bash
set -euo pipefail

SIGNING_DIR="${ARIEL_SIGNING_DIR:-$HOME/.config/ariel-drop}"
KEYSTORE_PATH="$SIGNING_DIR/release.keystore"
PROPS_PATH="$SIGNING_DIR/signing.properties"
KEY_ALIAS="${ARIEL_KEY_ALIAS:-arieldrop}"

if [[ -e "$KEYSTORE_PATH" && -e "$PROPS_PATH" ]]; then
  echo "Signing keystore and properties already exist at $SIGNING_DIR (skipping generation)."
  exit 0
fi

if [[ -e "$KEYSTORE_PATH" || -e "$PROPS_PATH" ]]; then
  echo "Error: partial signing files found in $SIGNING_DIR. Remove or restore both files manually to avoid losing your signing key." >&2
  exit 1
fi

command -v keytool >/dev/null 2>&1 || { echo "Error: keytool is required" >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "Error: openssl is required" >&2; exit 1; }

umask 077
mkdir -p "$SIGNING_DIR"
chmod 700 "$SIGNING_DIR"

PASS="$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 32)"
if [[ ${#PASS} -lt 24 ]]; then
  echo "Error: failed to generate signing password" >&2
  exit 1
fi

export ARIEL_KS_PASS="$PASS"
trap 'unset ARIEL_KS_PASS PASS' EXIT

keytool -genkeypair \
  -noprompt \
  -keystore "$KEYSTORE_PATH" \
  -storetype PKCS12 \
  -alias "$KEY_ALIAS" \
  -keyalg RSA \
  -keysize 2048 \
  -validity 10000 \
  -storepass:env ARIEL_KS_PASS \
  -keypass:env ARIEL_KS_PASS \
  -dname "CN=ArielDrop, O=Personal"

chmod 600 "$KEYSTORE_PATH"

cat > "$PROPS_PATH" <<EOF
storeFile=$KEYSTORE_PATH
storePassword=$PASS
keyAlias=$KEY_ALIAS
keyPassword=$PASS
EOF
chmod 600 "$PROPS_PATH"

echo "Created release keystore at $KEYSTORE_PATH"
echo "Created signing properties at $PROPS_PATH (mode 600)"
keytool -list -v -keystore "$KEYSTORE_PATH" -storepass:env ARIEL_KS_PASS -alias "$KEY_ALIAS" \
  | grep -E '^\s*SHA256:' || true
