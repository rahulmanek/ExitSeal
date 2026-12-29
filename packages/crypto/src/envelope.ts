import crypto from "node:crypto";

export interface KmsProvider {
  readonly keyId: string;
  readonly version: number;
  wrapKey(plaintextDek: Buffer, aad: string): Promise<string>;
  unwrapKey(wrappedDek: string, aad: string): Promise<Buffer>;
}

/**
 * Parses a 32-byte key from hex (64 chars) or base64 (44 chars).
 */
export function parseMasterKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, "hex");
  }
  const b64 = Buffer.from(trimmed, "base64");
  if (b64.length === 32) {
    return b64;
  }
  throw new Error(
    "OFFBOARD_MASTER_KEK must be a 32-byte hex (64 chars) or base64 string"
  );
}

/**
 * Local/self-hosted KMS provider backed by OFFBOARD_MASTER_KEK (or rotated key ring).
 * Supports key versioning so historical tenant DEKs can still be unwrapped during rotation.
 */
export class EnvKmsProvider implements KmsProvider {
  public readonly keyId: string;
  public readonly version: number;
  private readonly keysByVersion: Map<string, Buffer>;

  constructor(
    masterKeyRaw: string,
    keyId = "local-kek-v1",
    version = 1,
    previousKeys: Array<{ keyId: string; rawKey: string }> = []
  ) {
    this.keyId = keyId;
    this.version = version;
    this.keysByVersion = new Map();
    this.keysByVersion.set(keyId, parseMasterKey(masterKeyRaw));
    for (const prev of previousKeys) {
      this.keysByVersion.set(prev.keyId, parseMasterKey(prev.rawKey));
    }
  }

  async wrapKey(plaintextDek: Buffer, aad: string): Promise<string> {
    if (plaintextDek.length !== 32) {
      throw new Error("DEK must be 32 bytes for AES-256-GCM");
    }
    const kek = this.keysByVersion.get(this.keyId);
    if (!kek) {
      throw new Error(`Missing master KEK for keyId=${this.keyId}`);
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", kek, iv);
    cipher.setAAD(Buffer.from(`dek-wrap:${aad}`, "utf8"));
    const encrypted = Buffer.concat([cipher.update(plaintextDek), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [
      `v${this.version}`,
      this.keyId,
      iv.toString("base64url"),
      tag.toString("base64url"),
      encrypted.toString("base64url"),
    ].join(":");
  }

  async unwrapKey(wrappedDek: string, aad: string): Promise<Buffer> {
    const parts = wrappedDek.split(":");
    if (parts.length !== 5) {
      throw new Error("Invalid wrapped DEK envelope format");
    }
    const [, keyId, ivB64, tagB64, cipherB64] = parts;
    if (!keyId || !ivB64 || !tagB64 || !cipherB64) {
      throw new Error("Malformed wrapped DEK envelope");
    }
    const kek = this.keysByVersion.get(keyId);
    if (!kek) {
      throw new Error(`Unknown KEK keyId=${keyId}`);
    }
    const iv = Buffer.from(ivB64, "base64url");
    const tag = Buffer.from(tagB64, "base64url");
    const ciphertext = Buffer.from(cipherB64, "base64url");
    const decipher = crypto.createDecipheriv("aes-256-gcm", kek, iv);
    decipher.setAAD(Buffer.from(`dek-wrap:${aad}`, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
}

export function createDefaultKmsProvider(): KmsProvider {
  const raw =
    process.env.EXITSEAL_MASTER_KEK ?? process.env.OFFBOARD_MASTER_KEK;
  if (!raw) {
    throw new Error(
      "EXITSEAL_MASTER_KEK environment variable is required for credential encryption"
    );
  }
  const previousKeys: Array<{ keyId: string; rawKey: string }> = [];
  const prevRaw =
    process.env.EXITSEAL_MASTER_KEK_PREVIOUS ??
    process.env.OFFBOARD_MASTER_KEK_PREVIOUS;
  if (prevRaw) {
    previousKeys.push({
      keyId:
        process.env.EXITSEAL_MASTER_KEK_PREVIOUS_ID ??
        process.env.OFFBOARD_MASTER_KEK_PREVIOUS_ID ??
        "local-kek-v0",
      rawKey: prevRaw,
    });
  }
  return new EnvKmsProvider(
    raw,
    process.env.EXITSEAL_MASTER_KEK_ID ??
      process.env.OFFBOARD_MASTER_KEK_ID ??
      "local-kek-v1",
    Number(
      process.env.EXITSEAL_MASTER_KEK_VERSION ??
        process.env.OFFBOARD_MASTER_KEK_VERSION ??
        1
    ),
    previousKeys
  );
}

export async function generateWrappedTenantDek(
  tenantId: string,
  kms: KmsProvider = createDefaultKmsProvider()
): Promise<{ dek: Buffer; wrappedDek: string; keyVersion: number }> {
  const dek = crypto.randomBytes(32);
  const wrappedDek = await kms.wrapKey(dek, tenantId);
  return { dek, wrappedDek, keyVersion: kms.version };
}

/**
 * Encrypts sensitive tenant payloads (OAuth tokens, API keys, TOTP secrets) with AES-256-GCM
 * and binds AAD to the tenantId + purpose so cross-tenant ciphertext transplantation fails authentication.
 */
export function encryptTenantPayload(
  dek: Buffer,
  tenantId: string,
  purpose: string,
  plaintext: string,
  keyVersion = 1
): string {
  if (dek.length !== 32) {
    throw new Error("Tenant DEK must be 32 bytes");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", dek, iv);
  cipher.setAAD(Buffer.from(`tenant:${tenantId}:purpose:${purpose}`, "utf8"));
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    `v${keyVersion}`,
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(":");
}

export function decryptTenantPayload(
  dek: Buffer,
  tenantId: string,
  purpose: string,
  envelope: string
): string {
  if (dek.length !== 32) {
    throw new Error("Tenant DEK must be 32 bytes");
  }
  const parts = envelope.split(":");
  if (parts.length !== 4) {
    throw new Error("Malformed encrypted payload envelope");
  }
  const [, ivB64, tagB64, cipherB64] = parts;
  if (!ivB64 || !tagB64 || !cipherB64) {
    throw new Error("Incomplete encrypted payload envelope");
  }
  const iv = Buffer.from(ivB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  const ciphertext = Buffer.from(cipherB64, "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", dek, iv);
  decipher.setAAD(Buffer.from(`tenant:${tenantId}:purpose:${purpose}`, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
    "utf8"
  );
}

export function maskSecretHint(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) {
    return "****";
  }
  return `****${trimmed.slice(-4)}`;
}
