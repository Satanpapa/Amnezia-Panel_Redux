import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AwgParams, ProtocolContainer, VpnClient } from '../shared/types.ts';

export interface WireGuardKeyPair {
  privateKey: string;
  publicKey: string;
}

export function generateX25519KeyPair(): WireGuardKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pubDer = publicKey.export({ type: 'spki', format: 'der' });
  const privDer = privateKey.export({ type: 'pkcs8', format: 'der' });
  // X25519 SPKI is 44 bytes (12-byte header + 32-byte raw public key)
  const rawPub = pubDer.subarray(pubDer.length - 32);
  // X25519 PKCS8 is 48 bytes (16-byte header + 32-byte raw private key)
  const rawPriv = privDer.subarray(privDer.length - 32);
  return {
    publicKey: rawPub.toString('base64'),
    privateKey: rawPriv.toString('base64'),
  };
}

export function generatePresharedKey(): string {
  return crypto.randomBytes(32).toString('base64');
}

export function generateSubscriptionToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function generateCloakUid(): string {
  return crypto.randomBytes(16).toString('base64');
}

export function generateHeaderProtectionKey(): string {
  return crypto.randomBytes(32).toString('base64');
}

export function isEncryptedEnvelope(value: string | undefined, prefix: 'ENC1' | 'HPK1' = 'ENC1'): boolean {
  return typeof value === 'string' && value.startsWith(`${prefix}:`);
}

let warnedInvalidMasterKey = false;

export function resolveMasterKey(dataDir?: string): { key: Buffer; source: 'env' | 'keyfile' } {
  const envHex = process.env.WIREGUARD_MASTER_KEY?.trim();
  if (envHex) {
    if (/^[0-9a-fA-F]{64}$/.test(envHex)) {
      return { key: Buffer.from(envHex, 'hex'), source: 'env' };
    }
    if (!warnedInvalidMasterKey) {
      warnedInvalidMasterKey = true;
      console.warn(
        '[security] WIREGUARD_MASTER_KEY is not 64 hex chars; deriving 32-byte AES-256 key via SHA-256.',
      );
    }
    return {
      key: crypto.createHash('sha256').update(envHex, 'utf8').digest(),
      source: 'env',
    };
  }

  const baseDir = dataDir || path.resolve(process.cwd(), process.env.PANEL_DATA_DIR || 'data');
  try {
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
    }
    const keyFile = path.join(baseDir, '.master.key');
    if (fs.existsSync(keyFile)) {
      const rawHex = fs.readFileSync(keyFile, 'utf8').trim();
      if (/^[0-9a-fA-F]{64}$/.test(rawHex)) {
        return { key: Buffer.from(rawHex, 'hex'), source: 'keyfile' };
      }
    }

    const generatedHex = crypto.randomBytes(32).toString('hex');
    const tmp = `${keyFile}.tmp`;
    fs.writeFileSync(tmp, `${generatedHex}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, keyFile);
    return { key: Buffer.from(generatedHex, 'hex'), source: 'keyfile' };
  } catch {
    return {
      key: crypto.createHash('sha256').update(baseDir, 'utf8').digest(),
      source: 'keyfile',
    };
  }
}

export function hasConfiguredMasterKey(dataDir?: string): boolean {
  const envHex = process.env.WIREGUARD_MASTER_KEY?.trim();
  if (envHex) return true;
  const baseDir = dataDir || path.resolve(process.cwd(), process.env.PANEL_DATA_DIR || 'data');
  const keyFile = path.join(baseDir, '.master.key');
  return fs.existsSync(keyFile);
}

export function computeMasterKeyFingerprint(masterKey: Buffer): string {
  return crypto.createHash('sha256').update(masterKey).digest('hex').slice(0, 12).toUpperCase();
}

export function writeRotatedMasterKeyFile(newHexKey: string, dataDir?: string): void {
  if (!/^[0-9a-fA-F]{64}$/.test(newHexKey)) {
    throw new Error('Master key must be exactly 64 hexadecimal characters.');
  }
  const baseDir = dataDir || path.resolve(process.cwd(), process.env.PANEL_DATA_DIR || 'data');
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true, mode: 0o700 });
  }
  const keyFile = path.join(baseDir, '.master.key');
  const tmp = `${keyFile}.tmp`;
  fs.writeFileSync(tmp, `${newHexKey.toLowerCase()}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, keyFile);
}

