import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import {
  buildAmneziaJsonBundle,
  buildOpenVpnConfText,
  buildWgConfText,
  decryptBackupArchive,
  encodeAmneziaVpnUri,
  encryptBackupArchive,
  generateCloakUid,
  generateHeaderProtectionKey,
  generatePresharedKey,
  generateSubscriptionToken,
  generateX25519KeyPair,
  hashPassword,
  randomizeAwgParams,
  signSessionToken,
  validateAwgParams,
  validateHpkConstraints,
  verifyPassword,
  verifySessionToken,
} from './src/server/crypto.ts';
import {
  collectLivePeerStats,
  collectNodeDiagnostics,
  detectDockerAvailable,
  getContainerRuntimeStatus,
  pullAndRecreateAmneziaContainer,
  removeHostContainer,
  syncAllContainersRuntime,
  syncContainerRuntime,
  toggleHostContainer,
} from './src/server/dockerRuntime.ts';
import {
  allocateNextIp,
  defaultImageForProtocol,
  loadDatabase,
  rotateFileMasterKey,
  saveDatabase,
} from './src/server/store.ts';
import {
  doIpv4CidrsOverlap,
  parseIpv4CidrRange,
} from './src/server/subnet.ts';
import {
  recordRequestGeoMetadata,
  resolveGatewayGeo,
} from './src/server/geoMetadata.ts';
import type {
  AwgParams,
  ClientExportBundle,
  PanelDatabase,
  ProtocolContainer,
  ProtocolType,
  QuotaNotification,
  VpnClient,
} from './src/shared/types.ts';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

function getOriginFromRequest(req: Request): string {
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' ? protoHeader.split(',')[0].trim() : req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function getClientBundle(
  req: Request,
  container: ProtocolContainer,
  client: VpnClient,
  publicHost: string,
): ClientExportBundle {
  const origin = getOriginFromRequest(req);
  const subscriptionUrl = `${origin}/sub/${client.subscriptionToken}`;
  const amneziaApiUrl = `${origin}/api/v1/request/${client.subscriptionToken}`;
  const bundleJson = buildAmneziaJsonBundle(container, client, publicHost, amneziaApiUrl);
  const vpnUri = encodeAmneziaVpnUri(bundleJson);
  const isWgFamily = container.type === 'amnezia-awg' || container.type === 'wireguard';
  const rawConfig = isWgFamily
    ? buildWgConfText(container, client, publicHost)
    : buildOpenVpnConfText(container, client, publicHost);
  const slug = client.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || client.id;

  return {
    clientId: client.id,
    clientName: client.name,
    protocol: container.type,
    configRevision: container.configRevision,
    vpnUri,
    subscriptionUrl,
    amneziaApiUrl,
    rawConfig,
    rawFileName: `${slug}.${isWgFamily ? 'conf' : 'ovpn'}`,
    vpnJson: JSON.stringify(bundleJson, null, 2),
    vpnFileName: `${slug}.vpn`,
  };
}

function sanitizeContainerForClient(c: ProtocolContainer) {
  const { awgHeaderProtectionKey, ...rest } = c;
  return {
    ...rest,
    privateKey: '[PROTECTED]',
    awgHeaderProtectionKeyConfigured: Boolean(awgHeaderProtectionKey),
    openVpnParams: c.openVpnParams
      ? { ...c.openVpnParams, cloakPrivateKey: '[PROTECTED]' }
      : undefined,
  };
}

function sanitizeClientForList(c: VpnClient) {
  return {
    ...c,
    privateKey: '[PROTECTED]',
    presharedKey: '[PROTECTED]',
  };
}

function isPrivateOrLoopbackIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  if (!normalized) return true;
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (net.isIPv6(normalized)) {
    if (normalized === '::1' || normalized === '::') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fc') || normalized.startsWith('fd')) {
      return true;
    }
    if (normalized.startsWith('::ffff:')) {
      return isPrivateOrLoopbackIp(normalized.slice('::ffff:'.length));
    }
    return false;
  }
  return true;
}

function validateSafeWebhookUrl(raw: string): { valid: true; url: string } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, url: '' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Webhook URL is malformed.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, error: 'Webhook URL must use http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, error: 'Webhook URL must not embed credentials.' };
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { valid: false, error: 'Webhook hostname cannot target loopback or local hosts.' };
  }
  if (net.isIP(host) && isPrivateOrLoopbackIp(host)) {
    return { valid: false, error: 'Webhook IP cannot target private, loopback, or metadata ranges.' };
  }
  return { valid: true, url: parsed.toString() };
}

async function dispatchQuotaWebhook(webhookUrl: string, notification: QuotaNotification, db: PanelDatabase) {
  const check = validateSafeWebhookUrl(webhookUrl);
  if (!check.valid || !check.url) return;
  try {
    const parsed = new URL(check.url);
    if (!net.isIP(parsed.hostname)) {
      const addrs = await dns.lookup(parsed.hostname, { all: true });
      if (addrs.length === 0 || addrs.some((a) => isPrivateOrLoopbackIp(a.address))) {
        notification.webhookStatus = 'blocked-private-ip';
        saveDatabase(db);
        return;
      }
    }
    const resp = await fetch(check.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'AmneziaPanel-QuotaManager/1.0' },
      body: JSON.stringify({
        event: notification.severity === 'exceeded' ? 'client.quota_exceeded' : 'client.quota_warning',
        clientId: notification.clientId,
        clientName: notification.clientName,
        usedBytes: notification.usedBytes,
        limitBytes: notification.limitBytes,
        message: notification.message,
        timestamp: notification.createdAt,
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(3500),
    });
    notification.webhookDelivered = resp.ok;
    notification.webhookStatus = `HTTP ${resp.status}`;
  } catch {
    notification.webhookDelivered = false;
    notification.webhookStatus = 'unreachable';
  }
  saveDatabase(db);
}

function enforceMonthlyQuotas(
  db: PanelDatabase,
  wasmTelemetry?: { engine?: string; executionUs?: number },
): { disabledIds: string[]; warnedIds: string[]; newNotifications: QuotaNotification[]; didResetMonth: boolean } {
  const now = new Date();
  const currentMonth = now.toISOString().slice(0, 7);
  let didResetMonth = false;
  let dirty = false;

  if (
    now.getUTCDate() >= (db.settings.quotaResetDay || 1) &&
    db.settings.lastQuotaResetMonth &&
    db.settings.lastQuotaResetMonth !== currentMonth
  ) {
    didResetMonth = true;
    db.settings.lastQuotaResetMonth = currentMonth;
    for (const cli of db.clients) {
      cli.rxBytes = 0;
      cli.txBytes = 0;
      if (cli.quotaExceededAt) {
        cli.enabled = true;
        cli.quotaExceededAt = null;
      }
    }
    db.updateHistory.unshift({
      id: `upd-${crypto.randomUUID().slice(0, 8)}`,
      type: 'quota_enforced',
      target: 'Monthly Cycle',
      summary: `Auto-reset monthly traffic quotas for cycle ${currentMonth}`,
      status: 'success',
      timestamp: now.toISOString(),
    });
    dirty = true;
  }

  const GIB = 1024 * 1024 * 1024;
  const warnPct = Math.min(99, Math.max(10, db.settings.quotaWarnPct || 80));
  const disabledIds: string[] = [];
  const warnedIds: string[] = [];
  const newNotifications: QuotaNotification[] = [];

  for (const cli of db.clients) {
    const limitGb = cli.trafficLimitGb ?? db.settings.defaultMonthlyLimitGb;
    if (!limitGb || limitGb <= 0) continue;
    const limitBytes = Math.round(limitGb * GIB);
    const usedBytes = cli.rxBytes + cli.txBytes;
    const pct = (usedBytes / limitBytes) * 100;

    if (usedBytes >= limitBytes) {
      if (db.settings.autoDisableOnQuota && cli.enabled) {
        cli.enabled = false;
        cli.quotaExceededAt = now.toISOString();
        disabledIds.push(cli.id);
        dirty = true;

        const usedGb = (usedBytes / GIB).toFixed(1);
        const notif: QuotaNotification = {
          id: `qnt-${crypto.randomUUID().slice(0, 8)}`,
          clientId: cli.id,
          clientName: cli.name,
          severity: 'exceeded',
          usedBytes,
          limitBytes,
          message: `${cli.name} exceeded monthly limit (${usedGb} / ${limitGb} GB) and was automatically disabled.`,
          webhookDelivered: false,
          acknowledged: false,
          createdAt: now.toISOString(),
        };
        db.quotaNotifications.unshift(notif);
        newNotifications.push(notif);

        const engineNote = wasmTelemetry?.executionUs
          ? ` via ${wasmTelemetry.engine || 'wasm'} (${wasmTelemetry.executionUs} µs)`
          : '';
        db.updateHistory.unshift({
          id: `upd-${crypto.randomUUID().slice(0, 8)}`,
          type: 'quota_enforced',
          target: cli.name,
          summary: `Auto-disabled peer on monthly quota breach (${usedGb} / ${limitGb} GB)${engineNote}`,
          status: 'success',
          timestamp: now.toISOString(),
        });
      }
    } else if (pct >= warnPct && cli.enabled) {
      const twelveHoursAgo = Date.now() - 12 * 3600 * 1000;
      const recentlyWarned = db.quotaNotifications.some(
        (n) =>
          n.clientId === cli.id &&
          n.severity === 'warning' &&
          !n.acknowledged &&
          new Date(n.createdAt).getTime() > twelveHoursAgo,
      );
      if (!recentlyWarned) {
        warnedIds.push(cli.id);
        dirty = true;
        const usedGb = (usedBytes / GIB).toFixed(1);
        const notif: QuotaNotification = {
          id: `qnt-${crypto.randomUUID().slice(0, 8)}`,
          clientId: cli.id,
          clientName: cli.name,
          severity: 'warning',
          usedBytes,
          limitBytes,
          message: `${cli.name} reached ${pct.toFixed(0)}% of monthly quota (${usedGb} / ${limitGb} GB).`,
          webhookDelivered: false,
          acknowledged: false,
          createdAt: now.toISOString(),
        };
        db.quotaNotifications.unshift(notif);
        newNotifications.push(notif);
      }
    }
  }

  if (db.quotaNotifications.length > 100) db.quotaNotifications.length = 100;
  if (db.updateHistory.length > 50) db.updateHistory.length = 50;

  if (dirty) {
    saveDatabase(db);
    if (db.settings.quotaWebhookUrl) {
      for (const n of newNotifications) {
        void dispatchQuotaWebhook(db.settings.quotaWebhookUrl, n, db);
      }
    }
  }

  return { disabledIds, warnedIds, newNotifications, didResetMonth };
}

