# Code Quality & Bug-to-Enforcer Registry

This document maps standing `vein` engineering rules to their automated
enforcers in the pure-Blood workspace (`blood/`). Run all checks inside
`nix develop path:.` (Blood `v0.0.30`, Linux direct-`dlopen` EGL 1.5 + GLES 3.0).

| Rule | Enforcer |
|---|---|
| Type safety, ownership, lexicon naming, and zero lint warnings/suppressions | `blood check && blood lint vein_tool vein_core vein_trade vein_platform vein_overlay vein_app vein_chrome_sync promo_video vein_web_ui` (`just blood-check`) + `blood/blood-lint.json` (`lexicon: true`, `allow: []`, affine handle structs) |
| Dead-code / unused export hygiene | `just blood-dead` |
| Pure Blood repository (no `Cargo.toml`, no `crates/`) | `run_all_checks` in `blood/vein_tool/guards.blood` (`just blood-guards`) |
| Strict package boundaries (`vein_core`, `vein_trade`, `vein_platform`, `vein_overlay` never depend on `vein_app`, `ui`, `vein_tool`, `vein_chrome_sync`, or `promo_video`; `vein_core` never depends on `vein_trade`, `vein_platform`, `vein_overlay`, or `http`, and stays `caps: [.Fs]`) | `check_blood_boundaries` in `blood/vein_tool/guards.blood` + `purity_tests.blood` |
| Single 40-char `anomalyco/blood.git` revision pin across all manifests and `blood/package.lock` parity | `check_blood_rev_pin` + `check_blood_lock_rev_parity` in `blood/vein_tool/guards.blood` |
| `blood/blood-lint.json` allowlist stays empty (no silent suppressions) | `check_blood_lint_config` in `blood/vein_tool/guards.blood` |
| No blocking filesystem, process, HTTP, FFI/net, or `sleep` calls in UI view/FX/widget/palette/scroll modules (recursive, tokenizer-aware across `"""..."""`, `r#"..."#`, and `${...}`) | `check_view_event_loop_guards` in `blood/vein_tool/guards_purity.blood` + `purity_tests.blood` |
| No raw `ui.Color.(from_rgb\|srgb\|rgb\|rgba\|hex)(` outside `blood/vein_app/fx/palette.blood` (excl. `*_tests.blood`) | `check_no_raw_colors` in `blood/vein_tool/guards_purity.blood` + `purity_tests.blood` |
| Zero semicolon-packed statements across all 9 first-party packages | `check_no_packed_semicolons` in `blood/vein_tool/guards_purity.blood` + `purity_tests.blood` |
| CI & `justfile` lint coverage covers every workspace first-party package (incl. `vein_web_ui`) | `check_lint_coverage` in `blood/vein_tool/guards.blood` |
| No WebView/Electron/CEF/OpenSSL packages or untrusted git URLs in `blood/package.lock` | `check_blood_lock_text` in `blood/vein_tool/dep_budget.blood` (`vein-tool dep-budget` and `just blood-guards`) |
| File size (`<= 800` lines on `.blood` & `.c`) and folder shape (`<= 40` `.blood` files/dir) | `check_blood_file_sizes` and `check_blood_folder_shapes` in `blood/vein_tool/guards.blood` + `purity_tests.blood` |
| C11 shim safety (`fs_private.c`, `unix_ipc.c`, `linux_*.c`) under ASan/UBSan + `-Wall -Wextra -Werror` | `just blood-c-tests` (`blood/scripts/test-c-shims.sh` + `blood/vein_platform/tests/test_c_shims.c`) |
| No private hostnames, CGNAT IPs, or personal `/home/<user>` paths (`blood/`, `scripts/`, `site/app/`, `site/builder/`, `site/src/`, `site/wasm/`, `extensions/chrome-sync/`, `packaging/`, `.github/workflows/`) | `check_private_strings` in `blood/vein_tool/guards.blood` |
| Zero heap allocation on hot core, overlay, and app paths | `@budget(max_heap_allocs: 0)` suites in `blood/vein_core/verify_tests.blood`, `blood/vein_overlay/budget_tests.blood`, and `blood/vein_app/onboarding_tests.blood` |
| Hermetic `trade2` / `poe2scout` HTTP error & retry semantics | `blood/vein_trade/mock_http_tests.blood` + `blood/vein_trade/http_bridge_tests.blood` |
| WCAG contrast floors across Vein's obsidian-crimson palette | `pkg/color` contrast test in `blood/vein_app/model_tests.blood` |
| Overlay lifecycle, rate-limiter, and Smart Preselect v2 invariants | `blood/vein_core/*_verify_tests.blood` (`pkg/verify` BFS models, mutation gates, and shrinking property tests) |
| Declarative rules over hardcoded pricing/filter hotfixes | `SmartRuleSet` (`smart_rules.json` / `ee2_parity.json`) + `blood/vein_core/smart_rules*.blood` + rule tests in `ee2_parity_tests.blood` & `filter_state_tests.blood` |
| Zero-import Blood-WASM artifacts (`vein-web.wasm`, `vein-ui.wasm`, `site/target/page.wasm`), `blood-web` static build & frontend type safety | `site/wasm/build.sh` + `site/build.sh` (`WebAssembly.Module.imports` check) + `cd site && npm run typecheck && npx cf build` |
| Zero-GPU `DT_NEEDED` ELF contract & automated screenshot gate | `readelf -d blood/target/vein` check in `.github/workflows/ci.yml` + `scripts/check_screenshots.py` (`just screenshot-check`) |
| Duplication (`0.0%`) & cognitive complexity (`<= 25`) | `just bandage` (`bandage --fail-on warn blood --top 0` and `bandage complexity --fail-on warn blood --top 0`) |
| Canonical crafting knowledge grounding, zero `unresolved` entries & tooltip-hash drift | `just validate-knowledge` / `just blood-guards` (`vein-tool validate-knowledge --repo .`) |
| Reproducible dependency resolution | Committed `blood/package.lock` (`blood pkg lock` / `blood pkg fetch`) + `flake.lock` |

