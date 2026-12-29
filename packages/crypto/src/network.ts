import net from "node:net";

function normalizeIp(rawIp: string): string {
  const trimmed = rawIp.trim().split(",")[0]?.trim() ?? "";
  if (trimmed.startsWith("::ffff:")) {
    return trimmed.slice(7);
  }
  if (trimmed === "::1") {
    return "127.0.0.1";
  }
  return trimmed;
}

function ipv4ToUint32(ip: string): number | null {
  if (net.isIPv4(ip) === false) return null;
  const parts = ip.split(".").map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return (
    ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
  );
}

function ipv6ToBigInt(ip: string): bigint | null {
  if (net.isIPv6(ip) === false) return null;
  const [head = "", tail = ""] = ip.split("::");
  const hasDoubleColon = ip.includes("::");
  const headParts = head ? head.split(":") : [];
  const tailParts = tail ? tail.split(":") : [];

  const expandedTail: string[] = [];
  for (const part of tailParts) {
    if (part.includes(".")) {
      const v4 = ipv4ToUint32(part);
      if (v4 === null) return null;
      expandedTail.push(((v4 >>> 16) & 0xffff).toString(16));
      expandedTail.push((v4 & 0xffff).toString(16));
    } else {
      expandedTail.push(part);
    }
  }

  const missing = hasDoubleColon ? 8 - (headParts.length + expandedTail.length) : 0;
  if (missing < 0) return null;
  const groups = [
    ...headParts,
    ...Array.from({ length: missing }, () => "0"),
    ...expandedTail,
  ];
  if (groups.length !== 8) return null;

  let result = 0n;
  for (const g of groups) {
    const val = parseInt(g || "0", 16);
    if (!Number.isInteger(val) || val < 0 || val > 0xffff) return null;
    result = (result << 16n) | BigInt(val);
  }
  return result;
}

export function matchCidr(clientIpRaw: string, cidrEntryRaw: string): boolean {
  const clientIp = normalizeIp(clientIpRaw);
  const entry = cidrEntryRaw.trim();
  if (!entry) return false;

  const [networkRaw, prefixRaw] = entry.split("/");
  if (!networkRaw) return false;
  const network = normalizeIp(networkRaw);

  const clientV4 = ipv4ToUint32(clientIp);
  const netV4 = ipv4ToUint32(network);
  if (clientV4 !== null && netV4 !== null) {
    const prefix = prefixRaw === undefined ? 32 : Number(prefixRaw);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return false;
    if (prefix === 0) return true;
    const mask = (0xffffffff << (32 - prefix)) >>> 0;
    return (clientV4 & mask) === (netV4 & mask);
  }

  const clientV6 = ipv6ToBigInt(clientIp);
  const netV6 = ipv6ToBigInt(network);
  if (clientV6 !== null && netV6 !== null) {
    const prefix = prefixRaw === undefined ? 128 : Number(prefixRaw);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 128) return false;
    if (prefix === 0) return true;
    const shift = BigInt(128 - prefix);
    return (clientV6 >> shift) === (netV6 >> shift);
  }

  return false;
}

/**
 * Evaluates tenant IP allowlist rules.
 * When allowlist is empty, all IPs are permitted.
 */
export function isIpAllowed(clientIp: string, allowlist: string[] | null | undefined): boolean {
  if (!allowlist || allowlist.length === 0) {
    return true;
  }
  return allowlist.some((cidr) => matchCidr(clientIp, cidr));
}
