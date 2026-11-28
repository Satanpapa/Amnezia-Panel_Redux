import crypto from 'node:crypto';
import net from 'node:net';
import type { Request } from 'express';
import type {
  GatewayGeo,
  GeoMetadataSource,
  GeoOriginRecord,
  PanelDatabase,
  ProtocolType,
} from '../shared/types.ts';

interface CountryMeta {
  name: string;
  city: string;
  lat: number;
  lon: number;
}

const COUNTRY_CENTROIDS: Record<string, CountryMeta> = {
  US: { name: 'United States', city: 'Ashburn', lat: 39.04, lon: -77.49 },
  DE: { name: 'Germany', city: 'Frankfurt', lat: 50.11, lon: 8.68 },
  NL: { name: 'Netherlands', city: 'Amsterdam', lat: 52.37, lon: 4.9 },
  FI: { name: 'Finland', city: 'Helsinki', lat: 60.17, lon: 24.94 },
  GB: { name: 'United Kingdom', city: 'London', lat: 51.51, lon: -0.13 },
  FR: { name: 'France', city: 'Paris', lat: 48.86, lon: 2.35 },
  RU: { name: 'Russia', city: 'Moscow', lat: 55.76, lon: 37.62 },
  UA: { name: 'Ukraine', city: 'Kyiv', lat: 50.45, lon: 30.52 },
  KZ: { name: 'Kazakhstan', city: 'Almaty', lat: 43.24, lon: 76.89 },
  BY: { name: 'Belarus', city: 'Minsk', lat: 53.9, lon: 27.57 },
  PL: { name: 'Poland', city: 'Warsaw', lat: 52.23, lon: 21.01 },
  SE: { name: 'Sweden', city: 'Stockholm', lat: 59.33, lon: 18.07 },
  NO: { name: 'Norway', city: 'Oslo', lat: 59.91, lon: 10.75 },
  CH: { name: 'Switzerland', city: 'Zurich', lat: 47.37, lon: 8.54 },
  AT: { name: 'Austria', city: 'Vienna', lat: 48.21, lon: 16.37 },
  CZ: { name: 'Czechia', city: 'Prague', lat: 50.08, lon: 14.44 },
  TR: { name: 'Turkey', city: 'Istanbul', lat: 41.01, lon: 28.98 },
  AE: { name: 'UAE', city: 'Dubai', lat: 25.2, lon: 55.27 },
  SG: { name: 'Singapore', city: 'Singapore', lat: 1.35, lon: 103.82 },
  JP: { name: 'Japan', city: 'Tokyo', lat: 35.68, lon: 139.69 },
  KR: { name: 'South Korea', city: 'Seoul', lat: 37.57, lon: 126.98 },
  CA: { name: 'Canada', city: 'Toronto', lat: 43.65, lon: -79.38 },
  AU: { name: 'Australia', city: 'Sydney', lat: -33.87, lon: 151.21 },
  BR: { name: 'Brazil', city: 'Sao Paulo', lat: -23.55, lon: -46.63 },
  IN: { name: 'India', city: 'Mumbai', lat: 19.08, lon: 72.88 },
  ID: { name: 'Indonesia', city: 'Jakarta', lat: -6.21, lon: 106.85 },
  HK: { name: 'Hong Kong', city: 'Hong Kong', lat: 22.32, lon: 114.17 },
  TW: { name: 'Taiwan', city: 'Taipei', lat: 25.03, lon: 121.57 },
  IL: { name: 'Israel', city: 'Tel Aviv', lat: 32.09, lon: 34.78 },
  IT: { name: 'Italy', city: 'Milan', lat: 45.46, lon: 9.19 },
  ES: { name: 'Spain', city: 'Madrid', lat: 40.42, lon: -3.7 },
  PT: { name: 'Portugal', city: 'Lisbon', lat: 38.72, lon: -9.14 },
  IE: { name: 'Ireland', city: 'Dublin', lat: 53.35, lon: -6.26 },
  BE: { name: 'Belgium', city: 'St. Ghislain', lat: 50.45, lon: 3.82 },
  RO: { name: 'Romania', city: 'Bucharest', lat: 44.43, lon: 26.1 },
  BG: { name: 'Bulgaria', city: 'Sofia', lat: 42.7, lon: 23.32 },
  LT: { name: 'Lithuania', city: 'Vilnius', lat: 54.69, lon: 25.28 },
  LV: { name: 'Latvia', city: 'Riga', lat: 56.95, lon: 24.11 },
  EE: { name: 'Estonia', city: 'Tallinn', lat: 59.44, lon: 24.75 },
  GE: { name: 'Georgia', city: 'Tbilisi', lat: 41.72, lon: 44.83 },
  AM: { name: 'Armenia', city: 'Yerevan', lat: 40.18, lon: 44.51 },
  UZ: { name: 'Uzbekistan', city: 'Tashkent', lat: 41.3, lon: 69.24 },
  AZ: { name: 'Azerbaijan', city: 'Baku', lat: 40.41, lon: 49.87 },
  MD: { name: 'Moldova', city: 'Chisinau', lat: 47.01, lon: 28.86 },
  CN: { name: 'China', city: 'Shanghai', lat: 31.23, lon: 121.47 },
  VN: { name: 'Vietnam', city: 'Hanoi', lat: 21.03, lon: 105.85 },
  TH: { name: 'Thailand', city: 'Bangkok', lat: 13.76, lon: 100.5 },
  MY: { name: 'Malaysia', city: 'Kuala Lumpur', lat: 3.14, lon: 101.69 },
  PH: { name: 'Philippines', city: 'Manila', lat: 14.6, lon: 120.98 },
  MX: { name: 'Mexico', city: 'Mexico City', lat: 19.43, lon: -99.13 },
  AR: { name: 'Argentina', city: 'Buenos Aires', lat: -34.6, lon: -58.38 },
  CL: { name: 'Chile', city: 'Santiago', lat: -33.45, lon: -70.67 },
  CO: { name: 'Colombia', city: 'Bogota', lat: 4.71, lon: -74.07 },
  ZA: { name: 'South Africa', city: 'Johannesburg', lat: -26.2, lon: 28.05 },
  EG: { name: 'Egypt', city: 'Cairo', lat: 30.04, lon: 31.24 },
  SA: { name: 'Saudi Arabia', city: 'Riyadh', lat: 24.71, lon: 46.68 },
  QA: { name: 'Qatar', city: 'Doha', lat: 25.29, lon: 51.53 },
  DK: { name: 'Denmark', city: 'Copenhagen', lat: 55.68, lon: 12.57 },
  HU: { name: 'Hungary', city: 'Budapest', lat: 47.5, lon: 19.04 },
  GR: { name: 'Greece', city: 'Athens', lat: 37.98, lon: 23.73 },
  RS: { name: 'Serbia', city: 'Belgrade', lat: 44.79, lon: 20.45 },
};

