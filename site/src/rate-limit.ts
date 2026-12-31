export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSec: number;
}

export type DedupeClaim =
  | { status: "claimed" }
  | { status: "pending" }
  | { status: "created"; number: number; url: string };

interface UsageRow {
  count: number;
  reset_at: number;
}

interface DedupeRow {
  status: string;
  issue_number: number | null;
  issue_url: string | null;
  expires_at: number;
}

/**
 * Atomically increments a fixed-window counter in D1 (`api_usage_windows`)
 * and checks it against `maxCount`. Safe across concurrent requests and PoPs.
 */
export async function consumeRateLimitBucket(
  db: D1Database,
  bucketKey: string,
  windowSec: number,
  maxCount: number,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<RateLimitResult> {
  const resetAt = Math.floor(nowSec / windowSec) * windowSec + windowSec;
  const row = await db
    .prepare(
      `INSERT INTO api_usage_windows (bucket_key, count, reset_at)
       VALUES (?1, 1, ?2)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = CASE WHEN reset_at <= ?3 THEN 1 ELSE count + 1 END,
         reset_at = CASE WHEN reset_at <= ?3 THEN ?2 ELSE reset_at END
       RETURNING count, reset_at`,
    )
    .bind(bucketKey, resetAt, nowSec)
    .first<UsageRow>();
  const count = row?.count ?? 1;
  const effectiveReset = row?.reset_at ?? resetAt;
  if (count > maxCount) {
    return {
      allowed: false,
      count,
      retryAfterSec: Math.max(1, effectiveReset - nowSec),
    };
  }
  return { allowed: true, count, retryAfterSec: 0 };
}

/**
 * Atomically claims a dedupe key before calling an upstream API (e.g. GitHub issue creation).
 * Returns `"claimed"` when this caller owns the lock, `"created"` if already completed,
 * or `"pending"` if another concurrent request is already in flight.
 */
export async function claimReportDedupe(
  db: D1Database,
  dedupeHash: string,
  lockTtlSec = 60,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<DedupeClaim> {
  await db
    .prepare("DELETE FROM report_dedupe WHERE dedupe_hash = ?1 AND expires_at <= ?2")
    .bind(dedupeHash, nowSec)
    .run();

  const ins = await db
    .prepare(
      `INSERT OR IGNORE INTO report_dedupe (dedupe_hash, status, issue_number, issue_url, expires_at)
       VALUES (?1, 'pending', NULL, NULL, ?2)`,
    )
    .bind(dedupeHash, nowSec + lockTtlSec)
    .run();

  if ((ins.meta.changes ?? 0) > 0) {
    return { status: "claimed" };
  }

  const existing = await db
    .prepare(
      "SELECT status, issue_number, issue_url, expires_at FROM report_dedupe WHERE dedupe_hash = ?1 LIMIT 1",
    )
    .bind(dedupeHash)
    .first<DedupeRow>();

  if (
    existing &&
    existing.status === "created" &&
    typeof existing.issue_number === "number" &&
    typeof existing.issue_url === "string"
  ) {
    return { status: "created", number: existing.issue_number, url: existing.issue_url };
  }
  return { status: "pending" };
}

/** Marks a claimed dedupe key as completed with the created issue reference. */
export async function completeReportDedupe(
  db: D1Database,
  dedupeHash: string,
  issueNumber: number,
  issueUrl: string,
  ttlSec: number,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<void> {
  await db
    .prepare(
      `UPDATE report_dedupe
       SET status = 'created', issue_number = ?1, issue_url = ?2, expires_at = ?3
       WHERE dedupe_hash = ?4`,
    )
    .bind(issueNumber, issueUrl, nowSec + ttlSec, dedupeHash)
    .run();
}

/** Releases a pending dedupe claim after an upstream error so retries are not blocked. */
export async function releaseReportDedupe(db: D1Database, dedupeHash: string): Promise<void> {
  await db
    .prepare("DELETE FROM report_dedupe WHERE dedupe_hash = ?1 AND status = 'pending'")
    .bind(dedupeHash)
    .run();
}
