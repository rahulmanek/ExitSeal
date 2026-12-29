import crypto from "node:crypto";

export const GENESIS_AUDIT_HASH = "GENESIS_0000000000000000000000000000000000000000000000000000000000000000";

export interface AuditHashInput {
  tenantId: string;
  sequenceNum: number;
  prevHash: string;
  runId: string | null;
  actorType: string;
  actorId: string;
  actorLabel: string;
  action: string;
  objectType: string;
  objectId: string;
  ipAddress: string | null;
  metadata: Record<string, unknown>;
  createdAtIso: string;
}

export interface SignedAuditHashes {
  payloadHash: string;
  hmacSignature: string;
}

/**
 * Deterministic canonical JSON encoding (sorted object keys recursively) so Postgres JSONB
 * key reordering never invalidates audit chain verification.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(",")}}`;
}

export function getAuditHmacSecret(): string {
  const secret =
    process.env.EXITSEAL_AUDIT_HMAC_SECRET ??
    process.env.OFFBOARD_AUDIT_HMAC_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error(
      "EXITSEAL_AUDIT_HMAC_SECRET (>= 32 chars) is required for tamper-evident audit logging"
    );
  }
  return secret;
}

export function signAuditRecord(
  input: AuditHashInput,
  hmacSecret: string = getAuditHmacSecret()
): SignedAuditHashes {
  const canonicalPayload = canonicalJson({
    tenantId: input.tenantId,
    sequenceNum: input.sequenceNum,
    prevHash: input.prevHash,
    runId: input.runId,
    actorType: input.actorType,
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    action: input.action,
    objectType: input.objectType,
    objectId: input.objectId,
    ipAddress: input.ipAddress,
    metadata: input.metadata,
    createdAtIso: input.createdAtIso,
  });

  const payloadHash = crypto
    .createHash("sha256")
    .update(canonicalPayload, "utf8")
    .digest("hex");

  const hmacSignature = crypto
    .createHmac("sha256", hmacSecret)
    .update(`${input.tenantId}:${input.sequenceNum}:${input.prevHash}:${payloadHash}`, "utf8")
    .digest("hex");

  return { payloadHash, hmacSignature };
}

export interface StoredAuditEntry extends AuditHashInput {
  payloadHash: string;
  hmacSignature: string;
}

export interface AuditVerificationResult {
  valid: boolean;
  checkedCount: number;
  latestSequence: number;
  latestHash: string;
  brokenAtSequence: number | null;
  reason: string | null;
}

/**
 * Verifies an ordered array of audit records for a single tenant.
 * Detects deleted rows (sequence gaps), modified fields (payloadHash mismatch),
 * broken chain links (prevHash mismatch), or forged records (HMAC failure).
 */
export function verifyAuditChain(
  entries: StoredAuditEntry[],
  hmacSecret: string = getAuditHmacSecret()
): AuditVerificationResult {
  if (entries.length === 0) {
    return {
      valid: true,
      checkedCount: 0,
      latestSequence: 0,
      latestHash: GENESIS_AUDIT_HASH,
      brokenAtSequence: null,
      reason: null,
    };
  }

  let expectedPrevHash = GENESIS_AUDIT_HASH;
  let expectedSequence = 1;

  for (const entry of entries) {
    if (entry.sequenceNum !== expectedSequence) {
      return {
        valid: false,
        checkedCount: expectedSequence - 1,
        latestSequence: entry.sequenceNum,
        latestHash: entry.payloadHash,
        brokenAtSequence: entry.sequenceNum,
        reason: `Sequence discontinuity: expected ${expectedSequence}, got ${entry.sequenceNum}`,
      };
    }

    if (entry.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        checkedCount: expectedSequence - 1,
        latestSequence: entry.sequenceNum,
        latestHash: entry.payloadHash,
        brokenAtSequence: entry.sequenceNum,
        reason: `Chain link broken at sequence ${entry.sequenceNum}: prevHash mismatch`,
      };
    }

    const expected = signAuditRecord(entry, hmacSecret);
    const actualPayloadBuf = Buffer.from(entry.payloadHash, "hex");
    const expectedPayloadBuf = Buffer.from(expected.payloadHash, "hex");

    if (
      actualPayloadBuf.length !== expectedPayloadBuf.length ||
      !crypto.timingSafeEqual(actualPayloadBuf, expectedPayloadBuf)
    ) {
      return {
        valid: false,
        checkedCount: expectedSequence - 1,
        latestSequence: entry.sequenceNum,
        latestHash: entry.payloadHash,
        brokenAtSequence: entry.sequenceNum,
        reason: `Payload tampering detected at sequence ${entry.sequenceNum}`,
      };
    }

    const actualSigBuf = Buffer.from(entry.hmacSignature, "hex");
    const expectedSigBuf = Buffer.from(expected.hmacSignature, "hex");

    if (
      actualSigBuf.length !== expectedSigBuf.length ||
      !crypto.timingSafeEqual(actualSigBuf, expectedSigBuf)
    ) {
      return {
        valid: false,
        checkedCount: expectedSequence - 1,
        latestSequence: entry.sequenceNum,
        latestHash: entry.payloadHash,
        brokenAtSequence: entry.sequenceNum,
        reason: `HMAC signature invalid at sequence ${entry.sequenceNum}`,
      };
    }

    expectedPrevHash = entry.payloadHash;
    expectedSequence += 1;
  }

  const last = entries[entries.length - 1]!;
  return {
    valid: true,
    checkedCount: entries.length,
    latestSequence: last.sequenceNum,
    latestHash: last.payloadHash,
    brokenAtSequence: null,
    reason: null,
  };
}