export function encryptBackupArchive(plaintextJson: string, passphrase: string): string {
  const cleanPass = passphrase.trim();
  if (cleanPass.length < 6) {
    throw new Error('Backup passphrase must be at least 6 characters.');
  }
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(cleanPass, salt, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('AMB1', 'utf8'));
  const compressed = zlib.deflateSync(Buffer.from(plaintextJson, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `AMB1:${salt.toString('base64url')}:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptBackupArchive(archiveText: string, passphrase: string): string {
  const cleanPass = passphrase.trim();
  if (cleanPass.length < 6) {
    throw new Error('Backup passphrase must be at least 6 characters.');
  }
  const trimmed = archiveText.trim();
  if (!trimmed.startsWith('AMB1:')) {
    throw new Error('Invalid backup format: expected AMB1 encrypted archive.');
  }
  const parts = trimmed.split(':');
  if (parts.length !== 5) {
    throw new Error('Malformed AMB1 backup envelope.');
  }
  const [, saltB64, ivB64, tagB64, dataB64] = parts;
  const salt = Buffer.from(saltB64, 'base64url');
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const data = Buffer.from(dataB64, 'base64url');
  const key = crypto.scryptSync(cleanPass, salt, 32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(Buffer.from('AMB1', 'utf8'));
  decipher.setAuthTag(tag);
  const compressed = Buffer.concat([decipher.update(data), decipher.final()]);
  return zlib.inflateSync(compressed).toString('utf8');
}

export function encryptSecretAtRest(
  plaintext: string,
  masterKey: Buffer,
  prefix: 'ENC1' | 'HPK1' = 'ENC1',
): string {
  if (!plaintext) return plaintext;
  if (isEncryptedEnvelope(plaintext, prefix)) return plaintext;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, iv);
  cipher.setAAD(Buffer.from(prefix, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${prefix}:${iv.toString('base64url')}:${tag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

export function decryptSecretAtRest(
  stored: string,
  masterKey: Buffer,
  expectedPrefix: 'ENC1' | 'HPK1' = 'ENC1',
): string {
  if (!stored) return stored;
  if (!stored.startsWith(`${expectedPrefix}:`)) {
    if (stored.startsWith('ENC1:') || stored.startsWith('HPK1:')) {
      throw new Error(`Envelope prefix mismatch: expected ${expectedPrefix}`);
    }
    return stored;
  }
  const parts = stored.split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted key envelope.');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const data = Buffer.from(dataB64, 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, iv);
  decipher.setAAD(Buffer.from(expectedPrefix, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function hashPassword(password: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, expectedHash: string, salt: string): boolean {
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expectedBuf);
}

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  return process.env.PANEL_SESSION_SECRET?.trim() || EPHEMERAL_SESSION_SECRET;
}

export function signSessionToken(username: string, sessionVersion = 1): string {
  const exp = Date.now() + 24 * 60 * 60 * 1000;
  const payload = Buffer.from(
    JSON.stringify({ u: username, exp, v: sessionVersion }),
    'utf8',
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(
  token: string,
  expectedSessionVersion?: number,
): { username: string; sessionVersion: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      u?: string;
      exp?: number;
      v?: number;
    };
    const tokenVersion = typeof parsed.v === 'number' ? parsed.v : 1;
    if (!parsed.u || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    if (expectedSessionVersion !== undefined && tokenVersion !== expectedSessionVersion) {
      return null;
    }
    return { username: parsed.u, sessionVersion: tokenVersion };
  } catch {
    return null;
  }
}

function parseHeaderRange(val: string): [number, number] | null {
  const trimmed = val.trim();
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (num < 5 || num > 2147483647) return null;
    return [num, num];
  }
  const rangeMatch = /^(\d+)-(\d+)$/.exec(trimmed);
  if (!rangeMatch) return null;
  const min = Number(rangeMatch[1]);
  const max = Number(rangeMatch[2]);
  if (min < 5 || max > 2147483647 || min >= max) return null;
  return [min, max];
}

function isSafeCpsSignature(val: string): boolean {
  if (!val) return true;
  if (val.length > 512) return false;
  if (/[\r\n]/.test(val)) return false;
  // Allow only AmneziaWG CPS tag syntax with positive sizes for r/rc/rd:
  // <b 0x...>, <r N>, <rc N>, <rd N>, <t>, <c>
  const tagRegex = /<(?:b 0x([0-9a-fA-F]+)|r (\d+)|rc (\d+)|rd (\d+)|t|c)>/g;
  let match: RegExpExecArray | null;
  let covered = '';
  while ((match = tagRegex.exec(val)) !== null) {
    if (match[1] !== undefined && (match[1].length % 2 !== 0 || match[1].length === 0)) {
      return false;
    }
    const countStr = match[2] ?? match[3] ?? match[4];
    if (countStr !== undefined && Number(countStr) < 1) {
      return false;
    }
    covered += match[0];
  }
  return covered.length === val.trim().length;
}

function isValidContentPaddingAddition(val: number | string | undefined): boolean {
  if (val === undefined || val === '') return true;
  if (typeof val === 'number') {
    return Number.isInteger(val) && val >= 0 && val <= 65535;
  }
  const trimmed = String(val).trim();
  if (!trimmed) return true;
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed);
    return n >= 0 && n <= 65535;
  }
  const rangeMatch = /^(\d+)-(\d+)$/.exec(trimmed);
  if (!rangeMatch) return false;
  const min = Number(rangeMatch[1]);
  const max = Number(rangeMatch[2]);
  return min >= 0 && max <= 65535 && min <= max;
}

export function validateAwgParams(params: AwgParams): string | null {
  if (params.Jc < 0 || params.Jc > 128) return 'Jc must be between 0 and 128.';
  if (params.Jmin < 0 || params.Jmax > 1280 || params.Jmin > params.Jmax) {
    return 'Jmin/Jmax must satisfy 0 <= Jmin <= Jmax <= 1280.';
  }
  if (params.S1 < 0 || params.S1 > 1132 || params.S2 < 0 || params.S2 > 1188) {
    return 'S1/S2 padding values are out of valid bounds.';
  }
  if (params.S1 + 56 === params.S2) {
    return 'AmneziaWG invariant violated: S1 + 56 must not equal S2.';
  }
  if (params.S3 < 0 || params.S3 > 1156) {
    return 'S3 must be between 0 and 1156.';
  }
  if (params.S4 < 0 || params.S4 > 32) {
    return 'S4 transport padding must be between 0 and 32 bytes.';
  }
  if (!isValidContentPaddingAddition(params.contentPaddingAddition)) {
    return 'ContentPaddingAddition must be 0..65535 or a valid min-max range.';
  }
  const headers = [params.H1, params.H2, params.H3, params.H4];
  const parsedRanges: Array<[number, number]> = [];
  for (const h of headers) {
    const range = parseHeaderRange(h);
    if (!range) {
      return `Invalid magic header "${h}". Use an integer or min-max range between 5 and 2147483647.`;
    }
    if (parsedRanges.some(([a, b]) => range[0] <= b && a <= range[1])) {
      return 'Magic headers H1-H4 values and numeric ranges must not overlap.';
    }
    parsedRanges.push(range);
  }
  const cpsList = [params.I1, params.I2, params.I3, params.I4, params.I5];
  const totalCpsLength = cpsList.reduce((sum, s) => sum + (s ? s.length : 0), 0);
  if (totalCpsLength > 3000) {
    return 'Combined CPS signatures I1-I5 length must not exceed 3000 characters.';
  }
  for (const cps of cpsList) {
    if (!isSafeCpsSignature(cps)) {
      return 'CPS signatures I1-I5 may only contain valid Amnezia tags (<b 0x...>, <r N>, <rc N>, <rd N>, <t>, <c>).';
    }
  }
  return null;
}

export function validateHpkConstraints(params: AwgParams | undefined, hasHpk: boolean): string | null {
  if (!hasHpk) return null;
  if (!params || params.protocolVersion !== '3.x') {
    return 'HeaderProtectionKey requires AmneziaWG 3.x and cannot be downgraded once provisioned.';
  }
  if (params.S1 < 12 || params.S2 < 12 || params.S3 < 12 || params.S4 < 12) {
    return 'HeaderProtectionKey requires S1, S2, S3, and S4 to each be at least 12 bytes.';
  }
  return null;
}

export function randomizeAwgParams(version: AwgParams['protocolVersion'] = '2.0'): AwgParams {
  const randInt = (min: number, max: number) => crypto.randomInt(min, max + 1);
  const s1 = randInt(15, 95);
  let s2 = randInt(15, 95);
  while (s1 + 56 === s2) {
    s2 = randInt(15, 95);
  }
  const makeRange = (base: number) => {
    const start = base + randInt(1000, 90000);
    const end = start + randInt(5000, 45000);
    return version === '1.5' ? String(start) : `${start}-${end}`;
  };
  const jmin = randInt(32, 64);
  const jmax = jmin + randInt(24, 96);
  const hexNonce = crypto.randomBytes(6).toString('hex');

  return {
    protocolVersion: version,
    Jc: randInt(4, 9),
    Jmin: jmin,
    Jmax: jmax,
    S1: s1,
    S2: s2,
    S3: version === '1.5' ? 0 : randInt(12, 48),
    S4: version === '1.5' ? 0 : version === '3.x' ? randInt(12, 24) : randInt(8, 24),
    H1: makeRange(100000000),
    H2: makeRange(300000000),
    H3: makeRange(600000000),
    H4: makeRange(900000000),
    I1: `<b 0x16030100${hexNonce}><t><r 48>`,
    I2: version === '3.x' ? `<b 0x474554202f><rc 12><r 24>` : `<r 32>`,
    I3: '',
    I4: '',
    I5: '',
    contentPaddingAddition: version === '3.x' ? 16 : 0,
    randomTrailers: version === '3.x',
    disableCookies: false,
  };
}

export function buildWgConfText(
  container: ProtocolContainer,
  client: VpnClient,
  publicHost: string,
): string {
  const ipv6Enabled = container.ipv6Enabled !== false;
  const hostOctet = client.assignedIp.split('.').pop() || '2';
  const addressLine = ipv6Enabled
    ? `${client.assignedIp}/32, fd00:10:8::${hostOctet}/128`
    : `${client.assignedIp}/32`;

  const lines: string[] = [
    '[Interface]',
    `PrivateKey = ${client.privateKey}`,
    `Address = ${addressLine}`,
    `DNS = ${container.dns1}, ${container.dns2}`,
    `MTU = ${container.mtu}`,
  ];

  if (container.type === 'amnezia-awg' && container.awgParams) {
    const p = container.awgParams;
    lines.push(
      `Jc = ${p.Jc}`,
      `Jmin = ${p.Jmin}`,
      `Jmax = ${p.Jmax}`,
      `S1 = ${p.S1}`,
      `S2 = ${p.S2}`,
    );
    if (p.protocolVersion !== '1.5') {
      lines.push(`S3 = ${p.S3}`, `S4 = ${p.S4}`);
    }
    lines.push(
      `H1 = ${p.H1}`,
      `H2 = ${p.H2}`,
      `H3 = ${p.H3}`,
      `H4 = ${p.H4}`,
    );
    if (p.I1) lines.push(`I1 = ${p.I1}`);
    if (p.I2) lines.push(`I2 = ${p.I2}`);
    if (p.I3) lines.push(`I3 = ${p.I3}`);
    if (p.I4) lines.push(`I4 = ${p.I4}`);
    if (p.I5) lines.push(`I5 = ${p.I5}`);
    if (p.protocolVersion === '3.x') {
      if (
        p.contentPaddingAddition !== undefined &&
        String(p.contentPaddingAddition).trim() !== '' &&
        String(p.contentPaddingAddition).trim() !== '0'
      ) {
        lines.push(`ContentPaddingAddition = ${p.contentPaddingAddition}`);
      }
      if (p.randomTrailers) lines.push('RandomTrailers = true');
      if (p.disableCookies) lines.push('DisableCookies = true');
      if (container.awgHeaderProtectionKey && !isEncryptedEnvelope(container.awgHeaderProtectionKey, 'HPK1')) {
        lines.push(`HeaderProtectionKey = ${container.awgHeaderProtectionKey}`);
      }
    }
  }

  const rawAllowed = (container.allowedIps?.trim() || '0.0.0.0/0, ::/0')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const filteredAllowed = ipv6Enabled
    ? rawAllowed
    : rawAllowed.filter((cidr) => !cidr.includes(':'));
  const allowedIps = (filteredAllowed.length > 0 ? filteredAllowed : ['0.0.0.0/0']).join(', ');
  const keepalive = container.persistentKeepalive ?? 25;

  lines.push(
    '',
    '[Peer]',
    `PublicKey = ${container.publicKey}`,
    `PresharedKey = ${client.presharedKey}`,
    `AllowedIPs = ${allowedIps}`,
    `Endpoint = ${publicHost}:${container.listenPort}`,
    ...(keepalive > 0 ? [`PersistentKeepalive = ${keepalive}`] : []),
    '',
  );

  return lines.join('\n');
}

export function buildServerWgConfText(
  container: ProtocolContainer,
  clients: VpnClient[],
): string {
  const [netIp, prefix = '24'] = container.subnet.split('/');
  const octets = netIp.split('.');
  const gatewayIp =
    octets.length === 4 ? `${octets[0]}.${octets[1]}.${octets[2]}.1/${prefix}` : '10.8.1.1/24';

  const lines: string[] = [
    '[Interface]',
    `PrivateKey = ${container.privateKey}`,
    `Address = ${gatewayIp}`,
    `ListenPort = ${container.listenPort}`,
    `MTU = ${container.mtu}`,
  ];

  if (container.type === 'amnezia-awg' && container.awgParams) {
    const p = container.awgParams;
    lines.push(
      `Jc = ${p.Jc}`,
      `Jmin = ${p.Jmin}`,
      `Jmax = ${p.Jmax}`,
      `S1 = ${p.S1}`,
      `S2 = ${p.S2}`,
    );
    if (p.protocolVersion !== '1.5') {
      lines.push(`S3 = ${p.S3}`, `S4 = ${p.S4}`);
    }
    lines.push(
      `H1 = ${p.H1}`,
      `H2 = ${p.H2}`,
      `H3 = ${p.H3}`,
      `H4 = ${p.H4}`,
    );
  }

  const now = Date.now();
  for (const client of clients) {
    if (client.containerId !== container.id) continue;
    if (!client.enabled) continue;
    if (client.expiresAt && new Date(client.expiresAt).getTime() <= now) continue;

    lines.push(
      '',
      `# ${client.name.replace(/[\r\n]/g, ' ')}`,
      '[Peer]',
      `PublicKey = ${client.publicKey}`,
      `PresharedKey = ${client.presharedKey}`,
      `AllowedIPs = ${client.assignedIp}/32`,
    );
  }

  lines.push('');
  return lines.join('\n');
}

