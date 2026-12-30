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
- Always attach `{ "source_id": "...", "timestamp": "mm:ss", "quote": "...", "strength": "demonstrated|stated_rule|opinion" }`.
- **NEVER store hardcoded currency prices (Divines/Exalts/Chaos) as recipe costs.** Record canonical currency/omen/catalyst/essence names and approximate retry mechanics instead — Vein prices steps live via `EconomySnapshot`.
- Record newly spotted YouTube STT mishearings (e.g. `"omen of dexter crystallization"` → `"Omen of Dextral Crystallisation"`) for `stt_glossary`.

### Phase 3 — Reduce, Canonical Grounding & Conflict Merge

Resolve every item name and stat ID against Vein's live game data using the lookup command:

```bash
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py lookup "Omen of Dextral"
python3 .agents/skills/poe2-knowledge-ingest/scripts/prepare_transcript.py lookup "Level of all Melee"
```

Grounding rules:
- Every base, currency, omen, catalyst, socketable, and unique MUST match an exact `"n"` in `blood/vein_app/data/items.ndjson` (watch UK spellings like `Crystallisation`, `Catalysing`).
- Every modifier ID MUST match an exact `"id"` in `blood/vein_app/data/trade2_stats.json` (prefer `explicit.stat_*` for crafting targets).
- Deduplicate entries across videos. Keep `popular_mods[*].confirmations` strictly equal to the number of **distinct** `source_id`s in `sources`.
- If two sources genuinely disagree (e.g. conflicting patch mechanics or priority), append to `conflicts[]` instead of silently overwriting.
- If a term cannot be matched cleanly, append it to `unresolved[]` for review instead of guessing.
- Never store local filesystem paths (e.g. `/home/player/...`) inside `crafting_knowledge.json` — only public `https://` URLs and video IDs.

### Phase 4 — Hard Validation Gate

Always run the Blood validator before completing an ingest:

```bash
nix develop path:. -c just validate-knowledge
```

Pass `--allow-unresolved` only while staging drafts. Committed `blood/vein_app/data/crafting_knowledge.json` must pass `just validate-knowledge` and `just blood-guards` with zero errors and `unresolved: []`.
