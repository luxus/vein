import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:sockets") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export function connect() { throw new Error('stubbed'); }",
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  clearAccessJwksCacheForTests,
  handleAdminPairCode,
  handleAdminTokens,
  isAdminAuthorized,
  verifyApiToken,
} = await import("../src/auth.ts");
const {
  claimReportDedupe,
  completeReportDedupe,
  consumeRateLimitBucket,
  releaseReportDedupe,
} = await import("../src/rate-limit.ts");
const {
  handleMobileManifest,
  handleMobileRedeem,
  handleMobileUnpair,
} = await import("../src/push.ts");

const enc = new TextEncoder();

function b64u(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

async function signJwt(privateKey, header, payload) {
  const h = b64u(enc.encode(JSON.stringify(header)));
  const p = b64u(enc.encode(JSON.stringify(payload)));
  const data = enc.encode(`${h}.${p}`);
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, data));
  return `${h}.${p}.${b64u(sig)}`;
}

async function makeRsaKeypair() {
  const kp = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pubJwk = await crypto.subtle.exportKey("jwk", kp.publicKey);
  return { privateKey: kp.privateKey, jwk: { ...pubJwk, kid: "test-kid-1", alg: "RS256", use: "sig" } };
}

function createMockDb() {
  const apiTokens = new Map();
  const usageWindows = new Map();
  const reportDedupe = new Map();
  const pairCodes = new Map();
  const pushSubs = new Map();

  return {
    apiTokens,
    usageWindows,
    reportDedupe,
    pairCodes,
    pushSubs,
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...vals) {
          args = vals;
          return stmt;
        },
        async first() {
          if (sql.includes("INSERT INTO api_usage_windows")) {
            const [bucketKey, resetAt, nowSec] = args;
            const prev = usageWindows.get(bucketKey);
            const next =
              !prev || prev.reset_at <= nowSec
                ? { count: 1, reset_at: resetAt }
                : { count: prev.count + 1, reset_at: prev.reset_at };
            usageWindows.set(bucketKey, next);
            return { ...next };
          }
          if (sql.includes("FROM report_dedupe WHERE dedupe_hash")) {
            const [hash] = args;
            const row = reportDedupe.get(hash);
            return row ? { ...row } : null;
          }
          if (sql.includes("UPDATE mobile_pair_codes")) {
            const [nowSec, codeHash] = args;
            const row = pairCodes.get(codeHash);
            if (!row || row.consumed_at !== null || row.expires_at <= nowSec) return null;
            row.consumed_at = nowSec;
            return {
              user_id: row.user_id,
              label: row.label,
              limit_per_min: row.limit_per_min,
              limit_per_day: row.limit_per_day,
            };
          }
          if (sql.includes("FROM api_tokens WHERE token_hash")) {
            const [hash] = args;
            for (const row of apiTokens.values()) {
              if (row.token_hash === hash) return { ...row };
            }
            return null;
          }
          return null;
        },
        async run() {
          if (sql.includes("DELETE FROM report_dedupe WHERE dedupe_hash = ?1 AND expires_at <= ?2")) {
            const [hash, nowSec] = args;
            const row = reportDedupe.get(hash);
            if (row && row.expires_at <= nowSec) {
              reportDedupe.delete(hash);
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          }
          if (sql.includes("INSERT OR IGNORE INTO report_dedupe")) {
            const [hash, expiresAt] = args;
            if (reportDedupe.has(hash)) return { meta: { changes: 0 } };
            reportDedupe.set(hash, { status: "pending", issue_number: null, issue_url: null, expires_at: expiresAt });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE report_dedupe") && sql.includes("status = 'created'")) {
            const [num, url, exp, hash] = args;
            const row = reportDedupe.get(hash);
            if (row) {
              row.status = "created";
              row.issue_number = num;
              row.issue_url = url;
              row.expires_at = exp;
            }
            return { meta: { changes: row ? 1 : 0 } };
          }
          if (sql.includes("DELETE FROM report_dedupe WHERE dedupe_hash = ?1 AND status = 'pending'")) {
            const [hash] = args;
            const row = reportDedupe.get(hash);
            if (row && row.status === "pending") {
              reportDedupe.delete(hash);
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          }
          if (sql.includes("INSERT INTO mobile_pair_codes")) {
            const [codeHash, userId, label, lmin, lday, exp] = args;
            pairCodes.set(codeHash, {
              code_hash: codeHash,
              user_id: userId,
              label,
              limit_per_min: lmin,
              limit_per_day: lday,
              expires_at: exp,
              consumed_at: null,
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("INSERT INTO api_tokens")) {
            const [id, userId, label, tokenHash, lmin, lday, createdAt] = args;
            apiTokens.set(id, {
              id,
              user_id: userId,
              label,
              token_hash: tokenHash,
              limit_per_min: lmin,
              limit_per_day: lday,
              revoked_at: null,
              last_used_at: null,
              created_at: createdAt,
            });
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE api_tokens SET revoked_at")) {
            const [nowSec, id] = args;
            const row = apiTokens.get(id);
            if (!row || row.revoked_at !== null) return { meta: { changes: 0 } };
            row.revoked_at = nowSec;
            return { meta: { changes: 1 } };
          }
          if (sql.includes("UPDATE api_tokens SET last_used_at")) {
            const [nowSec, id] = args;
            const row = apiTokens.get(id);
            if (row) row.last_used_at = nowSec;
            return { meta: { changes: row ? 1 : 0 } };
          }
          if (sql.includes("DELETE FROM push_subscriptions WHERE token_id")) {
            const [tid] = args;
            let n = 0;
            for (const [k, v] of pushSubs.entries()) {
              if (v.token_id === tid) {
                pushSubs.delete(k);
                n += 1;
              }
            }
            return { meta: { changes: n } };
          }
          return { meta: { changes: 0 } };
        },
        async all() {
          if (sql.includes("FROM api_tokens")) {
            return { results: [...apiTokens.values()] };
          }
          return { results: [] };
        },
      };
      return stmt;
    },
  };
}

const mockCtx = { waitUntil(p) { Promise.resolve(p).catch(() => {}); } };

test("CF Access JWT auth rejects forged/invalid headers and verifies valid RS256 JWKS token", async () => {
  clearAccessJwksCacheForTests();
  const { privateKey, jwk } = await makeRsaKeypair();
  const team = "vein-team.cloudflareaccess.com";
  const aud = "aud-123456";
  const nowSec = 1_767_000_000;
  const env = {
    DB: createMockDb(),
    CF_ACCESS_TEAM_DOMAIN: team,
    CF_ACCESS_AUD: aud,
    ADMIN_TOKEN: "adm_secret_token",
  };
  const mockFetch = async (url) => {
    assert.equal(url, `https://${team}/cdn-cgi/access/certs`);
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  };

  // Forged headers must fail closed.
  const forged = new Request("https://vein.luxus.ai/api/admin/tokens", {
    headers: {
      "Cf-Access-Jwt-Assertion": "not.a.jwt",
      "Cf-Access-Authenticated-User-Email": "admin@example.com",
    },
  });
  assert.equal(await isAdminAuthorized(forged, env, { fetchImpl: mockFetch, nowSec }), false);
  const forgedRes = await handleAdminTokens(
    forged,
    env,
    new URL("https://vein.luxus.ai/api/admin/tokens"),
    { fetchImpl: mockFetch, nowSec },
  );
  assert.equal(forgedRes.status, 401);

  const validJwt = await signJwt(
    privateKey,
    { alg: "RS256", kid: "test-kid-1", typ: "JWT" },
    { iss: `https://${team}`, aud: [aud], exp: nowSec + 300, nbf: nowSec - 10 },
  );

  // Missing env config must fail closed even for a valid signature.
  assert.equal(
    await isAdminAuthorized(
      new Request("https://vein.luxus.ai/api/admin/tokens", { headers: { "Cf-Access-Jwt-Assertion": validJwt } }),
      { DB: env.DB },
      { fetchImpl: mockFetch, nowSec },
    ),
    false,
  );

  // Valid JWT passes.
  const okReq = new Request("https://vein.luxus.ai/api/admin/tokens", {
    headers: { "Cf-Access-Jwt-Assertion": validJwt },
  });
  assert.equal(await isAdminAuthorized(okReq, env, { fetchImpl: mockFetch, nowSec }), true);
  assert.equal(
    (await handleAdminTokens(okReq, env, new URL("https://vein.luxus.ai/api/admin/tokens"), { fetchImpl: mockFetch, nowSec })).status,
    200,
  );

  // Expired, wrong aud, wrong iss, and tampered sig must fail.
  const expired = await signJwt(
    privateKey,
    { alg: "RS256", kid: "test-kid-1" },
    { iss: `https://${team}`, aud, exp: nowSec - 1 },
  );
  assert.equal(
    await isAdminAuthorized(
      new Request("https://vein.luxus.ai/api/admin/tokens", { headers: { "Cf-Access-Jwt-Assertion": expired } }),
      env,
      { fetchImpl: mockFetch, nowSec },
    ),
    false,
  );
  const wrongAud = await signJwt(
    privateKey,
    { alg: "RS256", kid: "test-kid-1" },
    { iss: `https://${team}`, aud: "other-aud", exp: nowSec + 300 },
  );
  assert.equal(
    await isAdminAuthorized(
      new Request("https://vein.luxus.ai/api/admin/tokens", { headers: { "Cf-Access-Jwt-Assertion": wrongAud } }),
      env,
      { fetchImpl: mockFetch, nowSec },
    ),
    false,
  );
  const wrongIss = await signJwt(
    privateKey,
    { alg: "RS256", kid: "test-kid-1" },
    { iss: "https://evil.cloudflareaccess.com", aud, exp: nowSec + 300 },
  );
  assert.equal(
    await isAdminAuthorized(
      new Request("https://vein.luxus.ai/api/admin/tokens", { headers: { "Cf-Access-Jwt-Assertion": wrongIss } }),
      env,
      { fetchImpl: mockFetch, nowSec },
    ),
    false,
  );
  const parts = validJwt.split(".");
  const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`;
  assert.equal(
    await isAdminAuthorized(
      new Request("https://vein.luxus.ai/api/admin/tokens", { headers: { "Cf-Access-Jwt-Assertion": tampered } }),
      env,
      { fetchImpl: mockFetch, nowSec },
    ),
    false,
  );

  // ADMIN_TOKEN bearer fallback passes.
  const admReq = new Request("https://vein.luxus.ai/api/admin/tokens", {
    headers: { Authorization: "Bearer adm_secret_token" },
  });
  assert.equal(await isAdminAuthorized(admReq, env, { fetchImpl: mockFetch, nowSec }), true);
});

test("D1 rate limiter and report dedupe enforce limits atomically", async () => {
  const db = createMockDb();
  const results = await Promise.all(
    Array.from({ length: 6 }, () => consumeRateLimitBucket(db, "report:ip:abc", 900, 3, 1000)),
  );
  const allowedCount = results.filter((r) => r.allowed).length;
  const blockedCount = results.filter((r) => !r.allowed).length;
  assert.equal(allowedCount, 3);
  assert.equal(blockedCount, 3);

  const claims = await Promise.all(
    Array.from({ length: 4 }, () => claimReportDedupe(db, "hash-1", 60, 1000)),
  );
  assert.equal(claims.filter((c) => c.status === "claimed").length, 1);
  assert.equal(claims.filter((c) => c.status === "pending").length, 3);

  await releaseReportDedupe(db, "hash-1");
  const retry = await claimReportDedupe(db, "hash-1", 60, 1001);
  assert.equal(retry.status, "claimed");

  await completeReportDedupe(db, "hash-1", 42, "https://github.com/luxus/vein/issues/42", 3600, 1002);
  const dup = await claimReportDedupe(db, "hash-1", 60, 1010);
  assert.deepEqual(dup, {
    status: "created",
    number: 42,
    url: "https://github.com/luxus/vein/issues/42",
  });
});

test("mobile manifest never leaks tokens and one-time pair codes redeem once and unpair revokes", async () => {
  const manifestRes = handleMobileManifest();
  const manifest = await manifestRes.json();
  assert.equal(manifest.start_url, "/mobile/");

  const db = createMockDb();
  const env = { DB: db, ADMIN_TOKEN: "adm_tok" };
  const codeRes = await handleAdminPairCode(
    new Request("https://vein.luxus.ai/api/admin/pair-code", {
      method: "POST",
      headers: {
        Authorization: "Bearer adm_tok",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ user_id: "tester#1", label: "iphone" }),
    }),
    env,
  );
  assert.equal(codeRes.status, 201);
  const { code } = await codeRes.json();
  assert.ok(code.startsWith("pair_"));

  const redeem1 = await handleMobileRedeem(
    new Request("https://vein.luxus.ai/api/mobile/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10" },
      body: JSON.stringify({ code }),
    }),
    env,
  );
  assert.equal(redeem1.status, 200);
  const { token, token_id } = await redeem1.json();
  assert.ok(token.startsWith("vein_"));
  db.pushSubs.set("sub1", { id: "sub1", token_id });

  // Second redeem of the same one-time code must fail.
  const redeem2 = await handleMobileRedeem(
    new Request("https://vein.luxus.ai/api/mobile/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.10" },
      body: JSON.stringify({ code }),
    }),
    env,
  );
  assert.equal(redeem2.status, 401);

  const authReq = new Request("https://vein.luxus.ai/api/sold-events", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.ok(await verifyApiToken(authReq, env, mockCtx));

  const unpairRes = await handleMobileUnpair(
    new Request("https://vein.luxus.ai/api/mobile/unpair", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    }),
    env,
    mockCtx,
  );
  assert.equal(unpairRes.status, 200);
  assert.equal(db.pushSubs.size, 0);
  assert.equal(await verifyApiToken(authReq, env, mockCtx), null);
});
