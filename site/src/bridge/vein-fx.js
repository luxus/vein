const DRIPS_FLOATS = 32;
const FISSURE_FLOATS = 23 * 3;
const EMBERS_FLOATS = 18 * 8;
const BTN_DRIP_FLOATS = 6;
const TEXT_IN_CAP = 16384;
const TEXT_OUT_CAP = 32768;
async function loadVeinWasm(url = "/vein-web.wasm") {
    const res = await fetch(url);
    if (!res.ok) {
        throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
    }
    const rawBytes = await res.arrayBuffer();
    const compiled = await WebAssembly.compile(rawBytes);
    if (WebAssembly.Module.imports(compiled).length !== 0) {
        throw new Error("vein-web.wasm unexpectedly declared host imports");
    }
    const instance = await WebAssembly.instantiate(compiled, {});
    const api = instance.exports;
    const allocChecked = (size, align)=>{
        const ptr = api.blood_alloc(size, align) >>> 0;
        if (!ptr || ptr + size > api.memory.buffer.byteLength) {
            throw new Error(`WASM allocation failed (${size} bytes)`);
        }
        return ptr;
    };
    const dripsPtr = allocChecked(DRIPS_FLOATS * 4, 4);
    const fissurePtr = allocChecked(FISSURE_FLOATS * 4, 4);
    const embersPtr = allocChecked(EMBERS_FLOATS * 4, 4);
    const btnDripPtr = allocChecked(BTN_DRIP_FLOATS * 4, 4);
    const textInPtr = allocChecked(TEXT_IN_CAP, 1);
    const textOutPtr = allocChecked(TEXT_OUT_CAP, 1);
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const dripsOut = new Float32Array(DRIPS_FLOATS);
    const fissureOut = new Float32Array(FISSURE_FLOATS);
    const embersOut = new Float32Array(EMBERS_FLOATS);
    const btnDripOut = new Float32Array(BTN_DRIP_FLOATS);
    let dead = false;
    const call = (fn)=>{
        if (dead) {
            throw new Error("vein-web.wasm trapped and must be reloaded");
        }
        try {
            return fn();
        } catch (err) {
            if (err instanceof WebAssembly.RuntimeError) {
                dead = true;
            }
            throw err;
        }
    };
    return {
        get dead () { return dead; },
        byteSize: rawBytes.byteLength,
        cardiacPulse (elapsedMs) {
            return call(()=>api.vein_web_cardiac_pulse(BigInt(Math.max(0, Math.floor(elapsedMs)))));
        },
        searchPulse (elapsedMs) {
            return call(()=>api.vein_web_search_pulse(BigInt(Math.max(0, Math.floor(elapsedMs)))));
        },
        dripsStep (elapsedMs, cx, reduced) {
            const n = call(()=>api.vein_web_drips_step(BigInt(Math.max(0, Math.floor(elapsedMs))), cx, reduced ? 1 : 0, dripsPtr, DRIPS_FLOATS));
            if (n === DRIPS_FLOATS) {
                dripsOut.set(new Float32Array(api.memory.buffer, dripsPtr, n));
            } else {
                dripsOut.fill(0);
            }
            return dripsOut;
        },
        fissureStep (spanW, baseY, surgeU, pulse, fillFrac, jagAmp, seed, symmetric) {
            const n = call(()=>api.vein_web_fissure_step(spanW, baseY, surgeU, pulse, fillFrac, jagAmp, seed >>> 0, symmetric ? 1 : 0, fissurePtr, FISSURE_FLOATS));
            if (n > 0) {
                fissureOut.set(new Float32Array(api.memory.buffer, fissurePtr, n));
            }
            return fissureOut;
        },
        embersStep (elapsedMs, beat, reduced) {
            const n = call(()=>api.vein_web_embers_step(BigInt(Math.max(0, Math.floor(elapsedMs))), beat, reduced ? 1 : 0, embersPtr, EMBERS_FLOATS));
            if (n === EMBERS_FLOATS) {
                embersOut.set(new Float32Array(api.memory.buffer, embersPtr, n));
            } else {
                embersOut.fill(0);
            }
            return embersOut;
        },
        buttonDrip (animMs, spanW, primary, reduced) {
            const n = call(()=>api.vein_web_button_drip(BigInt(Math.max(0, Math.floor(animMs))), spanW, primary ? 1 : 0, reduced ? 1 : 0, btnDripPtr, BTN_DRIP_FLOATS));
            if (n > 0) {
                btnDripOut.set(new Float32Array(api.memory.buffer, btnDripPtr, n));
            }
            return btnDripOut;
        },
        parseItem (clipboard) {
            const t0 = performance.now();
            const encoded = encoder.encode(clipboard);
            let len = Math.min(encoded.byteLength, TEXT_IN_CAP);
            if (len < encoded.byteLength) {
                while(len > 0 && ((encoded[len] ?? 0) & 0xc0) === 0x80){
                    len -= 1;
                }
            }
            new Uint8Array(api.memory.buffer, textInPtr, len).set(encoded.subarray(0, len));
            const outLen = call(()=>api.vein_web_parse_item(textOutPtr, TEXT_OUT_CAP, textInPtr, len)) >>> 0;
            const parseMs = Math.max(0.01, performance.now() - t0);
            if (outLen === 0 || outLen > TEXT_OUT_CAP) {
                throw new Error("WASM parser output buffer overflow or empty result");
            }
            const rawJson = decoder.decode(new Uint8Array(api.memory.buffer, textOutPtr, outLen));
            const item = JSON.parse(rawJson);
            return {
                item,
                parseMs
            };
        }
    };
}

