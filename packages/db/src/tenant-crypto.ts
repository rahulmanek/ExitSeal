import { eq } from "drizzle-orm";
import {
  createDefaultKmsProvider,
  decryptTenantPayload,
  encryptTenantPayload,
  generateWrappedTenantDek,
  type KmsProvider,
} from "@exitseal/crypto";
import { adminUsers, integrations, tenants } from "./schema";
import type { OffboardDb } from "./client";

export async function unwrapTenantDek(
  db: OffboardDb,
  tenantId: string,
  kms: KmsProvider = createDefaultKmsProvider()
): Promise<{ dek: Buffer; keyVersion: number }> {
  const [tenant] = await db
    .select({
      dekEncrypted: tenants.dekEncrypted,
      dekKeyVersion: tenants.dekKeyVersion,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  if (!tenant) {
    throw new Error(`Tenant not found: ${tenantId}`);
  }

  const dek = await kms.unwrapKey(tenant.dekEncrypted, tenantId);
  return { dek, keyVersion: tenant.dekKeyVersion };
}

export async function encryptIntegrationCredentials(
  db: OffboardDb,
  tenantId: string,
  credentials: Record<string, unknown>,
  kms?: KmsProvider
): Promise<{ ciphertext: string; keyVersion: number }> {
  const { dek, keyVersion } = await unwrapTenantDek(db, tenantId, kms);
  const ciphertext = encryptTenantPayload(
    dek,
    tenantId,
    "integration-credentials",
    JSON.stringify(credentials),
    keyVersion
  );
  return { ciphertext, keyVersion };
}

export async function decryptIntegrationCredentials<T = Record<string, unknown>>(
  db: OffboardDb,
  tenantId: string,
  ciphertext: string,
  kms?: KmsProvider
): Promise<T> {
  const { dek } = await unwrapTenantDek(db, tenantId, kms);
  const plaintext = decryptTenantPayload(
    dek,
    tenantId,
    "integration-credentials",
    ciphertext
  );
  return JSON.parse(plaintext) as T;
}

/**
 * Rotates a tenant's Data Encryption Key (DEK) and re-encrypts all integration credentials
 * and admin TOTP secrets in a single atomic database transaction.
 */
export async function rotateTenantEncryptionKey(
  db: OffboardDb,
  tenantId: string,
  kms: KmsProvider = createDefaultKmsProvider()
): Promise<{ newKeyVersion: number; reencryptedIntegrations: number; reencryptedTotp: number }> {
  return db.transaction(async (tx) => {
    const [tenant] = await tx
      .select()
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (!tenant) {
      throw new Error(`Tenant not found: ${tenantId}`);
    }

    const oldDek = await kms.unwrapKey(tenant.dekEncrypted, tenantId);
    const { dek: newDek, wrappedDek } = await generateWrappedTenantDek(tenantId, kms);
    const newKeyVersion = tenant.dekKeyVersion + 1;

    const tenantIntegrations = await tx
      .select()
      .from(integrations)
      .where(eq(integrations.tenantId, tenantId));

    let reencryptedIntegrations = 0;
    for (const item of tenantIntegrations) {
      if (!item.credentialsEncrypted) continue;
      const plaintext = decryptTenantPayload(
        oldDek,
        tenantId,
        "integration-credentials",
        item.credentialsEncrypted
      );
      const reencrypted = encryptTenantPayload(
        newDek,
        tenantId,
        "integration-credentials",
        plaintext,
        newKeyVersion
      );
      await tx
        .update(integrations)
        .set({
          credentialsEncrypted: reencrypted,
          credentialsKeyVersion: newKeyVersion,
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, item.id));
      reencryptedIntegrations += 1;
    }

    const tenantAdmins = await tx
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.tenantId, tenantId));

    let reencryptedTotp = 0;
    for (const admin of tenantAdmins) {
      if (!admin.totpSecretEncrypted) continue;
      const plaintext = decryptTenantPayload(
        oldDek,
        tenantId,
        "admin-totp-secret",
        admin.totpSecretEncrypted
      );
      const reencrypted = encryptTenantPayload(
        newDek,
        tenantId,
        "admin-totp-secret",
        plaintext,
        newKeyVersion
      );
      await tx
        .update(adminUsers)
        .set({
          totpSecretEncrypted: reencrypted,
          updatedAt: new Date(),
        })
        .where(eq(adminUsers.id, admin.id));
      reencryptedTotp += 1;
    }

    await tx
      .update(tenants)
      .set({
        dekEncrypted: wrappedDek,
        dekKeyVersion: newKeyVersion,
        updatedAt: new Date(),
      })
      .where(eq(tenants.id, tenantId));

    return { newKeyVersion, reencryptedIntegrations, reencryptedTotp };
  });
}
