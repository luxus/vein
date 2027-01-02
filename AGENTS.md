# AGENTS.md — `vein`

**Vein — PoE 2 Price Checker written in Blood.**

Native Path of Exile 2 price checker for Linux (Hyprland/Wayland) and Windows,
written entirely in Blood (`.blood`) with the vendored `pkg/ui` toolkit.

Profile: **`docs/engineering-core.md` (`Strict`)**.

> [!WARNING]
> **Toolchain trap:** the host `PATH` may contain an older `blood` (e.g.
> `0.0.22`/`0.0.23`). Run **every** `blood`, `just`, and build command inside
> `nix develop path:.`, which provides Blood **`v0.0.30`** via
> `grisetio/blood-nix` **`v0.11.0`** (`099288ef`). On Linux, `pkg/ui` renders via
> direct-`dlopen` EGL 1.5 + OpenGL ES 3.0 (zero `wgpu`/Vulkan/EGL `DT_NEEDED`).

## Read First, in Order

1. `docs/engineering-core.md` — rule core (`Strict` profile).
2. `docs/code-quality.md` — bug-to-enforcer registry and trust boundaries.
3. `docs/blood-ui-gaps.md` — live migration ledger, Wave 2 backports, and remaining `pkg/ui` platform gaps.
4. `docs/crafting-knowledge-schema.md` — 3-layer crafting data contract, fail-closed weight overrides, and tooltip-drift validation.
5. `docs/release.md` — version-bump file list and pre-push release verification checklist.

## Local Reference Clones & Toolchain Upgrades

- **Prefer local clones over web search:** For Blood compiler, stdlib, `pkg/ui`, or Nix packaging questions, read sibling clones `../blood` and `../blood-nix` directly instead of searching online or guessing.
- **Blood version upgrades — always read the commit log:** Whenever upgrading Blood (`vX.Y.Z`), update `../blood` (`git -C ../blood fetch --tags` / `git -C ../blood pull --ff-only`) and inspect every commit between the old and new pinned revisions (`git -C ../blood log --oneline <old_rev>..<new_rev>` plus key diffs) so every new language/stdlib feature, lint, breaking change, and `pkg/ui` or `web/js` fix is captured.
- **UI reference (`../hex`):** For `pkg/ui` layout, styling, widget, and interaction patterns, reference sibling repo `../hex` — run `git -C ../hex pull --ff-only` first so examples are current.

## Workspace

| Package | Tier | Responsibility |
|---|---|---|
| `vein_app` | First-Party (`strict`) | Native overlay binary (`views/`, `fx/`): `Window.open(OverlayHud)`, clipboard price check, listings, hotkeys, tray, telemetry, wealth, onboarding, gamepad. |
| `vein_overlay` | First-Party (`strict`) | Pure overlay logic: `ParsedItem` → `TradeSearchRequest`, `ModFilterRow`, Smart Relax, `pkg/fuzzy` item search, market analysis. |
| `vein_trade` | First-Party (`strict`) | GGG `trade2` client, HTTP bridge, models, cookie/header store, `poe2scout`, economy cache, wealth snapshots, icons, updater, and `mcp/` (Streamable HTTP MCP server + crafting tools). |
| `vein_platform` | First-Party (`strict`) | Settings, hotkeys, gamepad (Linux evdev / Windows XInput), geometry, Steam discovery, `Client.txt` tailing, SNI/Win32 tray, Linux `libei` (`linux_ei.c`), X11 clipboard (`linux_x11_clip.c`), private atomic writes (`caps: [.Clock, .Env, .Fs]`). |
| `vein_core` | First-Party (`strict`) | PoE 2 clipboard parser, 10-language locale engine, stat matcher, pseudo stats, Smart Preselect v2, anointments, waystones, telemetry, loot filter parser, and `craft/` (RePoE mod pools, craft simulator, crafting knowledge loader) (`caps: [.Fs]`, `.Net`-free / no `http`). |
| `vein_tool` | First-Party (`strict`) | Repository guardrails (`guards`, `guards_purity`, `purity_tests`), dependency budget (`dep-budget`), stat alias sync (`sync-stats`), crafting knowledge validator (`validate-knowledge`), and craft simulator CLI (`sim`). |
| `vein_chrome_sync` | First-Party (`strict`) | Standalone Chrome Native Messaging host (`io.vein.sync`). |
| `vein_web_ui` | First-Party (`strict`) | 1:1 `pkg/ui/web` Blood-WASM overlay compiled to `site/public/vein-ui.wasm` (zero host imports). |
| `promo_video` | First-Party (`strict`) | Deterministic 10s 1080p60 showcase video generator. |
| `vendor/ui`, `vendor/abi` | Vendored | `pkg/ui` (plus `web`, `authority`, `doc`, `handoff`, `render_plan`, `tokens`) and `abi`, synced from Blood `v0.0.30` (`c28f09053`) plus documented local patches (`gles_linux.c`, `gles_shaders.h`, `gles_prog_cache.h`, `gles_icon_atlas.h`, `gles_text_measure.c`, `wl_shm` boot/suspend). Do not edit unless backporting an upstream fix or maintaining the GLES3 Linux backend. |
| `site/` (`vein_site_app`, `vein_site_builder`, `vein_web`) | First-Party (`strict`) | `blood-web` SSR + lazy WASM islands (`site/build.sh` → `site/dist/assets/`), pure Blood-WASM FX/parser engine (`site/wasm/build.sh` → `site/public/vein-web.wasm` + `vein-ui.wasm`), thin ES-module bridges (`site/src/bridge/`), and Cloudflare Workers API (`site/src/worker.ts`, `cf` CLI + `cloudflare.config.ts`). |

