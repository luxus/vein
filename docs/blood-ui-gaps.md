# Blood Rewrite Ledger and `pkg/ui` Platform Gaps

Live status of `vein` in pure Blood (`.blood`). Updated for **`v0.9.9`** +
Blood **`v0.0.30`** (`c28f09053cb2fdabfd3bd6ee6aa8222ad3614309`) +
`grisetio/blood-nix` **`v0.11.0`** (`099288efcd8903807f3d17ecc854bed8f050d4e5`, offline `Ffi.archives` + in-process `libLLVM` + Linux `perf`)
(2026-12-31): signature Vein Bloody obsidian-crimson UI, transparent
click-through startup splash HUD, Awakening ritual + 4-step onboarding wizard,
Telemetry & Whisper Mini-HUD, Wealth tracker, Linux evdev / Windows XInput
gamepad support, Sidekick-style shortcuts, 10-language PoE 2 support,
`pkg/{motion,color,fuzzy,noise,html,gpu}` adoption, `v0.0.27` `vendor/{ui,abi}`
sync, strict zero-allow lint & `@budget` suites, mock-HTTP tests, Blood-native
guardrails, and the `vein.luxus.ai` dual-WASM showcase site.

## Product scope

- **Windows is first-class.** `pkg/ui/win` provides D3D12 + DirectWrite + Win32/DComp +
  UIA with zero external DLLs. `vein` ships hardened Win32 C shims (`win_native.c`,
  `win_hotkeys.c` with consuming `WH_KEYBOARD_LL`) and Blood wrappers for private
  atomic writes, Named Pipe IPC, `SendInput`, `ShellExecuteW`, cursor/PoE 2
  foreground detection, XInput gamepad (`win_gamepad.blood`), HKCU Native Messaging
  registration, and panel origin control.
- **Linux/Hyprland uses native `zwlr_layer_shell_v1`.** `FloatingPanel` popups open via
  `ui.Window.open_layer` (`WaylandLayer.Overlay`, `exclusive_zone: -1`, `keyboard: .OnDemand`, card-tight `wl_surface_set_input_region` via `WaylandHost.set_input_rect` so clicks outside the card pass straight through to PoE 2 / other apps without closing Vein or stealing keyboard focus, plus a PoE-2-scoped Hyprland Lua `Escape` dismiss bind)
  with Hyprland cursor-anchored margins, daemon hide/show (tray resident by default),
  a click-through `300×340` transparent startup splash HUD (`OverlayHud`), evdev
  gamepad (`linux_gamepad.blood`), and a custom `StatusNotifierItem` tray in
  `blood/vein_platform/linux_tray.c` + `tray.blood` (wired directly in `main.blood`).
- **Right click is opt-in; horizontal scroll is not a requirement.** The overlay uses
  left click, vertical scroll, and keyboard/controller cycling as primary input;
  right-click mod exclusion is exposed opt-in via `right_click_exclude_mod` (default `false`).

## Pins and toolchain

- Blood packages use `source: .Blood` (official **`v0.0.30`**, `c28f09053cb2fdabfd3bd6ee6aa8222ad3614309`)
  in `blood/*/package.blood` and are locked in `blood/package.lock` (21 verified deps,
  including `gpu`, `fuzzy`, `motion`, `color`, `noise`, `html`, `http`, `tls`, `tls.io`, `sql`, `sql.sqlite`, `bsqlite`, `image`, `verify`).