function enforceExpiredClients(db: PanelDatabase): string[] {
  const nowMs = Date.now();
  const expiredIds: string[] = [];
  for (const cli of db.clients) {
    if (cli.enabled && cli.expiresAt && new Date(cli.expiresAt).getTime() <= nowMs) {
      cli.enabled = false;
      expiredIds.push(cli.id);
      db.updateHistory.unshift({
        id: `upd-${crypto.randomUUID().slice(0, 8)}`,
        type: 'client_disabled',
        target: cli.name,
        summary: `Subscription expired · automatically revoked peer (${cli.assignedIp})`,
        status: 'success',
        timestamp: new Date(nowMs).toISOString(),
      });
    }
  }
  if (expiredIds.length > 0) {
    if (db.updateHistory.length > 50) db.updateHistory.length = 50;
    saveDatabase(db);
  }
  return expiredIds;
}

async function startServer() {
  if (typeof process.umask === 'function') {
    process.umask(0o077);
  }
  const hasDocker = await detectDockerAvailable();
  const runtimeMode: 'docker' | 'sandbox' = hasDocker ? 'docker' : 'sandbox';
  const initialDb = loadDatabase(runtimeMode);
  if (runtimeMode === 'docker') {
    void syncAllContainersRuntime(initialDb);
  }

  // Background traffic polling (live Docker dump or sandbox simulation) + periodic monthly quota & expiry check
  const backgroundPollTimer = setInterval(async () => {
    const db = loadDatabase(runtimeMode);
    if (db.settings.runtimeMode !== 'sandbox') {
      const statsDirty = await collectLivePeerStats(db);
      const quotaRes = enforceMonthlyQuotas(db);
      const expiredIds = enforceExpiredClients(db);
      const disabledIds = [...new Set([...quotaRes.disabledIds, ...expiredIds])];
      if (disabledIds.length > 0) {
        const disabledSet = new Set(disabledIds);
        const affectedContainerIds = new Set(
          db.clients.filter((c) => disabledSet.has(c.id)).map((c) => c.containerId),
        );
        for (const cid of affectedContainerIds) {
          const cnt = db.containers.find((c) => c.id === cid);
          if (cnt) await syncContainerRuntime(cnt, db.clients, { peerOnly: true });
        }
      } else if (statsDirty) {
        saveDatabase(db);
      }
      return;
    }
    const runningIds = new Set(db.containers.filter((c) => c.status === 'running').map((c) => c.id));
    let activeCount = 0;
    for (const cli of db.clients) {
      if (cli.enabled && runningIds.has(cli.containerId)) {
        activeCount++;
        const deltaRx = crypto.randomInt(40_000, 320_000);
        const deltaTx = crypto.randomInt(15_000, 120_000);
        cli.rxBytes += deltaRx;
        cli.txBytes += deltaTx;
      }
    }
    enforceMonthlyQuotas(db);
    enforceExpiredClients(db);
    const now = new Date();
    const label = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const last = db.trafficSeries[db.trafficSeries.length - 1];
    if (!last || last.time !== label) {
      db.trafficSeries.push({
        time: label,
        rxMbps: Math.max(12, activeCount * crypto.randomInt(18, 31)),
        txMbps: Math.max(5, activeCount * crypto.randomInt(7, 14)),
      });
      if (db.trafficSeries.length > 24) {
        db.trafficSeries.shift();
      }
    }
  }, 15000);

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.PANEL_STRICT_FRAME_DENY === 'true') {
      res.setHeader('X-Frame-Options', 'DENY');
    }

    const method = req.method.toUpperCase();
    if (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') {
      const fetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
      if (fetchSite === 'cross-site') {
        res.status(403).json({ error: 'Cross-site state-changing request rejected.' });
        return;
      }
    }
    next();
  });

  app.use((req, res, next) => {
    const db = loadDatabase(runtimeMode);
    const rawBase = (process.env.PANEL_BASE_PATH?.trim() || db.settings.panelBasePath || '/').trim();
    const stripped = rawBase.replace(/^\/+|\/+$/g, '');
    const cleanBase = stripped ? `/${stripped}` : '';
    if (!cleanBase) {
      next();
      return;
    }

    if (process.env.NODE_ENV === 'production' && req.path === '/' && req.method === 'GET') {
      res.status(404).type('text/plain').send('Not Found');
      return;
    }

    if (req.path === cleanBase) {
      const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
      res.redirect(302, `${cleanBase}/${qs}`);
      return;
    }

    if (req.url.startsWith(`${cleanBase}/`) || req.url.startsWith(`${cleanBase}?`)) {
      req.url = req.url.slice(cleanBase.length) || '/';
    }

    next();
  });

  const requireAuth = (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    const db = loadDatabase(runtimeMode);
    const verified = verifySessionToken(token, db.auth.sessionVersion ?? 1);
    if (!verified) {
      res.status(401).json({ error: 'Invalid or expired session.' });
      return;
    }
    next();
  };

  // --- Auth Routes ---
  app.get('/api/auth/status', (req, res) => {
    const db = loadDatabase(runtimeMode);
    const envPass = process.env.PANEL_ADMIN_PASSWORD?.trim();
    const needsClaim = !envPass && !db.auth.passwordHash;

    let authenticated = false;
    const header = req.headers.authorization;
    if (header && header.startsWith('Bearer ')) {
      authenticated = Boolean(verifySessionToken(header.slice(7).trim(), db.auth.sessionVersion ?? 1));
    }

    res.json({
      authenticated,
      needsClaim,
      envManaged: Boolean(envPass),
      username: process.env.PANEL_ADMIN_USER?.trim() || db.auth.username,
      runtimeMode,
    });
  });

  const AUTH_WINDOW_MS = 5 * 60 * 1000;
  const AUTH_MAX_ATTEMPTS = 8;
  const failedAuthAttempts = new Map<string, number[]>();

  function getAuthRateLimitRemainingSec(req: Request): number {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const recent = (failedAuthAttempts.get(ip) || []).filter((ts) => now - ts < AUTH_WINDOW_MS);
    if (recent.length > 0) {
      failedAuthAttempts.set(ip, recent);
    } else {
      failedAuthAttempts.delete(ip);
    }
    if (recent.length < AUTH_MAX_ATTEMPTS) return 0;
    const oldest = recent[0];
    return Math.max(1, Math.ceil((AUTH_WINDOW_MS - (now - oldest)) / 1000));
  }

  function recordFailedAuthAttempt(req: Request): void {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const recent = (failedAuthAttempts.get(ip) || []).filter((ts) => now - ts < AUTH_WINDOW_MS);
    recent.push(now);
    failedAuthAttempts.set(ip, recent);
  }

  function clearFailedAuthAttempts(req: Request): void {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    failedAuthAttempts.delete(ip);
  }

  app.post('/api/auth/claim', (req, res) => {
    const retrySec = getAuthRateLimitRemainingSec(req);
    if (retrySec > 0) {
      res.setHeader('Retry-After', String(retrySec));
      res.status(429).json({ error: `Too many failed attempts. Retry in ${retrySec}s.` });
      return;
    }
    const db = loadDatabase(runtimeMode);
    const envPass = process.env.PANEL_ADMIN_PASSWORD?.trim();
    if (envPass || db.auth.passwordHash) {
      res.status(409).json({ error: 'Administrator account is already configured.' });
      return;
    }
    const { username, password } = req.body as { username?: string; password?: string };
    const cleanUser = typeof username === 'string' && username.trim().length >= 2 ? username.trim() : 'admin';
    if (typeof password !== 'string' || password.length < 6) {
      recordFailedAuthAttempt(req);
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    const { hash, salt } = hashPassword(password);
    db.auth.username = cleanUser;
    db.auth.passwordHash = hash;
    db.auth.passwordSalt = salt;
    db.auth.claimedAt = new Date().toISOString();
    db.auth.sessionVersion = db.auth.sessionVersion ?? 1;
    saveDatabase(db);
    clearFailedAuthAttempts(req);

    const token = signSessionToken(cleanUser, db.auth.sessionVersion);
    res.json({ token, username: cleanUser });
  });

  app.post('/api/auth/login', (req, res) => {
    const retrySec = getAuthRateLimitRemainingSec(req);
    if (retrySec > 0) {
      res.setHeader('Retry-After', String(retrySec));
      res.status(429).json({ error: `Too many failed login attempts. Retry in ${retrySec}s.` });
      return;
    }
    const db = loadDatabase(runtimeMode);
    const { username, password } = req.body as { username?: string; password?: string };
    if (typeof username !== 'string' || typeof password !== 'string') {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }
    const envPass = process.env.PANEL_ADMIN_PASSWORD?.trim();
    const expectedUser = process.env.PANEL_ADMIN_USER?.trim() || db.auth.username;

    if (username.trim() !== expectedUser) {
      recordFailedAuthAttempt(req);
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    if (envPass) {
      const a = Buffer.from(password, 'utf8');
      const b = Buffer.from(envPass, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        recordFailedAuthAttempt(req);
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }
      clearFailedAuthAttempts(req);
      res.json({ token: signSessionToken(expectedUser, db.auth.sessionVersion ?? 1), username: expectedUser });
      return;
    }

    if (!db.auth.passwordHash || !db.auth.passwordSalt) {
      res.status(403).json({ error: 'Admin password not yet claimed.' });
      return;
    }

    if (!verifyPassword(password, db.auth.passwordHash, db.auth.passwordSalt)) {
      recordFailedAuthAttempt(req);
      res.status(401).json({ error: 'Invalid credentials.' });
      return;
    }

    clearFailedAuthAttempts(req);
    if (recordRequestGeoMetadata(db, req)) {
      saveDatabase(db);
    }

    res.json({ token: signSessionToken(expectedUser, db.auth.sessionVersion ?? 1), username: expectedUser });
  });

  app.post('/api/auth/change-password', requireAuth, (req, res) => {
    const retrySec = getAuthRateLimitRemainingSec(req);
    if (retrySec > 0) {
      res.setHeader('Retry-After', String(retrySec));
      res.status(429).json({ error: `Too many failed password checks. Retry in ${retrySec}s.` });
      return;
    }
    const db = loadDatabase(runtimeMode);
    if (process.env.PANEL_ADMIN_PASSWORD?.trim()) {
      res.status(400).json({ error: 'Password is managed by PANEL_ADMIN_PASSWORD environment variable.' });
      return;
    }
    const { currentPassword, newPassword } = req.body as {
      currentPassword?: string;
      newPassword?: string;
    };
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || newPassword.length < 6) {
      res.status(400).json({ error: 'New password must be at least 6 characters.' });
      return;
    }
    if (newPassword === currentPassword) {
      res.status(400).json({ error: 'New password must differ from current password.' });
      return;
    }
    if (
      !db.auth.passwordHash ||
      !db.auth.passwordSalt ||
      !verifyPassword(currentPassword, db.auth.passwordHash, db.auth.passwordSalt)
    ) {
      recordFailedAuthAttempt(req);
      res.status(401).json({ error: 'Current password is incorrect.' });
      return;
    }
    clearFailedAuthAttempts(req);
    const hashed = hashPassword(newPassword);
    db.auth.passwordHash = hashed.hash;
    db.auth.passwordSalt = hashed.salt;
    db.auth.sessionVersion = (db.auth.sessionVersion ?? 1) + 1;
    saveDatabase(db);
    const token = signSessionToken(db.auth.username, db.auth.sessionVersion);
    res.json({ ok: true, token, username: db.auth.username });
  });

  // --- Dynamic Subscription & Auto-Update Endpoints (Tokenized, Public) ---
  const SUB_WINDOW_MS = 60 * 1000;
  const rawSubLimit = Number(process.env.SUBSCRIPTION_RATE_LIMIT_PER_MINUTE);
  const SUB_MAX_PER_MIN =
    Number.isFinite(rawSubLimit) && rawSubLimit >= 3 && rawSubLimit <= 2000
      ? Math.round(rawSubLimit)
      : 60;
  const subRequestWindows = new Map<string, number[]>();

  function checkSubscriptionRateLimit(req: Request): number {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    if (subRequestWindows.size > 2048) {
      for (const [k, list] of subRequestWindows.entries()) {
        if (list.every((ts) => now - ts >= SUB_WINDOW_MS)) {
          subRequestWindows.delete(k);
        }
      }
    }
    const recent = (subRequestWindows.get(ip) || []).filter((ts) => now - ts < SUB_WINDOW_MS);
    if (recent.length >= SUB_MAX_PER_MIN) {
      subRequestWindows.set(ip, recent);
      return Math.max(1, Math.ceil((SUB_WINDOW_MS - (now - recent[0])) / 1000));
    }
    recent.push(now);
    subRequestWindows.set(ip, recent);
    return 0;
  }

  const handleSubscriptionRequest = (req: Request, res: Response, isApiFormat: boolean) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');

    const retrySec = checkSubscriptionRateLimit(req);
    if (retrySec > 0) {
      res.setHeader('Retry-After', String(retrySec));
      res.status(429).json({ error: `Subscription rate limit exceeded. Retry in ${retrySec}s.` });
      return;
    }

    const token = String(req.params.token || '').trim();
    if (!token || token.length < 16) {
      res.status(404).json({ error: 'Subscription not found.' });
      return;
    }

    const db = loadDatabase(runtimeMode);
    enforceMonthlyQuotas(db);
    const client = db.clients.find((c) => c.subscriptionToken === token);
    if (!client) {
      res.status(404).json({ error: 'Subscription token revoked or invalid.' });
      return;
    }
    if (!client.enabled) {
      res.status(403).json({
        error: client.quotaExceededAt
          ? 'Client disabled after exceeding monthly traffic quota.'
          : 'Client access is currently disabled.',
      });
      return;
    }
    if (client.expiresAt && new Date(client.expiresAt).getTime() < Date.now()) {
      res.status(403).json({ error: 'Client subscription has expired.' });
      return;
    }

    const container = db.containers.find((c) => c.id === client.containerId);
    if (!container) {
      res.status(404).json({ error: 'Target protocol container missing.' });
      return;
    }

    // Record incoming request geo metadata + sync revision when client fetches updated config
    const geoUpdated = recordRequestGeoMetadata(db, req, {
      clientName: client.name,
      protocol: container.type,
      trafficBytes: client.rxBytes + client.txBytes,
    });
    if (client.configRevisionSynced !== container.configRevision) {
      client.configRevisionSynced = container.configRevision;
      db.updateHistory.unshift({
        id: `upd-${crypto.randomUUID().slice(0, 8)}`,
        type: 'client_sync',
        target: client.name,
        summary: `Client pulled updated ${container.name} config (rev #${container.configRevision})`,
        status: 'success',
        timestamp: new Date().toISOString(),
      });
      if (db.updateHistory.length > 50) db.updateHistory.length = 50;
      saveDatabase(db);
    } else if (geoUpdated) {
      saveDatabase(db);
    }

    const bundle = getClientBundle(req, container, client, db.settings.publicHost);
    const expireEpoch = client.expiresAt ? Math.floor(new Date(client.expiresAt).getTime() / 1000) : 0;
    const totalBytes = client.trafficLimitGb ? client.trafficLimitGb * 1024 * 1024 * 1024 : 0;

    res.setHeader(
      'Subscription-Userinfo',
      `upload=${client.txBytes}; download=${client.rxBytes}; total=${totalBytes}; expire=${expireEpoch}`,
    );
    res.setHeader('Profile-Update-Interval', String(db.settings.subRefreshHours));
    res.setHeader('Profile-Title', encodeURIComponent(`Amnezia · ${client.name}`));

    if (isApiFormat) {
      res.json({
        config: bundle.vpnUri,
        revision: container.configRevision,
        protocol: container.type,
        updatedAt: container.lastUpdatedAt,
      });
      return;
    }

    const format = String(req.query.format || 'vpn').toLowerCase();
    if (format === 'conf' || format === 'ovpn') {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `inline; filename="${bundle.rawFileName}"`);
      res.send(bundle.rawConfig);
      return;
    }
    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `inline; filename="${bundle.vpnFileName}"`);
      res.send(bundle.vpnJson);
      return;
    }

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(bundle.vpnUri);
  };

  app.get('/sub/:token', (req, res) => handleSubscriptionRequest(req, res, false));
  app.get('/api/v1/request/:token', (req, res) => handleSubscriptionRequest(req, res, true));

  app.get('/api/health', (_req, res) => {
    const wasmPath = path.resolve(process.cwd(), 'public/wasm/amnezia_wasm.wasm');
    res.json({
      ok: true,
      service: 'amnezia-panel',
      runtimeMode,
      rustWasmCompiled: fs.existsSync(wasmPath),
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  // --- Protected Admin API ---
  app.get('/api/dashboard', requireAuth, (req, res) => {
    const db = loadDatabase(runtimeMode);
    if (recordRequestGeoMetadata(db, req, { throttleSameKeyMs: 60_000 })) {
      saveDatabase(db);
    }
    res.json({
      settings: db.settings,
      containers: db.containers.map(sanitizeContainerForClient),
      clients: db.clients.map(sanitizeClientForList),
      updateHistory: db.updateHistory.slice(0, 20),
      quotaNotifications: db.quotaNotifications.slice(0, 50),
      geoOrigins: db.geoOrigins.slice(0, 40),
      gatewayGeo: resolveGatewayGeo(db.settings.publicHost),
      trafficSeries: db.trafficSeries,
    });
  });

  app.get('/api/geo/origins', requireAuth, (_req, res) => {
    const db = loadDatabase(runtimeMode);
    res.json({
      origins: db.geoOrigins.slice(0, 48),
      gateway: resolveGatewayGeo(db.settings.publicHost),
    });
  });

  app.delete('/api/geo/origins', requireAuth, (req, res) => {
    const db = loadDatabase(runtimeMode);
    db.geoOrigins = [];
    recordRequestGeoMetadata(db, req);
    saveDatabase(db);
    res.json({
      origins: db.geoOrigins,
      gateway: resolveGatewayGeo(db.settings.publicHost),
    });
  });

  app.post('/api/containers', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const { type, listenPort, dns1, dns2, mtu, awgVersion, subnet } = req.body as {
      type?: ProtocolType;
      listenPort?: number;
      dns1?: string;
      dns2?: string;
      mtu?: number;
      awgVersion?: '1.5' | '2.0' | '3.x';
      subnet?: string;
    };

    const allowedTypes: ProtocolType[] = ['amnezia-awg', 'wireguard', 'openvpn', 'openvpn-cloak'];
    if (!type || !allowedTypes.includes(type)) {
      res.status(400).json({ error: 'Unsupported protocol type.' });
      return;
    }

    const defaults = defaultImageForProtocol(type);
    const port = Number(listenPort) || defaults.port;
    if (port < 1 || port > 65535) {
      res.status(400).json({ error: 'Port must be between 1 and 65535.' });
      return;
    }
    const portConflict = db.containers.find(
      (existing) => existing.transport === defaults.transport && existing.listenPort === port,
    );
    if (portConflict) {
      res.status(409).json({
        error: `Port ${defaults.transport.toUpperCase()}/${port} is already assigned to ${portConflict.name}.`,
      });
      return;
    }

    const subnetIndex = db.containers.length + 1;
    const candidateSubnet = subnet?.trim() || `10.8.${10 + subnetIndex}.0/24`;
    if (!parseIpv4CidrRange(candidateSubnet)) {
      res.status(400).json({ error: 'Subnet must be a valid IPv4 CIDR between /8 and /30.' });
      return;
    }
    const colliding = db.containers.find((existing) => doIpv4CidrsOverlap(candidateSubnet, existing.subnet));
    if (colliding) {
      res.status(409).json({
        error: `Subnet ${candidateSubnet} overlaps with existing container ${colliding.name} (${colliding.subnet}).`,
      });
      return;
    }

    const keys = generateX25519KeyPair();
    const container: ProtocolContainer = {
      id: `cnt-${crypto.randomUUID().slice(0, 8)}`,
      name: `${defaults.name}-${subnetIndex}`,
      type,
      image: defaults.image,
      installedDigest: `sha256:${crypto.randomBytes(6).toString('hex')}`,
      latestDigest: `sha256:${crypto.randomBytes(6).toString('hex')}`,
      installedVersion: defaults.version,
      latestVersion: defaults.version,
      updateAvailable: false,
      status: 'running',
      listenPort: port,
      transport: defaults.transport,
      subnet: candidateSubnet,
      dnsPreset: 'cloudflare',
      dns1: dns1?.trim() || db.settings.defaultDns1,
      dns2: dns2?.trim() || db.settings.defaultDns2,
      splitTunnelMode: 'all',
      allowedIps: '0.0.0.0/0',
      mtu: Number(mtu) || (type === 'amnezia-awg' ? 1380 : 1420),
      persistentKeepalive: 25,
      ipv6Enabled: false,
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      configRevision: 1,
      lastUpdatedAt: new Date().toISOString(),
      ...(type === 'amnezia-awg' ? { awgParams: randomizeAwgParams(awgVersion || '2.0') } : {}),
      ...(type === 'openvpn' || type === 'openvpn-cloak'
        ? {
            openVpnParams: {
              cipher: 'AES-256-GCM',
              tlsCryptEnabled: true,
              cloakEnabled: type === 'openvpn-cloak',
              cloakServerName: 'www.bing.com',
              cloakPort: 443,
              cloakPublicKey: keys.publicKey,
              cloakPrivateKey: keys.privateKey,
              cloakAdminUid: generateCloakUid(),
            },
          }
        : {}),
    };

    db.containers.push(container);
    db.updateHistory.unshift({
      id: `upd-${crypto.randomUUID().slice(0, 8)}`,
      type: 'container_update',
      target: container.name,
      summary: `Provisioned ${container.image} on ${container.transport.toUpperCase()}/${container.listenPort}`,
      status: 'success',
      timestamp: new Date().toISOString(),
    });
    saveDatabase(db);
    try {
      await syncContainerRuntime(container, db.clients);
    } catch (err) {
      console.error(`Failed starting container ${container.name}:`, err);
    }
    res.status(201).json(sanitizeContainerForClient(container));
  });

  app.patch('/api/containers/:id', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const container = db.containers.find((c) => c.id === req.params.id);
    if (!container) {
      res.status(404).json({ error: 'Container not found.' });
      return;
    }

    const body = req.body as {
      expectedRevision?: number;
      listenPort?: number;
      dnsPreset?: 'cloudflare' | 'adguard' | 'quad9' | 'custom';
      dns1?: string;
      dns2?: string;
      splitTunnelMode?: 'all' | 'bypass-lan' | 'custom';
      allowedIps?: string;
      mtu?: number;
      persistentKeepalive?: number;
      ipv6Enabled?: boolean;
      awgParams?: AwgParams;
      openVpnParams?: Partial<NonNullable<ProtocolContainer['openVpnParams']>>;
    };

    if (
      body.expectedRevision !== undefined &&
      Number(body.expectedRevision) !== container.configRevision
    ) {
      res.status(409).json({
        error: `Config revision conflict: expected #${body.expectedRevision}, current is #${container.configRevision}. Refresh before saving.`,
      });
      return;
    }

    if (body.listenPort !== undefined) {
      const p = Number(body.listenPort);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        res.status(400).json({ error: 'Invalid port number.' });
        return;
      }
      const portConflict = db.containers.find(
        (existing) =>
          existing.id !== container.id &&
          existing.transport === container.transport &&
          existing.listenPort === p,
      );
      if (portConflict) {
        res.status(409).json({
          error: `Port ${container.transport.toUpperCase()}/${p} is already assigned to ${portConflict.name}.`,
        });
        return;
      }
      container.listenPort = p;
    }
    if (body.mtu !== undefined) {
      const m = Number(body.mtu);
      if (!Number.isInteger(m) || m < 1200 || m > 1500) {
        res.status(400).json({ error: 'MTU must be between 1200 and 1500.' });
        return;
      }
      container.mtu = m;
    }
    if (body.persistentKeepalive !== undefined) {
      const k = Number(body.persistentKeepalive);
      if (!Number.isInteger(k) || k < 0 || k > 120) {
        res.status(400).json({ error: 'PersistentKeepalive must be between 0 and 120 seconds.' });
        return;
      }
      container.persistentKeepalive = k;
    }
    if (typeof body.ipv6Enabled === 'boolean') {
      container.ipv6Enabled = body.ipv6Enabled;
    }
    if (body.dnsPreset && ['cloudflare', 'adguard', 'quad9', 'custom'].includes(body.dnsPreset)) {
      container.dnsPreset = body.dnsPreset;
    }
    if (typeof body.dns1 === 'string' && body.dns1.trim()) container.dns1 = body.dns1.trim();
    if (typeof body.dns2 === 'string' && body.dns2.trim()) container.dns2 = body.dns2.trim();
    if (body.splitTunnelMode && ['all', 'bypass-lan', 'custom'].includes(body.splitTunnelMode)) {
      container.splitTunnelMode = body.splitTunnelMode;
    }
    if (typeof body.allowedIps === 'string' && body.allowedIps.trim()) {
      const cleaned = body.allowedIps
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (cleaned.length === 0 || cleaned.some((c) => !/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(c))) {
        res.status(400).json({ error: 'AllowedIPs must contain valid comma-separated CIDR ranges.' });
        return;
      }
      container.allowedIps = cleaned.join(', ');
    }

    if (body.awgParams && container.type === 'amnezia-awg') {
      const validationErr = validateAwgParams(body.awgParams);
      if (validationErr) {
        res.status(400).json({ error: validationErr });
        return;
      }
      const hpkErr = validateHpkConstraints(body.awgParams, Boolean(container.awgHeaderProtectionKey));
      if (hpkErr) {
        res.status(400).json({ error: hpkErr });
        return;
      }
      container.awgParams = { ...body.awgParams };
    }

    if (body.openVpnParams && container.openVpnParams) {
      if (typeof body.openVpnParams.cloakServerName === 'string') {
        container.openVpnParams.cloakServerName = body.openVpnParams.cloakServerName.trim() || 'www.bing.com';
      }
      if (body.openVpnParams.cloakPort !== undefined) {
        const cp = Number(body.openVpnParams.cloakPort);
        if (!Number.isInteger(cp) || cp < 1 || cp > 65535) {
          res.status(400).json({ error: 'Invalid Cloak port.' });
          return;
        }
        container.openVpnParams.cloakPort = cp;
      }
      if (body.openVpnParams.cipher === 'AES-256-GCM' || body.openVpnParams.cipher === 'CHACHA20-POLY1305') {
        container.openVpnParams.cipher = body.openVpnParams.cipher;
      }
      if (typeof body.openVpnParams.cloakEnabled === 'boolean') {
        container.openVpnParams.cloakEnabled = body.openVpnParams.cloakEnabled;
      }
    }

    container.configRevision += 1;
    container.lastUpdatedAt = new Date().toISOString();

    db.updateHistory.unshift({
      id: `upd-${crypto.randomUUID().slice(0, 8)}`,
      type: 'config_revision',
      target: container.name,
      summary: `Updated parameters & bumped config revision #${container.configRevision} for dynamic /sub auto-update`,
      status: 'success',
      timestamp: new Date().toISOString(),
    });

    saveDatabase(db);
    try {
      await syncContainerRuntime(container, db.clients);
    } catch (err) {
      console.error(`Failed syncing updated container ${container.name}:`, err);
    }
    res.json(sanitizeContainerForClient(container));
  });

  app.get('/api/containers/:id/runtime', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const container = db.containers.find((c) => c.id === req.params.id);
    if (!container) {
      res.status(404).json({ error: 'Container not found.' });
      return;
    }
    try {
      const now = Date.now();
      const expectedKeys = new Set(
        db.clients
          .filter(
            (cli) =>
              cli.containerId === container.id &&
              cli.enabled &&
              (!cli.expiresAt || new Date(cli.expiresAt).getTime() > now),
          )
          .map((cli) => cli.publicKey),
      );
      const status = await getContainerRuntimeStatus(container, runtimeMode, expectedKeys);
      res.json(status);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to inspect container runtime.' });
    }
  });

  app.post('/api/containers/:id/reconcile', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const container = db.containers.find((c) => c.id === req.params.id);
    if (!container) {
      res.status(404).json({ error: 'Container not found.' });
      return;
    }
    try {
      const syncRes = await syncContainerRuntime(container, db.clients, { peerOnly: true });
      db.updateHistory.unshift({
        id: `upd-${crypto.randomUUID().slice(0, 8)}`,
        type: 'config_revision',
        target: container.name,
        summary: `Reconciled live runtime config (${syncRes.output})`,
        status: 'success',
        timestamp: new Date().toISOString(),
      });
      if (db.updateHistory.length > 50) db.updateHistory.length = 50;
      saveDatabase(db);
      const expectedKeys = new Set(
        db.clients
          .filter((cli) => cli.containerId === container.id && cli.enabled)
          .map((cli) => cli.publicKey),
      );
      const status = await getContainerRuntimeStatus(container, runtimeMode, expectedKeys);
      res.json({ ok: true, output: syncRes.output, status });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Reconcile failed.' });
    }
  });

  app.post('/api/containers/:id/awg-header-protection-key', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const container = db.containers.find((c) => c.id === req.params.id);
    if (!container || container.type !== 'amnezia-awg') {
      res.status(404).json({ error: 'AmneziaWG container not found.' });
      return;
    }
    if (container.awgHeaderProtectionKey) {
      res.status(409).json({ error: 'AWG 3.1 HeaderProtectionKey is already provisioned for this container.' });
      return;
    }
    const hpkErr = validateHpkConstraints(container.awgParams, true);
    if (hpkErr) {
      res.status(400).json({ error: hpkErr });
      return;
    }
    container.awgHeaderProtectionKey = generateHeaderProtectionKey();
    container.configRevision += 1;
    container.lastUpdatedAt = new Date().toISOString();
    db.updateHistory.unshift({
      id: `upd-${crypto.randomUUID().slice(0, 8)}`,
      type: 'config_revision',
      target: container.name,
      summary: `Provisioned one-time AWG 3.1 HeaderProtectionKey (HPK1) · rev #${container.configRevision}`,
      status: 'success',
      timestamp: new Date().toISOString(),
    });
    if (db.updateHistory.length > 50) db.updateHistory.length = 50;
    saveDatabase(db);
    try {
      await syncContainerRuntime(container, db.clients);
    } catch (err) {
      console.error(`Failed syncing container after HPK provisioning ${container.name}:`, err);
    }
    res.json(sanitizeContainerForClient(container));
  });

  app.post('/api/containers/:id/toggle', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const container = db.containers.find((c) => c.id === req.params.id);
    if (!container) {
      res.status(404).json({ error: 'Container not found.' });
      return;
    }
    const nextStatus: 'running' | 'stopped' = container.status === 'running' ? 'stopped' : 'running';
    try {
      await toggleHostContainer(container, nextStatus, db.clients);
      container.status = nextStatus;
      saveDatabase(db);
      res.json(sanitizeContainerForClient(container));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Container toggle failed.' });
    }
  });

  app.post('/api/containers/:id/rotate-awg', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const container = db.containers.find((c) => c.id === req.params.id);
    if (!container || container.type !== 'amnezia-awg') {
      res.status(404).json({ error: 'AmneziaWG container not found.' });
      return;
    }
    const requestedVersion = (req.body as { protocolVersion?: AwgParams['protocolVersion'] })?.protocolVersion;
    const version = container.awgHeaderProtectionKey
      ? '3.x'
      : (requestedVersion || container.awgParams?.protocolVersion || '2.0');
    container.awgParams = randomizeAwgParams(version);
    container.configRevision += 1;
    container.lastUpdatedAt = new Date().toISOString();

    db.updateHistory.unshift({
      id: `upd-${crypto.randomUUID().slice(0, 8)}`,
      type: 'config_revision',
      target: container.name,
      summary: `Rotated AWG ${version} obfuscation headers (Jc=${container.awgParams.Jc}) · rev #${container.configRevision}`,
      status: 'success',
      timestamp: new Date().toISOString(),
    });
    saveDatabase(db);
    try {
      await syncContainerRuntime(container, db.clients);
    } catch (err) {
      console.error(`Failed syncing rotated AWG container ${container.name}:`, err);
    }
    res.json(sanitizeContainerForClient(container));
  });

  app.post('/api/containers/:id/update-image', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const container = db.containers.find((c) => c.id === req.params.id);
    if (!container) {
      res.status(404).json({ error: 'Container not found.' });
      return;
    }
    try {
      const result = await pullAndRecreateAmneziaContainer(container);
      container.installedDigest = container.latestDigest || result.newDigest;
      container.installedVersion = container.latestVersion;
      container.updateAvailable = false;
      container.lastUpdatedAt = new Date().toISOString();
      await syncContainerRuntime(container, db.clients);
      db.updateHistory.unshift({
        id: `upd-${crypto.randomUUID().slice(0, 8)}`,
        type: 'container_update',
        target: container.name,
        summary: `Updated ${container.image} to ${container.installedVersion} (${result.log})`,
        status: 'success',
        timestamp: new Date().toISOString(),
      });
      saveDatabase(db);
      res.json(sanitizeContainerForClient(container));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Image update failed.' });
    }
  });

  app.delete('/api/containers/:id', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const idx = db.containers.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Container not found.' });
      return;
    }
    const [removed] = db.containers.splice(idx, 1);
    db.clients = db.clients.filter((cli) => cli.containerId !== removed.id);
    saveDatabase(db);
    await removeHostContainer(removed.name);
    res.json({ ok: true });
  });

  // --- Client / Peer Routes ---
  app.post('/api/clients', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const { name, note, containerId, trafficLimitGb, expiresDays } = req.body as {
      name?: string;
      note?: string;
      containerId?: string;
      trafficLimitGb?: number | null;
      expiresDays?: number | null;
    };

    if (!name || name.trim().length < 1) {
      res.status(400).json({ error: 'Client name is required.' });
      return;
    }
    const container = db.containers.find((c) => c.id === containerId);
    if (!container) {
      res.status(404).json({ error: 'Selected protocol container not found.' });
      return;
    }

    const assignedIp = allocateNextIp(db, container);
    const keys = generateX25519KeyPair();
    const client: VpnClient = {
      id: `cli-${crypto.randomUUID().slice(0, 8)}`,
      name: name.trim(),
      note: (note || '').trim(),
      containerId: container.id,
      enabled: true,
      assignedIp,
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      presharedKey: generatePresharedKey(),
      cloakUid: container.type === 'openvpn-cloak' || container.type === 'openvpn' ? generateCloakUid() : undefined,
      subscriptionToken: generateSubscriptionToken(),
      configRevisionSynced: container.configRevision,
      trafficLimitGb: trafficLimitGb && trafficLimitGb > 0 ? Number(trafficLimitGb) : null,
      rxBytes: 0,
      txBytes: 0,
      expiresAt: expiresDays && expiresDays > 0 ? new Date(Date.now() + Number(expiresDays) * 86400 * 1000).toISOString() : null,
      lastHandshakeAt: null,
      createdAt: new Date().toISOString(),
    };

    db.clients.unshift(client);
    db.updateHistory.unshift({
      id: `upd-${crypto.randomUUID().slice(0, 8)}`,
      type: 'client_created',
      target: client.name,
      summary: `Issued ${container.name} peer (${client.assignedIp})`,
      status: 'success',
      timestamp: new Date().toISOString(),
    });
    if (db.updateHistory.length > 50) db.updateHistory.length = 50;
    saveDatabase(db);
    try {
      await syncContainerRuntime(container, db.clients, { peerOnly: true });
    } catch (err) {
      console.error(`Failed syncing new peer on ${container.name}:`, err);
    }
    res.status(201).json(sanitizeClientForList(client));
  });

  app.post('/api/clients/bulk', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const { prefix, count, note, containerId, trafficLimitGb, expiresDays } = req.body as {
      prefix?: string;
      count?: number;
      note?: string;
      containerId?: string;
      trafficLimitGb?: number | null;
      expiresDays?: number | null;
    };

    const cleanPrefix = typeof prefix === 'string' ? prefix.trim() : '';
    const batchCount = Number(count);
    if (!cleanPrefix || !Number.isInteger(batchCount) || batchCount < 1 || batchCount > 20) {
      res.status(400).json({ error: 'Batch prefix is required and count must be between 1 and 20.' });
      return;
    }
    const container = db.containers.find((c) => c.id === containerId);
    if (!container) {
      res.status(404).json({ error: 'Selected protocol container not found.' });
      return;
    }

    const created: VpnClient[] = [];
    const expiresAt =
      expiresDays && expiresDays > 0
        ? new Date(Date.now() + Number(expiresDays) * 86400 * 1000).toISOString()
        : null;
    const limitVal = trafficLimitGb && trafficLimitGb > 0 ? Number(trafficLimitGb) : null;
    const nowIso = new Date().toISOString();

    for (let i = 1; i <= batchCount; i++) {
      const suffix = String(i).padStart(2, '0');
      const assignedIp = allocateNextIp(db, container);
      const keys = generateX25519KeyPair();
      const cli: VpnClient = {
        id: `cli-${crypto.randomUUID().slice(0, 8)}`,
        name: batchCount === 1 ? cleanPrefix : `${cleanPrefix}-${suffix}`,
        note: (note || '').trim(),
        containerId: container.id,
        enabled: true,
        assignedIp,
        publicKey: keys.publicKey,
        privateKey: keys.privateKey,
        presharedKey: generatePresharedKey(),
        cloakUid:
          container.type === 'openvpn-cloak' || container.type === 'openvpn'
            ? generateCloakUid()
            : undefined,
        subscriptionToken: generateSubscriptionToken(),
        configRevisionSynced: container.configRevision,
        trafficLimitGb: limitVal,
        rxBytes: 0,
        txBytes: 0,
        expiresAt,
        lastHandshakeAt: null,
        createdAt: nowIso,
      };
      db.clients.unshift(cli);
      created.push(cli);
    }

    db.updateHistory.unshift({
      id: `upd-${crypto.randomUUID().slice(0, 8)}`,
      type: 'client_created',
      target: `${cleanPrefix} (×${batchCount})`,
      summary: `Batch-provisioned ${batchCount} peers on ${container.name}`,
      status: 'success',
      timestamp: nowIso,
    });
    if (db.updateHistory.length > 50) db.updateHistory.length = 50;
    saveDatabase(db);
    try {
      await syncContainerRuntime(container, db.clients, { peerOnly: true });
    } catch (err) {
      console.error(`Failed syncing batch peers on ${container.name}:`, err);
    }
    res.status(201).json({
      count: created.length,
      clients: created.map(sanitizeClientForList),
    });
  });

  app.patch('/api/clients/:id', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const client = db.clients.find((c) => c.id === req.params.id);
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }
    const { name, note, enabled, trafficLimitGb, expiresDays, expiresAt } = req.body as {
      name?: string;
      note?: string;
      enabled?: boolean;
      trafficLimitGb?: number | null;
      expiresDays?: number | null;
      expiresAt?: string | null;
    };
    if (typeof name === 'string' && name.trim()) client.name = name.trim();
    if (typeof note === 'string') client.note = note.trim();
    if (typeof enabled === 'boolean') {
      const wasEnabled = client.enabled;
      client.enabled = enabled;
      if (enabled) client.quotaExceededAt = null;
      if (wasEnabled && !enabled) {
        db.updateHistory.unshift({
          id: `upd-${crypto.randomUUID().slice(0, 8)}`,
          type: 'client_disabled',
          target: client.name,
          summary: `Revoked peer tunnel access (${client.assignedIp})`,
          status: 'success',
          timestamp: new Date().toISOString(),
        });
        if (db.updateHistory.length > 50) db.updateHistory.length = 50;
      }
    }
    if (expiresDays !== undefined) {
      if (expiresDays === null || Number(expiresDays) <= 0) {
        client.expiresAt = null;
      } else {
        const d = Number(expiresDays);
        if (!Number.isFinite(d) || d > 3650) {
          res.status(400).json({ error: 'expiresDays must be between 1 and 3650.' });
          return;
        }
        client.expiresAt = new Date(Date.now() + d * 86400 * 1000).toISOString();
      }
    } else if (expiresAt !== undefined) {
      if (expiresAt === null || expiresAt === '') {
        client.expiresAt = null;
      } else {
        const parsed = Date.parse(expiresAt);
        if (!Number.isFinite(parsed)) {
          res.status(400).json({ error: 'Invalid expiresAt timestamp.' });
          return;
        }
        client.expiresAt = new Date(parsed).toISOString();
      }
    }
    if (trafficLimitGb !== undefined) {
      client.trafficLimitGb = trafficLimitGb && trafficLimitGb > 0 ? Number(trafficLimitGb) : null;
      const effectiveLimitGb = client.trafficLimitGb ?? db.settings.defaultMonthlyLimitGb;
      const limitBytes = effectiveLimitGb ? effectiveLimitGb * 1024 * 1024 * 1024 : 0;
      if (limitBytes === 0 || client.rxBytes + client.txBytes < limitBytes) {
        if (client.quotaExceededAt) {
          client.quotaExceededAt = null;
          client.enabled = true;
        }
      }
    }
    saveDatabase(db);
    const container = db.containers.find((c) => c.id === client.containerId);
    if (container) {
      try {
        await syncContainerRuntime(container, db.clients, { peerOnly: true });
      } catch (err) {
        console.error(`Failed syncing updated peer on ${container.name}:`, err);
      }
    }
    res.json(sanitizeClientForList(client));
  });

  app.post('/api/clients/:id/rotate-keys', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const client = db.clients.find((c) => c.id === req.params.id);
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }
    const keys = generateX25519KeyPair();
    client.publicKey = keys.publicKey;
    client.privateKey = keys.privateKey;
    client.presharedKey = generatePresharedKey();
    if (client.cloakUid) {
      client.cloakUid = generateCloakUid();
    }
    saveDatabase(db);
    const container = db.containers.find((c) => c.id === client.containerId);
    if (container) {
      try {
        await syncContainerRuntime(container, db.clients, { peerOnly: true });
      } catch (err) {
        console.error(`Failed syncing rotated peer keys on ${container.name}:`, err);
      }
    }
    res.json(sanitizeClientForList(client));
  });

  app.post('/api/clients/:id/rotate-sub-token', requireAuth, (req, res) => {
    const db = loadDatabase(runtimeMode);
    const client = db.clients.find((c) => c.id === req.params.id);
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }
    client.subscriptionToken = generateSubscriptionToken();
    saveDatabase(db);
    res.json(sanitizeClientForList(client));
  });

  app.post('/api/clients/:id/reset-traffic', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const client = db.clients.find((c) => c.id === req.params.id);
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }
    const wasDisabled = !client.enabled;
    client.rxBytes = 0;
    client.txBytes = 0;
    if (client.quotaExceededAt) {
      client.quotaExceededAt = null;
      client.enabled = true;
    }
    saveDatabase(db);
    if (wasDisabled && client.enabled) {
      const container = db.containers.find((c) => c.id === client.containerId);
      if (container) {
        try {
          await syncContainerRuntime(container, db.clients, { peerOnly: true });
        } catch (err) {
          console.error(`Failed re-enabling peer on ${container.name}:`, err);
        }
      }
    }
    res.json(sanitizeClientForList(client));
  });

  // --- Traffic Quota Manager Routes ---
  app.post('/api/quotas/enforce', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const body = (req.body || {}) as { wasmEngine?: string; executionUs?: number };
    const result = enforceMonthlyQuotas(db, {
      engine: typeof body.wasmEngine === 'string' ? body.wasmEngine : undefined,
      executionUs: typeof body.executionUs === 'number' ? body.executionUs : undefined,
    });
    if (result.disabledIds.length > 0) {
      const disabledSet = new Set(result.disabledIds);
      const affectedIds = new Set(db.clients.filter((c) => disabledSet.has(c.id)).map((c) => c.containerId));
      for (const cid of affectedIds) {
        const cnt = db.containers.find((c) => c.id === cid);
        if (cnt) {
          await syncContainerRuntime(cnt, db.clients, { peerOnly: true }).catch(() => {});
        }
      }
    }
    res.json({
      disabledIds: result.disabledIds,
      warnedIds: result.warnedIds,
      didResetMonth: result.didResetMonth,
      newNotifications: result.newNotifications,
      quotaNotifications: db.quotaNotifications.slice(0, 50),
      clients: db.clients.map(sanitizeClientForList),
    });
  });

  app.post('/api/quotas/notifications/:id/ack', requireAuth, (req, res) => {
    const db = loadDatabase(runtimeMode);
    const item = db.quotaNotifications.find((n) => n.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    item.acknowledged = true;
    saveDatabase(db);
    res.json({ ok: true });
  });

  app.post('/api/quotas/notifications/ack-all', requireAuth, (_req, res) => {
    const db = loadDatabase(runtimeMode);
    for (const n of db.quotaNotifications) {
      n.acknowledged = true;
    }
    saveDatabase(db);
    res.json({ ok: true });
  });

  app.post('/api/quotas/reset-monthly', requireAuth, async (_req, res) => {
    const db = loadDatabase(runtimeMode);
    const currentMonth = new Date().toISOString().slice(0, 7);
    db.settings.lastQuotaResetMonth = currentMonth;
    const reenabledContainerIds = new Set<string>();
    for (const cli of db.clients) {
      cli.rxBytes = 0;
      cli.txBytes = 0;
      if (cli.quotaExceededAt) {
        cli.enabled = true;
        cli.quotaExceededAt = null;
        reenabledContainerIds.add(cli.containerId);
      }
    }
    db.updateHistory.unshift({
      id: `upd-${crypto.randomUUID().slice(0, 8)}`,
      type: 'quota_enforced',
      target: 'Monthly Cycle',
      summary: `Manual monthly quota counter reset (${currentMonth})`,
      status: 'success',
      timestamp: new Date().toISOString(),
    });
    if (db.updateHistory.length > 50) db.updateHistory.length = 50;
    saveDatabase(db);
    for (const cid of reenabledContainerIds) {
      const cnt = db.containers.find((c) => c.id === cid);
      if (cnt) {
        await syncContainerRuntime(cnt, db.clients, { peerOnly: true }).catch(() => {});
      }
    }
    res.json({ ok: true, clients: db.clients.map(sanitizeClientForList) });
  });

  app.post('/api/quotas/simulate-usage', requireAuth, (req, res) => {
    const db = loadDatabase(runtimeMode);
    if (db.settings.runtimeMode !== 'sandbox') {
      res.status(400).json({ error: 'Traffic simulation is only available in sandbox preview mode.' });
      return;
    }
    const { clientId, addGb } = req.body as { clientId?: string; addGb?: number };
    const client = db.clients.find((c) => c.id === clientId);
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }
    const gb = Number(addGb);
    if (!Number.isFinite(gb) || gb <= 0 || gb > 500) {
      res.status(400).json({ error: 'addGb must be between 0.1 and 500.' });
      return;
    }
    client.rxBytes += Math.round(gb * 1024 * 1024 * 1024);
    saveDatabase(db);
    res.json(sanitizeClientForList(client));
  });

  app.get('/api/clients/:id/export', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    const db = loadDatabase(runtimeMode);
    const client = db.clients.find((c) => c.id === req.params.id);
    if (!client) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }
    if (!client.enabled) {
      res.status(403).json({ error: 'Client access is disabled. Enable the peer before exporting config.' });
      return;
    }
    if (client.expiresAt && new Date(client.expiresAt).getTime() <= Date.now()) {
      res.status(403).json({ error: 'Client subscription has expired.' });
      return;
    }
    const container = db.containers.find((c) => c.id === client.containerId);
    if (!container) {
      res.status(404).json({ error: 'Container not found.' });
      return;
    }
    res.json(getClientBundle(req, container, client, db.settings.publicHost));
  });

  app.delete('/api/clients/:id', requireAuth, async (req, res) => {
    const db = loadDatabase(runtimeMode);
    const idx = db.clients.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Client not found.' });
      return;
    }
    const [removed] = db.clients.splice(idx, 1);
    saveDatabase(db);
    const container = db.containers.find((c) => c.id === removed.containerId);
    if (container) {
      try {
        await syncContainerRuntime(container, db.clients, { peerOnly: true });
      } catch (err) {
        console.error(`Failed syncing peer removal on ${container.name}:`, err);
      }
    }
    res.json({ ok: true });
  });

  // --- Auto-Update & Settings Routes ---
  app.post('/api/updates/check', requireAuth, (_req, res) => {
    const db = loadDatabase(runtimeMode);
    db.settings.lastUpdateCheckAt = new Date().toISOString();
    saveDatabase(db);
    res.json({
      checkedAt: db.settings.lastUpdateCheckAt,
      containers: db.containers.map(sanitizeContainerForClient),
    });
  });

  app.post('/api/updates/run-all', requireAuth, async (_req, res) => {
    const db = loadDatabase(runtimeMode);
    for (const container of db.containers) {
      if (container.updateAvailable) {
        const result = await pullAndRecreateAmneziaContainer(container);
        container.installedDigest = container.latestDigest || result.newDigest;
        container.installedVersion = container.latestVersion;
        container.updateAvailable = false;
        container.lastUpdatedAt = new Date().toISOString();
        await syncContainerRuntime(container, db.clients).catch((err) => {
          console.error(`Failed syncing updated container ${container.name}:`, err);
        });
        db.updateHistory.unshift({
          id: `upd-${crypto.randomUUID().slice(0, 8)}`,
          type: 'container_update',
          target: container.name,
          summary: `Auto-updated ${container.image} -> ${container.installedVersion}`,
          status: 'success',
          timestamp: new Date().toISOString(),
        });
      }
    }
    db.settings.lastUpdateCheckAt = new Date().toISOString();
    saveDatabase(db);
    res.json({
      containers: db.containers.map(sanitizeContainerForClient),
      updateHistory: db.updateHistory.slice(0, 20),
    });
  });

  app.post('/api/backup/export', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const { passphrase } = (req.body || {}) as { passphrase?: string };
    if (typeof passphrase !== 'string' || passphrase.trim().length < 6) {
      res.status(400).json({ error: 'Backup passphrase must be at least 6 characters.' });
      return;
    }
    const db = loadDatabase(runtimeMode);
    const payload = JSON.stringify({
      format: 'amnezia-panel-backup-v1',
      exportedAt: new Date().toISOString(),
      database: db,
    });
    const archive = encryptBackupArchive(payload, passphrase);
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.json({
      fileName: `amnezia-panel-${dateStamp}.amzbak`,
      archive,
    });
  });

  app.post('/api/backup/restore', requireAuth, async (req, res) => {
    const retrySec = getAuthRateLimitRemainingSec(req);
    if (retrySec > 0) {
      res.setHeader('Retry-After', String(retrySec));
      res.status(429).json({ error: `Too many failed backup decryption attempts. Retry in ${retrySec}s.` });
      return;
    }
    const { archive, passphrase } = (req.body || {}) as {
      archive?: string;
      passphrase?: string;
    };
    if (typeof archive !== 'string' || !archive.trim() || typeof passphrase !== 'string' || passphrase.trim().length < 6) {
      res.status(400).json({ error: 'Encrypted archive and passphrase (min 6 chars) are required.' });
      return;
    }
    let parsed: { format?: string; database?: PanelDatabase };
    try {
      const jsonText = decryptBackupArchive(archive, passphrase);
      parsed = JSON.parse(jsonText) as { format?: string; database?: PanelDatabase };
    } catch {
      recordFailedAuthAttempt(req);
      res.status(400).json({ error: 'Failed to decrypt backup: check passphrase or file integrity.' });
      return;
    }
    clearFailedAuthAttempts(req);
    if (
      parsed.format !== 'amnezia-panel-backup-v1' ||
      !parsed.database ||
      !Array.isArray(parsed.database.containers) ||
      !Array.isArray(parsed.database.clients) ||
      !parsed.database.settings
    ) {
      res.status(400).json({ error: 'Backup file structure is invalid or unsupported.' });
      return;
    }

    const currentDb = loadDatabase(runtimeMode);
    const nextSessionVersion = Math.max(
      (currentDb.auth.sessionVersion ?? 1) + 1,
      (parsed.database.auth?.sessionVersion ?? 1) + 1,
    );
    const nextAuth = parsed.database.auth?.passwordHash
      ? { ...parsed.database.auth, sessionVersion: nextSessionVersion }
      : { ...currentDb.auth, sessionVersion: nextSessionVersion };

    const restored: PanelDatabase = {
      ...parsed.database,
      auth: nextAuth,
      settings: {
        ...parsed.database.settings,
        runtimeMode,
      },
    };
    restored.updateHistory = [
      {
        id: `upd-${crypto.randomUUID().slice(0, 8)}`,
        type: 'config_revision' as const,
        target: 'Backup Restore',
        summary: `Restored ${restored.containers.length} containers & ${restored.clients.length} peers from AMB1 archive`,
        status: 'success' as const,
        timestamp: new Date().toISOString(),
      },
      ...(restored.updateHistory || []),
    ].slice(0, 50);

    saveDatabase(restored);
    if (runtimeMode === 'docker') {
      await syncAllContainersRuntime(restored).catch((err) => {
        console.error('Failed syncing containers after backup restore:', err);
      });
    }
    const effectiveUser = process.env.PANEL_ADMIN_USER?.trim() || restored.auth.username;
    const token = signSessionToken(effectiveUser, nextSessionVersion);
    res.json({
      ok: true,
      containersRestored: restored.containers.length,
      clientsRestored: restored.clients.length,
      token,
      username: effectiveUser,
    });
  });

  app.patch('/api/settings', requireAuth, (req, res) => {
    const db = loadDatabase(runtimeMode);
    const body = req.body as Partial<typeof db.settings>;
    if (typeof body.publicHost === 'string' && body.publicHost.trim()) {
      db.settings.publicHost = body.publicHost.trim();
    }
    if (typeof body.panelBasePath === 'string' && body.panelBasePath.startsWith('/')) {
      db.settings.panelBasePath = body.panelBasePath.trim();
    }
    if (typeof body.autoUpdateContainers === 'boolean') {
      db.settings.autoUpdateContainers = body.autoUpdateContainers;
    }
    if (typeof body.dpiWatchdogEnabled === 'boolean') {
      db.settings.dpiWatchdogEnabled = body.dpiWatchdogEnabled;
    }
    if (typeof body.autoUpdateCron === 'string' && body.autoUpdateCron.trim()) {
      db.settings.autoUpdateCron = body.autoUpdateCron.trim();
    }
    if (typeof body.defaultDns1 === 'string' && body.defaultDns1.trim()) {
      db.settings.defaultDns1 = body.defaultDns1.trim();
    }
    if (typeof body.defaultDns2 === 'string' && body.defaultDns2.trim()) {
      db.settings.defaultDns2 = body.defaultDns2.trim();
    }
    if (body.subRefreshHours !== undefined) {
      const h = Number(body.subRefreshHours);
      if (Number.isInteger(h) && h >= 1 && h <= 168) {
        db.settings.subRefreshHours = h;
      }
    }
    if (typeof body.autoDisableOnQuota === 'boolean') {
      db.settings.autoDisableOnQuota = body.autoDisableOnQuota;
    }
    if (body.defaultMonthlyLimitGb !== undefined) {
      if (body.defaultMonthlyLimitGb === null || Number(body.defaultMonthlyLimitGb) <= 0) {
        db.settings.defaultMonthlyLimitGb = null;
      } else {
        const lim = Number(body.defaultMonthlyLimitGb);
        if (!Number.isFinite(lim) || lim > 100000) {
          res.status(400).json({ error: 'Default monthly limit must be between 1 and 100000 GB.' });
          return;
        }
        db.settings.defaultMonthlyLimitGb = Math.round(lim);
      }
    }
    if (body.quotaWarnPct !== undefined) {
      const wp = Number(body.quotaWarnPct);
      if (!Number.isInteger(wp) || wp < 10 || wp > 99) {
        res.status(400).json({ error: 'Warning threshold must be between 10% and 99%.' });
        return;
      }
      db.settings.quotaWarnPct = wp;
    }
    if (body.quotaResetDay !== undefined) {
      const rd = Number(body.quotaResetDay);
      if (!Number.isInteger(rd) || rd < 1 || rd > 28) {
        res.status(400).json({ error: 'Monthly reset day must be between 1 and 28.' });
        return;
      }
      db.settings.quotaResetDay = rd;
    }
    if (typeof body.quotaWebhookUrl === 'string') {
      const check = validateSafeWebhookUrl(body.quotaWebhookUrl);
      if (!check.valid) {
        res.status(400).json({ error: check.error });
        return;
      }
      db.settings.quotaWebhookUrl = check.url;
    }
    saveDatabase(db);
    res.json(db.settings);
  });

  app.post('/api/settings/rotate-master-key', requireAuth, (_req, res) => {
    const db = loadDatabase(runtimeMode);
    try {
      const result = rotateFileMasterKey(db);
      db.updateHistory.unshift({
        id: `upd-${crypto.randomUUID().slice(0, 8)}`,
        type: 'config_revision' as const,
        target: 'Master Key',
        summary: `Rotated local AES-256-GCM master key (${result.fingerprint}) across ${result.reencryptedCount} secrets`,
        status: 'success' as const,
        timestamp: new Date().toISOString(),
      });
      if (db.updateHistory.length > 50) db.updateHistory.length = 50;
      saveDatabase(db);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(409).json({
        error: err instanceof Error ? err.message : 'Failed to rotate master key.',
      });
    }
  });

  // --- Rust Agent Telemetry, Live Probes & DPI Watchdog Auto-Heal ---
  app.get('/api/diagnostics', requireAuth, async (_req, res) => {
    const db = loadDatabase(runtimeMode);
    const awgContainer = db.containers.find((c) => c.type === 'amnezia-awg');
    const diagnostics = await collectNodeDiagnostics(awgContainer, false);
    res.json(diagnostics);
  });

  app.post('/api/diagnostics/probe', requireAuth, async (_req, res) => {
    const db = loadDatabase(runtimeMode);
    const awgContainer = db.containers.find((c) => c.type === 'amnezia-awg');
    const diagnostics = await collectNodeDiagnostics(awgContainer, true);
    res.json(diagnostics);
  });

  app.post('/api/diagnostics/auto-heal', requireAuth, async (_req, res) => {
    const db = loadDatabase(runtimeMode);
    const awgContainer = db.containers.find((c) => c.type === 'amnezia-awg');
    if (!awgContainer) {
      res.status(404).json({ error: 'No AmneziaWG container available for auto-heal.' });
      return;
    }
    const nextVersion = awgContainer.awgHeaderProtectionKey
      ? '3.x'
      : awgContainer.awgParams?.protocolVersion === '1.5'
        ? '2.0'
        : (awgContainer.awgParams?.protocolVersion || '3.x');
    awgContainer.awgParams = randomizeAwgParams(nextVersion);
    awgContainer.configRevision += 1;
    awgContainer.lastUpdatedAt = new Date().toISOString();

    db.updateHistory.unshift({
      id: `upd-${crypto.randomUUID().slice(0, 8)}`,
      type: 'dpi_auto_heal',
      target: awgContainer.name,
      summary: `DPI Watchdog rotated AWG ${nextVersion} signature (Jc=${awgContainer.awgParams.Jc}, S4=${awgContainer.awgParams.S4}) · rev #${awgContainer.configRevision}`,
      status: 'success',
      timestamp: new Date().toISOString(),
    });
    if (db.updateHistory.length > 50) db.updateHistory.length = 50;
    saveDatabase(db);
    try {
      await syncContainerRuntime(awgContainer, db.clients);
    } catch (err) {
      console.error(`Failed syncing auto-healed AWG container ${awgContainer.name}:`, err);
    }

    const diagnostics = await collectNodeDiagnostics(awgContainer, true);
    res.json({
      container: sanitizeContainerForClient(awgContainer),
      diagnostics,
    });
  });

  app.get('/api/wasm/status', requireAuth, (_req, res) => {
    const wasmPath = path.resolve(process.cwd(), 'public/wasm/amnezia_wasm.wasm');
    res.json({
      rustWasmCompiled: fs.existsSync(wasmPath),
      wasmUrl: '/wasm/amnezia_wasm.wasm',
    });
  });

  // --- One-Command 3x-ui-style VPS Installer & Source Bundle ---
  app.get('/install.sh', (req, res) => {
    const rootDir = process.cwd();
    const scriptPath = path.resolve(rootDir, 'install.sh');
    if (!scriptPath.startsWith(rootDir + path.sep) || !fs.existsSync(scriptPath)) {
      res.status(404).type('text/plain').send('Installer script not found.');
      return;
    }

    const rawOrigin = getOriginFromRequest(req);
    const safeOrigin = /^https?:\/\/[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawOrigin) ? rawOrigin : '';
    let content = fs.readFileSync(scriptPath, 'utf8');
    if (safeOrigin) {
      content = content.replace(
        'PANEL_BUNDLE_URL="${PANEL_BUNDLE_URL:-}"',
        `PANEL_BUNDLE_URL="\${PANEL_BUNDLE_URL:-${safeOrigin}/api/deploy/bundle.tar.gz}"`,
      );
    }
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Content-Disposition', 'inline; filename="install.sh"');
    res.setHeader('Cache-Control', 'no-store');
    res.send(content);
  });

  app.get('/api/deploy/bundle.tar.gz', (_req, res) => {
    const rootDir = process.cwd();
    const candidates = [
      'package.json',
      'tsconfig.json',
      'vite.config.ts',
      'index.html',
      'server.ts',
      'Dockerfile',
      '.dockerignore',
      'docker-compose.yml',
      'install.sh',
      'metadata.json',
      '.env.example',
      'README.md',
      'src',
      'src-rust',
      'agent-rust',
      'scripts',
      'vpn-node',
    ];
    const existing = candidates.filter((rel) => {
      const resolved = path.resolve(rootDir, rel);
      return resolved.startsWith(rootDir + path.sep) && fs.existsSync(resolved);
    });

    if (existing.length === 0) {
      res.status(404).json({ error: 'Deployment bundle sources not found.' });
      return;
    }

    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', 'attachment; filename="amnezia-panel-bundle.tar.gz"');
    res.setHeader('Cache-Control', 'no-store');

    const tarProc = spawn(
      'tar',
      [
        '--exclude=**/node_modules',
        '--exclude=**/target',
        '--exclude=**/.git',
        '--exclude=data',
        '--exclude=dist',
        '--exclude=.env',
        '-czf',
        '-',
        ...existing,
      ],
      { cwd: rootDir, shell: false },
    );

    tarProc.stdout.pipe(res);
    tarProc.stderr.on('data', () => {});
    tarProc.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to stream source bundle.' });
      } else {
        res.end();
      }
    });
    res.on('close', () => {
      if (!tarProc.killed) tarProc.kill();
    });
  });

  app.get('/api/deploy/files', requireAuth, (_req, res) => {
    const rootDir = process.cwd();
    const allowlist: Record<string, string> = {
      'install.sh': 'install.sh',
      'scripts/amnezia-panel.sh': 'scripts/amnezia-panel.sh',
      Dockerfile: 'Dockerfile',
      '.dockerignore': '.dockerignore',
      'docker-compose.yml': 'docker-compose.yml',
      'agent-rust/Cargo.toml': 'agent-rust/Cargo.toml',
      'agent-rust/src/main.rs': 'agent-rust/src/main.rs',
      'src/wasm/Cargo.toml': 'src/wasm/Cargo.toml',
      'src/wasm/lib.rs': 'src/wasm/lib.rs',
    };
    const files: Record<string, string> = {};
    for (const [key, relPath] of Object.entries(allowlist)) {
      const resolved = path.resolve(rootDir, relPath);
      if (resolved.startsWith(rootDir + path.sep) && fs.existsSync(resolved)) {
        files[key] = fs.readFileSync(resolved, 'utf8');
      }
    }
    res.json({ files });
  });

  const httpServer = http.createServer(app);

  // --- Vite / Static Frontend Serving ---
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const enableHmr = process.env.ENABLE_HMR === 'true' && process.env.DISABLE_HMR !== 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: enableHmr ? { server: httpServer } : false,
        ws: enableHmr ? undefined : false,
      },
      appType: 'spa',
    });

    if (!enableHmr) {
      app.get('/@vite/client', (_req, res) => {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        res.send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  } else {
    style.textContent = content;
  }
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) {
  return url;
}
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('.wasm')) {
            res.setHeader('Content-Type', 'application/wasm');
          }
        },
      }),
    );
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  let shuttingDown = false;
  const gracefulShutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(backgroundPollTimer);
    console.log(`Received ${signal}; shutting down Amnezia Panel gracefully...`);
    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 8000);
    forceTimer.unref();
    httpServer.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));

  httpServer.listen(PORT, HOST, () => {
    console.log(`Amnezia Panel listening on http://${HOST}:${PORT} (mode: ${runtimeMode})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Amnezia Panel:', err);
  process.exit(1);
});