const TIMEZONE_TO_COUNTRY: Record<string, string> = {
  'Europe/Moscow': 'RU',
  'Europe/Kaliningrad': 'RU',
  'Europe/Samara': 'RU',
  'Asia/Yekaterinburg': 'RU',
  'Asia/Novosibirsk': 'RU',
  'Asia/Vladivostok': 'RU',
  'Europe/Berlin': 'DE',
  'Europe/Amsterdam': 'NL',
  'Europe/Helsinki': 'FI',
  'Europe/London': 'GB',
  'Europe/Paris': 'FR',
  'Europe/Warsaw': 'PL',
  'Europe/Stockholm': 'SE',
  'Europe/Zurich': 'CH',
  'Europe/Vienna': 'AT',
  'Europe/Prague': 'CZ',
  'Europe/Istanbul': 'TR',
  'Europe/Brussels': 'BE',
  'Europe/Kyiv': 'UA',
  'Europe/Kiev': 'UA',
  'Asia/Almaty': 'KZ',
  'Asia/Tbilisi': 'GE',
  'Asia/Yerevan': 'AM',
  'Asia/Dubai': 'AE',
  'Asia/Singapore': 'SG',
  'Asia/Tokyo': 'JP',
  'Asia/Seoul': 'KR',
  'America/New_York': 'US',
  'America/Chicago': 'US',
  'America/Los_Angeles': 'US',
  'America/Toronto': 'CA',
  'Australia/Sydney': 'AU',
};

function sanitizeLabel(raw: string | undefined, maxLen = 48): string {
  if (!raw) return '';
  return raw
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

function readHeader(req: Request, name: string): string {
  const val = req.headers[name];
  if (typeof val === 'string') return val.split(',')[0].trim();
  if (Array.isArray(val) && val.length > 0) return String(val[0]).trim();
  return '';
}

function parseCoordPair(raw: string): { lat: number; lon: number } | null {
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 2) return null;
  const [lat, lon] = parts;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  if (lat === 0 && lon === 0) return null;
  return { lat: Number(lat.toFixed(3)), lon: Number(lon.toFixed(3)) };
}

