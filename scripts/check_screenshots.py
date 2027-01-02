#!/usr/bin/env python3
"""Automated screenshot verification gate for Vein.

Decodes 8-bit RGB/RGBA PNGs using only the Python standard library (zero pip or
external image-tool dependencies). Validates dimensions, mean luma bounds
(catches dark sRGB double-gamma or blown-out frames), luma stddev (catches blank
or flat frames), alpha bounds on the transparent startup splash HUD, and optional
pixel-level diffs against reference baseline PNGs.
"""

from __future__ import annotations

import argparse
import math
import subprocess
import sys
import zlib
from pathlib import Path

import struct

EXPECTED_SCENES: list[tuple[str, tuple[int, int]]] = [
    ("popup", (2000, 1200)),
    ("search", (1760, 1160)),
    ("settings", (1760, 1280)),
    ("startup-splash", (600, 680)),
]


def _paeth(a: int, b: int, c: int) -> int:
    p = a + b - c
    pa = abs(p - a)
    pb = abs(p - b)
    pc = abs(p - c)
    if pa <= pb and pa <= pc:
        return a
    if pb <= pc:
        return b
    return c


def decode_png(path: Path) -> tuple[int, int, int, bytes]:
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError(f"{path}: invalid PNG signature")
    pos = 8
    idat = bytearray()
    w = h = bd = ct = 0
    saw_ihdr = False
    while pos + 8 <= len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        payload = data[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            w, h, bd, ct, comp, flt, interlace = struct.unpack(">IIBBBBB", payload)
            if bd != 8 or ct not in (2, 6) or comp != 0 or flt != 0 or interlace != 0:
                raise ValueError(
                    f"{path}: unsupported PNG format (bd={bd} ct={ct} comp={comp} flt={flt} il={interlace})"
                )
            saw_ihdr = True
        elif ctype == b"IDAT":
            idat.extend(payload)
        elif ctype == b"IEND":
            break
    if not saw_ihdr or w == 0 or h == 0:
        raise ValueError(f"{path}: missing IHDR or empty image")
    bpp = 4 if ct == 6 else 3
    stride = w * bpp
    raw = zlib.decompress(bytes(idat))
    if len(raw) < h * (stride + 1):
        raise ValueError(f"{path}: truncated PNG scanline data")
    out = bytearray(h * stride)
    off = 0
    for y in range(h):
        flt_byte = raw[off]
        off += 1
        row = raw[off : off + stride]
        off += stride
        dst = y * stride
        prev = (y - 1) * stride
        if flt_byte == 0:
            out[dst : dst + stride] = row
        elif flt_byte == 1:
            for x in range(stride):
                a = out[dst + x - bpp] if x >= bpp else 0
                out[dst + x] = (row[x] + a) & 255
        elif flt_byte == 2:
            for x in range(stride):
                b = out[prev + x] if y > 0 else 0
                out[dst + x] = (row[x] + b) & 255
        elif flt_byte == 3:
            for x in range(stride):
                a = out[dst + x - bpp] if x >= bpp else 0
                b = out[prev + x] if y > 0 else 0
                out[dst + x] = (row[x] + ((a + b) >> 1)) & 255
        elif flt_byte == 4:
            for x in range(stride):
                a = out[dst + x - bpp] if x >= bpp else 0
                b = out[prev + x] if y > 0 else 0
                c = out[prev + x - bpp] if (y > 0 and x >= bpp) else 0
                out[dst + x] = (row[x] + _paeth(a, b, c)) & 255
        else:
            raise ValueError(f"{path}: unknown PNG filter {flt_byte}")
    return w, h, bpp, bytes(out)


def image_luma_stats(w: int, h: int, bpp: int, px: bytes) -> tuple[float, float]:
    total = 0.0
    total_sq = 0.0
    count = 0
    step = 2
    for y in range(0, h, step):
        row_off = y * w * bpp
        for x in range(0, w, step):
            o = row_off + x * bpp
            y_val = 0.2126 * px[o] + 0.7152 * px[o + 1] + 0.0722 * px[o + 2]
            total += y_val
            total_sq += y_val * y_val
            count += 1
    mean = total / max(count, 1)
    var = max((total_sq / max(count, 1)) - (mean * mean), 0.0)
    return mean, math.sqrt(var)


def compare_images(
    w: int, h: int, bpp_a: int, a: bytes, bpp_b: int, b: bytes, pixel_tol: int
) -> tuple[float, float]:
    diff_sum = 0
    changed = 0
    samples = 0
    step = 2
    for y in range(0, h, step):
        ra = y * w * bpp_a
        rb = y * w * bpp_b
        for x in range(0, w, step):
            oa = ra + x * bpp_a
            ob = rb + x * bpp_b
            dr = abs(a[oa] - b[ob])
            dg = abs(a[oa + 1] - b[ob + 1])
            db = abs(a[oa + 2] - b[ob + 2])
            diff_sum += dr + dg + db
            if dr > pixel_tol or dg > pixel_tol or db > pixel_tol:
                changed += 1
            samples += 1
    mean_diff = diff_sum / max(samples * 3, 1)
    changed_pct = (changed * 100.0) / max(samples, 1)
    return mean_diff, changed_pct


def render_scenes(binary: Path, out_dir: Path) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    for name, _ in EXPECTED_SCENES:
        out_png = out_dir / f"{name}.png"
        subprocess.run(
            [str(binary), "--preview", name, "--out", str(out_png)],
            check=True,
        )


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Validate Vein preview screenshots.")
    p.add_argument("--bin", type=Path, default=Path("blood/target/vein"))
    p.add_argument("--out-dir", type=Path, default=Path("blood/target/shots-verify"))
    p.add_argument("--baseline-dir", type=Path, default=None)
    p.add_argument("--render", action="store_true", help="Render scenes before checking.")
    p.add_argument("--min-luma", type=float, default=10.0)
    p.add_argument("--max-luma", type=float, default=245.0)
    p.add_argument("--min-stddev", type=float, default=5.0)
    p.add_argument("--max-mean-diff", type=float, default=4.0)
    p.add_argument("--max-luma-delta", type=float, default=3.0)
    p.add_argument("--max-changed-pct", type=float, default=8.0)
    p.add_argument("--pixel-tol", type=int, default=12)
    return p.parse_args()


def check_one(name: str, expected_wh: tuple[int, int], args: argparse.Namespace) -> tuple[bool, str]:
    cand_path = args.out_dir / f"{name}.png"
    if not cand_path.is_file():
        return False, f"FAIL {name}: missing candidate {cand_path}"
    cw, ch, cbpp, cpx = decode_png(cand_path)
    reasons: list[str] = []
    if (cw, ch) != expected_wh:
        reasons.append(f"size {cw}x{ch} != {expected_wh[0]}x{expected_wh[1]}")
    luma, std = image_luma_stats(cw, ch, cbpp, cpx)
    if luma < args.min_luma or luma > args.max_luma:
        reasons.append(f"luma {luma:.2f} outside [{args.min_luma:.1f}, {args.max_luma:.1f}]")
    if std < args.min_stddev:
        reasons.append(f"stddev {std:.2f} < {args.min_stddev:.1f}")

    extra = ""
    if name == "startup-splash" and cbpp == 4:
        ca = cpx[((ch // 2) * cw + (cw // 2)) * 4 + 3]
        if ca < 200:
            reasons.append(f"center_alpha {ca} < 200")
        extra += f" center_a={ca}"

    if args.baseline_dir is not None:
        base_path = args.baseline_dir / f"{name}.png"
        if not base_path.is_file():
            reasons.append(f"missing baseline {base_path}")
        else:
            bw, bh, bbpp, bpx = decode_png(base_path)
            if (bw, bh) != (cw, ch):
                reasons.append(f"baseline size {bw}x{bh} != {cw}x{ch}")
            else:
                bluma, bstd = image_luma_stats(bw, bh, bbpp, bpx)
                luma_delta = abs(luma - bluma)
                mean_diff, changed_pct = compare_images(cw, ch, bbpp, bpx, cbpp, cpx, args.pixel_tol)
                extra += f" base_luma={bluma:.2f} dluma={luma_delta:.2f} diff={mean_diff:.2f} chg={changed_pct:.2f}%"
                if luma_delta > args.max_luma_delta:
                    reasons.append(f"luma_delta {luma_delta:.2f} > {args.max_luma_delta:.2f}")
                if mean_diff > args.max_mean_diff:
                    reasons.append(f"mean_diff {mean_diff:.2f} > {args.max_mean_diff:.2f}")
                if changed_pct > args.max_changed_pct:
                    reasons.append(f"changed {changed_pct:.2f}% > {args.max_changed_pct:.2f}%")

    metrics = f"{cw}x{ch} luma={luma:.2f} std={std:.2f}{extra}"
    if reasons:
        return False, f"FAIL {name}: {metrics} ({'; '.join(reasons)})"
    return True, f"PASS {name}: {metrics}"


def main() -> int:
    args = parse_args()
    if args.render:
        render_scenes(args.bin, args.out_dir)
    failures = 0
    for name, wh in EXPECTED_SCENES:
        ok, msg = check_one(name, wh, args)
        print(msg)
        if not ok:
            failures += 1
    if failures:
        print(f"Screenshot gate failed: {failures}/{len(EXPECTED_SCENES)} scene(s).")
        return 1
    print(f"Screenshot gate passed: {len(EXPECTED_SCENES)}/{len(EXPECTED_SCENES)} scenes OK.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
