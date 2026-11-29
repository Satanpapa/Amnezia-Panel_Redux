import fs from 'node:fs';
import path from 'node:path';
import type {
  PanelDatabase,
  ProtocolContainer,
  ProtocolType,
  TrafficPoint,
  VpnClient,
} from '../shared/types.ts';
import {
  decryptSecretAtRest,
  encryptSecretAtRest,
  generateCloakUid,
  generatePresharedKey,
  generateSubscriptionToken,
  generateX25519KeyPair,
  hashPassword,
  hasConfiguredMasterKey,
  isEncryptedEnvelope,
  resolveMasterKey,
} from './crypto.ts';

const DATA_DIR = path.resolve(process.cwd(), process.env.PANEL_DATA_DIR || 'data');
const DB_FILE = path.join(DATA_DIR, 'amnezia-panel.db.json');

function cloneAndEncryptForDisk(db: PanelDatabase, masterKey: Buffer): PanelDatabase {
  return {
    ...db,
    containers: db.containers.map((c) => ({
      ...c,
      privateKey: encryptSecretAtRest(c.privateKey, masterKey, 'ENC1'),
      ...(c.awgHeaderProtectionKey
        ? { awgHeaderProtectionKey: encryptSecretAtRest(c.awgHeaderProtectionKey, masterKey, 'HPK1') }
        : {}),
      ...(c.openVpnParams
        ? {
            openVpnParams: {
              ...c.openVpnParams,
              cloakPrivateKey: encryptSecretAtRest(c.openVpnParams.cloakPrivateKey, masterKey, 'ENC1'),
            },
          }
        : {}),
    })),
    clients: db.clients.map((cli) => ({
      ...cli,
      privateKey: encryptSecretAtRest(cli.privateKey, masterKey, 'ENC1'),
      presharedKey: encryptSecretAtRest(cli.presharedKey, masterKey, 'ENC1'),
    })),
  };
}

function decryptLoadedDatabase(db: PanelDatabase, masterKey: Buffer): { needsMigration: boolean } {
  let needsMigration = false;
  for (const c of db.containers) {
    if (c.privateKey) {
      if (!isEncryptedEnvelope(c.privateKey, 'ENC1')) needsMigration = true;
      c.privateKey = decryptSecretAtRest(c.privateKey, masterKey, 'ENC1');
    }
    if (c.awgHeaderProtectionKey) {
      if (!isEncryptedEnvelope(c.awgHeaderProtectionKey, 'HPK1')) needsMigration = true;
      c.awgHeaderProtectionKey = decryptSecretAtRest(c.awgHeaderProtectionKey, masterKey, 'HPK1');
    }
    if (c.openVpnParams?.cloakPrivateKey) {
      if (!isEncryptedEnvelope(c.openVpnParams.cloakPrivateKey, 'ENC1')) needsMigration = true;
      c.openVpnParams.cloakPrivateKey = decryptSecretAtRest(c.openVpnParams.cloakPrivateKey, masterKey, 'ENC1');
    }
  }
  for (const cli of db.clients) {
    if (cli.privateKey) {
      if (!isEncryptedEnvelope(cli.privateKey, 'ENC1')) needsMigration = true;
      cli.privateKey = decryptSecretAtRest(cli.privateKey, masterKey, 'ENC1');
    }
    if (cli.presharedKey) {
      if (!isEncryptedEnvelope(cli.presharedKey, 'ENC1')) needsMigration = true;
      cli.presharedKey = decryptSecretAtRest(cli.presharedKey, masterKey, 'ENC1');
    }
  }
  return { needsMigration };
}

export function areKeysEncryptedAtRest(): boolean {
  try {
    if (!fs.existsSync(DB_FILE)) return false;
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw) as PanelDatabase;
    const allContainersEncrypted = parsed.containers.every((c) =>
      (!c.privateKey || isEncryptedEnvelope(c.privateKey, 'ENC1')) &&
      (!c.awgHeaderProtectionKey || isEncryptedEnvelope(c.awgHeaderProtectionKey, 'HPK1')) &&
      (!c.openVpnParams?.cloakPrivateKey || isEncryptedEnvelope(c.openVpnParams.cloakPrivateKey, 'ENC1')),
    );
    const allClientsEncrypted = parsed.clients.every((c) =>
      (!c.privateKey || isEncryptedEnvelope(c.privateKey, 'ENC1')) &&
      (!c.presharedKey || isEncryptedEnvelope(c.presharedKey, 'ENC1')),
    );
    return allContainersEncrypted && allClientsEncrypted;
  } catch {
    return false;
  }
}

