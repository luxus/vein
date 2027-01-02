#!/bin/sh
# Compiler wrapper for the Blood `pkg/ui` native Linux host.
#
# Blood clears CPATH/C_INCLUDE_PATH and runs the compiler with a sanitized
# environment. Replay the host dev-shell flags, expand `@response-file`
# invocations, and locate XCB + HarfBuzz + FreeType + Wayland.
# EGL/GLES3/wayland-egl are loaded dynamically via dlopen at runtime (zero link deps).
set -eu
cc="${BLOOD_HOST_CC:-}"
if [ -z "$cc" ] && command -v blood >/dev/null 2>&1; then
    blood_bin="$(command -v blood)"
    if [ -r "$blood_bin" ]; then
        nix_cc="$(sed -n 's/^default_cc="\([^"]*\)"$/\1/p' "$blood_bin" | head -n 1 || true)"
        if [ -n "$nix_cc" ] && [ -x "$nix_cc" ]; then
            cc="$nix_cc"
        fi
    fi
fi
cc="${cc:-clang}"

flags="${NIX_CFLAGS_COMPILE:-} -DUI_LINUX_HAS_GLES=1"
libs=""

if [ -z "${NIX_BUILD_TOP:-}" ]; then
for dir in /nix/store/*-libxcb-*-dev/include; do
    [ -f "$dir/xcb/xcb.h" ] && flags="$flags -isystem $dir" && break
done
for dir in /nix/store/*-harfbuzz-*-dev/include/harfbuzz; do
    [ -f "$dir/hb.h" ] && flags="$flags -isystem $dir" && break
done
for dir in /nix/store/*-harfbuzz-*/lib; do
    if [ -f "$dir/libharfbuzz.so" ] && file -L "$dir/libharfbuzz.so" | grep -q "64-bit"; then
        libs="$libs -L$dir -Wl,-rpath,$dir"
        break
    fi
done
for dir in /nix/store/*-libxcb-1.*/lib; do
    if [ -f "$dir/libxcb.so" ] && [ -f "$dir/libxcb-randr.so" ] \
        && file -L "$dir/libxcb.so" | grep -q "64-bit"; then
        libs="$libs -L$dir"
        break
    fi
done
for dir in /nix/store/*-libei-*/lib; do
    if [ -f "$dir/libei.so.1" ] && file -L "$dir/libei.so.1" | grep -q "64-bit"; then
        libs="$libs -Wl,-rpath,$dir"
        break
    fi
done
fi

if command -v pkg-config >/dev/null 2>&1; then
    for pkg in wayland-client xkbcommon fontconfig freetype2 harfbuzz xcb xcb-randr; do
        add=$(pkg-config --cflags --libs "$pkg" 2>/dev/null) && flags="$flags $add"
    done
    ei_dir=$(pkg-config --variable=libdir libei-1.0 2>/dev/null || true)
    if [ -n "$ei_dir" ] && [ -d "$ei_dir" ]; then
        libs="$libs -Wl,-rpath,$ei_dir"
    fi
fi

# shellcheck disable=SC2046
set -- $flags $libs $(for arg in "$@"; do
    case "$arg" in
        @*) cat "${arg#@}" ;;
        *) printf '%s\n' "$arg" ;;
    esac
done)
exec "$cc" "$@"
