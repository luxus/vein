# Vein — PoE 2 Trade & Sync (Chrome MV3, Pure Blood WASM)

Companion Chrome extension for **vein** (`v0.3.3`) powered by **`blood-web`** (`ext.wasm`, zero host imports, compiled from `extensions/chrome-ext-blood/`).

## Features

- **Vein Sync (`io.vein.sync`)**: automatically forwards `POESESSID` and `cf_clearance` session cookies locally to the Vein desktop app via Chrome Native Messaging (mode `0600`, zero external servers).
- **Obsidian Blood Floating Trade Overlay** (defaults to floating `Overlay` mode with zero page layout shift; optional `Push` mode, dockable Left/Right, resizable, collapsible to a vertically draggable edge tab, toggled anytime with **`Alt+V`**) on **PoE 2** (`pathofexile2.com/trade` incl. locale paths & `pathofexile.com/trade2`; PoE 1 UI and injection are hidden behind `ENABLE_POE1_UI = false` with underlying code preserved):
  - **Bookmarks**: folders with all 10 PoE 2 1.0 classes & 27 ascendancy portraits (incl. Druid, Shadow, Duelist & Abyssal Lich) plus PoE 2/1 currencies, collapsible categories, Classic/Compact/Minimal layouts with per-layout action toggles, drag-and-drop reordering, `/live` search, replace-with-current, completed/archived states, dynamic cross-host realm/league rewriting, open-folder-in-background, modifier-click opens (`Ctrl`/`Cmd`/middle = background tab, `Shift` = new window), Better Trading (`v1`–`v5`) & legacy `.txt` import/export, full JSON backup v3, and optional chunked `chrome.storage.sync`.
  - **Bulk Sellers**: collapses and groups visible listings by seller account with `VISITED` badges, `Find`, and direct-buy triggers.
  - **Pinned Items**: pins listings for the active search as rich rarity-framed item cards with jump highlight; auto-clears on new search or reload.
  - **Search History**: date-grouped local trade history with one-click revisit and bookmark promotion.
  - **Settings & Quick Filters**: 4-tab Settings (`Interface`, `Sidebar`, `Results` with 12-swatch + hex active stat color picker, `Bookmarks` with Live Preview), text scaling (`S`/`M`/`L`/`XL`), quick filter placement, embedded sync status, and grouped shortcuts in the popup.
- **Filter Plus & Trade In-Page Enhancers** (Obsidian Blood styled):
  - Auto-fuzzy `~` stat search prefix
  - Duplicate & Merge stat-filter groups (immune to Vue re-renders)
  - Quick Filter Presets (`Pseudo Res/Life`, `Explicit Res/Life`, `Attack Weapon`, `Spell Weapon`) & Buyout Currency presets
  - Active stat filter crimson highlights + per-mod Finer Filter `+` (AND) / `−` (NOT) buttons
  - Live `poe.ninja` PoE 2 & PoE 1 currency equivalent price badges (cached 15 min)
  - Armour socket breakpoint warnings by `ilvl` (PoE 1)
  - Craft of Exile export (optional desecrated mods + unsupported affix guard), PoB copy helper, Wiki/PoE2DB/PoEDB links, and Mageblood legacy notes.

## Build

```sh
just chrome-ext-wasm   # builds extensions/chrome-sync/ext.wasm + blood-{boot-prod,host,motion,net}.min.js
just chrome-store-zip  # packages dist/vein-sync-chrome-web-store.zip (strips dev key)
```

## Runtime Files

The extension bundles `ext.wasm` alongside all four `blood-web` runtime JS chunks (`blood-boot-prod.min.js`, `blood-host.min.js`, `blood-motion.min.js`, `blood-net.min.js`) so dynamic imports can never 404. Extension pages run under Manifest V3 CSP `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`.

## Credits

- Folder currency & ascendancy icons (`icons/folders/`), `icons/coe-button.webp`, and `icons/logo-trade*.webp` are derived from `PoeTradePlus` (MIT License, KroxiLabs).
- Workflow & feature inspiration: `PoeTradePlus` and `poe2-filter-plus`.

## Privacy

- Zero Vein servers, zero telemetry, zero remote code.
- External network requests are strictly limited to `https://poe.ninja/poe2/api/economy/exchange/current/overview` (PoE 2) and `https://poe.ninja/api/data/currencyoverview` (PoE 1) for optional live equivalent currency ratios.
- Session cookies (`POESESSID`, `cf_clearance`) stay strictly local via Chrome Native Messaging (`io.vein.sync`) and are never persisted in extension storage.
