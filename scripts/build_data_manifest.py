#!/usr/bin/env python3
"""Build deterministic OTA data/ML manifest for vein.luxus.ai/data/."""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
from pathlib import Path

SCHEMA_VERSION = 1
MRWT_VERSION = 1
MRWT_MAGIC = b"MRWT"
MRWT_ALLOWED_KINDS = {2, 3}

DATA_FILES = (
    "anointments.json",
    "craft_tools.json",
    "crafting_knowledge.json",
    "ee2_parity.json",
    "items.ndjson",
    "lower_better_stats.json",
    "mod_pools.json",
    "neversink_bases.json",
    "smart_rules.json",
    "stat_aliases.json",
    "trade2_stats.json",
    "weights_overrides.json",
)

SAFE_MODEL_FILE_RE = re.compile(r"^[A-Za-z0-9_-]+\.(mrwt|json)$")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def validate_mrwt_header(path: Path) -> None:
    data = path.read_bytes()
    if len(data) < 17:
        raise ValueError(f"{path}: MRWT file too short ({len(data)} bytes)")
    if data[:4] != MRWT_MAGIC:
        raise ValueError(f"{path}: bad MRWT magic {data[:4]!r}")
    version = struct.unpack_from("<I", data, 4)[0]
    if version != MRWT_VERSION:
        raise ValueError(f"{path}: expected MRWT version {MRWT_VERSION}, got {version}")
    kind = data[8]
    if kind not in MRWT_ALLOWED_KINDS:
        raise ValueError(f"{path}: unexpected MRWT kind {kind}")


def resolve_published_at(explicit: str | None) -> str:
    if explicit:
        return explicit.strip()
    src_date_epoch = os.environ.get("SOURCE_DATE_EPOCH", "").strip()
    if src_date_epoch.isdigit():
        ts = dt.datetime.fromtimestamp(int(src_date_epoch), tz=dt.timezone.utc)
        return ts.strftime("%Y-%m-%dT%H:%M:%SZ")
    return dt.datetime.now(tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def collect_entries(src_dir: Path) -> list[tuple[str, Path, str]]:
    entries: list[tuple[str, Path, str]] = []
    for name in DATA_FILES:
        src = src_dir / name
        if not src.is_file() or src.is_symlink():
            raise FileNotFoundError(f"required data file missing or symlink: {src}")
        entries.append((name, src, "data"))

    models_dir = src_dir / "models"
    if models_dir.is_dir() and not models_dir.is_symlink():
        for child in sorted(models_dir.iterdir(), key=lambda p: p.name):
            if child.is_symlink() or not child.is_file():
                continue
            name = child.name
            if not SAFE_MODEL_FILE_RE.match(name):
                continue
            if name.endswith(".mrwt"):
                validate_mrwt_header(child)
                entries.append((f"models/{name}", child, "model"))
            elif name.endswith("_vocab.json"):
                json.loads(child.read_text(encoding="utf-8"))
                entries.append((f"models/{name}", child, "model"))

    entries.sort(key=lambda item: item[0])
    return entries


def sign_manifest(manifest_path: Path, key_path: Path) -> Path:
    sig_path = manifest_path.with_name(f"{manifest_path.name}.sig")
    subprocess.run(
        [
            "openssl",
            "pkeyutl",
            "-sign",
            "-inkey",
            str(key_path),
            "-rawin",
            "-in",
            str(manifest_path),
            "-out",
            str(sig_path),
        ],
        check=True,
    )
    sig_size = sig_path.stat().st_size
    if sig_size != 64:
        sig_path.unlink(missing_ok=True)
        raise RuntimeError(f"expected 64-byte Ed25519 signature, got {sig_size} bytes")
    return sig_path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--src", default="blood/vein_app/data", help="Source data directory")
    parser.add_argument("--out", default="site/dist/assets/data", help="Output directory")
    parser.add_argument("--sign-key", default=None, help="Optional Ed25519 PEM private key path")
    parser.add_argument("--published-at", default=None, help="Optional ISO-8601 UTC timestamp")
    args = parser.parse_args()

    src_dir = Path(args.src).resolve()
    out_dir = Path(args.out).resolve()
    if not src_dir.is_dir():
        print(f"error: source directory does not exist: {src_dir}", file=sys.stderr)
        return 1

    entries = collect_entries(src_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    # Clear stale model/manifest outputs so removed files do not linger.
    models_out = out_dir / "models"
    if models_out.is_dir():
        shutil.rmtree(models_out)
    for stale in (out_dir / "manifest.json", out_dir / "manifest.json.sig"):
        stale.unlink(missing_ok=True)

    manifest_files: list[dict[str, object]] = []
    for rel_path, src_path, kind in entries:
        dest_path = out_dir / rel_path
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src_path, dest_path)
        manifest_files.append(
            {
                "path": rel_path,
                "sha256": sha256_file(dest_path),
                "bytes": dest_path.stat().st_size,
                "kind": kind,
            }
        )

    manifest = {
        "schema_version": SCHEMA_VERSION,
        "mrwt_version": MRWT_VERSION,
        "published_at": resolve_published_at(args.published_at),
        "files": manifest_files,
    }
    manifest_path = out_dir / "manifest.json"
    encoded = json.dumps(manifest, indent=2, sort_keys=True) + "\n"
    manifest_path.write_text(encoded, encoding="utf-8")

    key_arg = args.sign_key or os.environ.get("VEIN_DATA_SIGNING_KEY_FILE", "").strip()
    if key_arg:
        key_path = Path(key_arg)
        if not key_path.is_file():
            print(f"error: signing key file not found: {key_path}", file=sys.stderr)
            return 1
        sig_path = sign_manifest(manifest_path, key_path)
        print(f"OK manifest + signed: {manifest_path} ({len(manifest_files)} files, {sig_path.stat().st_size}B sig)")
    else:
        print(f"OK manifest (unsigned): {manifest_path} ({len(manifest_files)} files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
