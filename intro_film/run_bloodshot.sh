#!/usr/bin/env bash
# Wrapper to build, verify, and run `intro_film/film/` via `../bloodshot` (Blood 0.0.30)
# while keeping `../bloodshot` git-clean at all times (trap ... EXIT cleanup).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
BS_ROOT="$(cd "$REPO_ROOT/../bloodshot" && pwd)"
FILM_NAME="${VEIN_FILM_NAME:-vein_intro}"
FILM_SRC="${VEIN_FILM_SRC:-$SCRIPT_DIR/film}"
BUILD_ROOT="$SCRIPT_DIR/build"
TMP_DIR="$BUILD_ROOT/bs_tmp"
STAGED_DIR="$BS_ROOT/src/examples/flagship/${FILM_NAME}"
CACHED_BIN="$TMP_DIR/${FILM_NAME}"

mkdir -p "$TMP_DIR" "$REPO_ROOT/dist"

cleanup() {
  rm -rf "$STAGED_DIR"
}
trap cleanup EXIT

find_nix_store_dir() {
  local pattern="$1"
  local candidate=""
  for candidate in /nix/store/*"$pattern"; do
    if [[ -d "$candidate" ]]; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done
  return 1
}

BLOOD_UI_DEV="$(find_nix_store_dir '-blood-ui-29.0.1.1-dev' || find_nix_store_dir '-wgpu-native-29.0.1.1-dev' || true)"
BLOOD_UI_LIB="$(find_nix_store_dir '-blood-ui-29.0.1.1' || find_nix_store_dir '-wgpu-native-29.0.1.1' || true)"
if [[ -z "$BLOOD_UI_DEV" || -z "$BLOOD_UI_LIB" ]]; then
  echo "run_bloodshot.sh: could not locate blood-ui / wgpu-native 29.0.1.1 in /nix/store" >&2
  exit 1
fi

mode="${1:-help}"
shift || true

run_in_env() {
  nix-shell -p clang lld pkg-config shaderc \
    ffmpeg.dev ffmpeg \
    wayland.dev wayland \
    libxkbcommon.dev libxkbcommon \
    libxcb.dev libxcb \
    fontconfig.dev fontconfig \
    harfbuzz.dev harfbuzz \
    freetype.dev freetype \
    fribidi.dev fribidi \
    icu.dev icu \
    libGLU.dev libGLU \
    cairo.dev cairo \
    libpng.dev libpng \
    libexif \
    zlib.dev zlib \
    vulkan-loader \
    liberation_ttf \
    dejavu_fonts \
    --run "$1"
}

ENV_SETUP='
set -euo pipefail
INCS="$(pkg-config --cflags-only-I libavformat libavcodec libavutil libswscale cairo fribidi libexif glu harfbuzz fontconfig freetype2 libpng zlib wayland-client xkbcommon xcb xcb-randr | tr " " "\n" | sed -n "s/^-I//p" | sort -u | paste -sd:)"
LIBS="$(pkg-config --libs-only-L libavformat libavcodec libavutil libswscale cairo fribidi libexif glu harfbuzz fontconfig freetype2 libpng zlib wayland-client xkbcommon xcb xcb-randr | tr " " "\n" | sed -n "s/^-L//p" | sort -u | paste -sd:)"
export CPATH="'"$BLOOD_UI_DEV"'/include:${INCS}${CPATH:+:$CPATH}"
export LIBRARY_PATH="'"$BLOOD_UI_LIB"'/lib:${LIBS}${LIBRARY_PATH:+:$LIBRARY_PATH}"
export LD_LIBRARY_PATH="/run/opengl-driver/lib:'"$BLOOD_UI_LIB"'/lib:${LIBS}${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export FONTCONFIG_FILE="'"$BS_ROOT"'/scripts/fonts-linux.conf"
export VEIN_REPO_ROOT="'"$REPO_ROOT"'"
export VEIN_SERIF_BOLD="$(fc-match -f "%{file}" "Liberation Serif:bold" 2>/dev/null || fc-match -f "%{file}" "DejaVu Serif:bold" 2>/dev/null || true)"
export VEIN_SERIF_ITALIC="$(fc-match -f "%{file}" "Liberation Serif:italic" 2>/dev/null || fc-match -f "%{file}" "DejaVu Serif:italic" 2>/dev/null || true)"
export VEIN_SERIF_REGULAR="$(fc-match -f "%{file}" "Liberation Serif:regular" 2>/dev/null || fc-match -f "%{file}" "DejaVu Serif:regular" 2>/dev/null || true)"
if [[ -d /tmp/bloodshot-cache-030 ]]; then
  export BLOOD_CACHE_DIR="/tmp/bloodshot-cache-030"
fi
REAL_CLANG="$(command -v clang)"
cat > "'"$TMP_DIR"'/blood-cc.sh" <<CCEOF
#!/usr/bin/env bash
export PATH="$PATH"
export CPATH="$CPATH"
export LIBRARY_PATH="$LIBRARY_PATH"
export NIX_CFLAGS_COMPILE="${NIX_CFLAGS_COMPILE:-}"
export NIX_LDFLAGS="${NIX_LDFLAGS:-}"
exec "$REAL_CLANG" "\$@"
CCEOF
chmod +x "'"$TMP_DIR"'/blood-cc.sh"
export BLOOD_CC="'"$TMP_DIR"'/blood-cc.sh"
'

stage_film() {
  rm -rf "$STAGED_DIR"
  mkdir -p "$STAGED_DIR"
  cp -a "$FILM_SRC/." "$STAGED_DIR/"
}

check_bs_clean() {
  if [[ -n "$(git -C "$BS_ROOT" status --short)" ]]; then
    echo "ERROR: $BS_ROOT is not git-clean!" >&2
    git -C "$BS_ROOT" status --short >&2
    exit 1
  fi
}

quote_args() {
  local out="" a
  for a in "$@"; do
    out+=" $(printf '%q' "$a")"
  done
  printf '%s' "$out"
}

case "$mode" in
  setup)
    run_in_env "$ENV_SETUP
      cd \"$BS_ROOT\"
      \"$BS_ROOT/scripts/bloodshot\" setup
    "
    check_bs_clean
    ;;
  copper-check)
    run_in_env "$ENV_SETUP
      cd \"$BS_ROOT\"
      \"$BS_ROOT/scripts/bloodshot\" verify copper_relay
    "
    check_bs_clean
    ;;
  build)
    stage_film
    run_in_env "$ENV_SETUP
      cd \"$BS_ROOT\"
      \"$BS_ROOT/scripts/bloodshot\" build \"$FILM_NAME\"
      cp -f \"$BS_ROOT/target/$FILM_NAME\" \"$CACHED_BIN\"
      chmod +x \"$CACHED_BIN\"
    "
    rm -rf "$STAGED_DIR"
    check_bs_clean
    ;;
  verify)
    stage_film
    ARGS_Q="$(quote_args "$@")"
    run_in_env "$ENV_SETUP
      cd \"$BS_ROOT\"
      \"$BS_ROOT/scripts/bloodshot\" verify \"$FILM_NAME\"$ARGS_Q
      cp -f \"$BS_ROOT/target/$FILM_NAME\" \"$CACHED_BIN\"
      chmod +x \"$CACHED_BIN\"
    "
    rm -rf "$STAGED_DIR"
    check_bs_clean
    ;;
  run)
    ARGS_Q="$(quote_args "$@")"
    run_in_env "$ENV_SETUP
      cd \"$BS_ROOT\"
      \"$CACHED_BIN\"$ARGS_Q
    "
    check_bs_clean
    ;;
  qa)
    ARGS_Q="$(quote_args "$@")"
    run_in_env "$ENV_SETUP
      cd \"$BS_ROOT\"
      \"$BS_ROOT/scripts/bloodshot\" qa$ARGS_Q
    "
    check_bs_clean
    ;;
  sheet)
    ARGS_Q="$(quote_args "$@")"
    run_in_env "$ENV_SETUP
      cd \"$BS_ROOT\"
      \"$BS_ROOT/scripts/bloodshot\" sheet$ARGS_Q
    "
    check_bs_clean
    ;;
  catalog)
    ARGS_Q="$(quote_args "$@")"
    run_in_env "$ENV_SETUP
      cd \"$BS_ROOT\"
      \"$BS_ROOT/scripts/bloodshot\" catalog$ARGS_Q
    "
    check_bs_clean
    ;;
  fonts)
    run_in_env "$ENV_SETUP
      echo \"VEIN_SERIF_REGULAR=\$VEIN_SERIF_REGULAR\"
      echo \"VEIN_SERIF_BOLD=\$VEIN_SERIF_BOLD\"
      echo \"VEIN_SERIF_ITALIC=\$VEIN_SERIF_ITALIC\"
    "
    ;;
  *)
    echo "usage: $0 {setup|copper-check|build|verify|run|qa|sheet|catalog|fonts} [args...]" >&2
    exit 2
    ;;
esac
