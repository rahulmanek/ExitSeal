import { desc, eq, asc, sql } from "drizzle-orm";
import {
  GENESIS_AUDIT_HASH,
  getAuditHmacSecret,
  signAuditRecord,
  verifyAuditChain,
  type AuditVerificationResult,
} from "@exitseal/crypto";
import { auditLogs } from "./schema";
import type { OffboardDb } from "./client";

export interface AppendAuditInput {
  tenantId: string;
  runId?: string | null;
  actorType:
    | "admin_user"
    | "api_key"
    | "system_worker"
    | "hris_webhook"
    | "chatops_callback";
  actorId: string;
  actorLabel: string;
  action: string;
  objectType: string;
  objectId: string;
  ipAddress?: string | null;
  metadata?: Record<string, unknown>;
}

// Per-process FIFO mutex queue per tenant so concurrent tasks never block inside PGlite single-process WASM
const tenantAuditQueues = new Map<string, Promise<void>>();

async function withTenantMutex<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  const prev = tenantAuditQueues.get(tenantId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  tenantAuditQueues.set(tenantId, chained);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (tenantAuditQueues.get(tenantId) === chained) {
      tenantAuditQueues.delete(tenantId);
    }
  }
}

/**
 * Appends a tamper-evident, sequence-ordered, hash-chained & HMAC-signed record to `audit_logs`.
 * Uses a process-local per-tenant mutex PLUS non-blocking `pg_try_advisory_xact_lock` retry
 * so concurrent workers serialize safely on both multi-process PostgreSQL and single-process PGlite.
 */
export async function appendAuditLog(
  db: OffboardDb,
  input: AppendAuditInput,
  hmacSecret: string = getAuditHmacSecret()
) {
  return withTenantMutex(input.tenantId, async () => {
    const lockKey = `audit:${input.tenantId}`;

    for (let attempt = 0; attempt < 25; attempt++) {
      try {
        const result = await db.transaction(async (tx) => {
          const lockRes = await tx.execute(
            sql`SELECT pg_try_advisory_xact_lock(hashtext(${lockKey})) AS acquired`
          );
          const acquired = Boolean(
            (lockRes.rows[0] as { acquired?: boolean } | undefined)?.acquired
          );
          if (!acquired) {
            throw new Error("AUDIT_LOCK_BUSY");
          }

          const [latest] = await tx
            .select({
              sequenceNum: auditLogs.sequenceNum,
              payloadHash: auditLogs.payloadHash,
            })
            .from(auditLogs)
            .where(eq(auditLogs.tenantId, input.tenantId))
            .orderBy(desc(auditLogs.sequenceNum))
            .limit(1);

          const sequenceNum = latest ? latest.sequenceNum + 1 : 1;
          const prevHash = latest ? latest.payloadHash : GENESIS_AUDIT_HASH;
          const createdAt = new Date();
          const createdAtIso = createdAt.toISOString();
          const metadata = input.metadata ?? {};
          const runId = input.runId ?? null;
          const ipAddress = input.ipAddress ?? null;

          const { payloadHash, hmacSignature } = signAuditRecord(
            {
              tenantId: input.tenantId,
              sequenceNum,
              prevHash,
              runId,
              actorType: input.actorType,
              actorId: input.actorId,
              actorLabel: input.actorLabel,
              action: input.action,
              objectType: input.objectType,
              objectId: input.objectId,
              ipAddress,
              metadata,
              createdAtIso,
            },
            hmacSecret
          );

          const [inserted] = await tx
            .insert(auditLogs)
            .values({
              tenantId: input.tenantId,
              sequenceNum,
              runId,
              actorType: input.actorType,
              actorId: input.actorId,
              actorLabel: input.actorLabel,
              action: input.action,
              objectType: input.objectType,
              objectId: input.objectId,
              ipAddress,
              metadata,
              prevHash,
              payloadHash,
              hmacSignature,
              createdAtIso,
              createdAt,
            })
            .returning();

          return inserted!;
        });

        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg === "AUDIT_LOCK_BUSY" || msg.includes("23505")) {
          await new Promise((r) => setTimeout(r, 20 + attempt * 10));
          continue;
        }
        throw err;
      }
    }

    throw new Error("Failed to acquire audit log sequence lock after retries");
  });
}

export async function verifyTenantAuditLedger(
  db: OffboardDb,
  tenantId: string,
  hmacSecret: string = getAuditHmacSecret()
): Promise<AuditVerificationResult> {
  const rows = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.tenantId, tenantId))
    .orderBy(asc(auditLogs.sequenceNum));

  return verifyAuditChain(
    rows.map((row) => ({
      tenantId: row.tenantId,
      sequenceNum: row.sequenceNum,
      prevHash: row.prevHash,
      runId: row.runId,
      actorType: row.actorType,
      actorId: row.actorId,
      actorLabel: row.actorLabel,
      action: row.action,
      objectType: row.objectType,
      objectId: row.objectId,
      ipAddress: row.ipAddress,
      metadata: row.metadata,
      createdAtIso: row.createdAtIso,
      payloadHash: row.payloadHash,
      hmacSignature: row.hmacSignature,
    })),
    hmacSecret
  );
}
