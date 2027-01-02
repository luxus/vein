# Crafting & Meta Knowledge Architecture

Vein models Path of Exile 2 crafting and market intelligence as **three strictly separated layers**, keeping the overlay 100% independent of external ML pricing services (such as StashSage) and ensuring every rule or recipe references verified canonical game data.

---

## Layer 1 — Canonical Game Structure

Source of truth for *what exists* in PoE 2:

| File / Source | Role | Refresh Path |
|---|---|---|
| `blood/vein_app/data/trade2_stats.json` | Canonical GGG `trade2` stat IDs (`explicit.stat_*`, `pseudo.*`, etc.) and display texts | `vein-tool sync-stats` (`.github/workflows/sync-game-data.yml`) |
| `blood/vein_app/data/items.ndjson` | Canonical item names, classes, bases, uniques (`u` → base type), socketables, omens, catalysts, currencies | `vein-tool sync-stats` (EE2 mirror) |
| `blood/vein_app/data/stat_aliases.json` | Matcher aliases mapping clipboard lines to canonical `stat_*` suffixes | `vein-tool sync-stats` |
| `repoe-fork/poe2` (`1.0.1.2.2+`, active) | Structural datamine (`blood/vein_app/data/mod_pools.json` incl. 229 desecrated mods + `craft_tools.json`, affix groups, iLvl breakpoints, tags) | `scripts/sync_craft_data.py` (`just sync-craft-data`) |
| NeverSink PoE 2 `.filter` rules (active) | Economy-tiered crafting & chancing bases (`blood/vein_app/data/neversink_bases.json`) and `HasExplicitMod` chase mods | `scripts/sync_craft_data.py` (`just sync-craft-data`) + `blood/vein_core/loot_filter.blood` |

---

## Layer 2 — Weight Overrides (Fail-Closed)

In Path of Exile 2, GGG does **not** ship numeric modifier spawn weights inside client `.datc64` tables (client dumps expose only binary `0`/`1` rollable flags). Layer 2 therefore uses a **fail-closed** override file:

- `blood/vein_app/data/weights_overrides.json`: hand-authored, source-annotated spawn weight overrides (`"overrides": []` by default). **Never invent or guess weights** in engine code or JSON; only explicit, verified entries are allowed.
- Combined with live `EconomySnapshot` prices (`poe.ninja` + `poe2scout`) and Layer 1 `mod_pools.json`, Vein only computes deterministic EV/probabilities when verified weights exist — otherwise it reports legality, iLvl eligibility, and currency cost transparently.

---

## Layer 3 — Ingested Crafting & Meta Knowledge

File: `blood/vein_app/data/crafting_knowledge.json`

Validated strictly by `vein-tool validate-knowledge` (and automatically during `just blood-guards`) against `items.ndjson` and `trade2_stats.json`.

### Core Invariants

1. **No hardcoded currency prices as recipe costs.** Videos and guides age quickly; prices shift daily. Recipes store *canonical item names* (currencies, omens, catalysts, essences, bones, socketables) and *approximate retry/probability notes*. Vein prices every step live via `EconomySnapshot`.
2. **Strict canonical grounding.** Every item name in `stt_glossary.item_aliases`, `recipes`, `special_bases`, `anti_patterns`, and `mechanics` must match an exact `"n"` entry in `items.ndjson`. Every `stat_id` must match an exact `"id"` in `trade2_stats.json`. Anything unresolvable goes into `unresolved[]` rather than being guessed.
3. **Traceable provenance.** Every extracted claim references a declared `source_id`, a `timestamp` (`mm:ss` or `hh:mm:ss`), a short cleaned `quote`, and a `strength` (`demonstrated` | `stated_rule` | `opinion`).
4. **Honest confirmation & conflict tracking.**
   - `popular_mods[*].confirmations` must equal the exact count of **distinct** `source_id`s in `sources`.
   - Contradictions across videos or patches are recorded in `conflicts[]` instead of silently overwriting prior entries.
5. **No private filesystem paths.** `sources[*].url` accepts only `https://` public URLs (or `""` for `curated_rule`). Never embed `/home/<user>` paths (use generic placeholders like `/home/player` in docs).
6. **Zero unresolved entries in CI.** `validate-knowledge` fails closed whenever `unresolved` is non-empty unless `--allow-unresolved` is explicitly passed during drafting.

### Top-Level Schema (`schema_version: 1`)

```json
{
  "schema_version": 1,
  "patch": "1.0",
  "updated_at": "2026-12-30",
  "verified_tool_hashes": {
    "Omen of Whittling": "14f3d97e54279e3c"
  },
  "sources": [
    {
      "id": "yt_<video_id>",
      "kind": "youtube_transcript",
      "title": "...",
      "creator": "...",
      "url": "https://www.youtube.com/watch?v=<video_id>",
      "companion_urls": ["https://mobalytics.gg/..."],
      "published": "2026-12-28",
      "patch": "1.0"
    }
  ],
  "stt_glossary": {
    "item_aliases": {
      "Omen of Dextral Crystallisation": ["omen of dexter crystallization"]
    },
    "term_aliases": {
      "Orb of Annulment (RNG annul)": ["r&g a null"]
    }
  },
  "recipes": [ ... ],
  "popular_mods": [ ... ],
  "special_bases": [ ... ],
  "anti_patterns": [ ... ],
  "mechanics": [ ... ],
  "conflicts": [],
  "unresolved": []
}
```

