import dns from "node:dns";
import net from "node:net";
import { AppError, Errors } from "@/lib/api/errors";

export type LookupAddress = { address: string; family: number };
export type LookupFn = (hostname: string) => Promise<LookupAddress[]>;

const defaultLookup: LookupFn = (hostname) =>
  dns.promises.lookup(hostname, { all: true, verbatim: true });

function isPublicIPv4(ip: string): boolean {
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b, c] = parts;
  if (a === 0) return false; // "this" network
  if (a === 10) return false; // private
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 127) return false; // loopback
  if (a === 169 && b === 254) return false; // link-local
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // reserved / docs
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // docs
  if (a === 203 && b === 0 && c === 113) return false; // docs
  if (a >= 224) return false; // multicast + reserved + broadcast
  return true;
}

function expandIPv6(ip: string): number[] | null {
  let address = ip;
  if (address.includes(".")) {
    const lastColon = address.lastIndexOf(":");
    if (lastColon === -1) return null;
    const v4Parts = address.slice(lastColon + 1).split(".").map((part) => Number(part));
    if (v4Parts.length !== 4 || v4Parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return null;
    }
    const high = ((v4Parts[0] << 8) | v4Parts[1]).toString(16);
    const low = ((v4Parts[2] << 8) | v4Parts[3]).toString(16);
    address = `${address.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 && head.length !== 8) return null;
  if (missing < 0) return null;
  const rawGroups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (rawGroups.length !== 8) return null;
  const groups = rawGroups.map((group) => (/^[0-9a-fA-F]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  if (groups.some((group) => !Number.isInteger(group) || group < 0 || group > 0xffff)) return null;
  return groups;
}

function isPublicIPv6(raw: string): boolean {
  let ip = raw.toLowerCase();
  const zoneIndex = ip.indexOf("%");
  if (zoneIndex !== -1) ip = ip.slice(0, zoneIndex);

  if (ip === "::" || ip === "::1") return false;

  // IPv4-mapped (::ffff:a.b.c.d) and NAT64 (64:ff9b::/96) are judged by the
  // embedded IPv4 address; other IPv4-compatible forms are blocked below.
  if (ip.startsWith("::ffff:") && net.isIP(ip.slice(7)) === 4) {
    return isPublicIPv4(ip.slice(7));
  }

  const groups = expandIPv6(ip);
  if (!groups) return false;

  const first = groups[0];
  if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return false; // deprecated site-local
  if ((first & 0xff00) === 0xff00) return false; // multicast
  if (first === 0x2001 && groups[1] === 0x0db8) return false; // documentation
  if (first === 0x0064 && groups[1] === 0xff9b) return false; // NAT64 prefix
  // Any address in ::/96 (IPv4-compatible, loopback forms) is not a public unicast target.
  if (groups.slice(0, 6).every((group) => group === 0)) return false;
  return true;
}

export function isPublicIpAddress(ip: string): boolean {
  const version = net.isIP(ip);
  if (version === 4) return isPublicIPv4(ip);
  if (version === 6) return isPublicIPv6(ip);
  return false;
}

function notAllowed(): AppError {
  return new AppError(400, "URL_NOT_ALLOWED", "Only public internet URLs can be imported.");
}

/**
 * Validates that a URL is safe to fetch server-side: http(s) only, no embedded
 * credentials, no localhost/internal hostnames, and every DNS answer must be a
 * public routable address. Returns the parsed URL.
 */
export type ResolvedPublicUrl = { url: URL; addresses: LookupAddress[] };

/**
 * Resolves and validates every address that may be used for an outbound
 * connection. Callers must pin the returned address to the socket connection;
 * validating DNS and resolving it again later would reintroduce DNS rebinding.
 */
export async function resolvePublicHttpUrl(
  rawUrl: string,
  deps: { lookup?: LookupFn } = {},
): Promise<ResolvedPublicUrl> {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw Errors.validation("Enter a valid URL.", [{ path: "url", message: "Invalid URL" }]);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") throw notAllowed();
  if (url.username || url.password) throw notAllowed();

  const hostname = url.hostname
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/\.$/, "");
  if (!hostname) throw notAllowed();

  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home.arpa")
  ) {
    throw notAllowed();
  }

  if (net.isIP(hostname)) {
    if (!isPublicIpAddress(hostname)) throw notAllowed();
    return { url, addresses: [{ address: hostname, family: net.isIP(hostname) }] };
  }

  const lookup = deps.lookup ?? defaultLookup;
  let addresses: LookupAddress[];
  try {
    addresses = await lookup(hostname);
  } catch {
    throw Errors.unprocessable("KNOWLEDGE_FETCH_FAILED", "The URL host could not be resolved.");
  }
  if (addresses.length === 0) {
    throw Errors.unprocessable("KNOWLEDGE_FETCH_FAILED", "The URL host could not be resolved.");
  }
  if (addresses.some((entry) => !isPublicIpAddress(entry.address))) throw notAllowed();

  return { url, addresses };
}

/** Validates a URL. Network callers should use resolvePublicHttpUrl and pin an address. */
export async function assertPublicHttpUrl(
  rawUrl: string,
  deps: { lookup?: LookupFn } = {},
): Promise<URL> {
  return (await resolvePublicHttpUrl(rawUrl, deps)).url;
}