## Honest Error Variants

Error types must name the real cause rather than collapsing distinct failures:

- `vein_trade.TradeError`: keep `CloudflareChallenge` (`403`),
  `RateLimited` (`429` with `Retry-After`), `SessionExpired` (`401`), and
  `Network` strictly separate. Check HTTP status and Cloudflare headers before
  decoding `resp.text()?` so non-UTF-8 error bodies never mask auth/CF errors.
- `vein_platform.PlatformError`: distinguish `UinputPermissionDenied`,
  `HyprlandUnavailable`, `ClipboardUnavailable`, and `Timeout`.

## Trust Boundaries

- **External URLs & redirects:** validate `https` scheme and allowed hosts on
  every external action; reject unexpected origins.
- **Response bodies & config files:** enforce hard byte caps
  (`std.sys.Fs.read_regular_bounded`) before decoding; write config/cookie files
  atomically with `0600` file / `0700` directory modes on Linux
  (`blood/vein_trade/fs_private.c`, `blood/vein_platform/fs_private.c`),
  hardened with `O_CLOEXEC`, `EINTR` retry, `lstat`/`S_ISDIR` checks, and parent
  directory `fsync`.
- **Native IPC & OS shims:** `blood/vein_chrome_sync/unix_ipc.c`,
  `blood/vein_platform/linux_native.c`, `blood/vein_platform/linux_tray.c`,
  `blood/vein_platform/win_native.c`, and `blood/vein_platform/win_hotkeys.c`
  enforce `pipe2`/`O_CLOEXEC`, `sd_bus_error_free` cleanup, timeout-safe buffer
  lifetimes, and >64 KiB clipboard reads.
- **UTF-8 boundaries:** redaction and truncation helpers
  (`blood/vein_app/diagnostics.blood`, `blood/vein_platform/settings.blood`)
  must never split multi-byte UTF-8 sequences.
- **State machines:** model the price-check lifecycle (`OverlayPhase`),
  onboarding stages (`OnboardingStage`), pending delete/record states
  (`PendingDelete`, `HotkeyTarget`), and top-level screens (`Screen`) as
  explicit enums rather than parallel `bool`/`Option` flags.
- **Threading:** keep filesystem, HTTP/TLS, clipboard injection, and locale
  loading inside `worker.blood` / `worker_bg.blood` (background channel); never
  block `view_*.blood`, `vein_fx.blood`, `widgets.blood`, `palette.blood`, or
  `scroll_follow.blood`.