### Section Contracts

- **`sources`**: `kind` ∈ `youtube_transcript` | `written_guide` | `reddit_rule10` | `curated_rule`. Each entry has a unique `id`.
- **`stt_glossary`**:
  - `item_aliases`: keys MUST exist verbatim in `items.ndjson`. Values are non-empty arrays of lowercase YouTube STT mishearings.
  - `term_aliases`: non-item crafting jargon mishearings (e.g. `"fis percentage"` → `"Physical Damage %"`).
- **`recipes`**: unique `id`, `title`, `patch`, `item_class`, `archetypes[]`, `base_types[]`, `excluded_base_types[]`, `required_socketables[]`, `start_state` (`rarity`, `min_ilvl`, `recommended_ilvl`, `min_sockets`, `fractured_mod_ids[]`, `required_mod_ids[]`, `notes`), `target_mods[]` (`stat_id`, `priority` ∈ `mandatory` | `core` | `luxury`, `min_tier`, `notes`), `steps[]` (`order`, `action`, `currencies[]`, `omens[]`, `catalysts[]`, `target_mod_ids[]`, `expected_attempts`, `fallback`, `timestamp`), `cost_profile` (`variance`, `budget_tier`, `key_cost_drivers[]`), `pivot_builds[]` (`archetype`, `mod_ids[]`, `note`), `sources[]`.
- **`popular_mods`**: unique `(item_class, stat_id)` pair, `role` ∈ `mandatory` | `chase` | `core` | `synergy`, `archetypes[]`, optional `pool_source` ∈ `natural` (default) | `essence` | `socketable` | `local_trade2` (checked against `mod_pools.json` when omitted or `natural`), `confirmations` (== distinct `source_id` count, `>= 1`), `note`, `sources[]`.
- **`special_bases`**: `base_type` (in `items.ndjson`), `kind` ∈ `chancing_target` | `craft_base` | `exceptional_base` | `avoid_base`, optional `target_unique` (in `items.ndjson`), optional `currency` (in `items.ndjson`), `min_ilvl`, `reason`, `sources[]`.
- **`anti_patterns`**: unique `id`, `rule_type` ∈ `cost_trap` | `do_not_roll_over` | `legality` | `threshold_tip`, `item_class`, `base_types[]`, `currencies[]`, `summary`, `sources[]`.
- **`mechanics`**: unique `id`, `title`, `patch`, `currencies[]`, `summary`, `sources[]`.
- **`conflicts`**: array of cross-source disagreements awaiting resolution (`topic`, `claims[]`, `status`).
- **`unresolved`**: array of terms that failed grounding during ingest (`raw_term`, `source_id`, `timestamp`, `context`). Must be `[]` for CI/guards to pass.

### Allowed Proof Citation Fields

Every `sources[]` element inside `recipes`, `popular_mods`, `special_bases`, `anti_patterns`, and `mechanics` carries:

```json
{
  "source_id": "yt_<video_id>",
  "timestamp": "04:15",
  "quote": "Short cleaned excerpt supporting the claim.",
  "strength": "demonstrated"
}
```

Valid `strength` values:
- `demonstrated`: shown executed on-screen in the guide/video.
- `stated_rule`: explicit game/crafting rule stated by the author.
- `opinion`: heuristic, preference, or meta advice.

---

## Ingestion & Validation Workflow

Use the workspace skill `.agents/skills/poe2-knowledge-ingest/SKILL.md`:

```bash
# 1. Preprocess & chunk a long transcript (stdlib Python 3)
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py prepare /home/player/Downloads/video.md

# 2. Look up canonical item names, craft tool hashes, mod pool entries, and trade2 stat IDs
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py lookup "Omen of Dextral"
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py lookup "Spell Damage" --item-class Wand

# 3. Refresh Layer 1 RePoE mod pools, craft tools, and NeverSink bases
nix develop path:. -c just sync-craft-data

# 4. Run skill audit (pool membership, tool hashes, anti_pattern gating)
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py audit --strict

# 5. Validate grounded knowledge JSON (incl. verified_tool_hashes tooltip-drift & mod_pools cross-checks)
nix develop path:. -c just validate-knowledge

# 6. Sanity-check crafting recipes against local craft simulator
nix develop path:. -c ./blood/target/vein-tool sim --help
```

Whenever a new PoE 2 patch updates `craft_tools.json`, `validate-knowledge` checks every entry in `verified_tool_hashes` and fails if a currency/omen tooltip changed so affected rules are reviewed before shipping.
