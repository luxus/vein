set shell := ["bash", "-euo", "pipefail", "-c"]
set positional-arguments := true

# Run every static check and test.
ci: scripts

# Blood checks, tests (including pkg/verify proofs), C shim tests, guards, and bandage.
scripts: blood-check blood-test blood-c-tests blood-guards bandage

# Run static duplication, dead-code, and cognitive-complexity checks via bandage.
bandage:
    bandage --fail-on warn blood --top 0
    bandage complexity --fail-on warn blood --top 0

# Type-check and lint the Blood workspace.
blood-check:
    cd blood && blood check && blood lint vein_tool vein_core vein_trade vein_platform vein_overlay vein_app vein_chrome_sync promo_video vein_web_ui

# Report dead definitions across Blood workspace packages (advisory).
blood-dead:
    cd blood && blood lint --dead --entry vein_app.main --entry vein_tool.main --entry vein_chrome_sync.main --entry promo_video.main vein_tool vein_core vein_trade vein_platform vein_overlay vein_app vein_chrome_sync promo_video vein_web_ui

# Run all Blood workspace tests (including pkg/verify model proofs).
blood-test:
    cd blood && blood test

# Run C11 shim tests (ASan/UBSan when supported) and strict Linux C syntax checks.
blood-c-tests:
    bash blood/scripts/test-c-shims.sh

# Build and run the Blood repository guardrails and dependency budget.
blood-guards:
    mkdir -p blood/target
    cd blood && blood build vein_tool.main -o target/vein-tool
    ./blood/target/vein-tool guards .
    ./blood/target/vein-tool validate-knowledge --repo .

# Validate ingested PoE 2 crafting knowledge against canonical game data.
validate-knowledge *args:
    mkdir -p blood/target
    cd blood && blood build vein_tool.main -o target/vein-tool
    ./blood/target/vein-tool validate-knowledge {{args}}

# Build the native Blood overlay (`pkg/ui` direct-dlopen EGL 1.5 + GLES 3.0). Needs Clang 19+
# and the Wayland/XCB/xkbcommon/FreeType/Fontconfig/HarfBuzz development packages.
vein-app:
    mkdir -p blood/target
    cd blood && blood build vein_app.main -o target/vein

# Render and validate canonical preview screenshots (set LIBGL_ALWAYS_SOFTWARE=1 in headless CI).
screenshot-check:
    mkdir -p blood/target
    cd blood && blood build vein_tool.main -o target/vein-tool
    ./blood/target/vein-tool check-screenshots --render --bin blood/target/vein --out-dir blood/target/shots-verify

# Build and run the overlay.
run: vein-app
    ./blood/target/vein

# Sync stat aliases using the Blood tool.
sync-stats *args:
    mkdir -p blood/target
    cd blood && blood build vein_tool.main -o target/vein-tool
    ./blood/target/vein-tool sync-stats {{args}}

# Sync live PoE 2 game data and run the full CI audit (including corpus checks).
audit-data: sync-stats ci

# Sync Layer 1/2 RePoE PoE 2 mod pools and NeverSink chancing/crafting bases.
sync-craft-data *args:
    mkdir -p blood/target
    cd blood && blood build vein_tool.main -o target/vein-tool
    ./blood/target/vein-tool sync-craft {{args}}

# Build the standalone Blood Chrome Native Messaging host.
vein-chrome-sync:
    mkdir -p blood/target
    cd blood && blood build vein_chrome_sync.main -o target/vein-chrome-sync

# Build the Linux x86_64 single-file Flatpak bundle in dist/.
flatpak version="0.9.9":
    bash packaging/build-flatpak.sh "{{version}}"

# Build the Chrome MV3 extension pure-Blood WASM module (zero host imports via blood-web).
chrome-ext-wasm:
    bash extensions/chrome-ext-blood/build.sh

