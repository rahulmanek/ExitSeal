import crypto from "node:crypto";
import QRCode from "qrcode";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";

  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }

  return output;
}

export function base32Decode(input: string): Buffer {
  const normalized = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const char of normalized) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) {
      throw new Error("Invalid Base32 character");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

export function generateTotpSecret(byteLength = 20): string {
  return base32Encode(crypto.randomBytes(byteLength));
}

export function computeTotpCode(
  secretBase32: string,
  timeStepCounter: number,
  digits = 6
): string {
  const key = base32Decode(secretBase32);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(timeStepCounter), 0);

  const hmac = crypto.createHmac("sha1", key).update(counterBuf).digest();
  const lastByte = hmac[hmac.length - 1] ?? 0;
  const offset = lastByte & 0x0f;

  const b0 = hmac[offset] ?? 0;
  const b1 = hmac[offset + 1] ?? 0;
  const b2 = hmac[offset + 2] ?? 0;
  const b3 = hmac[offset + 3] ?? 0;

  const binary =
    ((b0 & 0x7f) << 24) | ((b1 & 0xff) << 16) | ((b2 & 0xff) << 8) | (b3 & 0xff);

  const otp = binary % 10 ** digits;
  return otp.toString().padStart(digits, "0");
}

export interface TotpVerifyResult {
  valid: boolean;
  matchedStep: number | null;
}

/**
 * Verifies an RFC 6238 TOTP code with constant-time comparison and ±1 step drift tolerance.
 * Rejects codes for steps <= lastAcceptedStep when provided to prevent replay attacks.
 */
export function verifyTotpCode(
  secretBase32: string,
  code: string,
  options?: {
    nowMs?: number;
    periodSeconds?: number;
    window?: number;
    lastAcceptedStep?: number | null;
  }
): TotpVerifyResult {
  const cleanCode = code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(cleanCode)) {
    return { valid: false, matchedStep: null };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const period = options?.periodSeconds ?? 30;
  const window = options?.window ?? 1;
  const currentStep = Math.floor(nowMs / 1000 / period);
  const providedBuf = Buffer.from(cleanCode, "utf8");

  for (let delta = -window; delta <= window; delta++) {
    const candidateStep = currentStep + delta;
    if (
      options?.lastAcceptedStep !== null &&
      options?.lastAcceptedStep !== undefined &&
      candidateStep <= options.lastAcceptedStep
    ) {
      continue;
    }
    const expected = computeTotpCode(secretBase32, candidateStep);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf)
    ) {
      return { valid: true, matchedStep: candidateStep };
    }
  }

  return { valid: false, matchedStep: null };
}

export function buildOtpAuthUri(params: {
  secret: string;
  accountName: string;
  issuer?: string;
}): string {
  const issuer = params.issuer ?? "ExitSeal";
  const label = encodeURIComponent(`${issuer}:${params.accountName}`);
  const query = new URLSearchParams({
    secret: params.secret,
    issuer,
    algorithm: "SHA1",
    digits: "6",
    period: "30",
  });
  return `otpauth://totp/${label}?${query.toString()}`;
}

export async function renderOtpAuthQrDataUrl(otpAuthUri: string): Promise<string> {
  return QRCode.toDataURL(otpAuthUri, {
    width: 220,
    margin: 2,
    errorCorrectionLevel: "M",
  });
}

export function generateBackupCodes(count = 8): {
  plaintextCodes: string[];
  hashedCodes: string[];
} {
  const plaintextCodes: string[] = [];
  const hashedCodes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(4).toString("hex").toUpperCase();
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plaintextCodes.push(formatted);
    hashedCodes.push(hashBackupCode(formatted));
  }
  return { plaintextCodes, hashedCodes };
}

export function hashBackupCode(code: string): string {
  const normalized = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  return crypto.createHash("sha256").update(`backup:${normalized}`, "utf8").digest("hex");
}

export function consumeBackupCode(
  code: string,
  storedHashes: string[]
): { valid: boolean; remainingHashes: string[] } {
  const candidateHash = hashBackupCode(code);
  const candidateBuf = Buffer.from(candidateHash, "hex");

  let matchedIndex = -1;
  for (let i = 0; i < storedHashes.length; i++) {
    const stored = storedHashes[i];
    if (!stored) continue;
    const storedBuf = Buffer.from(stored, "hex");
    if (
      storedBuf.length === candidateBuf.length &&
      crypto.timingSafeEqual(storedBuf, candidateBuf)
    ) {
      matchedIndex = i;
      break;
    }
  }

  if (matchedIndex === -1) {
    return { valid: false, remainingHashes: storedHashes };
  }

  return {
    valid: true,
    remainingHashes: storedHashes.filter((_, idx) => idx !== matchedIndex),
  };
}
