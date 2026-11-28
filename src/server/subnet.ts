export interface Ipv4CidrRange {
  network: number;
  broadcast: number;
  prefix: number;
}

export function parseIpv4CidrRange(cidr: string): Ipv4CidrRange | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr.trim());
  if (!match) return null;
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])];
  const prefix = Number(match[5]);
  if (octets.some((o) => o < 0 || o > 255) || prefix < 8 || prefix > 30) return null;
  const ipInt = ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
  const mask = (0xffffffff << (32 - prefix)) >>> 0;
  const network = (ipInt & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  return { network, broadcast, prefix };
}

export function doIpv4CidrsOverlap(aCidr: string, bCidr: string): boolean {
  const a = parseIpv4CidrRange(aCidr);
  const b = parseIpv4CidrRange(bCidr);
  if (!a || !b) return false;
  return a.network <= b.broadcast && b.network <= a.broadcast;
}

export function areIpv4CidrsAdjacent(aCidr: string, bCidr: string): boolean {
  const a = parseIpv4CidrRange(aCidr);
  const b = parseIpv4CidrRange(bCidr);
  if (!a || !b) return false;
  if (doIpv4CidrsOverlap(aCidr, bCidr)) return false;
  return a.broadcast + 1 === b.network || b.broadcast + 1 === a.network;
}