- **Testing:** combine `pkg/verify` BFS/property tests, hermetic mock-HTTP tests
  (`mock_http_tests.blood`), `std.sys.MemFs` guardrail tests,
  `@budget(max_heap_allocs: 0)` test wrappers across `vein_core`,
  `vein_overlay`, and `vein_app`, and headless GPU `--preview` screenshot
  inspection.

## Known Regressions

- **Triple-quoted string tokenization:** Scanners in `guards_purity.blood` must
  check `"""..."""` before single `"`, handle raw strings `r#"..."#` and char
  literals `';'`, and keep `${...}` interpolation expressions visible so
  multi-line fixtures never invert string state.
- **Nix sandbox test roots (`src = ./blood`):** `blood test` runs inside
  `blood/` during `nix build path:.#default`. Workspace invariant tests such as
  `blood/vein_tool/purity_tests.blood` must scan `"."` and `"vein_app"`, never
  `".."`.
- **Web host/renderer parity:** Whenever `blood/vendor/ui/web/js/{host,render}.js`
  changes, keep `site/src/ui-web/{host,render}.js` byte-for-byte aligned (for
  example `sizeMilli / 64` and `targetPx` uniform binding at official `v0.0.30`).
- **Local 16-slot Fontconfig fallback vs. upstream `#7161`:** When backporting
  `text_linux.c` / GLES measurement fixes, preserve `int8_t fb_idx = -1`,
  `resolve_fallback_glyph`, `MEASURE_FALLBACK_CAP 16u`, and `ui_measure_resolve_fallback_adv_locked`.
- **Wayland overlay focus & empty-clipboard safety:** Price-check popups require `keyboard: .Exclusive` so `Esc` closes the overlay instead of leaking into PoE 2 (Settings stays `.OnDemand`); do not open focus-stealing `"No item under cursor"` popups.
- **Ambient FX without offscreen card passes:** `ui.Style.rotation != 0` allocates offscreen cards in `pkg/ui`; animate ambient backdrops strictly via low-res textures + `scale`/`anchor_x`/`anchor_y`/`opacity` (~20 FPS only while visible & focused, 0% idle CPU).
- **Headless render dimensions:** `render_model_to_png` in `blood/vein_app/headless.blood` must set `model.card_w = width` and `model.card_h = height` so stretched backdrops and width-dependent trays render accurately offscreen.
- **Price-fixer & `Orb of Chance` invariants:** Instant Buyout listings are never flagged as price fixers; wide heterogeneous spreads (`p75 > p35 * 2.5`) suppress fixer flags; `Orb of Chance` guidance applies strictly to `Normal`-rarity bases.
- **Blood `0.0.27+` capability propagation & `priv` dot-methods:** `Dep` grants
  must propagate callee `caps` (`vein_core` is `[.Fs]`; `vein_platform` is
  `[.Clock, .Env, .Fs]`; `vein_app`/`vein_web_ui` keep `.Tty` via
  `std.sys.Host`; `sql.sqlite`/`bsqlite` require `.Random` and `tls.Tls` is
  provided once at root via `tls.Unaudited`). Across split sibling files in
  the same namespace, `priv fn Type.method` is not resolved by dot-call; use
  free `priv fn` helpers instead of widening visibility to `pub`.

## Declarative Rules vs. Engine Boundary

- **Policy lives in JSON rules:** preselection thresholds, rune exclusion
  (`exclude_runes_from_pseudos`), Magic/Normal defence defaults
  (`disable_defence_on_magic_normal`), high-ilvl Magic rarity defaults
  (`magic_exact_rarity_ilvl_min`), aggregate pseudos (`pseudos`), and
  `count: 1` stat families (`count_groups`) belong in
  `blood/vein_app/data/smart_rules.json` and `ee2_parity.json` (mirrored by
  `SmartRuleSet.default_rules()` / `ee2_parity_rules()`).
- **Engine stays generic:** when a new case does not fit existing rule fields,
  extend `SmartRuleSet` (`smart_rules*.blood`), its JSON parser, and its
  generic evaluator with regression tests rather than hardcoding item-specific
  exceptions in `vein_overlay` or `vein_app`.