export function buildOpenVpnConfText(
  container: ProtocolContainer,
  client: VpnClient,
  publicHost: string,
): string {
  const ovpn = container.openVpnParams;
  const cipher = ovpn?.cipher || 'AES-256-GCM';
  const cloakEnabled = container.type === 'openvpn-cloak' || Boolean(ovpn?.cloakEnabled);
  const remoteHost = cloakEnabled ? '127.0.0.1' : publicHost;
  const remotePort = cloakEnabled ? 1194 : container.listenPort;
  const proto = cloakEnabled ? 'tcp-client' : container.transport;

  return [
    `# Amnezia Panel Managed Profile (${client.name}) · Revision #${container.configRevision}`,
    'client',
    'dev tun',
    `proto ${proto}`,
    `remote ${remoteHost} ${remotePort}`,
    'resolv-retry infinite',
    'nobind',
    'persist-key',
    'persist-tun',
    'remote-cert-tls server',
    `cipher ${cipher}`,
    'auth SHA256',
    'verb 3',
    `dhcp-option DNS ${container.dns1}`,
    `dhcp-option DNS ${container.dns2}`,
    `# Assigned Tunnel IP: ${client.assignedIp}`,
    cloakEnabled && ovpn
      ? `# Cloak Transport: ${publicHost}:${ovpn.cloakPort} (SNI: ${ovpn.cloakServerName}, UID: ${client.cloakUid || ovpn.cloakAdminUid})`
      : '# Direct OpenVPN Transport',
    '<ca>',
    '-----BEGIN CERTIFICATE-----',
    Buffer.from(`AMNEZIA-CA-${container.id}-${container.publicKey.slice(0, 16)}`).toString('base64'),
    '-----END CERTIFICATE-----',
    '</ca>',
    '<cert>',
    '-----BEGIN CERTIFICATE-----',
    Buffer.from(`AMNEZIA-CLIENT-${client.id}-${client.publicKey.slice(0, 16)}`).toString('base64'),
    '-----END CERTIFICATE-----',
    '</cert>',
    '<key>',
    '-----BEGIN PRIVATE KEY-----',
    client.privateKey,
    '-----END PRIVATE KEY-----',
    '</key>',
    '',
  ].join('\n');
}

