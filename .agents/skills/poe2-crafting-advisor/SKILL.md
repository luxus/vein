---
name: poe2-crafting-advisor
description: Advise on Path of Exile 2 crafting routes, loot evaluation, chancing bases, and craft-vs-buy decisions using Vein's live MCP server (query_craft_knowledge, query_craft_pool, simulate_craft, search_trade, price_check_item) grounded in crafting_knowledge.json, mod_pools.json, and live economy prices. Use whenever the user pastes a PoE 2 item or asks how to craft, evaluate, fracture, desecrate, or price an item.
---

# PoE 2 Crafting Advisor

Use Vein's live MCP tools as the single source of truth for PoE 2 crafting rules, mod pools, legality checks, and live market pricing. Do NOT rely on memorized rules or invent spawn weights.

## Connecting to Vein MCP

1. Read bind/port from `~/.config/vein/settings.json` (`mcp_http_bind`, `mcp_http_port`) and read the Bearer token in-process from `~/.local/state/vein/credentials.json` (`mcp_auth_token`). **Never print, log, or echo the token or other secrets.**
2. Send Streamable HTTP JSON-RPC `POST` calls to `http://<bind-host>:<port>/mcp` with `Authorization: Bearer <token>`.
3. If the live HTTP MCP server is unreachable, fall back to `./blood/target/vein-tool mcp` (stdio) for local crafting tools (`query_craft_knowledge`, `query_craft_pool`, `simulate_craft`).

## Standard Workflow

1. **Load grounded rules first (`query_craft_knowledge`)**
   - Pass `item_text` (preferred when evaluating a clipboard item) or `item_class` + `base_type` (plus optional `search`).
   - Review returned `special_bases` (`chancing_target`, `craft_base`, `exceptional_base`, `avoid_base`), `popular_mods` (with resolved text and `pool_source`), `recipes` (with `steps` and live `key_cost_drivers`), `anti_patterns`, and `mechanics`.
2. **Check the exact `iLvl` mod pool & live tool prices (`query_craft_pool`)**
   - Query prefixes, suffixes, and desecrated mods for the item's `item_class` and `ilvl`.
   - Fetch current Exalted/Divine prices for relevant currencies, omens, catalysts, essences, and bones.
3. **Verify every candidate craft plan (`simulate_craft`)**
   - Pass either `item_text` or structured `item` plus ordered `steps` (`chance`, `regal`, `greater_essence`, `exalt`, `essence`, `alloy`, `desecrate`, `annul`, `whittle`, `fracture`, `catalyst`, `flux`, `socket`).
   - Double-check Essence item-slot compatibility (for example, `Greater Essence of the Body` does not apply to Rings; standard `Essence of the Body` does).
   - Check catalyst stack costs (`~10x` on Rare, `~4x` on Magic jewellery to hit 20% quality).
4. **Compare base vs. craft vs. buy (`search_trade` / `price_check_item`)**
   - When live HTTP MCP is available, run at most 1–3 politely spaced queries (`>= 2s` gap) to check raw base prices and comparable finished items before recommending spending currency.

## Guardrails

- **Fail closed on RNG odds:** When `weights_verified` is `false` or `hit_prob` is omitted, never invent percentage odds — report legality, `iLvl` gates, and competing mod group count instead.
- **PoE 2 only:** Never recommend PoE 1 mechanics (no Crafting Bench, no Alteration/Scouring Orbs, no Metacrafts, no Harvest, no Fossils).
- **Structure of answers:** Lead with (1) base & `iLvl` reality check + cost traps/anti-patterns, (2) concrete budget-matched routes with stop-loss exit points and live Exalted/Divine costs, and (3) honest sell-as-is advice whenever buying beats crafting.