function createInitialTrafficSeries(): TrafficPoint[] {
  const now = Date.now();
  const points: TrafficPoint[] = [];
  for (let i = 11; i >= 0; i--) {
    const dt = new Date(now - i * 5 * 60 * 1000);
    const hh = String(dt.getHours()).padStart(2, '0');
    const mm = String(dt.getMinutes()).padStart(2, '0');
    const wave = Math.sin(i * 0.65) * 28;
    points.push({
      time: `${hh}:${mm}`,
      rxMbps: Math.max(18, Math.round(92 + wave + (i % 3) * 7)),
      txMbps: Math.max(8, Math.round(44 + wave * 0.45 + (i % 2) * 5)),
    });
  }
  return points;
}

function createSeedDatabase(): PanelDatabase {
  const awgServerKeys = generateX25519KeyPair();
  const wgServerKeys = generateX25519KeyPair();
  const cloakServerKeys = generateX25519KeyPair();
  const adminUid = generateCloakUid();

  const containers: ProtocolContainer[] = [
    {
      id: 'cnt-awg-main',
      name: 'amnezia-awg',
      type: 'amnezia-awg',
      image: 'amneziavpn/amnezia-wg:latest',
      installedDigest: 'sha256:8f41c09e2a1b',
      latestDigest: 'sha256:c92b7e4011fa',
      installedVersion: 'AWG 2.0 (v1.0.202509)',
      latestVersion: 'AWG 3.1 (v1.0.202610)',
      updateAvailable: true,
      status: 'running',
      listenPort: 41820,
      transport: 'udp',
      subnet: '10.8.1.0/24',
      dnsPreset: 'cloudflare',
      dns1: '1.1.1.1',
      dns2: '1.0.0.1',
      splitTunnelMode: 'all',
      allowedIps: '0.0.0.0/0',
      mtu: 1380,
      persistentKeepalive: 25,
      ipv6Enabled: false,
      publicKey: awgServerKeys.publicKey,
      privateKey: awgServerKeys.privateKey,
      configRevision: 4,
      lastUpdatedAt: new Date(Date.now() - 86400 * 1000 * 6).toISOString(),
      awgParams: {
        protocolVersion: '2.0',
        Jc: 6,
        Jmin: 48,
        Jmax: 96,
        S1: 28,
        S2: 64,
        S3: 24,
        S4: 16,
        H1: '104829100-104861900',
        H2: '312904100-312949200',
        H3: '648201500-648249100',
        H4: '918273400-918312900',
        I1: '<b 0x16030100a80100><t><r 48>',
        I2: '<r 32>',
        I3: '',
        I4: '',
        I5: '',
      },
    },
    {
      id: 'cnt-wg-std',
      name: 'amnezia-wireguard',
      type: 'wireguard',
      image: 'amneziavpn/amnezia-wireguard:latest',
      installedDigest: 'sha256:41a0d2f18c77',
      latestDigest: 'sha256:41a0d2f18c77',
      installedVersion: 'WG-Kernel 1.0.202505',
      latestVersion: 'WG-Kernel 1.0.202505',
      updateAvailable: false,
      status: 'running',
      listenPort: 51820,
      transport: 'udp',
      subnet: '10.8.2.0/24',
      dns1: '1.1.1.1',
      dns2: '8.8.8.8',
      mtu: 1420,
      persistentKeepalive: 25,
      ipv6Enabled: false,
      allowedIps: '0.0.0.0/0',
      publicKey: wgServerKeys.publicKey,
      privateKey: wgServerKeys.privateKey,
      configRevision: 2,
      lastUpdatedAt: new Date(Date.now() - 86400 * 1000 * 14).toISOString(),
    },
    {
      id: 'cnt-ovpn-cloak',
      name: 'amnezia-openvpn-cloak',
      type: 'openvpn-cloak',
      image: 'amneziavpn/amnezia-openvpn-cloak:latest',
      installedDigest: 'sha256:7d3e92a114bc',
      latestDigest: 'sha256:a81f04e59c02',
      installedVersion: 'OpenVPN 2.6.12 + Cloak 2.7',
      latestVersion: 'OpenVPN 2.6.14 + Cloak 2.10',
      updateAvailable: true,
      status: 'running',
      listenPort: 1194,
      transport: 'tcp',
      subnet: '10.8.3.0/24',
      dns1: '9.9.9.9',
      dns2: '1.1.1.1',
      mtu: 1400,
      publicKey: cloakServerKeys.publicKey,
      privateKey: cloakServerKeys.privateKey,
      configRevision: 3,
      lastUpdatedAt: new Date(Date.now() - 86400 * 1000 * 9).toISOString(),
      openVpnParams: {
        cipher: 'AES-256-GCM',
        tlsCryptEnabled: true,
        cloakEnabled: true,
        cloakServerName: 'www.bing.com',
        cloakPort: 443,
        cloakPublicKey: cloakServerKeys.publicKey,
        cloakPrivateKey: cloakServerKeys.privateKey,
        cloakAdminUid: adminUid,
      },
    },
  ];

  const mkClient = (
    id: string,
    name: string,
    note: string,
    containerId: string,
    assignedIp: string,
    rxGb: number,
    txGb: number,
    limitGb: number | null,
    daysLeft: number | null,
    syncedRev: number,
    enabled = true,
  ): VpnClient => {
    const keys = generateX25519KeyPair();
    return {
      id,
      name,
      note,
      containerId,
      enabled,
      assignedIp,
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      presharedKey: generatePresharedKey(),
      cloakUid: containerId === 'cnt-ovpn-cloak' ? generateCloakUid() : undefined,
      subscriptionToken: generateSubscriptionToken(),
      configRevisionSynced: syncedRev,
      trafficLimitGb: limitGb,
      rxBytes: Math.round(rxGb * 1024 * 1024 * 1024),
      txBytes: Math.round(txGb * 1024 * 1024 * 1024),
      expiresAt: daysLeft ? new Date(Date.now() + daysLeft * 86400 * 1000).toISOString() : null,
      lastHandshakeAt: enabled ? new Date(Date.now() - Math.floor(Math.random() * 180) * 1000).toISOString() : null,
      createdAt: new Date(Date.now() - 86400 * 1000 * 12).toISOString(),
    };
  };

  const clients: VpnClient[] = [
    mkClient('cli-1', 'MacBook Pro · Primary', 'Main workstation', 'cnt-awg-main', '10.8.1.2', 42.6, 11.4, 250, 120, 4),
    mkClient('cli-2', 'iPhone 16 Pro · Mobile', 'LTE / 5G anti-DPI', 'cnt-awg-main', '10.8.1.3', 18.9, 4.2, 100, 45, 4),
    mkClient('cli-3', 'Home Router (Keenetic)', 'Always-on tunnel', 'cnt-awg-main', '10.8.1.4', 184.3, 39.8, null, null, 3),
    mkClient('cli-4', 'Linux Dev Node', 'Direct WireGuard', 'cnt-wg-std', '10.8.2.2', 12.1, 8.7, 150, 90, 2),
    mkClient('cli-5', 'Travel Laptop (Cloak 443)', 'Strict firewall fallback', 'cnt-ovpn-cloak', '10.8.3.2', 6.4, 1.9, 50, 14, 3),
  ];

  // If PANEL_ADMIN_PASSWORD is set in env, pre-hash it; otherwise leave null for First-Run Claim UI
  const envPass = process.env.PANEL_ADMIN_PASSWORD?.trim();
  const envUser = process.env.PANEL_ADMIN_USER?.trim() || 'admin';
  let passwordHash: string | null = null;
  let passwordSalt: string | null = null;
  let claimedAt: string | null = null;

  if (envPass) {
    const hashed = hashPassword(envPass);
    passwordHash = hashed.hash;
    passwordSalt = hashed.salt;
    claimedAt = new Date().toISOString();
  }

  return {
    auth: {
      username: envUser,
      passwordHash,
      passwordSalt,
      claimedAt,
    },
    settings: {
      publicHost: process.env.PANEL_PUBLIC_HOST?.trim() || 'vpn.example-vps.net',
      panelBasePath: process.env.PANEL_BASE_PATH?.trim() || '/',
      autoUpdateContainers: true,
      autoUpdateCron: '0 4 * * *',
      dpiWatchdogEnabled: true,
      lastUpdateCheckAt: new Date(Date.now() - 3600 * 1000 * 2).toISOString(),
      defaultDns1: '1.1.1.1',
      defaultDns2: '1.0.0.1',
      subRefreshHours: 6,
      runtimeMode: 'sandbox',
      autoDisableOnQuota: true,
      defaultMonthlyLimitGb: null,
      quotaWarnPct: 80,
      quotaResetDay: 1,
      lastQuotaResetMonth: new Date().toISOString().slice(0, 7),
      quotaWebhookUrl: '',
    },
    containers,
    clients,
    updateHistory: [
      {
        id: 'upd-1',
        type: 'config_revision',
        target: 'amnezia-awg',
        summary: 'Rotated AWG 2.0 junk parameters (Jc=6, S1=28, S2=64) · pushed revision #4 to /sub endpoints',
        status: 'success',
        timestamp: new Date(Date.now() - 86400 * 1000 * 2).toISOString(),
      },
      {
        id: 'upd-2',
        type: 'container_update',
        target: 'amnezia-wireguard',
        summary: 'Verified upstream image amneziavpn/amnezia-wireguard:latest is up to date',
        status: 'success',
        timestamp: new Date(Date.now() - 86400 * 1000 * 5).toISOString(),
      },
    ],
    quotaNotifications: [],
    geoOrigins: [],
    trafficSeries: createInitialTrafficSeries(),
  };
}

