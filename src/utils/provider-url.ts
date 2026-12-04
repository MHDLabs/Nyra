export function isOpenRouterUrl(baseUrl: unknown): boolean {
  if (!baseUrl) return false;
  return String(baseUrl).toLowerCase().indexOf("openrouter.ai") !== -1;
}

function parseIpv4(value: string): number[] | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part) || part.length > 3) return null;
    const n = Number(part);
    if (n > 255) return null;
    bytes.push(n);
  }
  return bytes;
}

function isPublicIpv4(bytes: number[]): boolean {
  const [a, b] = bytes;
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 2 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || b === 51)) ||
    (a === 203 && b === 0)
  );
}

function parseIpv6(value: string): number[] | null {
  // Expand :: compression and an embedded dotted IPv4 tail into 8 groups.
  let head: string[] = [];
  let tail: string[] = [];
  const compressed = value.split("::");
  if (compressed.length > 2) return null;
  head = compressed[0] ? compressed[0].split(":") : [];
  tail = compressed.length === 2 && compressed[1] ? compressed[1].split(":") : [];
  const expandTail = (groups: string[]): number[] | null => {
    const out: number[] = [];
    for (const group of groups) {
      if (group.includes(".")) {
        const ipv4 = parseIpv4(group);
        if (!ipv4 || group !== groups[groups.length - 1]) return null;
        out.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
        out.push(parseInt(group, 16));
      }
    }
    return out;
  };
  const headGroups = expandTail(head);
  const tailGroups = expandTail(tail);
  if (!headGroups || !tailGroups) return null;
  if (compressed.length === 1) {
    if (headGroups.length !== 8) return null;
    return groupsToBytes(headGroups);
  }
  if (headGroups.length + tailGroups.length >= 8) return null;
  const groups = [...headGroups];
  while (groups.length + tailGroups.length < 8) groups.push(0);
  groups.push(...tailGroups);
  return groupsToBytes(groups);
}

function groupsToBytes(groups: number[]): number[] {
  const bytes: number[] = [];
  for (const group of groups) bytes.push((group >> 8) & 0xff, group & 0xff);
  return bytes;
}

function isPublicIpv6(bytes: number[]): boolean {
  if (bytes.every((b) => b === 0)) return false; // ::
  if (bytes.slice(0, 15).every((b) => b === 0) && bytes[15] === 1) return false; // ::1
  if (bytes[0] === 0xfc || bytes[0] === 0xfd) return false; // fc00::/7 unique-local
  if (bytes[0] === 0xfe) return false; // fe00::/8 reserved; includes fe80::/10 link-local
  if (bytes[0] === 0x01 && bytes[1] === 0x00) return false; // 100::/64 discard-only
  // IPv4-compatible ::a.b.c.d (deprecated): judge the embedded IPv4 address.
  if (bytes.slice(0, 12).every((b) => b === 0)) return isPublicIpv4(bytes.slice(12));
  // IPv4-mapped ::ffff:a.b.c.d
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isPublicIpv4(bytes.slice(12));
  }
  // Documentation 2001:db8::/32
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return false;
  // Teredo 2001::/32 embeds an (obfuscated) IPv4 address: never public here.
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return false;
  // Benchmarking 2001:2::/48 and ORCHID 2001:10::/28
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x02) return false;
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] >= 0x10 && bytes[3] <= 0x1f) return false;
  // 6to4 2002::/16: the next 32 bits are an embedded IPv4 address.
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return isPublicIpv4(bytes.slice(2, 6));
  // NAT64: 64:ff9b::/96 embeds IPv4; 64:ff9b:1::/48 is local-use only.
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    if (bytes[4] === 0x00 && bytes[5] === 0x01) return false;
    if (bytes.slice(4, 12).every((b) => b === 0)) return isPublicIpv4(bytes.slice(12));
    return false;
  }
  return true;
}

/**
 * True only for a syntactically valid, globally routable IP literal.
 * Accepts dotted IPv4 or an IPv6 literal without brackets. Anything else
 * (hostnames, malformed literals) returns false, so callers that must only
 * allow public destinations fail closed.
 */
export function isPublicIpAddress(value: unknown): boolean {
  if (typeof value !== "string" || !value) return false;
  const text = value.trim();
  if (text.includes(":")) {
    const bytes = parseIpv6(text);
    return bytes !== null && isPublicIpv6(bytes);
  }
  const bytes = parseIpv4(text);
  return bytes !== null && isPublicIpv4(bytes);
}
