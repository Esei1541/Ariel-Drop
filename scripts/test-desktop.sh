#!/usr/bin/env bash
# Builds the real desktop app on this Linux machine and drives it on a virtual screen.
# Libraries, Rust and builds live in a cache. Nothing gets installed, and the checkout stays as it is.
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
CACHE="${ARIEL_DESKTOP_CACHE:-$HOME/.cache/ariel-drop-desktop}"
PACKAGES=(libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev pkg-config imagemagick-6.q16)

for tool in apt-get dpkg rsync curl node pnpm sudo xvfb-run dbus-run-session; do
  command -v "$tool" > /dev/null || { echo "Error: $tool is required" >&2; exit 1; }
done

mkdir -p "$CACHE"
exec 9> "$CACHE/lock"
flock -n 9 || { echo "Error: another test already uses $CACHE" >&2; exit 1; }

if [[ ! -f "$CACHE/libraries/complete" ]]; then
  echo "Downloading libraries (only the first time)"
  rm -rf "$CACHE/libraries" "$CACHE/packages"
  mkdir -p "$CACHE/libraries" "$CACHE/packages"
  (
    cd "$CACHE/packages"
    apt-get install -s --no-install-recommends "${PACKAGES[@]}" | awk '/^Inst/ {print $2}' | xargs apt-get download > /dev/null
    for package in *.deb; do dpkg -x "$package" "$CACHE/libraries"; done
  )
  rm -rf "$CACHE/packages"
  touch "$CACHE/libraries/complete"
fi

if [[ -d "$CACHE/libraries/usr/share/glib-2.0/schemas" && ! -f "$CACHE/libraries/usr/share/glib-2.0/schemas/gschemas.compiled" ]]; then
  SCHEMA_COMPILER="$(command -v glib-compile-schemas || true)"
  if [[ -z "$SCHEMA_COMPILER" && -x "$CACHE/libraries/usr/bin/glib-compile-schemas" ]]; then
    SCHEMA_COMPILER="$CACHE/libraries/usr/bin/glib-compile-schemas"
  fi
  if [[ -z "$SCHEMA_COMPILER" ]]; then
    echo "Error: glib-compile-schemas is required" >&2
    exit 1
  fi
  "$SCHEMA_COMPILER" "$CACHE/libraries/usr/share/glib-2.0/schemas"
fi

export RUSTUP_HOME="$CACHE/rustup" CARGO_HOME="$CACHE/cargo"
if ! "$CARGO_HOME/bin/cargo" --version > /dev/null 2>&1; then
  echo "Downloading Rust (only the first time)"
  curl -fsSL "https://static.rust-lang.org/rustup/dist/$(uname -m)-unknown-linux-gnu/rustup-init" -o "$CACHE/rustup-init"
  chmod +x "$CACHE/rustup-init"
  if ! output="$("$CACHE/rustup-init" -y --no-modify-path --profile minimal 2>&1)"; then
    echo "$output" >&2
    exit 1
  fi
fi

# A copy, as the server hands out web/dist of a checkout. Ignored files such as node_modules stay in it.
SOURCE="$CACHE/source"
rsync -a --delete --exclude=.git --exclude-from=<(
  git -C "$REPO_ROOT" ls-files --others --ignored --exclude-standard --directory | sed 's#^#/#'
  printf '%s\n' node_modules dist target gen
) "$REPO_ROOT/" "$SOURCE/"

prepare() {
  pnpm --dir "$SOURCE/$1" install --frozen-lockfile --prefer-offline > /dev/null
  pnpm --dir "$SOURCE/$1" run build > /dev/null
}
prepare backend & backend=$!
prepare web & web=$!
wait "$backend"
wait "$web"

OUT="$CACHE/out"
rm -rf "$OUT"
mkdir -p "$OUT"
# shellcheck disable=SC2016 # Expanded inside the namespace.
RUN='
  set -e
  cd "$SOURCE/desktop/src-tauri"
  "$CARGO_HOME/bin/cargo" test --locked --bin ariel-desktop
  "$CARGO_HOME/bin/cargo" check --locked --features tauri/custom-protocol
  "$CARGO_HOME/bin/cargo" build --locked --features smoke,tauri/custom-protocol
  exec dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1050x24" \
    node "$SOURCE/desktop/smoke/local.mjs" "$CARGO_TARGET_DIR/debug/ariel-desktop" "$OUT"
'
# The libraries lie over /usr for this command only.
# shellcheck disable=SC2016
sudo unshare --mount --propagation private bash -c '
  mount -t overlay overlay -o "ro,lowerdir=$1/usr:/usr" /usr
  user="$2"; shift 2
  exec sudo -u "$user" "$@"
' _ "$CACHE/libraries" "$(id -un)" \
  env HOME="$HOME" PATH="$CARGO_HOME/bin:$PATH" RUSTUP_HOME="$RUSTUP_HOME" CARGO_HOME="$CARGO_HOME" \
  CARGO_TARGET_DIR="$CACHE/target" CARGO_PROFILE_DEV_DEBUG=0 SOURCE="$SOURCE" OUT="$OUT" bash -c "$RUN"
echo "Screenshots: $OUT"