# Build the Chrome Web Store upload ZIP (strips pinned dev "key" and README.md).
chrome-store-zip:
    python3 -c 'import json, pathlib, zipfile; src = pathlib.Path("extensions/chrome-sync"); out = pathlib.Path("dist/vein-sync-chrome-web-store.zip"); out.parent.mkdir(parents=True, exist_ok=True); manifest = json.loads((src / "manifest.json").read_text()); assert manifest.get("manifest_version") == 3; manifest.pop("key", None); assert "key" not in manifest; top_files = ["ext.wasm", "blood-boot-prod.min.js", "blood-host.min.js", "blood-motion.min.js", "blood-net.min.js", "obsidian.css", "trade2_obsidian.css", "background.js", "popup.html", "popup.js", "overlay.html", "overlay.js", "content_isolated.js", "content_main.js"]; icon_files = sorted(str(p.relative_to(src)) for p in (src / "icons").rglob("*") if p.is_file()); files = top_files + icon_files; z = zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED); z.writestr("manifest.json", json.dumps(manifest, indent=2) + "\n"); [z.write(src / f, f) for f in files]; z.close(); print("Built", out, "count:", len(z.namelist()) if False else len(files) + 1)'

# Render the 10-second 1080p60 promo showcase via Blood + ffmpeg.
promo-video:
    mkdir -p blood/target dist
    cd blood && blood build promo_video.main -o target/promo-video
    ./blood/target/promo-video --out-wav dist/vein_demo.wav --screenshots docs/screenshots --raw-rgba \
        | ffmpeg -y -loglevel warning -f rawvideo -pix_fmt rgba -s 1920x1080 -r 60 -i - -i dist/vein_demo.wav \
            -c:v libx264 -pix_fmt yuv420p -crf 18 -preset medium -movflags +faststart \
            -c:a aac -b:a 192k -shortest dist/vein_demo.mp4

# Install binaries, data, fonts, Chrome extension, desktop entry, and icons under PREFIX (default: ~/.local).
install PREFIX="$HOME/.local":
    install -Dm755 blood/target/vein "{{PREFIX}}/bin/vein"
    if [ -f blood/target/vein-chrome-sync ]; then install -Dm755 blood/target/vein-chrome-sync "{{PREFIX}}/bin/vein-chrome-sync"; fi
    install -d "{{PREFIX}}/share/vein/data"
    install -m644 blood/vein_app/data/*.json blood/vein_app/data/*.ndjson blood/vein_app/data/*.png "{{PREFIX}}/share/vein/data/"
    install -d "{{PREFIX}}/share/vein/data/locales"
    install -m644 blood/vein_app/data/locales/*.json "{{PREFIX}}/share/vein/data/locales/"
    install -d "{{PREFIX}}/share/vein/fonts"
    install -m644 blood/vein_app/assets/fonts/*.ttf "{{PREFIX}}/share/vein/fonts/"
    install -m644 blood/vein_app/assets/fonts/LICENSE.txt "{{PREFIX}}/share/vein/fonts/"
    install -d "{{PREFIX}}/share/vein/extensions/chrome-sync"
    cp -r extensions/chrome-sync/. "{{PREFIX}}/share/vein/extensions/chrome-sync/"
    install -Dm644 packaging/vein.desktop "{{PREFIX}}/share/applications/vein.desktop"
    install -Dm644 packaging/vein.png "{{PREFIX}}/share/icons/hicolor/256x256/apps/vein.png"
    install -Dm644 extensions/chrome-sync/icons/icon128.png "{{PREFIX}}/share/icons/hicolor/128x128/apps/vein.png"
    install -Dm644 extensions/chrome-sync/icons/icon48.png "{{PREFIX}}/share/icons/hicolor/48x48/apps/vein.png"
    install -Dm644 extensions/chrome-sync/icons/icon16.png "{{PREFIX}}/share/icons/hicolor/16x16/apps/vein.png"
    install -Dm644 packaging/vein.png "{{PREFIX}}/share/pixmaps/vein.png"
    command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t "{{PREFIX}}/share/icons/hicolor" >/dev/null 2>&1 || true
    command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "{{PREFIX}}/share/applications" >/dev/null 2>&1 || true