function extractClientIp(req: Request): string {
  const xff = readHeader(req, 'x-forwarded-for');
  const raw = xff || req.ip || req.socket?.remoteAddress || '';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

export function maskClientIp(ip: string): string {
  const clean = ip.trim();
  if (!clean) return 'unknown';
  if (clean === '127.0.0.1' || clean === '::1') return '127.0.0.x (loopback)';
  if (net.isIPv4(clean)) {
    const parts = clean.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (net.isIPv6(clean)) {
    const hextets = clean.split(':').filter(Boolean).slice(0, 3);
    return `${hextets.join(':') || '::'}::/48`;
  }
  return 'masked';
}

function inferCountryFromPublicIp(ip: string): string | null {
  if (!net.isIPv4(ip)) return null;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4) return null;
  const [a, b] = parts;
  // Skip loopback/private/RFC1918/CGNAT
  if (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  ) {
    return null;
  }
  // Well-known public blocks (deterministic fallback when edge geo headers are omitted)
  if (a === 1 && b === 1) return 'AU';
  if (a === 8 && b === 8) return 'US';
  if (a === 34 || a === 35 || a === 104 || a === 172 || a === 198 || a === 199 || a === 204) return 'US';
  if (a === 46 || a === 62 || a === 77 || a === 78 || a === 79 || a === 80 || a === 85 || a === 88 || a === 91 || a === 195) return 'DE';
  if (a === 5 || a === 31 || a === 37 || a === 89 || a === 95 || a === 176 || a === 178 || a === 185 || a === 188) return 'NL';
  if (a === 51 || a === 81 || a === 82 || a === 86 || a === 90 || a === 92) return 'GB';
  if (a === 103 || a === 110 || a === 116 || a === 118 || a === 122 || a === 125 || a === 175 || a === 202 || a === 203) return 'SG';
  if (a === 126 || a === 133 || a === 153 || a === 210 || a === 219 || a === 220) return 'JP';
  if (a === 177 || a === 179 || a === 186 || a === 187 || a === 189 || a === 191 || a === 200 || a === 201) return 'BR';
  return 'US';
}

function inferCountryFromAcceptLanguage(header: string): string | null {
  if (!header) return null;
  const primary = header.split(',')[0].trim().split(';')[0].trim();
  const regionMatch = /[-_]([A-Za-z]{2})\b/.exec(primary);
  if (regionMatch) {
    const code = regionMatch[1].toUpperCase();
    if (COUNTRY_CENTROIDS[code]) return code;
  }
  const lang = primary.slice(0, 2).toLowerCase();
  const langMap: Record<string, string> = {
    ru: 'RU',
    de: 'DE',
    nl: 'NL',
    fi: 'FI',
    fr: 'FR',
    ja: 'JP',
    ko: 'KR',
    pl: 'PL',
    uk: 'UA',
    tr: 'TR',
    es: 'ES',
    it: 'IT',
    pt: 'BR',
    sv: 'SE',
    en: 'US',
  };
  return langMap[lang] || null;
}

function classifyUserAgent(uaRaw: string): string {
  const ua = uaRaw.toLowerCase();
  if (!ua) return 'Unknown';
  if (ua.includes('amnezia')) return 'AmneziaVPN';
  if (ua.includes('wireguard')) return 'WireGuard';
  if (ua.includes('openvpn')) return 'OpenVPN';
  if (ua.includes('curl')) return 'curl';
  if (ua.includes('edg/')) return 'Edge';
  if (ua.includes('chrome/') || ua.includes('chromium/')) return 'Chrome';
  if (ua.includes('firefox/')) return 'Firefox';
  if (ua.includes('safari/') && !ua.includes('chrome')) return 'Safari';
  if (ua.includes('node') || ua.includes('undici') || ua.includes('axios')) return 'API Client';
  return 'HTTP Client';
}

export function resolveGatewayGeo(publicHost: string): GatewayGeo {
  const regionEnv = (
    process.env.PANEL_GATEWAY_REGION ||
    process.env.CLOUD_RUN_REGION ||
    process.env.GOOGLE_CLOUD_REGION ||
    ''
  )
    .trim()
    .toLowerCase();

  const hostLower = publicHost.toLowerCase();
  let code = 'BE';
  let city = 'europe-west1 (BE)';

  if (regionEnv.includes('europe-west1') || hostLower.includes('europe-west1')) {
    code = 'BE';
    city = 'St. Ghislain · europe-west1';
  } else if (regionEnv.includes('europe-west3') || hostLower.includes('frankfurt') || hostLower.includes('.de')) {
    code = 'DE';
    city = 'Frankfurt';
  } else if (regionEnv.includes('europe-west4') || hostLower.includes('.nl')) {
    code = 'NL';
    city = 'Amsterdam';
  } else if (regionEnv.includes('europe-north1') || hostLower.includes('.fi')) {
    code = 'FI';
    city = 'Hamina';
  } else if (regionEnv.includes('us-')) {
    code = 'US';
    city = 'US Edge';
  } else if (regionEnv.includes('asia-')) {
    code = 'SG';
    city = 'Singapore';
  } else {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const tzCode = TIMEZONE_TO_COUNTRY[tz];
    if (tzCode && COUNTRY_CENTROIDS[tzCode]) {
      code = tzCode;
      city = COUNTRY_CENTROIDS[tzCode].city;
    } else {
      code = 'DE';
      city = 'Frankfurt (VPS)';
    }
  }

  const centroid = COUNTRY_CENTROIDS[code] || COUNTRY_CENTROIDS.DE;
  return {
    countryCode: code,
    city,
    lat: centroid.lat,
    lon: centroid.lon,
    label: sanitizeLabel(publicHost, 48) || city,
  };
}

export interface ExtractedGeoMetadata {
  countryCode: string;
  countryName: string;
  city: string;
  lat: number;
  lon: number;
  maskedIp: string;
  metadataSource: GeoMetadataSource;
  headerDetected: string;
  userAgentFamily: string;
}

export function extractRequestGeoMetadata(req: Request): ExtractedGeoMetadata {
  const rawIp = extractClientIp(req);
  const maskedIp = maskClientIp(rawIp);
  const userAgentFamily = classifyUserAgent(readHeader(req, 'user-agent'));

  // 1. Explicit edge / proxy geo headers (Google Cloud / App Engine / Cloudflare / Vercel / custom CDN)
  const edgeCandidates: Array<{ header: string; val: string }> = [
    { header: 'x-appengine-country', val: readHeader(req, 'x-appengine-country') },
    { header: 'cf-ipcountry', val: readHeader(req, 'cf-ipcountry') },
    { header: 'x-vercel-ip-country', val: readHeader(req, 'x-vercel-ip-country') },
    { header: 'x-country-code', val: readHeader(req, 'x-country-code') },
    { header: 'x-geo-country', val: readHeader(req, 'x-geo-country') },
  ];

  for (const cand of edgeCandidates) {
    const code = cand.val.toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && code !== 'ZZ' && code !== 'XX' && code !== 'T1') {
      const centroid = COUNTRY_CENTROIDS[code];
      const cityHeader =
        sanitizeLabel(readHeader(req, 'x-appengine-city'), 40) ||
        sanitizeLabel(readHeader(req, 'cf-ipcity'), 40) ||
        sanitizeLabel(readHeader(req, 'x-vercel-ip-city'), 40) ||
        sanitizeLabel(readHeader(req, 'x-geo-city'), 40);

      let lat = centroid?.lat ?? 50.11;
      let lon = centroid?.lon ?? 8.68;

      const appEngineLatLon = parseCoordPair(readHeader(req, 'x-appengine-citylatlong'));
      const cfLat = Number(readHeader(req, 'cf-iplatitude') || readHeader(req, 'x-vercel-ip-latitude'));
      const cfLon = Number(readHeader(req, 'cf-iplongitude') || readHeader(req, 'x-vercel-ip-longitude'));

      if (appEngineLatLon) {
        lat = appEngineLatLon.lat;
        lon = appEngineLatLon.lon;
      } else if (
        Number.isFinite(cfLat) &&
        Number.isFinite(cfLon) &&
        cfLat >= -90 &&
        cfLat <= 90 &&
        cfLon >= -180 &&
        cfLon <= 180 &&
        (cfLat !== 0 || cfLon !== 0)
      ) {
        lat = Number(cfLat.toFixed(3));
        lon = Number(cfLon.toFixed(3));
      }

      return {
        countryCode: code,
        countryName: centroid?.name || code,
        city: cityHeader || centroid?.city || code,
        lat,
        lon,
        maskedIp,
        metadataSource: 'edge-geo',
        headerDetected: cand.header,
        userAgentFamily,
      };
    }
  }

  // 2. Public IPv4 prefix estimation when edge geo headers are absent
  const ipCountry = inferCountryFromPublicIp(rawIp);
  if (ipCountry && COUNTRY_CENTROIDS[ipCountry]) {
    const centroid = COUNTRY_CENTROIDS[ipCountry];
    return {
      countryCode: ipCountry,
      countryName: centroid.name,
      city: centroid.city,
      lat: centroid.lat,
      lon: centroid.lon,
      maskedIp,
      metadataSource: 'ip-prefix',
      headerDetected: readHeader(req, 'x-forwarded-for') ? 'x-forwarded-for' : 'req.ip',
      userAgentFamily,
    };
  }

  // 3. Accept-Language locale subtag metadata when request arrives over local/internal proxy
  const langCountry = inferCountryFromAcceptLanguage(readHeader(req, 'accept-language'));
  if (langCountry && COUNTRY_CENTROIDS[langCountry]) {
    const centroid = COUNTRY_CENTROIDS[langCountry];
    return {
      countryCode: langCountry,
      countryName: centroid.name,
      city: centroid.city,
      lat: centroid.lat,
      lon: centroid.lon,
      maskedIp,
      metadataSource: 'accept-language',
      headerDetected: 'accept-language',
      userAgentFamily,
    };
  }

  // 4. Direct socket / server timezone fallback
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const tzCode = TIMEZONE_TO_COUNTRY[tz] || 'DE';
  const centroid = COUNTRY_CENTROIDS[tzCode] || COUNTRY_CENTROIDS.DE;
  return {
    countryCode: tzCode,
    countryName: centroid.name,
    city: centroid.city,
    lat: centroid.lat,
    lon: centroid.lon,
    maskedIp,
    metadataSource: 'direct-socket',
    headerDetected: 'socket',
    userAgentFamily,
  };
}

