#!/usr/bin/env bash
set -euo pipefail

BLOOD_WEB_REPO="${BLOOD_WEB_REPO:-https://github.com/anomalyco/blood-web.git}"
BLOOD_WEB_REV="${BLOOD_WEB_REV:-aaac6b06d773f6c325d56d3e3efe28e17a64129e}"
BLOOD_DB="${BLOOD_DB:-target/blood-store}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$SCRIPT_DIR"

if [[ ! -d .blood-web/pkg/web/build ]] || [[ -L .blood-web ]] || [[ "$(cat .blood-web/.rev 2>/dev/null || true)" != "$BLOOD_WEB_REV" ]]; then
    rm -rf .blood-web target/blood-store
    if [[ -n "${BLOOD_WEB_DIR:-}" ]]; then
        mkdir -p .blood-web
        cp -a "$BLOOD_WEB_DIR/pkg" "$BLOOD_WEB_DIR/js" .blood-web/
    elif [[ -d "$REPO_ROOT/../blood-web/pkg/web/build" ]]; then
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

mkdir -p target

# Verify site/src/ui-web matches vendored pkg/ui/web (byte-identical host.js + recorded render.js.patch).
if [[ -f "$REPO_ROOT/blood/vendor/ui/web/js/host.js" ]]; then
    if ! cmp -s "$REPO_ROOT/blood/vendor/ui/web/js/host.js" src/ui-web/host.js; then
        echo "ERROR: site/src/ui-web/host.js drifted from blood/vendor/ui/web/js/host.js" >&2
        exit 1
    fi
    actual_patch="$(diff -u --label a/render.js --label b/render.js "$REPO_ROOT/blood/vendor/ui/web/js/render.js" src/ui-web/render.js || true)"
    if ! printf '%s\n' "$actual_patch" | diff -u src/ui-web/render.js.patch - >/dev/null; then
        echo "ERROR: site/src/ui-web/render.js drifted from recorded site/src/ui-web/render.js.patch" >&2
        exit 1
    fi
fi

run_inner() {
    local wasm_cc="$1"
    local host_cc_wrapper="$2"
    export BLOOD_CALLS=off

    blood --db "$BLOOD_DB" check --all-errors
    blood --db "$BLOOD_DB" lint vein_site_app vein_site_builder
    if [[ "${SKIP_TESTS:-0}" != "1" ]]; then
        BLOOD_HOST_CC="${BLOOD_HOST_CC:-clang}" BLOOD_CC="$host_cc_wrapper" \
            blood --db "$BLOOD_DB" test --engine native app/app_tests.blood
    fi

    BLOOD_CC="$wasm_cc" blood --db "$BLOOD_DB" build vein_site_app.root \
        -o target/page.wasm --emit cdylib --target wasm32-unknown-unknown --opt z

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
        ' target/page.wasm
    fi

    BLOOD_HOST_CC="${BLOOD_HOST_CC:-clang}" BLOOD_CC="$host_cc_wrapper" \
        blood --db "$BLOOD_DB" build vein_site_builder.main -o target/site-build

    rm -rf dist
    ./target/site-build dist/assets
    mkdir -p "$REPO_ROOT/blood/target"
    (cd "$REPO_ROOT/blood" && blood pkg fetch && BLOOD_HOST_CC="${BLOOD_HOST_CC:-clang}" BLOOD_CC="$host_cc_wrapper" blood build vein_tool.main -o target/vein-tool)
    "$REPO_ROOT/blood/target/vein-tool" build-manifest \
        --src "$REPO_ROOT/blood/vein_app/data" \
        --out "$SCRIPT_DIR/dist/assets/data"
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
    nix develop "path:$REPO_ROOT" -c bash -c '
        set -euo pipefail
        export BLOOD_CALLS=off
        site_dir="$1"
        wasm_cc="$2"
        host_cc_wrapper="$3"
        blood_db="$4"
        cd "$site_dir"
        blood --db "$blood_db" check --all-errors
        blood --db "$blood_db" lint vein_site_app vein_site_builder
        if [[ "${SKIP_TESTS:-0}" != "1" ]]; then
            BLOOD_HOST_CC=clang BLOOD_CC="$host_cc_wrapper" \
                blood --db "$blood_db" test --engine native app/app_tests.blood
        fi
        BLOOD_CC="$wasm_cc" blood --db "$blood_db" build vein_site_app.root \
            -o target/page.wasm --emit cdylib --target wasm32-unknown-unknown --opt z
        if command -v node >/dev/null 2>&1; then
            node -e '\''
                const fs = require("fs");
                const p = process.argv[1];
                const m = new WebAssembly.Module(fs.readFileSync(p));
                const imps = WebAssembly.Module.imports(m);
                if (imps.length !== 0) {
                    console.error("ERROR: unexpected WASM imports in", p, imps);
                    process.exit(1);
                }
                console.log("OK zero-import:", p);
            '\'' target/page.wasm
        fi
        BLOOD_HOST_CC=clang BLOOD_CC="$host_cc_wrapper" \
            blood --db "$blood_db" build vein_site_builder.main -o target/site-build
        rm -rf dist
        ./target/site-build dist/assets
        mkdir -p "$5/blood/target"
        (cd "$5/blood" && blood pkg fetch && BLOOD_HOST_CC=clang BLOOD_CC="$host_cc_wrapper" blood build vein_tool.main -o target/vein-tool)
        "$5/blood/target/vein-tool" build-manifest \
            --src "$5/blood/vein_app/data" \
            --out "$1/dist/assets/data"
    ' _ "$SCRIPT_DIR" "${UNWRAPPED_CLANG:-clang}" "$REPO_ROOT/blood/cc.sh" "$BLOOD_DB" "$REPO_ROOT"
fi