Dependency direction: `vein_app` → `vein_overlay`, `vein_trade`,
`vein_platform`, `vein_core`. Library packages never depend on `vein_app`, `ui`,
`vein_tool`, `vein_chrome_sync`, or `promo_video`; `vein_core` never depends on
`vein_trade`, `vein_platform`, or `vein_overlay`.

## Common Mistakes & Anti-Bug Rules

- **Zero lint suppressions & lexicon style.** Keep `blood/blood-lint.json` clean (`"lexicon": true`, `"allow": []`); follow Blood's `docs/style.md` (`f61f274e`: exact nouns for single-service/trait packages, no `*.Provider`, `*.Backend`, or `*Service`, no `opts`/`cfg` abbreviations). Fix findings at the root instead of adding allowlist entries or widening visibility. Mark affine handle structs properly.
- **Zero-copy & value types on hot paths.** Prefer `[u8]` views, `get_view`,
  `Bytes`, and `@derive(Copy)` for small PODs over cloning strings or `Vec`s in
  loops. Guard hot helpers with `@budget(max_heap_allocs: 0)` tests where
  possible.
- **Root causes & hardware-bound hot paths.** Fix root causes instead of
  masking slowness with caches, timeouts, limits, or caps. On hot paths and
  scale, compute hardware limits (bandwidth, cycles/byte, cores, frame time),
  iterate with `blood bench --hw` / `blood profile`, and keep only measured
  gains; leave cold bugfixes simple (see `docs/engineering-core.md`).
- **Never block the UI event loop.** Keep filesystem, process, HTTP/TLS, FFI
  I/O, and `sleep` calls out of `view_*.blood`, `vein_fx*.blood`,
  `widgets*.blood`, `palette.blood`, and `scroll_follow.blood` across
  `vein_app/` (including `views/` and `fx/`); route side effects through
  `Effect` → `worker.blood` / `worker_bg.blood`.
- **Centralized palette & one statement per line.** Keep all `ui.Color.*`
  literals inside `blood/vein_app/fx/palette.blood` (0 raw colors outside it)
  and keep 0 semicolon-packed statements across all 9 packages.
- **C-shim safety.** Always use `O_CLOEXEC`, retry `EINTR`, verify non-symlink
  regular files (`lstat` / `S_ISDIR`), `fsync` parent directories on atomic
  writes, free D-Bus errors (`sd_bus_error_free`), avoid returning pointers to
  stack buffers across timeouts, and handle >64 KiB clipboard payloads safely.
- **UTF-8 safety.** Never slice strings at raw byte offsets for redaction or
  truncation; split on valid UTF-8 codepoint boundaries (see
  `blood/vein_app/diagnostics.blood` and `blood/vein_platform/settings.blood`).
- **File size & shape.** Keep every `.blood` and `.c` file `<= 800` lines and
  every package directory `<= 40` `.blood` files.
- **Keep `site/src/ui-web/{host,render}.js` in sync** with
  `blood/vendor/ui/web/js/{host,render}.js` whenever `blood/vendor/ui/` changes
  (for example `size_milli` 1/64 pt scaling: `sizeMilli / 64` at official
  `v0.0.30`, plus `targetPx` uniform binding).
- **Check web targets when changing shared UI/parser code:** lint
  `vein_web_ui`, run `bash site/wasm/build.sh` (verifies zero host imports),
  and run `cd site && npm run typecheck`.
- **Rules first, engine second.** Put preselect, pseudo-stat, and filter
  defaults in `blood/vein_app/data/smart_rules.json` / `ee2_parity.json`, not
  ad-hoc branches in `vein_overlay` or `vein_app`.