const SPLASH_W = 300;
const SPLASH_H = 340;
const LOGO_SIZE = 104;
const LOGO_X = (SPLASH_W - LOGO_SIZE) * 0.5;
const LOGO_Y = 62;
const LOGO_CY = LOGO_Y + LOGO_SIZE * 0.5;
function prefersReducedMotion() {
    return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}
function drawRoundedSquircle(ctx, x, y, size, radius) {
    const r = Math.min(radius, size * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + size - r, y);
    ctx.quadraticCurveTo(x + size, y, x + size, y + r);
    ctx.lineTo(x + size, y + size - r);
    ctx.quadraticCurveTo(x + size, y + size, x + size - r, y + size);
    ctx.lineTo(x + r, y + size);
    ctx.quadraticCurveTo(x, y + size, x, y + size - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}
function fillBloodGradient(ctx, cx, cy, r, alpha) {
    const g = ctx.createRadialGradient(cx + r * 0.12, cy + r * 0.26, Math.max(0.2, r * 0.12), cx, cy, Math.max(0.8, r * 1.16));
    g.addColorStop(0, `rgba(232, 28, 48, ${(alpha * 0.96).toFixed(3)})`);
    g.addColorStop(0.42, `rgba(122, 4, 12, ${(alpha * 0.99).toFixed(3)})`);
    g.addColorStop(1, `rgba(26, 1, 3, ${(alpha * 0.96).toFixed(3)})`);
    return g;
}
function drawCoalescingDrip(ctx, ax, ay, beadY, beadR, neckW, neckActive, alpha) {
    if (alpha <= 0.01 || beadR <= 0.4) return;
    if (neckActive > 0.05 && beadY - ay > beadR * 0.25) {
        const segs = 6;
        const endY = beadY - beadR * 0.18;
        const rootR = Math.max(1.4, beadR * 0.56);
        let prevY = ay - 0.4;
        let prevW = rootR * 2;
        ctx.lineCap = "round";
        for(let si = 1; si <= segs; si++){
            const u = si / segs;
            const y = ay - 0.4 + (endY - (ay - 0.4)) * u;
            const dMid = (u - 0.56) / 0.56;
            const bell = Math.min(1, dMid * dMid);
            const edgeR = rootR * (1 - u) + beadR * 0.62 * u;
            const waistR = Math.max(0.35, neckW);
            const rHere = waistR + (edgeR - waistR) * bell;
            const w = (prevW + rHere * 2) * 0.5;
            ctx.strokeStyle = `rgba(26, 1, 3, ${(alpha * 0.94).toFixed(3)})`;
            ctx.lineWidth = w + 0.65;
            ctx.beginPath();
            ctx.moveTo(ax, prevY);
            ctx.lineTo(ax, y);
            ctx.stroke();
            ctx.strokeStyle = `rgba(122, 4, 12, ${(alpha * 0.98).toFixed(3)})`;
            ctx.lineWidth = w;
            ctx.beginPath();
            ctx.moveTo(ax, prevY);
            ctx.lineTo(ax, y);
            ctx.stroke();
            prevY = y;
            prevW = rHere * 2;
        }
    }
    ctx.fillStyle = fillBloodGradient(ctx, ax, beadY, beadR, alpha);
    ctx.beginPath();
    ctx.arc(ax, beadY, beadR, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = `rgba(255, 68, 86, ${(alpha * 0.45).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(ax + beadR * 0.12, beadY + beadR * 0.30, beadR * 0.34, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(255, 216, 220, ${(alpha * 0.86).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.55, beadR * 0.19);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(ax, beadY, beadR * 0.64, Math.PI * 1.12, Math.PI * 1.48, false);
    ctx.stroke();
}
function edgeProfileY(dx) {
    const nd = Math.min(1, Math.abs(dx) / 36);
    return 164.2 + (1 - nd * nd) * 1.6;
}
function drawEdgeBead(ctx, x, y, r, alpha) {
    if (alpha <= 0.02 || r <= 0.25) return;
    ctx.fillStyle = fillBloodGradient(ctx, x, y + r * 0.12, r * 1.12, alpha);
    ctx.beginPath();
    ctx.moveTo(x - r * 1.12, y - r * 0.42);
    ctx.quadraticCurveTo(x, y - r * 0.28, x + r * 1.12, y - r * 0.42);
    ctx.bezierCurveTo(x + r * 1.08, y + r * 0.92, x - r * 1.08, y + r * 0.92, x - r * 1.12, y - r * 0.42);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = `rgba(255, 198, 204, ${(alpha * 0.58).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.45, r * 0.20);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(x, y + r * 0.08, r * 0.56, Math.PI * 1.14, Math.PI * 1.48, false);
    ctx.stroke();
}
function drawFallingTeardrop(ctx, x, y, r, elong, alpha) {
    if (alpha <= 0.01 || r <= 0.4) return;
    const topY = y - r * (1.25 + elong * 0.92);
    ctx.fillStyle = fillBloodGradient(ctx, x, y + r * 0.12, r * 1.15, alpha);
    ctx.beginPath();
    ctx.moveTo(x, topY);
    ctx.bezierCurveTo(x + r * 0.24, topY + (y - topY) * 0.36, x + r * 1.12, y - r * 0.56, x + r, y + r * 0.05);
    ctx.bezierCurveTo(x + r * 0.92, y + r * 1.06, x - r * 0.92, y + r * 1.06, x - r, y + r * 0.05);
    ctx.bezierCurveTo(x - r * 1.12, y - r * 0.56, x - r * 0.24, topY + (y - topY) * 0.36, x, topY);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = `rgba(255, 68, 86, ${(alpha * 0.42).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x + r * 0.10, y + r * 0.32, r * 0.36, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(255, 216, 220, ${(alpha * 0.88).toFixed(3)})`;
    ctx.lineWidth = Math.max(0.55, r * 0.20);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(x, y, r * 0.62, Math.PI * 1.12, Math.PI * 1.48, false);
    ctx.stroke();
}
const ASH_SHAPES = [
    [
        [
            -1.0,
            -0.25
        ],
        [
            -0.25,
            -0.78
        ],
        [
            0.82,
            -0.35
        ],
        [
            1.0,
            0.32
        ],
        [
            -0.3,
            0.68
        ]
    ],
    [
        [
            -0.95,
            0.15
        ],
        [
            -0.5,
            -0.68
        ],
        [
            0.55,
            -0.60
        ],
        [
            0.95,
            0.12
        ],
        [
            0.08,
            0.72
        ]
    ],
    [
        [
            -0.85,
            -0.45
        ],
        [
            0.22,
            -0.72
        ],
        [
            1.02,
            -0.08
        ],
        [
            0.46,
            0.68
        ],
        [
            -0.72,
            0.42
        ]
    ]
];
function drawAshFlake(ctx, x, y, size, rot, tumble, heat, variant, alpha) {
    if (alpha <= 0.02 || size <= 0.3) return;
    const shape = ASH_SHAPES[Math.abs(Math.round(variant)) % ASH_SHAPES.length] ?? ASH_SHAPES[0];
    const absT = Math.abs(tumble);
    const flipY = Math.max(0.22, absT);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(1, flipY);
    if (heat > 0.72) {
        const glowR = size * 2.2;
        const g = ctx.createRadialGradient(0, 0, size * 0.2, 0, 0, glowR);
        g.addColorStop(0, `rgba(242, 184, 72, ${((heat - 0.72) * 0.95 * alpha).toFixed(3)})`);
        g.addColorStop(1, "rgba(242, 184, 72, 0)");
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, glowR, 0, Math.PI * 2);
        ctx.fill();
    }
    ctx.beginPath();
    for(let i = 0; i < shape.length; i++){
        const pt = shape[i];
        if (i === 0) ctx.moveTo(pt[0] * size, pt[1] * size);
        else ctx.lineTo(pt[0] * size, pt[1] * size);
    }
    ctx.closePath();
    ctx.fillStyle = heat > 0.30 ? `rgba(36, 29, 27, ${(alpha * 0.94).toFixed(3)})` : `rgba(18, 14, 15, ${(alpha * 0.92).toFixed(3)})`;
    ctx.fill();
    if (heat > 0.30) {
        const lg = ctx.createLinearGradient(-size, -size * 0.4, size, size * 0.4);
        lg.addColorStop(0, "rgba(20, 15, 14, 0)");
        lg.addColorStop(0.45, `rgba(232, 174, 72, ${((heat - 0.15) * 0.78 * alpha).toFixed(3)})`);
        lg.addColorStop(1, `rgba(255, 226, 146, ${(heat * 0.95 * alpha).toFixed(3)})`);
        ctx.fillStyle = lg;
        ctx.fill();
    } else {
        ctx.strokeStyle = `rgba(160, 122, 68, ${(alpha * 0.28 * absT).toFixed(3)})`;
        ctx.lineWidth = 0.55;
        ctx.stroke();
    }
    ctx.restore();
}
function glowSmoothstep(e0, e1, x) {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
}
function logoHeartZoneAlpha(wasm, elapsedMs, zone, reduced) {
    if (reduced) {
        return zone === 0 ? 0.22 : zone === 1 ? 0.14 : 0.08;
    }
    const delay = zone === 0 ? 0 : zone === 1 ? 85 : 175;
    const shifted = (elapsedMs + 1600 - delay) % 1600;
    const beat = wasm.cardiacPulse(shifted);
    const breath = 0.5 - 0.5 * Math.cos(shifted / 3400 * Math.PI * 2);
    const level = zone === 0 ? 0.10 + breath * 0.12 + beat * 0.72 : zone === 1 ? 0.06 + breath * 0.10 + beat * 0.68 : 0.04 + breath * 0.08 + beat * 0.60;
    return Math.max(0, Math.min(1, level));
}
function buildRedFissureGlowMask(img) {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const make = ()=>{
        const c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        return c;
    };
    const cFull = make();
    const cCore = make();
    const cMid = make();
    const cOuter = make();
    const ctxFull = cFull.getContext("2d");
    const ctxCore = cCore.getContext("2d");
    const ctxMid = cMid.getContext("2d");
    const ctxOuter = cOuter.getContext("2d");
    if (!ctxFull || !ctxCore || !ctxMid || !ctxOuter) {
        return {
            full: cFull,
            core: cCore,
            mid: cMid,
            outer: cOuter
        };
    }
    ctxFull.drawImage(img, 0, 0);
    const src = ctxFull.getImageData(0, 0, w, h);
    const dFull = ctxFull.createImageData(w, h);
    const dCore = ctxCore.createImageData(w, h);
    const dMid = ctxMid.createImageData(w, h);
    const dOuter = ctxOuter.createImageData(w, h);
    const px = src.data;
    const wf = w > 1 ? w - 1 : 1;
    const hf = h > 1 ? h - 1 : 1;
    for(let py = 0; py < h; py++){
        const dy = (py / hf - 0.72) * 0.92;
        for(let pxX = 0; pxX < w; pxX++){
            const i = (py * w + pxX) * 4;
            const r = px[i] ?? 0;
            const g = px[i + 1] ?? 0;
            const b = px[i + 2] ?? 0;
            const a = px[i + 3] ?? 0;
            const excess = r - Math.max(g, b);
            if (a > 0 && excess > 24) {
                const rawK = (excess - 24) / 145;
                const k = Math.max(0, Math.min(1, r > 235 && g > 130 ? rawK + 0.35 : rawK));
                const af = a / 255;
                const dx = (pxX / wf - 0.50) * 1.15;
                const dist = Math.sqrt(dx * dx + dy * dy);
                dFull.data[i] = 255;
                dFull.data[i + 1] = Math.min(255, g + 16);
                dFull.data[i + 2] = Math.min(255, b + 24);
                dFull.data[i + 3] = Math.round(k * af * 255);
                const wc = 1 - glowSmoothstep(0.11, 0.27, dist);
                dCore.data[i] = 255;
                dCore.data[i + 1] = Math.min(255, g + 42);
                dCore.data[i + 2] = Math.min(255, b + 38);
                dCore.data[i + 3] = Math.round(k * wc * af * 255);
                const wm = glowSmoothstep(0.10, 0.24, dist) * (1 - glowSmoothstep(0.36, 0.54, dist));
                dMid.data[i] = 255;
                dMid.data[i + 1] = Math.min(255, g + 20);
                dMid.data[i + 2] = Math.min(255, b + 24);
                dMid.data[i + 3] = Math.round(k * wm * af * 255);
                const wo = glowSmoothstep(0.34, 0.52, dist);
                dOuter.data[i] = 248;
                dOuter.data[i + 1] = Math.min(255, g + 10);
                dOuter.data[i + 2] = Math.min(255, b + 16);
                dOuter.data[i + 3] = Math.round(k * wo * af * 255);
            }
        }
    }
    ctxFull.putImageData(dFull, 0, 0);
    ctxCore.putImageData(dCore, 0, 0);
    ctxMid.putImageData(dMid, 0, 0);
    ctxOuter.putImageData(dOuter, 0, 0);
    return {
        full: cFull,
        core: cCore,
        mid: cMid,
        outer: cOuter
    };
}
function drawAmbientCapillaryWisps(ctx, cx, cy, innerR, reach, beat, reduced) {
    const baseAngles = [
        -2.68,
        -2.18,
        -0.92,
        -0.34,
        0.28,
        0.94,
        2.16,
        2.74
    ];
    const bends = [
        0.22,
        -0.24,
        0.20,
        -0.22,
        0.24,
        -0.19,
        0.22,
        -0.21
    ];
    const scales = [
        0.84,
        0.62,
        0.66,
        0.88,
        0.78,
        0.68,
        0.76,
        0.70
    ];
    const pulse = reduced ? 0.20 : Math.max(0, Math.min(1, beat));
    const dil = reduced ? 1 : 1 + pulse * 0.42;
    const baseA = reduced ? 0.18 : 0.14 + pulse * 0.22;
    const segs = 6;
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for(let i = 0; i < baseAngles.length; i++){
        let curAng = baseAngles[i];
        let curX = cx + Math.cos(curAng) * (innerR * 0.92);
        let curY = cy + Math.sin(curAng) * (innerR * 0.92);
        const segL = reach * 0.72 * scales[i] / segs;
        const rootW = 1.35 * Math.cbrt(0.34);
        for(let s = 0; s < segs; s++){
            const u = s / segs;
            const inv = 1 - u;
            const fade = inv * inv;
            const segW = rootW * Math.cbrt(inv * inv * inv * 0.85 + 0.04) * dil;
            const nxtX = curX + Math.cos(curAng) * segL;
            const nxtY = curY + Math.sin(curAng) * segL;
            const t = Math.min(1, u * 0.55 + pulse * 0.35);
            const rC = Math.round(74 + (184 - 74) * t);
            const gC = Math.round(2 + (14 - 2) * t);
            const bC = Math.round(8 + (30 - 8) * t);
            const aC = baseA * fade * (0.95 - t * 0.25);
            if (aC > 0.015) {
                ctx.strokeStyle = `rgba(${rC}, ${gC}, ${bC}, ${aC.toFixed(3)})`;
                ctx.lineWidth = segW;
                ctx.beginPath();
                ctx.moveTo(curX, curY);
                ctx.lineTo(nxtX, nxtY);
                ctx.stroke();
            }
            if (s === 2) {
                const fa = curAng + (i % 2 === 0 ? 1 : -1) * 0.54;
                const f1x = nxtX + Math.cos(fa) * segL * 1.1;
                const f1y = nxtY + Math.sin(fa) * segL * 1.1;
                const f2x = f1x + Math.cos(fa + bends[i] * 0.6) * segL * 0.9;
                const f2y = f1y + Math.sin(fa + bends[i] * 0.6) * segL * 0.9;
                const tw = segW * Math.cbrt(0.24);
                ctx.strokeStyle = `rgba(136, 8, 20, ${(baseA * 0.42).toFixed(3)})`;
                ctx.lineWidth = tw;
                ctx.beginPath();
                ctx.moveTo(nxtX, nxtY);
                ctx.lineTo(f1x, f1y);
                ctx.stroke();
                ctx.strokeStyle = `rgba(232, 28, 48, ${(baseA * 0.16).toFixed(3)})`;
                ctx.lineWidth = tw * 0.55;
                ctx.beginPath();
                ctx.moveTo(f1x, f1y);
                ctx.lineTo(f2x, f2y);
                ctx.stroke();
            }
            curX = nxtX;
            curY = nxtY;
            curAng += bends[i] * (0.55 + u * 0.95) * (s % 3 === 1 ? -0.35 : 1);
        }
    }
    ctx.restore();
}
function mountHeroSplash(canvas, wasm) {
    const ctx = canvas.getContext("2d");
    if (!ctx) return ()=>{};
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = SPLASH_W * dpr;
    canvas.height = SPLASH_H * dpr;
    canvas.style.width = `${SPLASH_W}px`;
    canvas.style.height = `${SPLASH_H}px`;
    const logoImg = new Image();
    let glowMasks = null;
    let logoReady = false;
    let visible = true;
    let raf = 0;
    let disposed = false;
    const start = performance.now();
    const schedule = ()=>{
        if (!disposed && !raf && visible && !document.hidden) {
            raf = requestAnimationFrame(render);
        }
    };
    logoImg.onload = ()=>{
        if (disposed) return;
        glowMasks = buildRedFissureGlowMask(logoImg);
        logoReady = true;
        schedule();
    };
    logoImg.src = "/vein-logo.png";
    const render = (now)=>{
        raf = 0;
        if (!visible || document.hidden) return;
        const reduced = prefersReducedMotion();
        const elapsedMs = now - start;
        const beat = reduced ? 0.30 : wasm.cardiacPulse(elapsedMs);
        const coreBeat = logoHeartZoneAlpha(wasm, elapsedMs, 0, reduced);
        const midBeat = logoHeartZoneAlpha(wasm, elapsedMs, 1, reduced);
        const outerBeat = logoHeartZoneAlpha(wasm, elapsedMs, 2, reduced);
        const cx = SPLASH_W * 0.5;
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, SPLASH_W, SPLASH_H);
        const breathe = 1 + midBeat * 0.09;
        const grad = ctx.createRadialGradient(cx, LOGO_CY + 10, 10, cx, LOGO_CY + 10, 98 * breathe);
        grad.addColorStop(0, `rgba(158, 11, 26, ${(0.22 + midBeat * 0.24).toFixed(3)})`);
        grad.addColorStop(0.55, `rgba(74, 2, 8, ${(0.14 + midBeat * 0.12).toFixed(3)})`);
        grad.addColorStop(1, "rgba(20, 1, 3, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, LOGO_CY + 10, 104 * breathe, 0, Math.PI * 2);
        ctx.fill();
        drawAmbientCapillaryWisps(ctx, cx, LOGO_CY + 6, 49, 54, outerBeat, reduced);
        ctx.lineCap = "round";
        ctx.strokeStyle = "rgba(26, 1, 3, 0.84)";
        ctx.lineWidth = 2.3;
        ctx.beginPath();
        ctx.moveTo(cx - 11.8, edgeProfileY(-11));
        ctx.quadraticCurveTo(cx - 0.8, 166.6, cx + 10.2, edgeProfileY(11));
        ctx.stroke();
        ctx.strokeStyle = "rgba(122, 4, 12, 0.90)";
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(cx - 11.2, edgeProfileY(-10.4));
        ctx.quadraticCurveTo(cx - 0.8, 166.4, cx + 9.6, edgeProfileY(10.4));
        ctx.stroke();
        const drips = wasm.dripsStep(elapsedMs, cx, reduced);
        const ax = drips[0] ?? cx - 0.8;
        const ay = drips[1] ?? 165.8;
        const beadY = drips[2] ?? 166.35;
        const beadR = drips[3] ?? 1.1;
        const neckW = drips[4] ?? 0;
        const neckActive = drips[5] ?? 0;
        for(let f = 0; f < 2; f++){
            const fBase = 12 + f * 5;
            const fx = drips[fBase] ?? ax;
            const fy = drips[fBase + 1] ?? ay;
            const fr = drips[fBase + 2] ?? 0;
            const fa = drips[fBase + 3] ?? 0;
            if (fa > 0.02 && fr > 0.25) {
                drawEdgeBead(ctx, fx, fy, fr, fa);
            }
        }
        drawCoalescingDrip(ctx, ax, ay, beadY, beadR, neckW, neckActive, 1);
        if ((drips[6] ?? 0) > 0.5) {
            drawFallingTeardrop(ctx, drips[7] ?? ax, drips[8] ?? ay + 26.5, drips[9] ?? 4.45, drips[10] ?? 1.32, drips[11] ?? 0);
        }
        const satA = drips[25] ?? 0;
        const satR = drips[24] ?? 0;
        if (satA > 0.02 && satR > 0.25) {
            drawFallingTeardrop(ctx, drips[22] ?? ax, drips[23] ?? ay + 20, satR, 1.1, satA);
        }
        const entryT = reduced ? 1 : Math.min(1, elapsedMs / 480);
        const easedEntry = 1 - Math.pow(1 - entryT, 3);
        const logoScale = (0.90 + 0.10 * easedEntry) * (reduced ? 1 : 1 + 0.026 * beat);
        ctx.save();
        ctx.translate(cx, LOGO_CY);
        ctx.scale(logoScale, logoScale);
        ctx.translate(-cx, -LOGO_CY);
        drawRoundedSquircle(ctx, LOGO_X, LOGO_Y, LOGO_SIZE, 22);
        ctx.save();
        ctx.clip();
        ctx.fillStyle = "#0B0608";
        ctx.fillRect(LOGO_X, LOGO_Y, LOGO_SIZE, LOGO_SIZE);
        if (logoReady) {
            ctx.drawImage(logoImg, LOGO_X, LOGO_Y, LOGO_SIZE, LOGO_SIZE);
            const hx = LOGO_X + LOGO_SIZE * 0.50;
            const hy = LOGO_Y + LOGO_SIZE * 0.72;
            const hr = LOGO_SIZE * 0.24 * (0.86 + coreBeat * 0.28);
            const hg = ctx.createRadialGradient(hx, hy, 1, hx, hy, hr);
            hg.addColorStop(0, `rgba(255, 59, 78, ${(coreBeat * 0.30).toFixed(3)})`);
            hg.addColorStop(0.5, `rgba(184, 14, 30, ${(coreBeat * 0.14).toFixed(3)})`);
            hg.addColorStop(1, "rgba(48, 1, 6, 0)");
            ctx.fillStyle = hg;
            ctx.beginPath();
            ctx.arc(hx, hy, hr, 0, Math.PI * 2);
            ctx.fill();
            if (glowMasks) {
                ctx.save();
                ctx.globalCompositeOperation = "screen";
                ctx.globalAlpha = outerBeat;
                ctx.drawImage(glowMasks.outer, LOGO_X, LOGO_Y, LOGO_SIZE, LOGO_SIZE);
                ctx.globalAlpha = midBeat;
                ctx.drawImage(glowMasks.mid, LOGO_X, LOGO_Y, LOGO_SIZE, LOGO_SIZE);
                ctx.globalAlpha = coreBeat;
                ctx.drawImage(glowMasks.core, LOGO_X, LOGO_Y, LOGO_SIZE, LOGO_SIZE);
                ctx.restore();
            }
        }
        ctx.restore();
        const rimR = Math.round(28 + beat * 54);
        const rimG = 16;
        const rimB = Math.round(18 + beat * 8);
        drawRoundedSquircle(ctx, LOGO_X, LOGO_Y, LOGO_SIZE, 22);
        ctx.strokeStyle = `rgba(${rimR}, ${rimG}, ${rimB}, ${(0.38 + beat * 0.14).toFixed(3)})`;
        ctx.lineWidth = 0.75;
        ctx.stroke();
        ctx.restore();
        ctx.font = '600 11.5px "Space Grotesk", "Inter", sans-serif';
        ctx.fillStyle = "rgba(242, 214, 218, 0.88)";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText("V  E  I  N", cx, 24);
        const flakes = wasm.embersStep(elapsedMs, beat, reduced);
        for(let i = 0; i < 18; i++){
            const fBase = i * 8;
            drawAshFlake(ctx, flakes[fBase] ?? 0, flakes[fBase + 1] ?? 0, flakes[fBase + 2] ?? 2.2, flakes[fBase + 3] ?? 0, flakes[fBase + 4] ?? 1, flakes[fBase + 5] ?? 0, flakes[fBase + 6] ?? 0, flakes[fBase + 7] ?? 0);
        }
        ctx.restore();
        if (!reduced) {
            raf = requestAnimationFrame(render);
        }
    };
    const io = new IntersectionObserver((entries)=>{
        visible = Boolean(entries[0]?.isIntersecting);
        if (visible) schedule();
    });
    io.observe(canvas);
    const onVis = ()=>{
        if (!document.hidden) schedule();
    };
    document.addEventListener("visibilitychange", onVis);
    schedule();
    return ()=>{
        disposed = true;
        cancelAnimationFrame(raf);
        io.disconnect();
        document.removeEventListener("visibilitychange", onVis);
    };
}
function mountFissureLine(canvas, wasm) {
    const ctx = canvas.getContext("2d");
    let searching = false;
    let searchStart = 0;
    let burstStart = 0;
    let raf = 0;
    let lastW = 0;
    let lastH = 0;
    let lastDpr = 0;
    const resize = ()=>{
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(200, Math.floor(rect.width || 600));
        const h = 24;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (w !== lastW || h !== lastH || dpr !== lastDpr) {
            lastW = w;
            lastH = h;
            lastDpr = dpr;
            canvas.width = w * dpr;
            canvas.height = h * dpr;
            canvas.style.height = `${h}px`;
        }
        return {
            w,
            h,
            dpr
        };
    };
    const drawFrame = (now)=>{
        raf = 0;
        if (!ctx) return;
        const { w, h, dpr } = resize();
        const reduced = prefersReducedMotion();
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const burstElapsed = burstStart > 0 ? now - burstStart : 9999;
        const burstActive = burstStart > 0 && burstElapsed < 650;
        if (!burstActive && burstStart > 0) burstStart = 0;
        if (searching || burstActive) {
            const symmetric = burstActive;
            const surgeU = burstActive ? burstElapsed / 650 : (now - searchStart) % 1350 / 1350;
            const pulse = burstActive ? 1 - surgeU : reduced ? 0.45 : wasm.searchPulse(now - searchStart);
            const alpha = burstActive ? Math.min(1, (1 - surgeU) * 1.45) : 0.94;
            const pts = wasm.fissureStep(w, h * 0.5, surgeU, pulse, 1.0, burstActive ? 3.2 : 2.6, burstActive ? 911 : 733, symmetric);
            ctx.lineCap = "round";
            ctx.lineJoin = "round";
            for(let i = 1; i < 23; i++){
                const p0 = (i - 1) * 3;
                const p1 = i * 3;
                const dWave = ((pts[p0 + 2] ?? 0) + (pts[p1 + 2] ?? 0)) * 0.5;
                const dil = reduced ? 1 : 1 + Math.min(0.7, dWave * 0.62 + pulse * 0.08);
                ctx.strokeStyle = `rgba(168, 11, 24, ${(alpha * (0.20 + dWave * 0.42)).toFixed(3)})`;
                ctx.lineWidth = 6.2 * dil + dWave * 5.2;
                ctx.beginPath();
                ctx.moveTo(pts[p0] ?? 0, pts[p0 + 1] ?? 12);
                ctx.lineTo(pts[p1] ?? 0, pts[p1 + 1] ?? 12);
                ctx.stroke();
            }
            const branchIdx = [
                3,
                6,
                9,
                12,
                15,
                18,
                20
            ];
            const branchDirs = [
                1,
                -1,
                1,
                1,
                -1,
                1,
                -1
            ];
            const branchAngs = [
                0.56,
                0.64,
                0.50,
                0.72,
                0.58,
                0.68,
                0.53
            ];
            const branchLens = [
                10.5,
                9.0,
                12.0,
                12.5,
                9.5,
                11.5,
                8.5
            ];
            const branchFlows = [
                0.22,
                0.16,
                0.26,
                0.28,
                0.18,
                0.24,
                0.15
            ];
            const branchCurves = [
                0.24,
                -0.22,
                0.18,
                -0.26,
                0.20,
                -0.19,
                0.22
            ];
            for(let bi = 0; bi < branchIdx.length; bi++){
                const idx = branchIdx[bi];
                const bp = idx * 3;
                const dirX = symmetric && idx < 11 ? -1 : 1;
                const dirY = branchDirs[bi];
                let ang = branchAngs[bi];
                const segL = branchLens[bi] / 3;
                const rootW = 2.4 * Math.cbrt(branchFlows[bi]);
                const rootDil = pts[bp + 2] ?? 0;
                let cxB = pts[bp] ?? 0;
                let cyB = pts[bp + 1] ?? 12;
                for(let s = 0; s < 3; s++){
                    const delayIdx = Math.max(0, Math.min(22, idx + (symmetric && idx < 11 ? -s : s)));
                    const segWave = reduced ? 0 : (pts[delayIdx * 3 + 2] ?? rootDil) * (1 - s * 0.16);
                    const dil = reduced ? 1 : 1 + Math.min(0.7, segWave * 0.62 + pulse * 0.08);
                    const flow = s === 0 ? 1 : s === 1 ? 0.56 : 0.22;
                    const sw = rootW * Math.cbrt(flow) * dil;
                    const nxB = cxB + dirX * Math.cos(ang) * segL;
                    const nyB = cyB + dirY * Math.sin(ang) * segL;
                    ctx.strokeStyle = `rgba(74, 2, 8, ${(alpha * 0.84).toFixed(3)})`;
                    ctx.lineWidth = sw + 0.7;
                    ctx.beginPath();
                    ctx.moveTo(cxB, cyB);
                    ctx.lineTo(nxB, nyB);
                    ctx.stroke();
                    const rC = Math.round(112 + segWave * 120);
                    const gC = Math.round(5 + segWave * 23);
                    const bC = Math.round(16 + segWave * 32);
                    ctx.strokeStyle = `rgba(${rC}, ${gC}, ${bC}, ${(alpha * (0.78 + segWave * 0.20)).toFixed(3)})`;
                    ctx.lineWidth = sw;
                    ctx.beginPath();
                    ctx.moveTo(cxB, cyB);
                    ctx.lineTo(nxB, nyB);
                    ctx.stroke();
                    cxB = nxB;
                    cyB = nyB;
                    ang = Math.max(0.2, Math.min(1.25, ang + branchCurves[bi] * (s === 0 ? 0.85 : 1.15)));
                }
            }
            for(let i = 1; i < 23; i++){
                const p0 = (i - 1) * 3;
                const p1 = i * 3;
                const x0 = pts[p0] ?? 0;
                const y0 = pts[p0 + 1] ?? 12;
                const x1 = pts[p1] ?? 0;
                const y1 = pts[p1 + 1] ?? 12;
                const taper = i === 1 || i === 22 ? 0.62 : 1;
                const dWave = ((pts[p0 + 2] ?? 0) + (pts[p1 + 2] ?? 0)) * 0.5;
                const dil = reduced ? 1 : 1 + Math.min(0.7, dWave * 0.62 + pulse * 0.08);
                const wallW = 3.2 * dil * taper;
                const bodyW = 2.2 * dil * taper;
                const coreW = 1.05 * dil * taper;
                ctx.strokeStyle = `rgba(74, 2, 8, ${(alpha * 0.94).toFixed(3)})`;
                ctx.lineWidth = wallW;
                ctx.beginPath();
                ctx.moveTo(x0, y0);
                ctx.lineTo(x1, y1);
                ctx.stroke();
                const bR = Math.round(116 + dWave * 52);
                const bG = Math.round(5 + dWave * 6);
                const bB = Math.round(16 + dWave * 8);
                ctx.strokeStyle = `rgba(${bR}, ${bG}, ${bB}, ${(alpha * 0.97).toFixed(3)})`;
                ctx.lineWidth = bodyW;
                ctx.beginPath();
                ctx.moveTo(x0, y0);
                ctx.lineTo(x1, y1);
                ctx.stroke();
                ctx.strokeStyle = `rgba(232, 28, 48, ${(alpha * (0.72 + dWave * 0.28)).toFixed(3)})`;
                ctx.lineWidth = coreW;
                ctx.beginPath();
                ctx.moveTo(x0, y0);
                ctx.lineTo(x1, y1);
                ctx.stroke();
                const gOff = bodyW * 0.24;
                ctx.strokeStyle = `rgba(255, 107, 120, ${(alpha * (0.28 + dWave * 0.58)).toFixed(3)})`;
                ctx.lineWidth = 0.52 + dWave * 0.42;
                ctx.beginPath();
                ctx.moveTo(x0, y0 - gOff);
                ctx.lineTo(x1, y1 - gOff);
                ctx.stroke();
            }
            if (!reduced) {
                raf = requestAnimationFrame(drawFrame);
            }
        }
        ctx.restore();
    };
    return {
        startSearching () {
            searching = true;
            searchStart = performance.now();
            if (!raf) raf = requestAnimationFrame(drawFrame);
        },
        stopSearching () {
            searching = false;
            if (burstStart === 0 && ctx) {
                const { w, h, dpr } = resize();
                ctx.save();
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                ctx.clearRect(0, 0, w, h);
                ctx.restore();
            }
        },
        triggerRefreshBurst () {
            burstStart = performance.now();
            if (!raf) raf = requestAnimationFrame(drawFrame);
        },
        destroy () {
            cancelAnimationFrame(raf);
        }
    };
}
function attachButtonBloodDrip(button, wasm, primary) {
    const dropCanvas = document.createElement("canvas");
    dropCanvas.className = "btn-drip-canvas";
    dropCanvas.setAttribute("aria-hidden", "true");
    button.appendChild(dropCanvas);
    const ctx = dropCanvas.getContext("2d");
    let hovered = false;
    let hoverStart = 0;
    let raf = 0;
    const render = (now)=>{
        raf = 0;
        if (!ctx) return;
        const w = Math.max(40, Math.round(button.getBoundingClientRect().width || 120));
        const h = 24;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        if (dropCanvas.width !== w * dpr || dropCanvas.height !== h * dpr) {
            dropCanvas.width = w * dpr;
            dropCanvas.height = h * dpr;
            dropCanvas.style.width = `${w}px`;
            dropCanvas.style.height = `${h}px`;
        }
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        if (hovered) {
            const reduced = prefersReducedMotion();
            const out = wasm.buttonDrip(now - hoverStart, w, primary, reduced);
            if ((out[0] ?? 0) > 0.5) {
                const dr = out[3] ?? 2;
                const dt = out[4] ?? 2;
                drawFallingTeardrop(ctx, out[1] ?? w * 0.5, 2 + (out[2] ?? 0), dr, Math.max(0.8, dt / Math.max(1.2, dr)), out[5] ?? 0.9);
            }
            if (!reduced) {
                raf = requestAnimationFrame(render);
            }
        }
        ctx.restore();
    };
    const onEnter = ()=>{
        hovered = true;
        hoverStart = performance.now();
        if (!raf) raf = requestAnimationFrame(render);
    };
    const onLeave = ()=>{
        hovered = false;
        cancelAnimationFrame(raf);
        raf = 0;
        if (ctx) {
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, dropCanvas.width, dropCanvas.height);
            ctx.restore();
        }
    };
    button.addEventListener("pointerenter", onEnter);
    button.addEventListener("pointerleave", onLeave);
    return ()=>{
        cancelAnimationFrame(raf);
        button.removeEventListener("pointerenter", onEnter);
        button.removeEventListener("pointerleave", onLeave);
        dropCanvas.remove();
    };
}


function bootVeinFx() {
  const heroCanvas = document.querySelector("#hero-splash-canvas");
  const wasmPill = document.querySelector("[data-wasm-pill]");
  const url = heroCanvas?.dataset.webWasm || "/vein-web.wasm";
  loadVeinWasm(url)
    .then((wasm) => {
      if (wasmPill) {
        wasmPill.textContent = `WebAssembly live · ${(wasm.byteSize / 1024).toFixed(0)} KB · 0 host imports`;
      }
      if (heroCanvas) {
        mountHeroSplash(heroCanvas, wasm);
      }
      document.querySelectorAll("[data-drip-btn]").forEach((btn) => {
        attachButtonBloodDrip(btn, wasm, btn.dataset.dripBtn === "primary");
      });
    })
    .catch((err) => {
      if (wasmPill) {
        wasmPill.textContent = `WASM failed to load: ${err instanceof Error ? err.message : String(err)}`;
      }
    });
}
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootVeinFx);
} else {
  bootVeinFx();
}
