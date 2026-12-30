#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
blood_dir="$(cd "$script_dir/.." && pwd)"
cc="${BLOOD_HOST_CC:-${BLOOD_CC:-clang}}"

tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

san_flags=()
san_label="none"
probe_src="$tmp_dir/probe.c"
probe_bin="$tmp_dir/probe"
printf 'int main(void) { return 0; }\n' > "$probe_src"

if "$cc" -std=c11 -O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer "$probe_src" -o "$probe_bin" >/dev/null 2>&1; then
    if "$probe_bin" >/dev/null 2>&1; then
        san_flags=(-fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer)
        san_label="address,undefined"
    elif ASAN_OPTIONS=detect_leaks=0 "$probe_bin" >/dev/null 2>&1; then
        san_flags=(-fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer)
        san_label="address,undefined (detect_leaks=0)"
        export ASAN_OPTIONS="${ASAN_OPTIONS:-detect_leaks=0}"
    fi
fi

echo "test-c-shims: cc=$cc sanitizers=$san_label"

test_bin="$tmp_dir/test_c_shims"
"$cc" -std=c11 -O1 -g -Wall -Wextra -Werror -pthread \
    "${san_flags[@]}" \
    "$blood_dir/vein_platform/tests/test_c_shims.c" \
    "$blood_dir/vein_platform/fs_private.c" \
    "$blood_dir/vein_platform/linux_runtime.c" \
    "$blood_dir/vein_trade/fs_private.c" \
    "$blood_dir/vein_chrome_sync/unix_ipc.c" \
    -o "$test_bin"
"$test_bin"

for src in \
    "$blood_dir/vein_platform/linux_native.c" \
    "$blood_dir/vein_platform/linux_evdev.c" \
    "$blood_dir/vein_platform/linux_ei.c" \
    "$blood_dir/vein_platform/linux_x11_clip.c" \
    "$blood_dir/vein_platform/linux_tray.c" \
    "$blood_dir/vein_platform/linux_tray_dbus.c" \
    "$blood_dir/vein_platform/linux_runtime.c"
do
    "$cc" -std=c11 -fsyntax-only -Wall -Wextra -Werror -Wno-unused-command-line-argument "$src"
done
echo "ok: linux C shim syntax checks (-std=c11 -Wall -Wextra -Werror)"