- **Headless visual verification for UI changes.** Render affected screens with `LIBGL_ALWAYS_SOFTWARE=1 ./blood/target/vein --preview <view>` and/or `--item <clipboard.txt>` inside `nix develop path:.` and visually inspect the PNGs before reporting done (don't rely solely on `screenshot-check` luma gates). Keep `headless.blood` setting `model.card_w` / `model.card_h` to the render viewport.
- **Overlay focus & cheap GPU ambient FX.** Keep Wayland popup overlays on `keyboard: .Exclusive` (so `Esc` always dismisses the overlay in PoE 2, while Settings uses `.OnDemand`); never pop up focus-stealing empty-clipboard toasts; avoid `ui.Style.rotation` on large ambient layers (`pkg/ui` allocates offscreen cards for rotation — use low-res textures + `scale`/`anchor_x`/`anchor_y`/`opacity`, throttled to ~20 FPS while visible & focused, 0% idle CPU when hidden/unfocused or under `reduced_motion`).
- **Calm UI vs. Dev Inspector.** Keep raw millisecond timings (`copy_ms`, `search_ms`, `Jev <ms>`/`cached`), provenance tags, and guardrail notes inside `dev_inspector` only — never clutter the normal footer.
- **Fail-closed crafting data.** Never invent mod spawn weights (`blood/vein_app/data/weights_overrides.json` stays fail-closed); run `just validate-knowledge` (incl. `verified_tool_hashes` tooltip-drift check) and `vein-tool sim` for recipe changes; do not ingest external guides without explicit user approval.
- **No Rust, no Cargo.** Only `.blood`, C shims, vendored UI C, the MV3 Chrome
  extension, and the `site/` TypeScript/Workers frontend.

## Rules

| Rule | Enforcer |
|---|---|
| Type safety, zero warnings, zero `allow` suppressions | `blood check` + `blood lint` + `blood/blood-lint.json` (`just blood-check`) |
| Strict package boundaries & single pinned Blood release (`v0.0.30` / `c28f09053`, `source: .Blood`) | `blood/package.lock` + `vein_tool guards` (incl. lockfile rev parity) |
| No blocking I/O, FFI/net needles, or `sleep` inside UI view/FX/widget/palette/scroll modules (recursive) | `vein_tool guards` (`guards_purity.blood`) + `purity_tests.blood` |
| No raw `ui.Color.*` outside `palette.blood` and zero packed semicolons | `vein_tool guards` (`guards_purity.blood`) + `purity_tests.blood` |
| No Rust, no Cargo | `vein_tool guards` (`run_all_checks`) |
| Rules first, engine second | `docs/engineering-core.md` (rule 7), `blood/vein_core/smart_rules*.blood` |
| File size (`<= 800`), folder shape (`<= 40`), no private paths/hosts/CGNAT IPs | `vein_tool guards` |
| C11 shim safety (ASan/UBSan + `-Wall -Wextra -Werror`) | `just blood-c-tests` (`blood/scripts/test-c-shims.sh`) |
| Duplication (`0.0%`) & cognitive complexity (`<= 25`) | `just bandage` (`bandage --fail-on warn blood --top 0` + `bandage complexity`) |
| Canonical crafting knowledge grounding & tooltip-hash drift | `just validate-knowledge` (also invoked by `just blood-guards`) |
| Parser/spec/concurrency & zero-alloc invariants | `blood test` (`pkg/verify`, property tests, `@budget(max_heap_allocs: 0)`) |

## Verification

Run inside `nix develop path:.` before reporting a change complete:

- `nix develop path:.` — Blood `v0.0.30` + Linux runtime deps (`libglvnd` / `wayland` / `libei` for runtime `dlopen` EGL 1.5 + GLES 3.0) + `perf` via `grisetio/blood-nix` `v0.11.0` (`099288ef`)
- `nix develop path:. -c just blood-check` — `blood check` + `blood lint` (incl. `vein_web_ui`)
- `nix develop path:. -c just blood-dead` — dead-code audit
- `nix develop path:. -c just blood-test` — `blood test` (`pkg/verify` proofs, mock-HTTP tests, `@budget` & `purity_tests.blood` suites)
- `nix develop path:. -c just blood-c-tests` — C11 ASan/UBSan shim tests + strict Linux C syntax checks
- `nix develop path:. -c just blood-guards` — repository guardrails + dependency budget + `validate-knowledge`
- `nix develop path:. -c just bandage` — duplication (`0.0%`) & cognitive complexity (`<= 25`) gate
- `nix develop path:. -c just validate-knowledge` — standalone crafting knowledge grounding & tooltip-drift validator
- `nix develop path:. -c just vein-app` — native overlay binary (`blood/target/vein`)
- `nix develop path:. -c just screenshot-check` — automated PNG luma/stddev/size/alpha screenshot gate (`LIBGL_ALWAYS_SOFTWARE=1` in headless CI)
- `nix develop path:. -c just vein-chrome-sync` — Chrome Native Messaging host (`blood/target/vein-chrome-sync`)
- `bash site/wasm/build.sh` — rebuilds & zero-import-checks `vein-web.wasm` and `vein-ui.wasm` inside `nix develop`
- `bash site/build.sh` — builds & zero-import-checks `site/target/page.wasm`, runs `vein_site_app` tests, and emits `site/dist/assets/` via `blood-web`
- `cd site && npm run typecheck && npx cf build` — TypeScript check and Cloudflare Workers bundle for `vein.luxus.ai`
- `nix build path:.#default` — full hermetic Nix package build

UI host changes must additionally be verified live on a real Wayland (Hyprland)
or Windows desktop; headless build environments cannot open a GPU window.
For version bumps and releases, follow `docs/release.md`.
