#!/usr/bin/env python3
"""Sync PoE 2 Layer 1/2 crafting data from RePoE-fork and NeverSink into Vein.

Generates:
  - blood/vein_app/data/mod_pools.json
  - blood/vein_app/data/neversink_bases.json

Uses Python 3 standard library only.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import pathlib
import re
import sys
import urllib.request
from typing import Any

REPOE_VERSION_URL = "https://raw.githubusercontent.com/repoe-fork/poe2/master/exported-version.txt"
REPOE_MODS_URL = "https://raw.githubusercontent.com/repoe-fork/poe2/master/data/mods.json"
REPOE_OMENS_URL = "https://raw.githubusercontent.com/repoe-fork/poe2/master/data/base_items/Omen.json"
REPOE_CURRENCY_URL = "https://raw.githubusercontent.com/repoe-fork/poe2/master/data/base_items/StackableCurrency.json"
REPOE_AUGMENTS_URL = "https://raw.githubusercontent.com/repoe-fork/poe2/master/data/augments.json"
REPOE_AMULETS_URL = "https://raw.githubusercontent.com/repoe-fork/poe2/master/data/base_items/Amulet.json"
REPOE_RINGS_URL = "https://raw.githubusercontent.com/repoe-fork/poe2/master/data/base_items/Ring.json"
REPOE_BELTS_URL = "https://raw.githubusercontent.com/repoe-fork/poe2/master/data/base_items/Belt.json"
NEVERSINK_REGULAR_URL = (
    "https://raw.githubusercontent.com/NeverSinkDev/NeverSink-Filter-for-PoE2/"
    "main/NeverSink's%20filter%202%20-%201-REGULAR.filter"
)
USER_AGENT = "vein-craft-sync/1.0"

USEFUL_CRAFT_TAGS: frozenset[str] = frozenset({
    "attack", "caster", "fire", "cold", "lightning", "chaos", "physical",
    "elemental", "life", "defences", "speed", "critical", "attribute",
    "gem", "mana", "minion", "spirit", "resistance", "damage", "flask",
    "ailment", "curse", "aura", "resource",
})

TAG_TO_CLASS: dict[str, str] = {
    "amulet": "Amulet",
    "ring": "Ring",
    "belt": "Belt",
    "boots": "Boots",
    "gloves": "Gloves",
    "helmet": "Helmet",
    "body_armour": "BodyArmour",
    "focus": "Focus",
    "buckler": "Buckler",
    "shield": "TowerShield",
    "quiver": "Quiver",
    "bow": "Bow",
    "crossbow": "Crossbow",
    "wand": "Wand",
    "staff": "Staff",
    "sceptre": "Sceptre",
    "dagger": "Dagger",
    "claw": "Claw",
    "one_hand_sword": "OneHandedSword",
    "two_hand_sword": "TwoHandedSword",
    "one_hand_axe": "OneHandedAxe",
    "two_hand_axe": "TwoHandedAxe",
    "one_hand_mace": "OneHandedMace",
    "two_hand_mace": "TwoHandedMace",
    "warstaff": "Quarterstaff",
    "spear": "Spear",
    "flail": "Flail",
    "talisman": "Talisman",
    "jewel": "Jewel",
    "str_armour": "BodyArmour",
    "dex_armour": "BodyArmour",
    "int_armour": "BodyArmour",
    "str_dex_armour": "BodyArmour",
    "str_int_armour": "BodyArmour",
    "dex_int_armour": "BodyArmour",
    "str_dex_int_armour": "BodyArmour",
    "armour": "BodyArmour",
}

ONE_HAND_WEAPONS = ["Claw", "Dagger", "Flail", "OneHandedAxe", "OneHandedMace", "OneHandedSword", "Spear", "Wand"]
TWO_HAND_WEAPONS = ["Bow", "Crossbow", "Quarterstaff", "Staff", "Talisman", "TwoHandedAxe", "TwoHandedMace", "TwoHandedSword"]
MARTIAL_WEAPONS = ["Bow", "Claw", "Crossbow", "Dagger", "Flail", "OneHandedAxe", "OneHandedMace", "OneHandedSword", "Quarterstaff", "Spear", "Talisman", "TwoHandedAxe", "TwoHandedMace", "TwoHandedSword"]

TAG_MULTI_MAP: dict[str, list[str]] = {
    "str_armour": ["BodyArmour", "Helmet", "Gloves", "Boots", "TowerShield"],
    "dex_armour": ["BodyArmour", "Helmet", "Gloves", "Boots", "Buckler"],
    "int_armour": ["BodyArmour", "Helmet", "Gloves", "Boots", "Focus"],
    "str_dex_armour": ["BodyArmour", "Helmet", "Gloves", "Boots"],
    "str_int_armour": ["BodyArmour", "Helmet", "Gloves", "Boots"],
    "dex_int_armour": ["BodyArmour", "Helmet", "Gloves", "Boots"],
    "str_dex_int_armour": ["BodyArmour", "Helmet", "Gloves", "Boots"],
    "armour": ["BodyArmour", "Helmet", "Gloves", "Boots"],
    "weapon": MARTIAL_WEAPONS,
    "one_hand_weapon": ONE_HAND_WEAPONS,
    "two_hand_weapon": TWO_HAND_WEAPONS,
    "ranged": ["Bow", "Crossbow"],
    "attack_dagger": ["Dagger"],
    "attack_staff": ["Quarterstaff"],
    "axe": ["OneHandedAxe", "TwoHandedAxe"],
    "sword": ["OneHandedSword", "TwoHandedSword"],
    "mace": ["OneHandedMace", "TwoHandedMace"],
    "caster_weapon": ["Wand", "Staff"],
}

WIKI_LINK_RE = re.compile(r"\[(?:[^|\]]*\|)?([^\]]+)\]")
RANGE_RE = re.compile(r"\(\s*\d+(?:\.\d+)?\s*(?:-|to)\s*\d+(?:\.\d+)?\s*\)")
NUM_RE = re.compile(r"\d+(?:\.\d+)?")
WS_RE = re.compile(r"\s+")
QUOTED_RE = re.compile(r'"([^"]+)"')
SECTION_RE = re.compile(r"^#\s*(\[+\d+\]+.*)$")
ILVL_RE = re.compile(r"ItemLevel\s*(>=|==|=|>)\s*(\d+)")
RARITY_RE = re.compile(r"Rarity\s+(.+)$")


def normalize_stat_text(raw: str) -> str:
    """Normalize RePoE / trade2 stat text to a canonical lowercase `#`-placeholder key."""
    s = raw.replace("\r\n", "\n").replace("\n", " ")
    s = WIKI_LINK_RE.sub(r"\1", s)
    s = RANGE_RE.sub("#", s)
    s = NUM_RE.sub("#", s)
    s = s.replace("(local)", "").replace("+", "")
    s = s.replace("#%", "#%").strip()
    s = WS_RE.sub(" ", s).strip().lower()
    return s


def strip_percent_space(norm: str) -> str:
    return norm.replace("#%", "#")


def build_stat_index(
    stats_path: pathlib.Path,
    aliases_path: pathlib.Path,
) -> tuple[dict[str, str], dict[str, str], dict[str, str], dict[str, str], dict[str, str], dict[str, str]]:
    """Build exact, loose, and id->text lookup maps for `explicit` and `desecrated` stats."""
    exact: dict[str, str] = {}
    loose: dict[str, str] = {}
    id_to_text: dict[str, str] = {}
    des_exact: dict[str, str] = {}
    des_loose: dict[str, str] = {}
    des_id_to_text: dict[str, str] = {}
    data = json.loads(stats_path.read_text(encoding="utf-8"))
    for group in data.get("result", []):
        gid = str(group.get("id", ""))
        glabel = str(group.get("label", ""))
        is_exp = gid == "explicit" or glabel == "Explicit"
        is_des = gid == "desecrated" or glabel == "Desecrated"
        if not is_exp and not is_des:
            continue
        tgt_exact = exact if is_exp else des_exact
        tgt_loose = loose if is_exp else des_loose
        tgt_text = id_to_text if is_exp else des_id_to_text
        prefix = "explicit.stat_" if is_exp else "desecrated.stat_"
        for entry in group.get("entries", []):
            sid = str(entry.get("id", ""))
            if not sid.startswith(prefix):
                continue
            text = str(entry.get("text", "")).strip()
            if text:
                tgt_text.setdefault(sid, clean_repoe_desc(text))
            norm = normalize_stat_text(text)
            if not norm:
                continue
            if "(local)" in text.lower():
                local_key = norm + " [local]"
                tgt_exact.setdefault(local_key, sid)
                tgt_loose.setdefault(strip_percent_space(norm) + " [local]", sid)
            tgt_exact.setdefault(norm, sid)
            tgt_loose.setdefault(strip_percent_space(norm), sid)

    if aliases_path.is_file():
        aliases = json.loads(aliases_path.read_text(encoding="utf-8"))
        if isinstance(aliases, list):
            exp_ids = set(id_to_text.keys())
            for rec in aliases:
                if not isinstance(rec, dict):
                    continue
                ms = str(rec.get("m", ""))
                s_list = rec.get("s", [])
                if not ms or not isinstance(s_list, list) or len(s_list) != 1:
                    continue
                sfx = str(s_list[0])
                cand_id = f"explicit.{sfx}"
                if cand_id in exp_ids:
                    norm = normalize_stat_text(ms)
                    if norm:
                        exact.setdefault(norm, cand_id)
                        loose.setdefault(strip_percent_space(norm), cand_id)
    return exact, loose, id_to_text, des_exact, des_loose, des_id_to_text


def fetch_cached(url: str, cache_path: pathlib.Path, offline: bool) -> bytes:
    if cache_path.is_file() and (offline or cache_path.stat().st_size > 0):
        return cache_path.read_bytes()
    if offline:
        raise FileNotFoundError(f"offline cache missing: {cache_path}")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = resp.read()
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_bytes(data)
    return data


def resolve_classes_for_mod(spawn_weights: list[dict[str, Any]]) -> set[str]:
    classes: set[str] = set()
    for sw in spawn_weights:
        w = sw.get("weight", 0)
        if not isinstance(w, (int, float)) or w <= 0:
            continue
        tag = str(sw.get("tag", "")).lower()
        if tag in TAG_MULTI_MAP:
            for c in TAG_MULTI_MAP[tag]:
                classes.add(c)
        elif tag in TAG_TO_CLASS:
            classes.add(TAG_TO_CLASS[tag])
    return classes


def mod_max_magnitude(mod: dict[str, Any]) -> float:
    best = 0.0
    for st in mod.get("stats", []) or []:
        mx = st.get("max", 0)
        if isinstance(mx, (int, float)) and abs(float(mx)) > best:
            best = abs(float(mx))
    return best


def match_mod_stat_ids(mod_id: str, mod: dict[str, Any], exact: dict[str, str], loose: dict[str, str]) -> list[str]:
    text = str(mod.get("text", "") or "").strip()
    if not text:
        return []
    lines = [ln.strip() for ln in text.replace("\r\n", "\n").split("\n") if ln.strip()]
    base_candidates = [normalize_stat_text(text)]
    if len(lines) > 1:
        base_candidates.append(normalize_stat_text(lines[0]))
    prefer_local = mod_id.startswith("Local")
    candidates: list[str] = []
    for cand in base_candidates:
        if not cand:
            continue
        if prefer_local:
            candidates.append(cand + " [local]")
        candidates.append(cand)
    out: list[str] = []
    for cand in candidates:
        sid = exact.get(cand) or loose.get(strip_percent_space(cand))
        if sid and sid not in out:
            out.append(sid)
            break
    return out


def _record_mod_entry(
    grouped: dict[str, dict[str, dict[str, dict[str, Any]]]],
    target_classes: set[str],
    side_key: str,
    grp_name: str,
    stat_ids: list[str],
    display_text: str,
    mod: dict[str, Any],
) -> None:
    req_lvl = int(mod.get("required_level") or 1)
    mag = mod_max_magnitude(mod)
    entry_key = f"{grp_name}|{stat_ids[0]}"
    for cls in target_classes:
        cls_bucket = grouped.setdefault(
            cls,
            {"prefixes": {}, "suffixes": {}, "desecrated_prefixes": {}, "desecrated_suffixes": {}},
        )
        g_entry = cls_bucket[side_key].setdefault(
            entry_key,
            {"group": grp_name, "stat_ids": [], "text": display_text, "tiers": [], "tags": set()},
        )
        if not g_entry["text"] and display_text:
            g_entry["text"] = display_text
        for sid in stat_ids:
            if sid not in g_entry["stat_ids"]:
                g_entry["stat_ids"].append(sid)
        for t in (mod.get("implicit_tags") or []):
            tl = str(t).strip().lower()
            if tl in USEFUL_CRAFT_TAGS:
                g_entry["tags"].add(tl)
        g_entry["tiers"].append((req_lvl, mag))


def _finalize_side_groups(side_groups: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for grp_name in sorted(side_groups.keys()):
        raw_g = side_groups[grp_name]
        by_lvl: dict[int, float] = {}
        for lvl, mag in raw_g["tiers"]:
            if lvl < 1:
                lvl = 1
            if lvl not in by_lvl or mag > by_lvl[lvl]:
                by_lvl[lvl] = mag
        ordered_lvls = sorted(by_lvl.keys(), key=lambda lv: (-lv, -by_lvl[lv]))
        tiers_list = [
            {"tier": idx + 1, "min_ilvl": lvl, "weight": 1000}
            for idx, lvl in enumerate(ordered_lvls)
        ]
        if not tiers_list or not raw_g["stat_ids"]:
            continue
        out.append(
            {
                "group": raw_g["group"],
                "stat_ids": sorted(raw_g["stat_ids"]),
                "text": str(raw_g.get("text", "")),
                "tags": sorted(raw_g["tags"]),
                "weight_source": "uniform",
                "tiers": tiers_list,
            }
        )
    return out


def build_mod_pools(
    mods_raw: dict[str, Any],
    repoe_version: str,
    exact: dict[str, str],
    loose: dict[str, str],
    id_to_text: dict[str, str],
    des_exact: dict[str, str],
    des_loose: dict[str, str],
    des_id_to_text: dict[str, str],
) -> tuple[dict[str, Any], dict[str, int]]:
    grouped: dict[str, dict[str, dict[str, dict[str, Any]]]] = {}
    stats = {
        "scanned": 0, "matched_mods": 0, "unmatched_mods": 0,
        "des_scanned": 0, "des_matched": 0,
        "groups": 0, "tiers": 0, "des_groups": 0,
    }

    for mod_id, mod in mods_raw.items():
        if not isinstance(mod, dict):
            continue
        domain = str(mod.get("domain", ""))
        gen_type = str(mod.get("generation_type", ""))
        if gen_type not in ("prefix", "suffix"):
            continue
        is_des = domain == "desecrated"
        if not is_des and (domain not in ("item", "jewel") or mod.get("is_essence_only")):
            continue
        target_classes = resolve_classes_for_mod(mod.get("spawn_weights") or [])
        if not target_classes:
            continue
        if is_des:
            stats["des_scanned"] += 1
            stat_ids = match_mod_stat_ids(mod_id, mod, des_exact, des_loose)
            if not stat_ids:
                stat_ids = match_mod_stat_ids(mod_id, mod, exact, loose)
            if not stat_ids:
                continue
            stats["des_matched"] += 1
            side_key = "desecrated_prefixes" if gen_type == "prefix" else "desecrated_suffixes"
        else:
            stats["scanned"] += 1
            stat_ids = match_mod_stat_ids(mod_id, mod, exact, loose)
            if not stat_ids:
                stats["unmatched_mods"] += 1
                continue
            stats["matched_mods"] += 1
            side_key = "prefixes" if gen_type == "prefix" else "suffixes"

        groups = mod.get("groups") or []
        grp_name = str(groups[0]) if groups else str(mod.get("type") or stat_ids[0])
        sid0 = stat_ids[0]
        display_text = (
            des_id_to_text.get(sid0)
            or id_to_text.get(sid0)
            or clean_repoe_desc(str(mod.get("text", "") or ""))
        )
        _record_mod_entry(grouped, target_classes, side_key, grp_name, stat_ids, display_text, mod)

    out_classes: dict[str, Any] = {}
    for cls in sorted(grouped.keys()):
        cls_out: dict[str, list[dict[str, Any]]] = {}
        for side_key in ("prefixes", "suffixes"):
            entries = _finalize_side_groups(grouped[cls][side_key])
            cls_out[side_key] = entries
            stats["groups"] += len(entries)
            stats["tiers"] += sum(len(e["tiers"]) for e in entries)
        des_p = _finalize_side_groups(grouped[cls]["desecrated_prefixes"])
        des_s = _finalize_side_groups(grouped[cls]["desecrated_suffixes"])
        if des_p:
            cls_out["desecrated_prefixes"] = des_p
            stats["des_groups"] += len(des_p)
            stats["tiers"] += sum(len(e["tiers"]) for e in des_p)
        if des_s:
            cls_out["desecrated_suffixes"] = des_s
            stats["des_groups"] += len(des_s)
            stats["tiers"] += sum(len(e["tiers"]) for e in des_s)
        if cls_out["prefixes"] or cls_out["suffixes"] or des_p or des_s:
            out_classes[cls] = cls_out

    payload = {
        "schema_version": 1,
        "patch": "1.0",
        "repoe_version": repoe_version.strip(),
        "generated": dt.date.today().isoformat(),
        "classes": out_classes,
    }
    return payload, stats


def parse_neversink_bases(filter_text: str) -> dict[str, Any]:
    """Extract [0200] Exotic, [0300] Exceptional, [0301] Chancing, and [0700] Economy Craft bases."""
    filter_version = ""
    section = ""
    in_block = False
    is_show = False
    has_continue = False
    header_comment = ""
    base_types: list[str] = []
    min_ilvl = 0
    rarity_line = ""
    bases_map: dict[str, dict[str, Any]] = {}

    def flush() -> None:
        if not in_block or not is_show or has_continue or not base_types:
            return
        rl = rarity_line.lower()
        if rl and "unique" in rl and "normal" not in rl and "magic" not in rl and "rare" not in rl:
            return
        ch = header_comment.lower()
        sec = section.lower()
        label = ""
        tier_rank = 3
        is_chancing = False

        if "[0301]" in sec or "$type->chancing " in ch:
            tier_rank = 1
            label = "Chancing Base"
            is_chancing = True
        elif "[[0200]]" in sec or "exoticbases" in ch:
            tier_rank = 1
            label = "Exotic Base"
        elif "[[0300]]" in sec or "exceptional" in ch:
            tier_rank = 2
            label = "Exceptional"
        elif "[[0700]]" in sec or "normalcraft->economy" in ch:
            tier_rank = 1 if "t1" in ch else 2
            label = "Craft T1" if tier_rank == 1 else "Craft T2"
        else:
            return

        for bt in base_types:
            clean = bt.strip()
            if not clean:
                continue
            key = clean.lower()
            prev = bases_map.get(key)
            replace = (
                prev is None
                or (is_chancing and not prev["is_chancing"])
                or tier_rank < prev["tier_rank"]
                or (tier_rank == prev["tier_rank"] and min_ilvl < prev["min_ilvl"])
            )
            if replace:
                bases_map[key] = {
                    "base_type": clean,
                    "min_ilvl": min_ilvl,
                    "tier_rank": tier_rank,
                    "label": label,
                    "is_chancing": is_chancing,
                }

    for raw_line in filter_text.splitlines():
        s = raw_line.strip()
        if not s:
            continue
        if s.startswith("#"):
            if not filter_version and "VERSION:" in s:
                filter_version = s.split("VERSION:", 1)[1].strip()
            sm = SECTION_RE.match(s)
            if sm:
                flush()
                in_block = False
                section = sm.group(1).strip()
            continue
        code, _, comment = s.partition("#")
        code = code.strip()
        if not code:
            continue
        if code in ("Show", "Hide", "Minimal"):
            flush()
            in_block = True
            is_show = code == "Show"
            has_continue = False
            header_comment = comment.strip()
            base_types = []
            min_ilvl = 0
            rarity_line = ""
            continue
        if not in_block:
            continue
        if code == "Continue":
            has_continue = True
        elif code.startswith("BaseType"):
            base_types.extend(QUOTED_RE.findall(code))
        elif code.startswith("ItemLevel"):
            im = ILVL_RE.search(code)
            if im:
                val = int(im.group(2))
                if im.group(1) == ">":
                    val += 1
                min_ilvl = max(min_ilvl, val)
        elif code.startswith("Rarity"):
            rm = RARITY_RE.match(code)
            if rm:
                rarity_line = rm.group(1).strip()
    flush()

    bases_list = sorted(bases_map.values(), key=lambda x: (x["tier_rank"], x["base_type"].lower()))
    return {
        "schema_version": 1,
        "source": "NeverSinkDev/NeverSink-Filter-for-PoE2",
        "filter_version": filter_version or "unknown",
        "generated": dt.date.today().isoformat(),
        "bases": bases_list,
    }


def clean_repoe_desc(raw: str) -> str:
    s = raw.replace("\r\n", "\n").replace("\n", " ")
    s = WIKI_LINK_RE.sub(r"\1", s)
    s = WS_RE.sub(" ", s).strip()
    return s


def desc_sha256_16(clean_desc: str) -> str:
    return hashlib.sha256(clean_desc.encode("utf-8")).hexdigest()[:16]


def classify_currency_tool(name: str, desc: str) -> str | None:
    nl = name.lower()
    dl = desc.lower()
    if any(skip in nl for skip in ("shard", "scroll of wisdom", "gold", "splinter", "distilled", "key", "fragment", "seal", "coin", "tablet", "logbook", "breachstone")):
        return None
    if "essence" in nl:
        return "essence"
    if "catalyst" in nl:
        return "catalyst"
    if nl.endswith("flux"):
        return "flux"
    if "alloy" in nl:
        return "alloy"
    if "infuser" in nl:
        return "infuser"
    if any(k in nl for k in ("collarbone", "rib", "jawbone", "vertebrae", "cran", "desecrat")) or "desecrates" in dl:
        return "desecrate"
    if any(k in nl for k in (
        "orb of ", "exalted orb", "chaos orb", "divine orb", "regal orb", "vaal orb",
        "fracturing orb", "mirror of kalandra", "artificer's orb", "bauble", "whetstone",
        "armourer's scrap", "gemcutter's prism", "jeweller's orb", "chisel",
    )):
        return "orb"
    if "modifier" in dl and any(v in dl for v in ("removes", "augments", "rerolls", "fracture", "upgrades", "replaces", "transforms")):
        return "orb"
    return None


def build_base_slot_overrides(
    mods_raw: dict[str, Any],
    base_files: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    overrides: dict[str, dict[str, Any]] = {}
    for bdata in base_files:
        for _k, item in bdata.items():
            if not isinstance(item, dict):
                continue
            name = str(item.get("name", "") or "").strip()
            if not name:
                continue
            dp = 0
            ds = 0
            src_mod = ""
            for imp in item.get("implicits") or []:
                m = mods_raw.get(imp) or {}
                for st in m.get("stats") or []:
                    sid = str(st.get("id", ""))
                    if sid == "local_maximum_prefixes_allowed_+":
                        dp += int(st.get("max", 0) or 0)
                        src_mod = str(imp)
                    elif sid == "local_maximum_suffixes_allowed_+":
                        ds += int(st.get("max", 0) or 0)
                        src_mod = str(imp)
            if dp != 0 or ds != 0:
                max_p = max(0, 3 + dp)
                max_s = max(0, 3 + ds)
                note = f"{max_p}P/{max_s}S max ({dp:+d}P/{ds:+d}S from {src_mod})"
                overrides[name.lower()] = {
                    "base_type": name,
                    "max_prefixes": max_p,
                    "max_suffixes": max_s,
                    "note": note,
                }
    return sorted(overrides.values(), key=lambda x: x["base_type"].lower())


def build_craft_tools(
    repoe_ver: str,
    omens_raw: dict[str, Any],
    currency_raw: dict[str, Any],
    augments_raw: dict[str, Any],
    mods_raw: dict[str, Any],
    slot_base_files: list[dict[str, Any]],
) -> dict[str, Any]:
    tools_by_name: dict[str, dict[str, Any]] = {}

    def add_tool(tool_id: str, name: str, category: str, drop_level: int, desc: str) -> None:
        clean_name = name.strip()
        clean_desc = clean_repoe_desc(desc)
        if not clean_name or not clean_desc:
            return
        key = clean_name.lower()
        prev = tools_by_name.get(key)
        if prev is not None and len(prev["description"]) >= len(clean_desc):
            return
        tools_by_name[key] = {
            "id": tool_id,
            "name": clean_name,
            "category": category,
            "drop_level": max(0, int(drop_level)),
            "description": clean_desc,
            "desc_sha256": desc_sha256_16(clean_desc),
        }

    for key_id, v in omens_raw.items():
        if not isinstance(v, dict):
            continue
        props = v.get("properties") or {}
        add_tool(
            key_id,
            str(v.get("name", "") or ""),
            "omen",
            int(v.get("drop_level") or 0),
            str(props.get("description", "") or ""),
        )

    for key_id, v in currency_raw.items():
        if not isinstance(v, dict):
            continue
        name = str(v.get("name", "") or "")
        props = v.get("properties") or {}
        desc = str(props.get("description", "") or "")
        cat = classify_currency_tool(name, desc)
        if cat is None:
            continue
        add_tool(key_id, name, cat, int(v.get("drop_level") or 0), desc)

    for key_id, v in augments_raw.items():
        if not isinstance(v, dict):
            continue
        raw_name = clean_repoe_desc(str(v.get("type_name", "") or ""))
        cats = v.get("categories") or {}
        texts: list[str] = []
        for slot_name, cobj in cats.items():
            if not isinstance(cobj, dict):
                continue
            st_list = cobj.get("stat_text") or []
            if st_list:
                joined = "; ".join(clean_repoe_desc(str(t)) for t in st_list if t)
                if joined:
                    texts.append(f"{slot_name}: {joined}")
        desc = " | ".join(texts)
        blob = (key_id + " " + raw_name + " " + desc).lower()
        if any(k in blob for k in ("kolr", "jiquani", "marksman", "congealed", "instilled", "crafting", "influence")):
            add_tool(key_id, raw_name or key_id.rsplit("/", 1)[-1], "augment", int(v.get("required_level") or 0), desc)

    tools_list = sorted(tools_by_name.values(), key=lambda x: (x["category"], x["name"].lower()))
    overrides = build_base_slot_overrides(mods_raw, slot_base_files)
    return {
        "schema_version": 1,
        "patch": "1.0",
        "repoe_version": repoe_ver.strip(),
        "synced_at": dt.date.today().isoformat(),
        "tools": tools_list,
        "base_slot_overrides": overrides,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync RePoE PoE2 mod pools, craft tools, and NeverSink bases.")
    parser.add_argument("--cache-dir", default=".cache/craft-sync")
    parser.add_argument("--data-dir", default="blood/vein_app/data")
    parser.add_argument("--offline", action="store_true")
    args = parser.parse_args()

    cache_dir = pathlib.Path(args.cache_dir)
    data_dir = pathlib.Path(args.data_dir)
    stats_path = data_dir / "trade2_stats.json"
    aliases_path = data_dir / "stat_aliases.json"

    repoe_ver = fetch_cached(REPOE_VERSION_URL, cache_dir / "exported-version.txt", args.offline).decode("utf-8").strip()
    mods_bytes = fetch_cached(REPOE_MODS_URL, cache_dir / "mods.json", args.offline)
    omens_bytes = fetch_cached(REPOE_OMENS_URL, cache_dir / "Omen.json", args.offline)
    currency_bytes = fetch_cached(REPOE_CURRENCY_URL, cache_dir / "StackableCurrency.json", args.offline)
    augments_bytes = fetch_cached(REPOE_AUGMENTS_URL, cache_dir / "augments.json", args.offline)
    amulets_bytes = fetch_cached(REPOE_AMULETS_URL, cache_dir / "Amulet.json", args.offline)
    rings_bytes = fetch_cached(REPOE_RINGS_URL, cache_dir / "Ring.json", args.offline)
    belts_bytes = fetch_cached(REPOE_BELTS_URL, cache_dir / "Belt.json", args.offline)
    ns_bytes = fetch_cached(NEVERSINK_REGULAR_URL, cache_dir / "neversink_1-REGULAR.filter", args.offline)

    exact, loose, id_to_text, des_exact, des_loose, des_id_to_text = build_stat_index(stats_path, aliases_path)
    mods_raw = json.loads(mods_bytes.decode("utf-8"))
    omens_raw = json.loads(omens_bytes.decode("utf-8"))
    currency_raw = json.loads(currency_bytes.decode("utf-8"))
    augments_raw = json.loads(augments_bytes.decode("utf-8"))
    slot_base_files = [
        json.loads(amulets_bytes.decode("utf-8")),
        json.loads(rings_bytes.decode("utf-8")),
        json.loads(belts_bytes.decode("utf-8")),
    ]

    mod_pools, stats = build_mod_pools(
        mods_raw, repoe_ver, exact, loose, id_to_text, des_exact, des_loose, des_id_to_text,
    )
    craft_tools = build_craft_tools(repoe_ver, omens_raw, currency_raw, augments_raw, mods_raw, slot_base_files)
    ns_bases = parse_neversink_bases(ns_bytes.decode("utf-8", errors="replace"))

    mod_pools_path = data_dir / "mod_pools.json"
    craft_tools_path = data_dir / "craft_tools.json"
    ns_bases_path = data_dir / "neversink_bases.json"
    mod_pools_json = json.dumps(mod_pools, separators=(",", ":"), ensure_ascii=False)
    craft_tools_json = json.dumps(craft_tools, indent=2, ensure_ascii=False) + "\n"
    ns_bases_json = json.dumps(ns_bases, indent=2, ensure_ascii=False) + "\n"

    mod_pools_path.write_text(mod_pools_json + "\n", encoding="utf-8")
    craft_tools_path.write_text(craft_tools_json, encoding="utf-8")
    ns_bases_path.write_text(ns_bases_json, encoding="utf-8")

    total = stats["scanned"]
    matched = stats["matched_mods"]
    pct = (100.0 * matched / total) if total else 0.0
    print(f"RePoE version: {repoe_ver}")
    print(f"Mod pools: {matched}/{total} mods matched ({pct:.1f}%), {stats['groups']} groups, {stats['tiers']} tiers")
    print(f"Desecrated: {stats['des_matched']}/{stats['des_scanned']} equip mods matched, {stats['des_groups']} groups")
    print(f"Wrote {mod_pools_path} ({len(mod_pools_json) // 1024} KiB)")
    print(f"Craft tools: {len(craft_tools['tools'])} tools, {len(craft_tools['base_slot_overrides'])} base slot overrides")
    print(f"Wrote {craft_tools_path} ({len(craft_tools_json) // 1024} KiB)")
    print(f"NeverSink bases: {len(ns_bases['bases'])} entries (version {ns_bases['filter_version']})")
    print(f"Wrote {ns_bases_path} ({len(ns_bases_json) // 1024} KiB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
