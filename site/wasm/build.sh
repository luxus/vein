#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_WASM="$SCRIPT_DIR/../public/vein-web.wasm"
OUT_UI_WASM="$SCRIPT_DIR/../public/vein-ui.wasm"

mkdir -p "$(dirname "$OUT_WASM")" "$SCRIPT_DIR/../public/data"
cp "$REPO_ROOT/blood/vein_app/data/trade2_stats.json" "$SCRIPT_DIR/../public/data/"
cp "$REPO_ROOT/blood/vein_app/data/stat_aliases.json" "$SCRIPT_DIR/../public/data/"
cp "$REPO_ROOT/blood/vein_app/data/lower_better_stats.json" "$SCRIPT_DIR/../public/data/"

build_all() {
    local wasm_cc="$1"
    local host_cc_wrapper="$2"
    echo "==> checking and testing vein_web (blood 0.0.28)"
    (cd "$SCRIPT_DIR" && BLOOD_HOST_CC="${BLOOD_HOST_CC:-clang}" BLOOD_CC="$host_cc_wrapper" blood check . && BLOOD_HOST_CC="${BLOOD_HOST_CC:-clang}" BLOOD_CC="$host_cc_wrapper" blood test .)

    echo "==> building vein-web.wasm with BLOOD_CC=$wasm_cc"
    (cd "$SCRIPT_DIR" && BLOOD_CC="$wasm_cc" blood build . --emit cdylib --target wasm32-unknown-unknown -o "$OUT_WASM")

    echo "==> fetching blood workspace packages & building vein-ui.wasm with BLOOD_CC=$wasm_cc"
    (cd "$REPO_ROOT/blood" && blood pkg fetch >/dev/null && BLOOD_CC="$wasm_cc" blood build vein_web_ui --emit cdylib --target wasm32-unknown-unknown -o "$OUT_UI_WASM")
}

if command -v blood >/dev/null 2>&1 && blood --version 2>/dev/null | grep -q "0.0.28"; then
    if [[ -n "${IN_NIX_SHELL:-}" ]]; then
        UNWRAPPED_CLANG="$(ls -d /nix/store/*-clang-21.*/bin/clang 2>/dev/null | grep -v wrapper | head -n 1 || true)"
        build_all "${UNWRAPPED_CLANG:-clang}" "$REPO_ROOT/blood/cc.sh"
    else
        build_all "${BLOOD_WASM_CC:-clang}" "${BLOOD_CC:-clang}"
    fi
else
    UNWRAPPED_CLANG="$(ls -d /nix/store/*-clang-21.*/bin/clang 2>/dev/null | grep -v wrapper | head -n 1 || true)"
    if [[ -z "$UNWRAPPED_CLANG" ]]; then
        echo "error: unwrapped clang-21 not found in /nix/store" >&2
        exit 1
    fi
    nix develop "path:$REPO_ROOT" -c bash -c '
        set -euo pipefail
        script_dir="$1"
        repo_root="$2"
        wasm_cc="$3"
        out_wasm="$4"
        out_ui_wasm="$5"
        echo "==> checking and testing vein_web inside nix develop (blood 0.0.28)"
        (cd "$script_dir" && BLOOD_HOST_CC=clang BLOOD_CC="$repo_root/blood/cc.sh" blood check . && BLOOD_HOST_CC=clang BLOOD_CC="$repo_root/blood/cc.sh" blood test .)
        echo "==> building vein-web.wasm with BLOOD_CC=$wasm_cc"
        (cd "$script_dir" && BLOOD_CC="$wasm_cc" blood build . --emit cdylib --target wasm32-unknown-unknown -o "$out_wasm")
        echo "==> building vein-ui.wasm (1:1 pkg/ui/web overlay) with BLOOD_CC=$wasm_cc"
        (cd "$repo_root/blood" && BLOOD_CC="$wasm_cc" blood build vein_web_ui --emit cdylib --target wasm32-unknown-unknown -o "$out_ui_wasm")
    ' _ "$SCRIPT_DIR" "$REPO_ROOT" "$UNWRAPPED_CLANG" "$OUT_WASM" "$OUT_UI_WASM"
fi

if command -v node >/dev/null 2>&1; then
    node -e '
        const fs = require("fs");
        for (const p of process.argv.slice(1)) {
            const m = new WebAssembly.Module(fs.readFileSync(p));
            const imps = WebAssembly.Module.imports(m);
            if (imps.length !== 0) {
                console.error("ERROR: unexpected WASM imports in", p, imps);
                process.exit(1);
            }
            console.log("OK zero-import:", p);
        }
    ' "$OUT_WASM" "$OUT_UI_WASM"
fi

ls -lh "$OUT_WASM" "$OUT_UI_WASM"