export function recordRequestGeoMetadata(
  db: PanelDatabase,
  req: Request,
  opts?: {
    clientName?: string;
    protocol?: ProtocolType;
    trafficBytes?: number;
    throttleSameKeyMs?: number;
  },
): boolean {
  const extracted = extractRequestGeoMetadata(req);
  const key = `${extracted.countryCode}:${extracted.city.toLowerCase()}:${extracted.metadataSource}`;
  const nowIso = new Date().toISOString();
  const nowMs = Date.now();

  let existing = db.geoOrigins.find(
    (g) => `${g.countryCode}:${g.city.toLowerCase()}:${g.metadataSource}` === key,
  );

  if (existing) {
    if (
      opts?.throttleSameKeyMs &&
      nowMs - new Date(existing.lastSeenAt).getTime() < opts.throttleSameKeyMs
    ) {
      return false;
    }
    existing.requestCount += 1;
    existing.lastSeenAt = nowIso;
    existing.maskedIp = extracted.maskedIp;
    existing.headerDetected = extracted.headerDetected;
    existing.userAgentFamily = extracted.userAgentFamily;
    if (opts?.trafficBytes && opts.trafficBytes > 0) {
      existing.trafficBytes = Math.max(existing.trafficBytes, opts.trafficBytes);
    }
    if (opts?.clientName && !existing.clientNames.includes(opts.clientName)) {
      existing.clientNames = [opts.clientName, ...existing.clientNames].slice(0, 4);
    }
    if (opts?.protocol && !existing.protocols.includes(opts.protocol)) {
      existing.protocols = [...existing.protocols, opts.protocol].slice(0, 4);
    }
  } else {
    existing = {
      id: `geo-${crypto.randomUUID().slice(0, 8)}`,
      countryCode: extracted.countryCode,
      countryName: extracted.countryName,
      city: extracted.city,
      lat: extracted.lat,
      lon: extracted.lon,
      maskedIp: extracted.maskedIp,
      metadataSource: extracted.metadataSource,
      headerDetected: extracted.headerDetected,
      requestCount: 1,
      trafficBytes: opts?.trafficBytes && opts.trafficBytes > 0 ? opts.trafficBytes : 0,
      clientNames: opts?.clientName ? [opts.clientName] : [],
      protocols: opts?.protocol ? [opts.protocol] : [],
      userAgentFamily: extracted.userAgentFamily,
      lastSeenAt: nowIso,
    };
    db.geoOrigins.unshift(existing);
  }

  db.geoOrigins.sort((a, b) => new Date(b.lastSeenAt).getTime() - new Date(a.lastSeenAt).getTime());
  if (db.geoOrigins.length > 48) {
    db.geoOrigins.length = 48;
  }
  return true;
}
