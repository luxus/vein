#!/usr/bin/env bash
set -euo pipefail

BLOOD_WEB_REPO="${BLOOD_WEB_REPO:-https://github.com/anomalyco/blood-web.git}"
BLOOD_WEB_REV="${BLOOD_WEB_REV:-fa50a308124c955a44c814bb95917df16a11fcc8}"
BLOOD_DB="${BLOOD_DB:-target/blood-store}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_DIR="$REPO_ROOT/extensions/chrome-sync"
OUT_WASM="$OUT_DIR/ext.wasm"
OUT_BOOT="$OUT_DIR/blood-boot-prod.min.js"

cd "$SCRIPT_DIR"

if [[ ! -d .blood-web/pkg/web ]] || [[ -L .blood-web ]] || [[ "$(cat .blood-web/.rev 2>/dev/null || true)" != "$BLOOD_WEB_REV" ]]; then
    rm -rf .blood-web target/blood-store
    if [[ -n "${BLOOD_WEB_DIR:-}" ]]; then
        mkdir -p .blood-web
        cp -a "$BLOOD_WEB_DIR/pkg" "$BLOOD_WEB_DIR/js" .blood-web/
    elif [[ -d "$REPO_ROOT/../blood-web/pkg/web" ]]; then
        mkdir -p .blood-web
        cp -a "$REPO_ROOT/../blood-web/pkg" "$REPO_ROOT/../blood-web/js" .blood-web/
    else
        git init -q .blood-web
        git -C .blood-web remote add origin "$BLOOD_WEB_REPO"
        git -C .blood-web fetch -q --depth 1 origin "$BLOOD_WEB_REV"
        git -C .blood-web checkout -q FETCH_HEAD
    fi
    printf '%s\n' "$BLOOD_WEB_REV" > .blood-web/.rev
fi

mkdir -p target "$OUT_DIR"

run_inner() {
    local wasm_cc="$1"
    local host_cc_wrapper="$2"
    export BLOOD_CALLS=off

    blood --db "$BLOOD_DB" check --all-errors
    blood --db "$BLOOD_DB" lint vein_chrome_ext
    if [[ "${SKIP_TESTS:-0}" != "1" ]]; then
        BLOOD_HOST_CC="${BLOOD_HOST_CC:-clang}" BLOOD_CC="$host_cc_wrapper" \
            blood --db "$BLOOD_DB" test --engine native app/ext_tests.blood
    fi

    BLOOD_CC="$wasm_cc" blood --db "$BLOOD_DB" build vein_chrome_ext.root \
        -o "$OUT_WASM" --emit cdylib --target wasm32-unknown-unknown --opt z --lto full
}

if command -v blood >/dev/null 2>&1 && blood --version 2>/dev/null | grep -q "0.0.30"; then
    if [[ -n "${IN_NIX_SHELL:-}" ]]; then
        UNWRAPPED_CLANG="$(ls -d /nix/store/*-clang-21.*/bin/clang 2>/dev/null | grep -v wrapper | head -n 1 || true)"
        run_inner "${UNWRAPPED_CLANG:-clang}" "$REPO_ROOT/blood/cc.sh"
    else
        run_inner "${BLOOD_WASM_CC:-clang}" "${BLOOD_CC:-clang}"
    fi
else
    UNWRAPPED_CLANG="$(ls -d /nix/store/*-clang-21.*/bin/clang 2>/dev/null | grep -v wrapper | head -n 1 || true)"
    if [[ -z "$UNWRAPPED_CLANG" ]]; then
        echo "error: unwrapped clang-21 not found in /nix/store" >&2
        exit 1
    fi
    nix develop "path:$REPO_ROOT" -c bash -c '
        set -euo pipefail
        export BLOOD_CALLS=off
        ext_dir="$1"
        wasm_cc="$2"
        host_cc_wrapper="$3"
        blood_db="$4"
        out_wasm="$5"
        cd "$ext_dir"
        blood --db "$blood_db" check --all-errors
        blood --db "$blood_db" lint vein_chrome_ext
        if [[ "${SKIP_TESTS:-0}" != "1" ]]; then
            BLOOD_HOST_CC=clang BLOOD_CC="$host_cc_wrapper" \
                blood --db "$blood_db" test --engine native app/ext_tests.blood
        fi
        BLOOD_CC="$wasm_cc" blood --db "$blood_db" build vein_chrome_ext.root \
            -o "$out_wasm" --emit cdylib --target wasm32-unknown-unknown --opt z --lto full
    ' _ "$SCRIPT_DIR" "$UNWRAPPED_CLANG" "$REPO_ROOT/blood/cc.sh" "$BLOOD_DB" "$OUT_WASM"
fi

cp -f .blood-web/js/blood-boot-prod.min.js "$OUT_BOOT"
cp -f .blood-web/js/blood-host.min.js "$OUT_DIR/blood-host.min.js"
cp -f .blood-web/js/blood-motion.min.js "$OUT_DIR/blood-motion.min.js"
cp -f .blood-web/js/blood-net.min.js "$OUT_DIR/blood-net.min.js"

if command -v node >/dev/null 2>&1; then
    node -e '
        const fs = require("fs");
        const p = process.argv[1];
        const m = new WebAssembly.Module(fs.readFileSync(p));
        const imps = WebAssembly.Module.imports(m);
        if (imps.length !== 0) {
            console.error("ERROR: unexpected WASM imports in", p, imps);
            process.exit(1);
        }
        console.log("OK zero-import:", p);
    ' "$OUT_WASM"
fi

ls -lh "$OUT_WASM" "$OUT_BOOT" "$OUT_DIR/blood-host.min.js" "$OUT_DIR/blood-motion.min.js" "$OUT_DIR/blood-net.min.js"
