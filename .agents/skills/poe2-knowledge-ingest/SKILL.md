---
name: poe2-knowledge-ingest
description: Extract, ground, merge, and validate PoE 2 crafting recipes, popular mods, special/chancing bases, cost-trap anti-patterns, and patch mechanics from long YouTube transcripts or written crafting guides into blood/vein_app/data/crafting_knowledge.json.
---

# PoE 2 Knowledge Ingest

Turns long, noisy Path of Exile 2 crafting transcripts (20–60+ min, YouTube STT errors, intros, sponsor reads) into strictly grounded, patch-stamped entries inside `blood/vein_app/data/crafting_knowledge.json`.

See [crafting-knowledge-schema.md](../../../docs/crafting-knowledge-schema.md) for the exact JSON schema and invariants.

## 4-Phase Workflow

### Phase 1 — Deterministic Prep & Chunking

Run the stdlib preprocessor before reading raw transcripts:

```bash
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py prepare <transcript.md|.txt|.vtt|.srt>
```

What this handles automatically:
- Parses Obsidian Web Clipper frontmatter (`title`, `source`, `author`, `published`, `description`) and extracts the canonical `yt_<video_id>` source ID.
- Strips social/affiliate/Twitch/Discord/Patreon/hashtag noise while preserving companion guide links (`mobalytics.gg`, `maxroll.gg`, `poe.ninja`, etc.) and chapter tables.
- Strips non-speech tokens (`[music]`, `[gasps]`, `[snorts]`, `[screaming]`) while keeping `[mm:ss]` timestamp anchors.
- Scans against `stt_glossary` in `blood/vein_app/data/crafting_knowledge.json` and annotates every chunk with `glossary_hits`.
- Splits along chapter headings first, then subdivides oversized chapters into overlapping chunks (`--max-words 900`, `--overlap-lines 3`).

### Phase 2 — Map-Pass Extraction (Per Chunk)

Process each chunk independently and discard filler, reactions, NPC chatter, and sponsor reads. Extract ONLY these 5 typed signal classes:

1. **`recipes`**: complete crafting flows (`start_state`, `target_mods`, ordered `steps`, `cost_profile`, optional `pivot_builds` for cross-selling items that roll for another build).
2. **`popular_mods`**: item slot + canonical `stat_id` + role (`mandatory` | `chase` | `core` | `synergy`) + build archetypes.
3. **`special_bases`**: chancing bases (`chancing_target`), valuable crafting bases (`craft_base`), exceptional bases (`exceptional_base`), or trap bases to avoid (`avoid_base`, e.g. `Lament Amulet`).
4. **`anti_patterns`**: `cost_trap`, `do_not_roll_over`, `legality`, or `threshold_tip` rules.
5. **`mechanics`**: concrete patch crafting mechanics (e.g. catalyst scaling, essence/omen interactions, desecration rules, flux resistance swaps, Vaal infuser quality).

Rules for every extracted claim:
- Loot-evaluation guides (e.g. pickup/value tiers) legitimately yield 0 `recipes` while enriching `special_bases`, `popular_mods`, `mechanics`, and `stt_glossary`.
- **`avoid_base` discipline:** reserve `kind: "avoid_base"` strictly for structural/mechanical traps (e.g. `Lament Amulet` with `-1 prefix`), because `craft_intel.blood` displays a red Avoid Base warning banner. Do NOT tag merely weaker endgame bases (`Iron Ring`, `Lazuli Ring`, `Crimson Amulet`, `Azure Amulet`) as `avoid_base`.
- **`anti_patterns` scoping (`craft_intel.blood` `_ => true` trap):** `anti_pattern_matches` defaults unknown IDs to `_ => true`. Never add an unguarded global `anti_pattern` (`item_class: ""`, `base_types: []`) without also adding an explicit gating arm in `blood/vein_overlay/craft_intel.blood`; put general patch/loot rules into `mechanics[]` instead.
- Always attach `{ "source_id": "...", "timestamp": "mm:ss", "quote": "...", "strength": "demonstrated|stated_rule|opinion" }`.
- **NEVER store hardcoded currency prices (Divines/Exalts/Chaos) as recipe costs.** Record canonical currency/omen/catalyst/essence names and approximate retry mechanics instead — Vein prices steps live via `EconomySnapshot`.
- Record newly spotted YouTube STT mishearings (e.g. `"omen of dexter crystallization"` → `"Omen of Dextral Crystallisation"`) for `stt_glossary`.

### Phase 3 — Reduce, Canonical Grounding & Conflict Merge

Resolve every item name, craft tool hash, class-specific mod pool entry, and stat ID against Vein's live game data using the lookup command:

```bash
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py lookup "Omen of Dextral"
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py lookup "Spell Damage" --item-class Wand
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py lookup "Critical Damage" --item-class Dagger
```

Grounding rules:
- Every base, currency, omen, catalyst, socketable, and unique MUST match an exact `"n"` in `blood/vein_app/data/items.ndjson` (watch UK spellings like `Crystallisation`, `Catalysing`).
- Prefer `pool_mods` (from `mod_pools.json` via `--item-class`) over bare `trade2_stats.json` hits so Patch 1.0 mod IDs are exact (for example `#% more Spell Damage` `explicit.stat_2886964002` on `Wand`/`Staff`, or `#% to Critical Damage Bonus` `explicit.stat_2694482655` on `Dagger`).
- Canonical `item_class` names MUST match `mod_pools.json` / `cat_serde_name` (`Amulet`, `Ring`, `Belt`, `Boots`, `Gloves`, `Helmet`, `BodyArmour`, `Focus`, `Quiver`, `Bow`, `Dagger`, `Wand`, `Staff`, `Spear`, etc.).
- Optional `"pool_source"` on `popular_mods` defaults to `"natural"`. Declare `"essence"`, `"socketable"`, or `"local_trade2"` ONLY when a mod legitimately comes from an Essence, a socketable-unlocked pool (e.g. `Kolr's Hunt`), or a weapon-local `trade2` stat ID outside natural RePoE drops.
- **`verified_tool_hashes` sync:** whenever adding currencies, omens, catalysts, or essences to `mechanics[*].currencies` or `anti_patterns[*].currencies`, copy each tool's `desc_sha256` from `lookup` (`craft_tools`) or `audit` (`missing_tool_hashes_patch`) into `verified_tool_hashes`.
- Every modifier ID MUST match an exact `"id"` in `blood/vein_app/data/trade2_stats.json` (prefer `explicit.stat_*` for crafting targets).
- Deduplicate entries across videos. Keep `popular_mods[*].confirmations` strictly equal to the number of **distinct** `source_id`s in `sources`.
- If two sources genuinely disagree (e.g. conflicting patch mechanics or priority), append to `conflicts[]` instead of silently overwriting.
- If a term cannot be matched cleanly, append it to `unresolved[]` for review instead of guessing.
- Never store local filesystem paths (e.g. `/home/player/...`) inside `crafting_knowledge.json` — only public `https://` URLs and video IDs.

### Phase 4 — Hard Validation Gate

Always run the Python skill audit and the Blood validator before completing an ingest:

```bash
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py audit --strict
nix develop path:. -c just validate-knowledge
```

Pass `--allow-unresolved` only while staging drafts. Committed `blood/vein_app/data/crafting_knowledge.json` must pass `audit --strict`, `just validate-knowledge`, `just blood-guards`, and `just blood-test` with zero errors and `unresolved: []`.
