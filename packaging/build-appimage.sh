#!/usr/bin/env bash
# Build Linux x86_64 AppImage in dist/:
#   - vein-<version>-x86_64.AppImage (+ .sha256)
#
# Uses appimagetool 1.9.1 (SHA-256 verified) with --appimage-extract-and-run so
# it works inside container/CI runners without FUSE.
# Expects blood/target/vein (EGL 1.5 + GLES 3.0 loaded via dlopen at runtime).
set -euo pipefail

APPIMAGETOOL_VERSION="1.9.1"
APPIMAGETOOL_URL="https://github.com/AppImage/appimagetool/releases/download/${APPIMAGETOOL_VERSION}/appimagetool-x86_64.AppImage"
APPIMAGETOOL_SHA256="ed4ce84f0d9caff66f50bcca6ff6f35aae54ce8135408b3fa33abfc3cb384eb0"

root="$(cd "$(dirname "$0")/.." && pwd)"
version="${1:-0.9.8}"

if [[ ! -f "$root/blood/target/vein" ]]; then
  echo "error: blood/target/vein not found" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$root/dist"
appdir="$work/AppDir"
mkdir -p "$appdir/usr/bin" \
  "$appdir/usr/share/vein/data" \
  "$appdir/usr/share/vein/data/locales" \
  "$appdir/usr/share/vein/fonts" \
  "$appdir/usr/share/vein/extensions/chrome-sync"

install -Dm755 "$root/blood/target/vein" "$appdir/usr/bin/vein"
if [[ -f "$root/blood/target/vein-chrome-sync" ]]; then
  install -Dm755 "$root/blood/target/vein-chrome-sync" "$appdir/usr/bin/vein-chrome-sync"
fi
install -m644 "$root/blood/vein_app/data/"*.json "$root/blood/vein_app/data/"*.ndjson "$root/blood/vein_app/data/"*.png \
  "$appdir/usr/share/vein/data/"
install -m644 "$root/blood/vein_app/data/locales/"*.json \
  "$appdir/usr/share/vein/data/locales/"
install -m644 "$root/blood/vein_app/assets/fonts/"*.ttf \
  "$root/blood/vein_app/assets/fonts/LICENSE.txt" \
  "$appdir/usr/share/vein/fonts/"
cp -r "$root/extensions/chrome-sync/." "$appdir/usr/share/vein/extensions/chrome-sync/"

install -m644 "$root/packaging/ai.luxus.vein.desktop" "$appdir/ai.luxus.vein.desktop"
install -m644 "$root/packaging/vein.png" "$appdir/ai.luxus.vein.png"
ln -sf "ai.luxus.vein.png" "$appdir/.DirIcon"

cat > "$appdir/AppRun" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
APPDIR="$(cd "$(dirname "$0")" && pwd)"
export VEIN_DATA="${VEIN_DATA:-$APPDIR/usr/share/vein/data}"
exec "$APPDIR/usr/bin/vein" "$@"
EOF
chmod 0755 "$appdir/AppRun"

if command -v appimagetool >/dev/null 2>&1; then
  tool="appimagetool"
else
  tool="$work/appimagetool-x86_64.AppImage"
  curl --proto '=https' -fsSL --retry 3 --retry-delay 5 -o "$tool" "$APPIMAGETOOL_URL"
  echo "${APPIMAGETOOL_SHA256}  ${tool}" | sha256sum -c -
  chmod 0755 "$tool"
fi

out="$root/dist/vein-${version}-x86_64.AppImage"
rm -f "$out" "${out}.sha256"
if [[ "$tool" == "appimagetool" ]]; then
  ARCH=x86_64 "$tool" --no-appstream "$appdir" "$out"
else
  ARCH=x86_64 "$tool" --appimage-extract-and-run --no-appstream "$appdir" "$out"
fi
chmod 0755 "$out"

# Out-of-tree smoke test without requiring FUSE.
(cd "$work" && "$out" --appimage-extract-and-run --help >/dev/null)
(cd "$work" && printf 'Item Class: Body Armours\nRarity: Rare\nBrood Coat\nSlipstrike Vest\n--------\nQuality: +20%% (augmented)\nItem Level: 79\n--------\n+112(100-119) to maximum Life\n' | "$out" --appimage-extract-and-run parse >/dev/null)

(cd "$root/dist" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256")
echo "built $out ($(stat -c%s "$out") bytes)"