export function buildAmneziaJsonBundle(
  container: ProtocolContainer,
  client: VpnClient,
  publicHost: string,
  subUrl: string,
): Record<string, unknown> {
  if (container.type === 'amnezia-awg' || container.type === 'wireguard') {
    const isAwg = container.type === 'amnezia-awg';
    const rawConf = buildWgConfText(container, client, publicHost);
    const awg = container.awgParams;
    const ipv6Enabled = container.ipv6Enabled !== false;
    const rawAllowed = (container.allowedIps?.trim() || '0.0.0.0/0, ::/0')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const allowedList = ipv6Enabled
      ? rawAllowed
      : rawAllowed.filter((cidr) => !cidr.includes(':'));
    const keepalive = container.persistentKeepalive ?? 25;

    const lastConfig = {
      config: rawConf,
      hostName: publicHost,
      port: container.listenPort,
      client_ip: client.assignedIp,
      client_priv_key: client.privateKey,
      client_pub_key: client.publicKey,
      psk_key: client.presharedKey,
      server_pub_key: container.publicKey,
      mtu: String(container.mtu),
      persistent_keep_alive: String(keepalive),
      allowed_ips: allowedList.length > 0 ? allowedList : ['0.0.0.0/0'],
      ...(isAwg && awg
        ? {
            Jc: String(awg.Jc),
            Jmin: String(awg.Jmin),
            Jmax: String(awg.Jmax),
            S1: String(awg.S1),
            S2: String(awg.S2),
            S3: String(awg.S3),
            S4: String(awg.S4),
            H1: awg.H1,
            H2: awg.H2,
            H3: awg.H3,
            H4: awg.H4,
            I1: awg.I1,
            I2: awg.I2,
            I3: awg.I3,
            I4: awg.I4,
            I5: awg.I5,
            ...(awg.protocolVersion === '3.x'
              ? {
                  ...(awg.contentPaddingAddition ? { ContentPaddingAddition: String(awg.contentPaddingAddition) } : {}),
                  ...(awg.randomTrailers ? { RandomTrailers: 'true' } : {}),
                  ...(awg.disableCookies ? { DisableCookies: 'true' } : {}),
                }
              : {}),
          }
        : {}),
    };

    const containerKey = isAwg ? 'awg' : 'wireguard';
    return {
      containers: [
        {
          container: container.name,
          [containerKey]: {
            isThirdPartyConfig: false,
            last_config: JSON.stringify(lastConfig),
            port: String(container.listenPort),
            transport_proto: 'udp',
            ...(isAwg && awg ? { protocol_version: awg.protocolVersion } : {}),
          },
        },
      ],
      defaultContainer: container.name,
      description: `${container.name} · ${client.name} (rev ${container.configRevision})`,
      dns1: container.dns1,
      dns2: container.dns2,
      hostName: publicHost,
      api_endpoint: subUrl,
      config_version: container.configRevision,
    };
  }

  const ovpn = container.openVpnParams;
  const ovpnText = buildOpenVpnConfText(container, client, publicHost);
  const cloakEnabled = container.type === 'openvpn-cloak' || Boolean(ovpn?.cloakEnabled);

  return {
    containers: [
      {
        container: container.name,
        openvpn: {
          last_config: JSON.stringify({ config: ovpnText }),
          port: String(container.listenPort),
          transport_proto: container.transport,
        },
        ...(cloakEnabled && ovpn
          ? {
              cloak: {
                last_config: JSON.stringify({
                  Transport: 'direct',
                  ProxyMethod: 'openvpn',
                  EncryptionMethod: 'aes-gcm',
                  UID: client.cloakUid || ovpn.cloakAdminUid,
                  PublicKey: ovpn.cloakPublicKey,
                  ServerName: ovpn.cloakServerName,
                  NumConn: 4,
                  BrowserSig: 'chrome',
                  StreamTimeout: 300,
                  RemoteHost: publicHost,
                  RemotePort: String(ovpn.cloakPort),
                }),
                port: String(ovpn.cloakPort),
                transport_proto: 'tcp',
              },
            }
          : {}),
      },
    ],
    defaultContainer: container.name,
    description: `${container.name} · ${client.name} (rev ${container.configRevision})`,
    dns1: container.dns1,
    dns2: container.dns2,
    hostName: publicHost,
    api_endpoint: subUrl,
    config_version: container.configRevision,
  };
}

/**
 * Encodes a JSON config object into AmneziaVPN's Qt qCompress URI format:
 * vpn://<urlsafe-base64(4-byte-BE-uncompressed-length + zlib-deflate(utf8-json))>
 */
export function encodeAmneziaVpnUri(bundle: Record<string, unknown>): string {
  const jsonBytes = Buffer.from(JSON.stringify(bundle), 'utf8');
  const compressed = zlib.deflateSync(jsonBytes, { level: 9 });
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(jsonBytes.length, 0);
  const payload = Buffer.concat([header, compressed]);
  return `vpn://${payload.toString('base64url')}`;
}