- Root `Grant` entries in `blood/workspace.blood` declare `source: .Blood` (`tls` direct `Dep` in `vein_app`, `sql.sqlite`/`bsqlite` include `.Random`). Although `blood-nix` `v0.11.0` (`#55`) now supports offline `Ffi.archives`, `vein_app` stays on `tls.Unaudited` because `vein_web_ui` depends on `vein_app` and targets `wasm32-unknown-unknown` (where `tls.awslc` fails closed with no `wasm32-unknown` prebuilt archive; adopting `tls.awslc` on desktop requires splitting a native-only entrypoint or moving shared UI views out of `vein_app`).
- Nix builds and dev shells use [`github:grisetio/blood-nix`](https://github.com/grisetio/blood-nix)
  pinned to **`099288efcd8903807f3d17ecc854bed8f050d4e5`** (`v0.11.0`, `blood` `0.0.30`,
  `CACHE_FORMAT` 52 / `f52`, offline `Ffi.archives` + in-process `libLLVM`).
- **Always run inside `nix develop path:.`**: the host `PATH` may carry an older
  `blood` (`0.0.22`/`0.0.23`).
- `blood/vendor/ui` and `blood/vendor/abi` are synced from `c28f09053cb2fdabfd3bd6ee6aa8222ad3614309`
  (`v0.0.30`) with our local patches below (upstream `compiler/check/provide/policy.blood`
  still disallows `Cap.Unsafe` for external `.blood/pkgs/*` dependencies, so local
  vendoring remains required).
- `blood/cc.sh` expands Blood's `@response-file` link invocations for wrapped compilers.
- `blood/scripts/ui-cc.sh` builds the native Linux `pkg/ui` host against Clang
  and Wayland/XCB/xkbcommon/FreeType/Fontconfig/HarfBuzz with `-DUI_LINUX_HAS_GLES=1`.
  `libEGL.so.1`, `libGLESv2.so.2`, and `libwayland-egl.so.1` are loaded lazily via
  `dlopen(..., RTLD_LAZY | RTLD_LOCAL)` at runtime (zero `wgpu`/Vulkan/EGL `DT_NEEDED`).
- `site/wasm/build.sh` runs `blood check`/`blood test` inside `nix develop path:.`
  (`0.0.26`) and compiles two zero-import WASM modules:
  - `site/public/vein-web.wasm` (~131 KB, FX & parser engine from `site/wasm/`),
  - `site/public/vein-ui.wasm` (~2.9 MB, 1:1 `pkg/ui/web` overlay from `blood/vein_web_ui`).

### Upstream Blood Sync Checkpoint

| Date | Commit (`anomalyco/blood`) | Notes |
|---|---|---|
| 2026-12-24 | `0d07ddcf89721ce27cff19f8a346029fc0f28937` (`v0.0.22`) | Initial `v0.5.0` pin + manual local patches `033f14b0`, `100ed29d` |
| 2026-12-25 | `08618a7c632b406c9baa69cd545212b9c7b51a90` (`dev`, `#4428`) | Full sync of locked deps + `vendor/ui` + `vendor/abi` + `flake.nix` on `blood 0.0.22` |
| 2026-12-25 | `f3fc22cb0beab5bef698feaf274a7d472deb61af` (`v0.0.23`) | Upgraded to official `v0.0.23`, switched `flake.nix` to `grisetio/blood-nix`, synced `vendor/ui` + `vendor/abi` + CI/Release workflows, added focus-owned `View.on_key` for `#4975` |
| 2026-12-26 | `c4ef158a0` (`dev`, Wave 1 backport) | Cherry-picked 4 `pkg/ui` commits (`5e1ab940b`, `a70fa8c62`, `a6cfff92a`, `a79a023c6`) into `vendor/ui` (`a2669de` / `2147241`) |
| 2026-12-26 | `50ed22310` (`dev`, Wave 2 `a6fb00a`) | Bumped `blood-nix` to `40f6e6e`; backported 20 `v0.0.23`-compatible `ui`/`abi` commits into `vendor/ui` & `vendor/abi`; updated `site/wasm/build.sh` to run inside `nix develop` |
| 2026-12-26 | `41b020de0f8213cccfbd1d538d937ca0eb4b9c1a` (`v0.0.24`) | Upgraded to official `v0.0.24` + `grisetio/blood-nix` `v0.5.0` (`57c3a3ce`), 18 locked deps (adding `gpu`), `CACHE_FORMAT` 37 (`f37`), full `vendor/{ui,abi}` sync, and `site/src/ui-web/render.js` early `sizeMilli === 0` skip + `sizeMilli / 16` |
| 2026-12-27 | `427981f4d5a53da52eaa1f70b75170bd23c2de46` (`v0.0.25`) | Upgraded to official `v0.0.25` (targeted compiler patch release cut from `v0.0.24`, 0 `pkg/ui`/`pkg/abi`/`std/` API changes) + `grisetio/blood-nix` `v0.6.0` (`ce933903`); 18 locked deps relocked; kept all 3 local `vendor/ui` patches and `sizeMilli / 16` intact; added `vein_web_ui` to `sync-game-data.yml` lint |
| 2026-12-28 | `5e39bf1df33b6f948a10ad29dc8060682bf0233d` (`v0.0.26`) | Upgraded to official `v0.0.26` (1,695 commits since `v0.0.25`) + `grisetio/blood-nix` `39f16cf1`; full `vendor/{ui,abi}` sync (dropped 3 backported patches now upstream); updated `sizeMilli / 64` + `targetPx` across `text_linux.c`, `gles_text_measure.c`, and `site/src/ui-web/render.js`; ported `#5429` shadow masking into `gles_shaders.h`; added Windows `/SUBSYSTEM:WINDOWS` + parent console attach and probe-free `View.on_right_click` / `View.on_input_masked` (`#1604`); removed `caps: [.Fs]` from `promo_video` `audio`/`audio.sfx` (`#7284`) |
| 2026-12-30 | `635fdfc3b31d20361847ba01d5da6d3fd8193937` (`v0.0.27`) | Upgraded to official `v0.0.27` (1,102 commits since `v0.0.26`) + `grisetio/blood-nix` `v0.8.0` (`06181b23`), `CACHE_FORMAT` 47 (`f47`); migrated official Blood deps & root `Grant`s to `source: .Blood`; wired root `tls.Unaudited` and `sql.sqlite`/BSQLite `.Random`; synced `vendor/{ui,abi}` (`slab/field_stops.blood`, `doc/limit.blood`, `#11044` WebGPU sRGB alpha + Tab select-all, `f8dbf5b5` `wasm32` trap retirement, `#11714` `UI_MAX_IMAGES` = `1024u` in `gles_linux.c`); eliminated HTTP bridge JSON round-trip; wrapped SQLite writes in `sql.tx_write`; replaced hand-rolled SHA-256/hex/ct_eq/ascii_lower/first_chars with `std`; fixed all 4 `bandage` warnings |
| 2026-12-31 | `c3b7430d145ebedb7248e0b92a86780d14c8c211` (`v0.0.28`) | Upgraded to official `v0.0.28` (82 commits since `v0.0.27`) + `grisetio/blood-nix` `v0.9.0+` (`06963999`, adds Linux `perf` in `mkDevShell`), `CACHE_FORMAT` 47 (`f47`); relocked all 21 official deps; synced `vendor/ui` (`#12326` smooth discrete wheel scrolling with `UI_WHEEL_NOTCH`/`UI_WHEEL_PAGE` and `motion.WheelEase`, `#12455` Unicode punctuation word boundaries; zero upstream changes in `pkg/abi` or `pkg/ui/web`); renamed 4 `BannedKnobName` (`#12433`) `*Ctx` structs; switched `collect_scroll_metrics` to `w.eph.scroll_at(..., w.now_ns).x` for smooth scrollbar thumb tracking; dropped redundant `scroll_metrics.clone()` in Wealth/Widgets views; stayed on `tls.Unaudited` because offline `nix build` / `blood-nix` does not yet prefetch `Ffi.archives` (`tls.awslc`) into `v1/pkgs/native/` |
| 2027-01-01 | `c28f09053cb2fdabfd3bd6ee6aa8222ad3614309` (`v0.0.30`) | Upgraded to official `v0.0.30` (731 commits since `v0.0.28`) + `grisetio/blood-nix` `v0.11.0` (`099288ef`, offline `Ffi.archives` `#55` + in-process `libLLVM` `#54`), `CACHE_FORMAT` 52 (`f52`); relocked all 21 official deps (stayed on `tls.Unaudited` because `vein_web_ui` depends on `vein_app` for `wasm32-unknown-unknown`, where `tls.awslc` has no prebuilt archive); synced `vendor/abi` (4 files) and `vendor/ui` (89 updated, 10 new incl. `cursor.blood`, `kit/{edit,number}.blood`, `slab/editor/*`, Wayland `viewporter` & `fractional-scale-v1`); ported Wayland fractional scaling (`ui_gpu_resize_px` / `resolve_target_px` / `resolve_viewport_pt` + `wl_shm` fractional guard + `reset_wayland_viewport`), `ui_vclip_cover_snap` (`#12289`), and sRGB-correct color emoji atlas (`UI_GLES_COLOR_GLYPH_FS_BODY`, lazy `GL_RGBA8` `color_atlas_tex`, BGRA8→RGBA8 upload, `draw_glyphs` split on negative `color.a`) into GLES3 (`SGPC_APP_VER` bumped to `vein-gles-0.0.30-v1`); dropped `cc.sh`/`ui-cc.sh` overrides in `justfile` + added `NIX_CFLAGS_COMPILE` to `flake.nix` `devShells.default.shellHook` to use `blood-nix`'s `cc.nix` wrapper and in-process `libLLVM` |

To inspect everything new in upstream `anomalyco/blood` since the last sync:

```bash
git -C ../blood fetch origin dev && git -C ../blood log --oneline c28f09053cb2fdabfd3bd6ee6aa8222ad3614309..origin/dev -- pkg/ui pkg/abi pkg/http pkg/tls pkg/image pkg/motion pkg/color pkg/fuzzy pkg/noise pkg/verify pkg/toml pkg/regex pkg/svg pkg/audio pkg/timeline pkg/gpu std/
```

## Local `vendor/ui` patches

- **`blood/vendor/ui/linux/gles_{linux.c,shaders.h,prog_cache.h,icon_atlas.h,text_measure.c}`**:
  replaces `wgpu-native` / Vulkan on Linux with direct-`dlopen` EGL 1.5 + GLES 3.0
  (zero GPU libs in `DT_NEEDED`), sRGB FBO (`GL_RENDERBUFFER` `GL_SRGB8_ALPHA8`)
  with NVIDIA Wayland double-gamma guard (`GL_FRAMEBUFFER_SRGB_EXT` disabled before
  `glBlitFramebuffer`) and `RGBA16F` `lin2srgb` fallback, `$XDG_CACHE_HOME/vein/gles-progs-v1.bin`
  program binary cache (`GL_NUM_PROGRAM_BINARY_FORMATS > 0`, keyed by vendor/renderer/version/app-version/sources),
  1024×1024 8×8 `GL_SRGB8_ALPHA8` icon atlas with 1px edge clamp replication,
  `wl_shm` CPU first-frame boot, 2s foreground scratch FBO/RBO trim, 3s blur/hidden
  `wl_shm` snapshot + `eglTerminate()` VRAM suspend, and `eventfd`-driven zero-idle `poll(-1)`.
- **`blood/vendor/ui/linux/text_linux.c` & `wgpu_linux.c`**: replace the single
  static fallback face (`DejaVu Sans` / `Noto Sans`) with a 16-slot dynamic
  Fontconfig fallback chain (`FC_CHARSET` + `FC_COLOR = FcFalse`) so CJK, Thai,
  and rare symbols render and measure accurately without `NOGLYPH` boxes.
- **`blood/vendor/ui/linux/wayland_linux.c`, `wayland.blood`, `wayland_stubs.c`**:
  adds `WaylandHost.set_input_rect` (`blood_linux_set_input_rect` using `wl_surface_set_input_region`)
  so the layer-shell canvas restricts pointer hit-testing to the floating card rect (keeping clicks
  outside the card click-through to PoE 2 or other apps) while preserving `ignores_mouse` empty
  regions for the startup splash HUD; adds `WaylandHost.set_layer_keyboard`
  (`blood_linux_set_layer_keyboard`) to dynamically switch between `.None` and `.OnDemand` so
  Hyprland with `follow_mouse = 1` never sends `wl_keyboard.leave` to PoE 2 on map or hover (while
  pulsing `EXCLUSIVE -> ON_DEMAND` when promoting for text input or hotkey recording); releases the initial
  `zwlr_layer_surface_v1` probe object in `open_wayland()` when `start_hidden`
  is set so the first `set_visible(true)` creates a fresh layer surface on the
  currently focused output instead of staying pinned to the launch output.
- **`blood/vendor/ui/web/surface.blood`**: local `Surface.invalidate` helper
  marking `s.win.pending` for a full `draw` rebuild on the next `step` (called by
  `blood/vein_web_ui/web_ui.blood`).
- **`site/src/ui-web/render.js.patch`**: records the deliberate local diff on
  `site/src/ui-web/render.js` vs `blood/vendor/ui/web/js/render.js` (Inter font
  faces + extra face IDs 16–22 + `0.5px` horizontal clip padding + `maxWidth`
  text-fit). `site/src/ui-web/host.js` remains byte-identical to
  `blood/vendor/ui/web/js/host.js`. Mechanically enforced by `site/build.sh`
  (exact `cmp`/`diff` match) and `vein-tool guards` (`check_ui_web_sync`).
- All prior `033f14b0` / `100ed29d` patches are included directly via the `v0.0.23` (`f3fc22cb`) sync.

### Cherry-picked upstream `pkg/ui` commits — Wave 1 (`a2669de` / `2147241`)

- **`5e1ab940b` (`#299`)**: right/middle-click delivery via `HostEvent.mods`
  (`UI_BUTTON_LEFT`/`UI_BUTTON_RIGHT`/`UI_BUTTON_MIDDLE`, `UI_BUTTON_SHIFT`,
  `UI_BUTTON_MASK`) across `ui_host_abi.h`, `shell_linux.{h,c}`,
  `wayland_linux.c`, `x11_linux.c`, and `win/shell_win.c` (with left-only guard
  in `field/host.blood`). Vein exposes opt-in `right_click_exclude_mod`
  (default `false`).
- **`a70fa8c62` (`#6069`)**: Wayland clipboard polling past 50 ms slices via
  `wl_clip_poll_fd` / `wl_clip_read_fd` / `wl_clip_flush_receive` with monotonic
  deadline and `EINTR` retry (`wayland_linux.c`).
- **`a6cfff92a` (`#4250`)**: `wgpuInstanceEnumerateAdapters` guard in
  `wgpu_linux.c` before `wgpuInstanceCreateSurface` (Vulkan-only, matching upstream `#4250`).
- **`a79a023c6` (`#5612`)**: dynamic image instance buffer growth past
  `INITIAL_IMAGE_INSTS` (`1024`) in `wgpu_linux.c` and `win/d3d12_win.c`.

### Backported upstream `../blood` commits — Wave 2 (`a6fb00a`, `f3fc22cb..50ed22310`)

20 `v0.0.23`-compatible commits backported into `blood/vendor/ui` and `blood/vendor/abi`:

`9c4255da0`, `347591ec1`, `52b5b1f28`, `e37333774`, `ac8241a76`, `b1d10bbc6`,
`7c0f86336`, `9f32e82f2`, `c2cac4f5b` (Linux WGSL half only), `c5b392483`,
`a9d1b3d2c`, `b2ca53ad4`, `50211dde6`, `3a1c95bff`, `ec29b9a71`, `cb58b763d`,
`f16d2eaf3`, `a7d7e6e7b` (vertical-only), `40c198721`, `e5fd6f14e`.

> [!IMPORTANT]
> **`size_milli` 1/64 pt scaling at `v0.0.26`:** Official `v0.0.26`
> (`5e39bf1df`) includes `#7259` (`50211dde6`), using **1/64 pt**
> (`sizeMilli / 64`) across all backends, `gles_text_measure.c`, and
> `site/src/ui-web/render.js` (alongside `#5680` `targetPx` uniform binding).

### Previously backported `dev` `pkg/ui` bugfixes (now upstream in `v0.0.26`)

6 surgical fixes from `anomalyco/blood` `dev` applied into `blood/vendor/ui/`:

- **`#6017` + `#4731`** (`blood/vendor/ui/web/js/host.js`, synced byte-identically
  to `site/src/ui-web/host.js`): web host event/focus parity fixes.
- **`#7161`** (`blood/vendor/ui/linux/text_linux.c`, `wgpu_linux.c`): glyph
  fallback measurement/rendering fixes preserving Vein's local 16-slot dynamic
  Fontconfig fallback (`int8_t fb_idx = -1`, `resolve_fallback_glyph`,
  `ui_measure_resolve_fallback_adv_locked`).
- **`#6619`** (`blood/vendor/ui/linux/wgpu_linux.c`): configure headless
  targets when `g->headless` is set.
- **`#8935`** (`blood/vendor/ui/host/text.blood`): cap-trim guard
  `(tr.align & ui.engine.RUN_TRIM_CAP) == 0u8 || !(ink.cap > 0.0)`.
- **`#7103`** (`blood/vendor/ui/win/d3d12_win.c`): `UI_IID_IDXGIFactory6` and
  `STDMETHODCALLTYPE` `void *` vtable casts.

**Resolved in `v0.0.26` (`5e39bf1df`):**

- `#5317` — D3D12 non-stalling upload ring.
- `50211dde6` (`#7259`) — `1/64 pt` `size_milli` quantization (`sizeMilli / 64`; synced across `text_linux.c`, `gles_text_measure.c`, and `site/src/ui-web/render.js`).
- `#8654` — dropped `std.bytes.Writer` (unused in Vein).
- `#8325` — removed `Rect.scaled` / hid `Rect.scaled_xy` (unused in Vein).
- `3582db74e` — `ui/app`: route `ui.QUIT_APP` once past `on_close` and `ClosePolicy`.
- `d6822a0b1` — `ui`: remove 1023-byte IME cap and 16-slot commit queue drop.
- `f7dfc9372` — `ui`: block controls behind a modal when they cross window edge.
- `e60038ddd` — `ui`: clear stale non-Scroll vertical stretch and guard scroll edges.
- `#1604` — probe-free `View.on_right_click` & `View.on_input_masked` (adopted across `view_popup_listings.blood`, `view_shell.blood`, `view_widgets.blood`).
- `#8552` — Wayland layer-shell remap, close, focus, and wake fixes.
- `#10377` — Wayland clipboard send-buffer snapshot under lock.
- `#10394` — D3D12 triangle buffers grow past 4096 per frame.
- `#9457` — D3D12 retained frame invalidation on image replace/release.
- `#5429` — translucent quad drop-shadow interior mask (ported to `gles_shaders.h`).

## Verified vs. Unverified Platform Status

| Surface | Automated / Verified | Pending Live Desktop Verification |
|---|---|---|
| Linux core/trade/overlay/app/tool/web_ui | `just blood-check`, `just blood-dead`, `just blood-test` (incl. `purity_tests.blood` & `http_bridge_tests.blood`), `just blood-c-tests` (ASan/UBSan + `-Wall -Wextra -Werror`), `just blood-guards`, `vein-app`, `vein-chrome-sync`, `ldd`, `nix build path:.#default` | Live Wayland/Hyprland interactive overlay, layer-shell positioning, startup splash HUD, SNI tray menu, evdev hotkeys/gamepad |
| Linux headless GPU preview | `--preview popup` and `--preview search` non-empty PNG renders | Live multi-monitor scaling & fractional DPI inspection |
| Web / WASM (`vein.luxus.ai`) | `bash site/wasm/build.sh` (zero host imports for `vein-web.wasm` & `vein-ui.wasm`), `host.js` byte-for-byte parity, `cd site && npm run typecheck` | Live browser visual smoke check after deploys |
| Windows D3D12 / Win32 | GitHub Actions `windows` job compiles `vein.exe` & `vein-chrome-sync.exe` and smoke-tests `dumpbin` + `VersionInfo` + `parse` | Interactive desktop test of `WH_KEYBOARD_LL`, `SendInput`, Named Pipe IPC, XInput gamepad, DPI scaling, Chrome HKCU sync |

**Note when syncing `v0.0.26`:** Re-apply our Linux EGL 1.5 + GLES 3.0 backend patches (`gles_linux.c`, `gles_shaders.h`, `gles_prog_cache.h`, `gles_icon_atlas.h`, `gles_text_measure.c`, lazy Fontconfig in `text_linux.c`, `wl_shm` boot/suspend in `wayland_linux.c`, `web/surface.blood` `Surface.invalidate`), verify `site/src/ui-web/render.js` matches `vendor/ui/web/js/render.js` (check `sizeMilli / 16` vs. `1/64 pt` if `50211dde6` lands), and run `bash site/wasm/build.sh` + `just ci` + Windows CI before tagging.

## Progress (`v0.9.3`)

| Area | Target | Status | Notes |
|---|---|---|---|
| `vein_core` | `blood/vein_core` | `done` | Parser + 10-language locale engine (`en`, `de`, `fr`, `es`, `pt`, `ru`, `ja`, `ko`, `th`, `cmn-Hant`), `smart_rules.blood` / `smart_rules_v2.blood`, `loot_filter.blood`, O(1) circular eviction in `telemetry.blood`, 18 dead legacy FFI functions removed, `pkg/verify` proofs, 4 `@budget(max_heap_allocs: 0)` wrappers in `verify_tests.blood` |
| `vein_trade` | `blood/vein_trade` | `done` | models + localized trade URL helpers, HTTP status/CF header checks before `resp.text()?`, hardened `fs_private.c` (`O_CLOEXEC`, `EINTR`, `lstat`/`S_ISDIR`, parent `fsync`), `poe2scout`, economy cache, wealth snapshots, 14 core currency icons, updater, **`mock_http_tests.blood` (DONE)** |
| `vein_platform` | `blood/vein_platform` | `done` (Linux + Windows) | Hardened `fs_private.c`, `linux_native.c`, `linux_tray.c` (`sd_bus_error_free`, `pipe2`), `win_native.c` (pipe timeout stack-UAF fix, >64 KiB clipboard), `win_hotkeys.c` (`WH_KEYBOARD_LL`); Linux evdev + Windows XInput gamepad; UTF-8-safe truncation in `settings.blood`; Sidekick settings (`right_click_exclude_mod`, stash scroll, extra hotkeys) |
| `vein_overlay` | `blood/vein_overlay` | `done` | `pkg/fuzzy` Smith-Waterman item search ranking, `ModFilterBuildOptions` / `NumericFieldOptions`, Magic+Pseudo rarity eligibility, Smart Relax, query builder, `search_cache`, `budget_tests.blood` (`@budget(max_heap_allocs: 0)`) |
| `vein_app` | `blood/vein_app` | `done` | Obsidian-crimson UI, `300×340` click-through splash HUD, Awakening ritual + 4-step onboarding, `Screen.Wealth`, Telemetry & Whisper Mini-HUD, gamepad hints, UTF-8-safe `diagnostics.blood`, integer-mod periodic FX (no `f32` drift), expanded `@budget` suites in `onboarding_tests.blood`, `search_cache` wired into `window_ops`/`model_settings` |
| `vein_tool` | `blood/vein_tool` | `done` | Blood-native `guards.blood` (boundaries, rev pin, lockfile rev parity, empty lint allowlist, expanded UI event-loop guard, file/folder limits, expanded private-string scan, CI/justfile lint coverage), `dep_budget.blood`, `sync_stats.blood` |
| `vein_chrome_sync` | `blood/vein_chrome_sync` | `done` (Linux + Windows) | Auto-registered `io.vein.sync` host; hardened `unix_ipc.c` on Linux, Named Pipe `\\.\pipe\vein_ipc` on Windows; serialized MV3 `syncNow` in `extensions/chrome-sync/background.js` |
| `vein_web_ui` | `blood/vein_web_ui` | `done` | 1:1 `pkg/ui/web` overlay compiled to `site/public/vein-ui.wasm` (~2.9 MB, 0 host imports); `economy_rev` cache bump fixed in `eb62eed`; strict-linted in Wave 2 |
| `vein_web` / `site` | `site/` (`vein.luxus.ai`) | `done` | Pure Blood-WASM FX & PoE 2 parser engine (`vein-web.wasm`, ~131 KB, 0 host imports) + hardened `site/src/{wasm,fx-canvas,playground,worker}.ts` + Cloudflare Workers showcase |
| `promo_video` | `blood/promo_video` | `done` | Deterministic 10s 1080p60 showcase generator (`"PURE BLOOD POWERED"` label fixed in `ff63899`) |

## Included at `v0.0.25` (`427981f4d`) & `v0.0.24` (`41b020de0`)

`v0.0.25` (`427981f4d`) is a targeted compiler patch release cut from `v0.0.24` with zero `pkg/ui`, `pkg/abi`, or `std/` API changes (`#8143` `test_caps` for `test_deps` derives, `#8147` loop-body `view_escapes`, `#8148` cold-check perf, `#8352` ThinLTO cold trap-section globals, `#8367` batched layout/header demands). All `v0.0.24` items remain unchanged:

1. **`#6626` Windows `.ico`/`VERSIONINFO`** — native icon and version resource embedding.
2. **`#6534` asm-free `.blood.deplibs`** — dependency library metadata without inline/external assembly.
3. **`#6649` Win32 DirectWrite ClearType 3x1 + D3D12 dual-source blending** — crisp subpixel text rendering on Windows.
4. **`#6669` Win32 wheel/DPI/OS appearance** — wheel scroll lines, live-resize on DPI change, and OS appearance tracking.
5. **`#6602` Segoe UI Variable + growable text buffers** — optical sizing and dynamic Win32 text buffer growth.
6. **`#5399` Win32 wrap cap removal** — removes the 64-line wrap cap on Windows text layout.
7. **`#6597` 1:1 image/hairline snap** — pixel-snapped 1:1 images and fractional-DPI hairlines.
8. **`#6604` deferred `Cmds.focus`** — reliable post-layout focus transfer across frames.
9. **`ui` directly using `pkg/{motion,color,gpu}`** — unified motion, color, and GPU lease-tracking dependencies (18 locked deps total).
10. **`ui.Wakeup` in `web/surface.blood`** — reused shared `ui.Wakeup` primitive on the web surface adapter.

Also preserved from `v0.0.23` (`f3fc22cb`) + Wave 1/2:

1. **Wayland layer-shell overlay** (`zwlr_layer_shell_v1`) — full-canvas overlay with cursor-anchored placement and keyboard exclusivity works on Hyprland.
2. **Wayland & X11 cursor shapes + rotated display size** — `wp_cursor_shape_device_v1` on Wayland and core X11 cursor font glyphs (`#4745`) on X11, plus rotated display size fixes.
3. **Wayland IME** — routed through `EV_PREEDIT` / `EV_COMMIT`.
4. **Symbol / file / emoji icons & shaped glyphs on Linux** — `linux_lower_icons` works without a BGRA8 atlas; glyph atlas allows up to 2048px (`#4627`) and shaped-glyph scratch buffer grows past 4096 (`#4603`).
5. **Single-line text fields, focused-key priority & Linux scroll** — `033f14b0`, `100ed29d`, `#4975` (focus-owned `View.on_key` bindings in `view_item_search.blood`), and `#4477`.
6. **`grisetio/blood-nix` hermetic Nix builds** — `v0.6.0` (`ce933903`) supplies `blood` `0.0.25` + `libglvnd`/`wayland` runtime deps for direct-`dlopen` EGL 1.5 + GLES 3.0.
7. **Right/middle-click delivery** (`5e1ab940b`, `#299`) across Wayland, X11, and Win32; opt-in via `right_click_exclude_mod`.
8. **Wayland clipboard polling (`a70fa8c62`), wgpu adapter guard (`a6cfff92a`), and dynamic image buffers (`a79a023c6`)**.

## Planned / Later Improvements (Linux & `pkg/ui`)

1. **Wayland horizontal scroll** (`wayland_linux.c`) — still vertical axis (`WL_POINTER_AXIS_VERTICAL_SCROLL`) only.
2. **Per-rect click-through (`blood_ui_set_overlay_hits`)** (`shell_linux.c`) — still a no-op returning `1uLL`; full-surface `ignores_mouse` works.
3. **Full-color BGRA8 icon atlas (`UI_CAP_ICONS`) & blur/frost (`QUAD_FROST`)** — `UI_CAP_GLASS` / `QUAD_FROST` remain macOS-only and `UI_CAP_ICONS` stays unset. Vein uses `sh.upload_image` for PoE 2 icons and procedural obsidian-crimson glow.
4. **AT-SPI2 accessibility (`UI_CAP_A11Y`)** — still gated off (`UI_LINUX_A11Y_ENABLED == 0`).

## Upstream Blockers & Verification Backlog

1. **Upstream `pkg/ui/desktop` on Linux**: `pkg/ui/desktop/desktop_stub.c` still returns `BLOOD_DESKTOP_ERR_UNSUPPORTED` on Linux and Windows. Vein keeps its Linux SNI tray (`vein_platform/linux_tray.c` + `tray.blood`), detached `xdg-open` launcher, and Win32 tray/opener.
2. **Un-vendoring `vendor/ui`**: still blocked upstream by external-dep `Cap.Unsafe` policy in `compiler/check/provide/policy.blood:52`.
3. **Live Windows runtime check**: CI compiles against Win32/D3D12, but runtime behavior (`WH_KEYBOARD_LL`, `SendInput`, Named Pipe IPC, XInput gamepad, DPI scaling, Chrome HKCU sync) still warrants interactive desktop verification.
4. **Blood `v0.0.30` cache housekeeping**: `CACHE_FORMAT` is `52` (`<cache>/v1/ws/<key>/f52/`, with `v1/pkgs/` for locked deps); CI/tooling should avoid assuming `.blood/`, `f43/`, or `f47/` is the active cache directory.
5. **Resolved:** *Mock HTTP tests* (`blood/vein_trade/mock_http_tests.blood`) — **DONE** in Wave 1 (`e81f228`).