let memoryDb: PanelDatabase | null = null;

export function loadDatabase(runtimeMode: 'docker' | 'sandbox' = 'sandbox'): PanelDatabase {
  if (memoryDb) {
    memoryDb.settings.runtimeMode = runtimeMode;
    return memoryDb;
  }

  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    fs.chmodSync(DATA_DIR, 0o700);
  }

  if (fs.existsSync(DB_FILE)) {
    // Existing state must never be replaced by a demo seed on parse/decryption
    // errors. A wrong/missing master key is an operator-recovery event, not a
    // reason to overwrite users, peer keys, quotas, or subscriptions.
    let parsed: PanelDatabase;
    try {
      parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) as PanelDatabase;
    } catch (error) {
      throw new Error(
        `Unable to read ${DB_FILE}; the original database was left untouched. Restore a valid backup before restarting: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !parsed.settings ||
      !Array.isArray(parsed.containers) ||
      !Array.isArray(parsed.clients)
    ) {
      throw new Error(`Database at ${DB_FILE} has an invalid structure; refusing to replace it.`);
    }

    const hasEncryptedSecrets =
      parsed.containers.some((c) =>
        (c.privateKey && isEncryptedEnvelope(c.privateKey, 'ENC1')) ||
        (c.awgHeaderProtectionKey && isEncryptedEnvelope(c.awgHeaderProtectionKey, 'HPK1')) ||
        (c.openVpnParams?.cloakPrivateKey && isEncryptedEnvelope(c.openVpnParams.cloakPrivateKey, 'ENC1')),
      ) ||
      parsed.clients.some((c) =>
        (c.privateKey && isEncryptedEnvelope(c.privateKey, 'ENC1')) ||
        (c.presharedKey && isEncryptedEnvelope(c.presharedKey, 'ENC1')),
      );

    if (hasEncryptedSecrets && !hasConfiguredMasterKey(DATA_DIR)) {
      throw new Error(
        'Encrypted VPN keys exist, but WIREGUARD_MASTER_KEY and data/.master.key are both missing. Restore the original master key; the database was not modified.',
      );
    }

    parsed.settings.runtimeMode = runtimeMode;
    const envHost = process.env.PANEL_PUBLIC_HOST?.trim();
    if (envHost && (!parsed.settings.publicHost || parsed.settings.publicHost === 'vpn.example-vps.net')) {
      parsed.settings.publicHost = envHost;
    }
    if (parsed.settings.dpiWatchdogEnabled === undefined) parsed.settings.dpiWatchdogEnabled = true;
    if (parsed.settings.autoDisableOnQuota === undefined) parsed.settings.autoDisableOnQuota = true;
    if (parsed.settings.defaultMonthlyLimitGb === undefined) parsed.settings.defaultMonthlyLimitGb = null;
    if (parsed.settings.quotaWarnPct === undefined) parsed.settings.quotaWarnPct = 80;
    if (parsed.settings.quotaResetDay === undefined) parsed.settings.quotaResetDay = 1;
    if (!parsed.settings.lastQuotaResetMonth) {
      parsed.settings.lastQuotaResetMonth = new Date().toISOString().slice(0, 7);
    }
    if (parsed.settings.quotaWebhookUrl === undefined) parsed.settings.quotaWebhookUrl = '';
    if (!Array.isArray(parsed.updateHistory)) parsed.updateHistory = [];
    if (!Array.isArray(parsed.quotaNotifications)) parsed.quotaNotifications = [];
    if (!Array.isArray(parsed.geoOrigins)) parsed.geoOrigins = [];
    if (!Array.isArray(parsed.trafficSeries)) parsed.trafficSeries = [];

    for (const c of parsed.containers) {
      if (!c.allowedIps) c.allowedIps = '0.0.0.0/0, ::/0';
      if (!c.splitTunnelMode) c.splitTunnelMode = 'all';
      if (!c.dnsPreset) c.dnsPreset = 'cloudflare';
      if (c.persistentKeepalive === undefined) c.persistentKeepalive = 25;
      if (c.ipv6Enabled === undefined) c.ipv6Enabled = true;
    }

    const { key: masterKey } = resolveMasterKey(DATA_DIR);
    const { needsMigration } = decryptLoadedDatabase(parsed, masterKey);
    memoryDb = parsed;
    if (needsMigration) saveDatabase(memoryDb);
    return memoryDb;
  }

  const seeded = createSeedDatabase();
  seeded.settings.runtimeMode = runtimeMode;

  // A live VPS must never publish demo VPN peers or start demo tunnels on first
  // boot. Sample containers/clients are useful only in the isolated sandbox UI.
  if (runtimeMode === 'docker') {
    seeded.containers = [];
    seeded.clients = [];
    seeded.updateHistory = [];
    seeded.quotaNotifications = [];
    seeded.geoOrigins = [];
    seeded.trafficSeries = [];
  }

  memoryDb = seeded;
  saveDatabase(memoryDb);
  return memoryDb;
}

export function saveDatabase(db: PanelDatabase): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
  const { key: masterKey } = resolveMasterKey(DATA_DIR);
  const encryptedPayload = cloneAndEncryptForDisk(db, masterKey);
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(encryptedPayload, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, DB_FILE);
  memoryDb = db;
}

export function allocateNextIp(db: PanelDatabase, container: ProtocolContainer): string {
  const baseParts = container.subnet.split('/')[0].split('.');
  const prefix = `${baseParts[0]}.${baseParts[1]}.${baseParts[2]}`;
  const used = new Set(
    db.clients.filter((c) => c.containerId === container.id).map((c) => c.assignedIp),
  );
  for (let host = 2; host <= 253; host++) {
    const candidate = `${prefix}.${host}`;
    if (!used.has(candidate)) {
      return candidate;
    }
  }
  throw new Error(`No available IP addresses in subnet ${container.subnet}`);
}

export function defaultImageForProtocol(type: ProtocolType): {
  name: string;
  image: string;
  version: string;
  port: number;
  transport: 'udp' | 'tcp';
} {
  switch (type) {
    case 'amnezia-awg':
      return {
        name: 'amnezia-awg',
        image: 'amneziavpn/amnezia-wg:latest',
        version: 'AWG 3.1 (v1.0.202610)',
        port: 41820,
        transport: 'udp',
      };
    case 'wireguard':
      return {
        name: 'amnezia-wireguard',
        image: 'amneziavpn/amnezia-wireguard:latest',
        version: 'WG-Kernel 1.0.202505',
        port: 51820,
        transport: 'udp',
      };
    case 'openvpn':
      return {
        name: 'amnezia-openvpn',
        image: 'amneziavpn/amnezia-openvpn:latest',
        version: 'OpenVPN 2.6.14',
        port: 1194,
        transport: 'udp',
      };
    case 'openvpn-cloak':
      return {
        name: 'amnezia-openvpn-cloak',
        image: 'amneziavpn/amnezia-openvpn-cloak:latest',
        version: 'OpenVPN 2.6.14 + Cloak 2.10',
        port: 1194,
        transport: 'tcp',
      };
  }
}
