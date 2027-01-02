#!/usr/bin/env python3
"""Preprocess long PoE 2 crafting transcripts and look up canonical Vein game data.

Uses Python 3 standard library only.
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
from typing import Any

NOISE_TOKEN_RE = re.compile(
    r"\\?\[\s*(?:music|gasps?|snorts?|screaming|applause|laughter|sighs?|groans?|cheering|inaudible|silence|coughing|clears throat)\s*\\?\]",
    re.IGNORECASE,
)
MD_TS_LINE_RE = re.compile(r"^\*\*(?P<ts>\d{1,2}:\d{2}(?::\d{2})?)\*\*\s*·\s*(?P<text>.+)$")
CHAPTER_TS_RE = re.compile(r"^(?P<ts>\d{1,2}:\d{2}(?::\d{2})?)\s*(?:-|–|—)\s*(?P<title>.+)$")
VTT_TS_RE = re.compile(
    r"^(?P<start>\d{2}:\d{2}(?::\d{2})?[.,]\d{3})\s*-->\s*(?P<end>\d{2}:\d{2}(?::\d{2})?[.,]\d{3})"
)
URL_RE = re.compile(r"https?://[^\s\)\]>]+")

COMPANION_DOMAINS = (
    "mobalytics.gg",
    "maxroll.gg",
    "poe.ninja",
    "poe2db.tw",
    "craftofexile.com",
    "pobb.in",
    "pathofexile.com/account/view-profile",
)

PROMO_LINE_RE = re.compile(
    r"(?:twitch\.tv|discord\.gg|patreon\.com|ko-fi\.com|twitter\.com|instagram\.com|"
    r"sub_confirmation=1|affiliate link|moba\.lol|^\s*#poe|^\s*▬▬|"
    r"gently obliterate that like|subscribe to the channel|helps you out with the algorithm)",
    re.IGNORECASE,
)


def parse_frontmatter(raw: str) -> tuple[dict[str, Any], str]:
    """Parse minimal YAML frontmatter from Obsidian Web Clipper markdown."""
    if not raw.startswith("---\n"):
        return {}, raw
    end = raw.find("\n---\n", 4)
    if end == -1:
        return {}, raw
    header = raw[4:end]
    body = raw[end + 5 :]
    meta: dict[str, Any] = {}
    current_list_key: str | None = None
    for line in header.splitlines():
        if not line.strip():
            continue
        list_match = re.match(r"^\s*-\s+(.*)$", line)
        if list_match and current_list_key:
            val = strip_yaml_quotes(list_match.group(1).strip())
            val = re.sub(r"^\[\[(.*)\]\]$", r"\1", val)
            meta.setdefault(current_list_key, []).append(val)
            continue
        kv_match = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", line)
        if kv_match:
            key = kv_match.group(1)
            val = kv_match.group(2).strip()
            if val == "":
                meta[key] = []
                current_list_key = key
            else:
                meta[key] = strip_yaml_quotes(val)
                current_list_key = None
    return meta, body


def strip_yaml_quotes(val: str) -> str:
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ('"', "'"):
        inner = val[1:-1]
        return inner.replace('\\"', '"').replace("\\\\", "\\")
    return val


def normalize_ts(ts: str) -> str:
    parts = ts.split(".")[0].split(",")[0].split(":")
    if len(parts) == 2:
        return f"{int(parts[0]):02d}:{int(parts[1]):02d}"
    if len(parts) == 3:
        h, m, s = int(parts[0]), int(parts[1]), int(parts[2])
        if h == 0:
            return f"{m:02d}:{s:02d}"
        return f"{h:02d}:{m:02d}:{s:02d}"
    return ts


def clean_speech_text(text: str) -> str:
    text = text.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    text = text.replace("&#39;", "'").replace("&quot;", '"')
    text = NOISE_TOKEN_RE.sub(" ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def extract_video_id(url: str) -> str:
    match = re.search(r"(?:v=|youtu\.be/)([A-Za-z0-9_-]{6,20})", url)
    return match.group(1) if match else ""


def extract_companion_links(text: str) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for raw_url in URL_RE.findall(text):
        cleaned = raw_url.rstrip(".,);\\]")
        lower = cleaned.lower()
        if any(dom in lower for dom in COMPANION_DOMAINS) and cleaned not in seen:
            seen.add(cleaned)
            out.append(cleaned)
    return out


def parse_markdown_transcript(body: str) -> tuple[list[dict[str, str]], list[str], list[dict[str, str]]]:
    """Return (chapters, companion_links, segments) from markdown transcript body."""
    chapters: list[dict[str, str]] = []
    segments: list[dict[str, str]] = []
    preamble_lines: list[str] = []

    transcript_marker = re.search(r"^##\s+Transcript\s*$", body, re.MULTILINE | re.IGNORECASE)
    if transcript_marker:
        preamble = body[: transcript_marker.start()]
        speech_body = body[transcript_marker.end() :]
    else:
        preamble = ""
        speech_body = body

    for line in preamble.splitlines():
        s = line.strip()
        if not s:
            continue
        cm = CHAPTER_TS_RE.match(s)
        if cm:
            chapters.append({"timestamp": normalize_ts(cm.group("ts")), "title": cm.group("title").strip()})
        if not PROMO_LINE_RE.search(s):
            preamble_lines.append(s)

    companion_links = extract_companion_links("\n".join(preamble_lines))
    current_chapter = "Intro"
    for line in speech_body.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("### "):
            current_chapter = s[4:].strip()
            continue
        mm = MD_TS_LINE_RE.match(s)
        if mm:
            cleaned = clean_speech_text(mm.group("text"))
            if cleaned:
                segments.append(
                    {
                        "chapter": current_chapter,
                        "timestamp": normalize_ts(mm.group("ts")),
                        "text": cleaned,
                    }
                )
            continue
        if not s.startswith("#") and not s.startswith("![]("):
            cleaned = clean_speech_text(s)
            if cleaned:
                segments.append({"chapter": current_chapter, "timestamp": "", "text": cleaned})

    return chapters, companion_links, segments


def parse_vtt_or_srt(raw: str) -> list[dict[str, str]]:
    segments: list[dict[str, str]] = []
    current_ts = ""
    buf: list[str] = []
    for line in raw.splitlines():
        s = line.strip()
        if not s or s.upper() == "WEBVTT" or s.isdigit():
            if buf:
                cleaned = clean_speech_text(" ".join(buf))
                if cleaned:
                    segments.append({"chapter": "Transcript", "timestamp": current_ts, "text": cleaned})
                buf = []
            continue
        vm = VTT_TS_RE.match(s)
        if vm:
            if buf:
                cleaned = clean_speech_text(" ".join(buf))
                if cleaned:
                    segments.append({"chapter": "Transcript", "timestamp": current_ts, "text": cleaned})
                buf = []
            current_ts = normalize_ts(vm.group("start"))
            continue
        tag_stripped = re.sub(r"<[^>]+>", "", s)
        buf.append(tag_stripped)
    if buf:
        cleaned = clean_speech_text(" ".join(buf))
        if cleaned:
            segments.append({"chapter": "Transcript", "timestamp": current_ts, "text": cleaned})
    return segments


def parse_plain_text(raw: str) -> list[dict[str, str]]:
    segments: list[dict[str, str]] = []
    for line in raw.splitlines():
        s = line.strip()
        if not s:
            continue
        mm = re.match(r"^\[?(?P<ts>\d{1,2}:\d{2}(?::\d{2})?)\]?\s*[:·-]?\s*(?P<text>.+)$", s)
        if mm:
            cleaned = clean_speech_text(mm.group("text"))
            if cleaned:
                segments.append({"chapter": "Transcript", "timestamp": normalize_ts(mm.group("ts")), "text": cleaned})
        else:
            cleaned = clean_speech_text(s)
            if cleaned:
                segments.append({"chapter": "Transcript", "timestamp": "", "text": cleaned})
    return segments


def load_stt_glossary(knowledge_path: pathlib.Path | None) -> list[dict[str, str]]:
    if not knowledge_path or not knowledge_path.is_file():
        return []
    try:
        data = json.loads(knowledge_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    glossary = data.get("stt_glossary", {})
    entries: list[dict[str, str]] = []
    for kind in ("item_aliases", "term_aliases"):
        mapping = glossary.get(kind, {})
        if not isinstance(mapping, dict):
            continue
        for canonical, aliases in mapping.items():
            if not isinstance(aliases, list):
                continue
            for alias in aliases:
                if isinstance(alias, str) and alias.strip():
                    entries.append(
                        {
                            "kind": "item" if kind == "item_aliases" else "term",
                            "canonical": canonical,
                            "alias": alias.strip().lower(),
                        }
                    )
    return entries


def find_glossary_hits(text: str, glossary: list[dict[str, str]]) -> list[dict[str, str]]:
    lower = text.lower()
    seen: set[tuple[str, str]] = set()
    hits: list[dict[str, str]] = []
    for entry in glossary:
        alias = entry["alias"]
        if alias in lower:
            key = (entry["canonical"], alias)
            if key not in seen:
                seen.add(key)
                hits.append(entry)
    return hits


def build_chunks(
    segments: list[dict[str, str]],
    glossary: list[dict[str, str]],
    max_words: int,
    overlap_lines: int,
) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    if not segments:
        return chunks

    def flush(buf: list[dict[str, str]], chapter: str) -> None:
        if not buf:
            return
        lines = [f"[{s['timestamp']}] {s['text']}" if s["timestamp"] else s["text"] for s in buf]
        joined = "\n".join(lines)
        start_ts = next((s["timestamp"] for s in buf if s["timestamp"]), "")
        end_ts = next((s["timestamp"] for s in reversed(buf) if s["timestamp"]), "")
        chunks.append(
            {
                "index": len(chunks),
                "chapter": chapter,
                "start_ts": start_ts,
                "end_ts": end_ts,
                "word_count": sum(len(s["text"].split()) for s in buf),
                "glossary_hits": find_glossary_hits(joined, glossary),
                "text": joined,
            }
        )

    buf: list[dict[str, str]] = []
    buf_words = 0
    current_chapter = segments[0]["chapter"]

    for seg in segments:
        words = len(seg["text"].split())
        if seg["chapter"] != current_chapter and buf:
            flush(buf, current_chapter)
            buf = []
            buf_words = 0
            current_chapter = seg["chapter"]
        elif buf and buf_words + words > max_words:
            flush(buf, current_chapter)
            overlap = buf[-overlap_lines:] if overlap_lines > 0 else []
            buf = list(overlap)
            buf_words = sum(len(s["text"].split()) for s in buf)
        buf.append(seg)
        buf_words += words

    flush(buf, current_chapter)
    return chunks


def cmd_prepare(args: argparse.Namespace) -> int:
    path = pathlib.Path(args.path).expanduser()
    if not path.is_file():
        print(f"error: transcript file not found: {path}", file=sys.stderr)
        return 1

    raw = path.read_text(encoding="utf-8", errors="replace")
    suffix = path.suffix.lower()
    meta: dict[str, Any] = {}
    chapters: list[dict[str, str]] = []
    companion_links: list[str] = []

    if suffix == ".md":
        meta, body = parse_frontmatter(raw)
        chapters, companion_links, segments = parse_markdown_transcript(body)
        if isinstance(meta.get("description"), str):
            for link in extract_companion_links(meta["description"]):
                if link not in companion_links:
                    companion_links.append(link)
    elif suffix in (".vtt", ".srt"):
        segments = parse_vtt_or_srt(raw)
    else:
        segments = parse_plain_text(raw)

    source_url = str(meta.get("source", "")).strip()
    video_id = extract_video_id(source_url)
    authors = meta.get("author", [])
    creator = authors[0] if isinstance(authors, list) and authors else (str(authors) if authors else "")

    glossary = load_stt_glossary(pathlib.Path(args.knowledge) if args.knowledge else None)
    chunks = build_chunks(segments, glossary, args.max_words, args.overlap_lines)

    all_hits: list[dict[str, str]] = []
    seen_hits: set[tuple[str, str]] = set()
    for ch in chunks:
        for h in ch["glossary_hits"]:
            k = (h["canonical"], h["alias"])
            if k not in seen_hits:
                seen_hits.add(k)
                all_hits.append(h)

    payload = {
        "metadata": {
            "title": str(meta.get("title", path.stem)),
            "source_id": f"yt_{video_id}" if video_id else path.stem,
            "source_url": source_url,
            "creator": creator,
            "published": str(meta.get("published", "")),
            "segment_count": len(segments),
            "chunk_count": len(chunks),
            "total_words": sum(len(s["text"].split()) for s in segments),
        },
        "chapters": chapters,
        "companion_links": companion_links,
        "glossary_hits": all_hits,
        "chunks": chunks,
    }

    rendered = json.dumps(payload, indent=2, ensure_ascii=False)
    if args.out_json:
        out_path = pathlib.Path(args.out_json)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(rendered + "\n", encoding="utf-8")
    else:
        print(rendered)
    return 0


VALID_POOL_SOURCES = ("natural", "essence", "socketable", "local_trade2")
MOD_POOL_SIDES = ("prefixes", "suffixes", "desecrated_prefixes", "desecrated_suffixes")


def load_mod_pool_classes(mod_pools_path: pathlib.Path) -> dict[str, Any]:
    if not mod_pools_path.is_file():
        return {}
    data = json.loads(mod_pools_path.read_text(encoding="utf-8"))
    classes = data.get("classes", {})
    return classes if isinstance(classes, dict) else {}


def lookup_craft_tools(craft_tools_path: pathlib.Path, q: str, limit: int) -> list[dict[str, str]]:
    matches: list[dict[str, str]] = []
    if not craft_tools_path.is_file():
        return matches
    data = json.loads(craft_tools_path.read_text(encoding="utf-8"))
    for tool in data.get("tools", []):
        name = str(tool.get("name", ""))
        desc = str(tool.get("description", ""))
        if q in name.lower() or q in desc.lower():
            matches.append(
                {
                    "name": name,
                    "category": str(tool.get("category", "")),
                    "desc_sha256": str(tool.get("desc_sha256", "")),
                    "description": desc,
                }
            )
            if len(matches) >= limit:
                break
    return matches


def group_t1_min_ilvl(tiers: list[dict[str, Any]]) -> int:
    if not tiers:
        return 0
    t1_levels = [int(t.get("min_ilvl", 0)) for t in tiers if t.get("tier") == 1]
    if t1_levels:
        return min(t1_levels)
    return int(tiers[0].get("min_ilvl", 0))


def lookup_pool_mods(
    mod_pools_path: pathlib.Path,
    q: str,
    item_class: str,
    limit: int,
) -> tuple[list[dict[str, Any]], list[str]]:
    classes = load_mod_pool_classes(mod_pools_path)
    if not classes:
        return [], []
    want_cls = item_class.strip().lower()
    if want_cls:
        selected = [(cn, cp) for cn, cp in classes.items() if cn.lower() == want_cls]
        if not selected:
            return [], sorted(classes.keys())
    else:
        selected = list(classes.items())

    matches: list[dict[str, Any]] = []
    for cname, cp in selected:
        if not isinstance(cp, dict):
            continue
        for side in MOD_POOL_SIDES:
            for grp in cp.get(side, []):
                gname = str(grp.get("group", ""))
                text = str(grp.get("text", ""))
                stat_ids = [str(s) for s in grp.get("stat_ids", [])]
                tags = [str(t) for t in grp.get("tags", [])]
                hit = (
                    q in text.lower()
                    or q in gname.lower()
                    or any(q in s.lower() for s in stat_ids)
                    or any(q in t.lower() for t in tags)
                )
                if hit:
                    matches.append(
                        {
                            "item_class": cname,
                            "side": side,
                            "group": gname,
                            "stat_ids": stat_ids,
                            "t1_min_ilvl": group_t1_min_ilvl(grp.get("tiers", [])),
                            "text": text,
                            "tags": tags,
                        }
                    )
                    if len(matches) >= limit:
                        return matches, []
    return matches, []


def cmd_lookup(args: argparse.Namespace) -> int:
    q = args.query.strip().lower()
    if not q:
        print("error: empty query", file=sys.stderr)
        return 2

    items_matches: list[dict[str, str]] = []
    items_path = pathlib.Path(args.items)
    if items_path.is_file():
        with items_path.open("r", encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    rec = json.loads(line)
                except json.JSONDecodeError:
                    continue
                name = str(rec.get("n", ""))
                if q in name.lower():
                    entry: dict[str, str] = {"name": name, "class": str(rec.get("c", ""))}
                    if rec.get("u"):
                        entry["unique_base"] = str(rec["u"])
                    items_matches.append(entry)
                    if len(items_matches) >= args.limit:
                        break

    craft_tools_matches = lookup_craft_tools(pathlib.Path(args.craft_tools), q, args.limit)
    pool_mods_matches, valid_classes = lookup_pool_mods(
        pathlib.Path(args.mod_pools), q, args.item_class, args.limit
    )

    stat_matches: list[dict[str, str]] = []
    stats_path = pathlib.Path(args.stats)
    if stats_path.is_file():
        data = json.loads(stats_path.read_text(encoding="utf-8"))
        for group in data.get("result", []):
            glabel = str(group.get("label", ""))
            for entry in group.get("entries", []):
                eid = str(entry.get("id", ""))
                etext = str(entry.get("text", ""))
                if q in eid.lower() or q in etext.lower():
                    stat_matches.append({"id": eid, "group": glabel, "text": etext})
                    if len(stat_matches) >= args.limit:
                        break
            if len(stat_matches) >= args.limit:
                break

    payload: dict[str, Any] = {
        "query": args.query,
        "item_class": args.item_class,
        "items": items_matches,
        "craft_tools": craft_tools_matches,
        "pool_mods": pool_mods_matches,
        "stats": stat_matches,
    }
    if valid_classes:
        payload["unknown_item_class"] = {
            "given": args.item_class,
            "valid_classes": valid_classes,
        }
    print(json.dumps(payload, indent=2, ensure_ascii=False))
    return 0


def parse_craft_intel_gated_ids(craft_intel_path: pathlib.Path) -> set[str]:
    if not craft_intel_path.is_file():
        return set()
    src = craft_intel_path.read_text(encoding="utf-8", errors="replace")
    idx = src.find("fn anti_pattern_matches(")
    if idx == -1:
        return set()
    end = src.find("\npriv fn ", idx + 1)
    block = src[idx:end] if end != -1 else src[idx:]
    return set(re.findall(r'"([a-z0-9_]+)"\s*=>', block))


def audit_tool_hashes(
    ck: dict[str, Any],
    craft_tools_path: pathlib.Path,
    errors: list[str],
) -> dict[str, str]:
    patch: dict[str, str] = {}
    if not craft_tools_path.is_file():
        return patch
    ct_data = json.loads(craft_tools_path.read_text(encoding="utf-8"))
    tool_hashes = {
        str(t.get("name", "")): str(t.get("desc_sha256", ""))
        for t in ct_data.get("tools", [])
        if t.get("name") and t.get("desc_sha256")
    }
    verified = ck.get("verified_tool_hashes", {})
    if not isinstance(verified, dict):
        verified = {}
    for name, expected in verified.items():
        actual = tool_hashes.get(name)
        if actual is None:
            errors.append(f"tooltip drift: `{name}` in verified_tool_hashes is missing from craft_tools.json")
        elif actual != expected:
            errors.append(f"tooltip drift: `{name}` desc_sha256 changed ({expected} -> {actual})")
    referenced: set[str] = set()
    for section in ("mechanics", "anti_patterns"):
        for item in ck.get(section, []):
            for cur in item.get("currencies", []):
                if isinstance(cur, str) and cur.strip():
                    referenced.add(cur.strip())
    for cur in sorted(referenced):
        if cur in tool_hashes and cur not in verified:
            errors.append(f"tooltip drift: `{cur}` is referenced in crafting_knowledge.json but missing from verified_tool_hashes")
            patch[cur] = tool_hashes[cur]
    return patch


def audit_classes_and_pools(
    ck: dict[str, Any],
    mod_pools_path: pathlib.Path,
    errors: list[str],
) -> None:
    classes = load_mod_pool_classes(mod_pools_path)
    if not classes:
        return
    class_stats: dict[str, set[str]] = {}
    for cname, cp in classes.items():
        s: set[str] = set()
        if isinstance(cp, dict):
            for side in MOD_POOL_SIDES:
                for grp in cp.get(side, []):
                    for sid in grp.get("stat_ids", []):
                        s.add(str(sid))
        class_stats[cname.lower()] = s

    for i, r in enumerate(ck.get("recipes", [])):
        ic = str(r.get("item_class", "")).strip()
        if not ic or ic.lower() not in class_stats:
            errors.append(f"recipes[{i}].item_class: unknown class `{ic}` (not in mod_pools.json)")

    for i, ap in enumerate(ck.get("anti_patterns", [])):
        ic = str(ap.get("item_class", "")).strip()
        if ic and ic.lower() not in class_stats:
            errors.append(f"anti_patterns[{i}].item_class: unknown class `{ic}` (not in mod_pools.json)")

    for i, pm in enumerate(ck.get("popular_mods", [])):
        ic = str(pm.get("item_class", "")).strip()
        sid = str(pm.get("stat_id", "")).strip()
        ps = str(pm.get("pool_source", "")).strip()
        if ic.lower() not in class_stats:
            errors.append(f"popular_mods[{i}].item_class: unknown class `{ic}` (not in mod_pools.json)")
            continue
        if ps and ps not in VALID_POOL_SOURCES:
            errors.append(f"popular_mods[{i}].pool_source: invalid value `{ps}` (expected one of {VALID_POOL_SOURCES})")
            continue
        if ps in ("", "natural") and sid not in class_stats[ic.lower()]:
            errors.append(
                f"popular_mods[{i}]: stat_id `{sid}` is not in mod_pools.json for class `{ic}` "
                f"(use `lookup --item-class {ic}` or declare explicit `pool_source`: essence|socketable|local_trade2)"
            )


def audit_global_anti_patterns(
    ck: dict[str, Any],
    craft_intel_path: pathlib.Path,
    errors: list[str],
    warnings: list[str],
) -> None:
    gated_ids = parse_craft_intel_gated_ids(craft_intel_path)
    if not gated_ids:
        warnings.append(f"could not inspect anti_pattern_matches in {craft_intel_path}")
        return
    for i, ap in enumerate(ck.get("anti_patterns", [])):
        apid = str(ap.get("id", "")).strip()
        ic = str(ap.get("item_class", "")).strip()
        bases = ap.get("base_types", [])
        if ic == "" and not bases and apid not in gated_ids:
            errors.append(
                f"anti_patterns[{i}] (`{apid}`): unguarded global anti-pattern — "
                "craft_intel.blood defaults unknown IDs to `_ => true`, which would display on every item popup"
            )


def cmd_audit(args: argparse.Namespace) -> int:
    ck_path = pathlib.Path(args.knowledge)
    if not ck_path.is_file():
        print(json.dumps({"ok": False, "errors": [f"crafting knowledge file not found: {ck_path}"]}, indent=2))
        return 1
    ck = json.loads(ck_path.read_text(encoding="utf-8"))
    errors: list[str] = []
    warnings: list[str] = []
    missing_patch = audit_tool_hashes(ck, pathlib.Path(args.craft_tools), errors)
    audit_classes_and_pools(ck, pathlib.Path(args.mod_pools), errors)
    audit_global_anti_patterns(ck, pathlib.Path(args.craft_intel), errors, warnings)
    report = {
        "ok": len(errors) == 0,
        "counts": {
            "sources": len(ck.get("sources", [])),
            "recipes": len(ck.get("recipes", [])),
            "popular_mods": len(ck.get("popular_mods", [])),
            "special_bases": len(ck.get("special_bases", [])),
            "anti_patterns": len(ck.get("anti_patterns", [])),
            "mechanics": len(ck.get("mechanics", [])),
            "verified_tool_hashes": len(ck.get("verified_tool_hashes", {})),
            "unresolved": len(ck.get("unresolved", [])),
        },
        "errors": errors,
        "warnings": warnings,
        "missing_tool_hashes_patch": missing_patch,
    }
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 1 if args.strict and errors else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="PoE 2 transcript preprocessor and canonical Vein data lookup.")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_prep = sub.add_parser("prepare", help="Clean, detect STT errors, and chunk a transcript file.")
    p_prep.add_argument("path", help="Transcript path (.md, .txt, .vtt, .srt)")
    p_prep.add_argument("--out-json", default="", help="Write JSON output to file instead of stdout")
    p_prep.add_argument("--max-words", type=int, default=900, help="Target max words per chunk")
    p_prep.add_argument("--overlap-lines", type=int, default=3, help="Overlap lines when splitting a chapter")
    p_prep.add_argument(
        "--knowledge",
        default="blood/vein_app/data/crafting_knowledge.json",
        help="Optional existing crafting_knowledge.json for STT glossary matching",
    )
    p_prep.set_defaults(func=cmd_prepare)

    p_lk = sub.add_parser("lookup", help="Look up canonical item names, craft tools, mod pools, and trade2 stat IDs.")
    p_lk.add_argument("query", help="Case-insensitive substring query")
    p_lk.add_argument("--item-class", default="", help="Optional mod_pools.json class filter (e.g. Wand, Dagger, Boots)")
    p_lk.add_argument("--items", default="blood/vein_app/data/items.ndjson")
    p_lk.add_argument("--stats", default="blood/vein_app/data/trade2_stats.json")
    p_lk.add_argument("--mod-pools", default="blood/vein_app/data/mod_pools.json")
    p_lk.add_argument("--craft-tools", default="blood/vein_app/data/craft_tools.json")
    p_lk.add_argument("--limit", type=int, default=25)
    p_lk.set_defaults(func=cmd_lookup)

    p_aud = sub.add_parser("audit", help="Audit crafting_knowledge.json against mod_pools, craft_tools, and craft_intel gating.")
    p_aud.add_argument("--knowledge", default="blood/vein_app/data/crafting_knowledge.json")
    p_aud.add_argument("--mod-pools", default="blood/vein_app/data/mod_pools.json")
    p_aud.add_argument("--craft-tools", default="blood/vein_app/data/craft_tools.json")
    p_aud.add_argument("--craft-intel", default="blood/vein_overlay/craft_intel.blood")
    p_aud.add_argument("--strict", action="store_true", help="Exit with status 1 if any error is found")
    p_aud.set_defaults(func=cmd_audit)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
