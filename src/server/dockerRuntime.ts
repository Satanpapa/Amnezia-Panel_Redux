import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  ContainerRuntimeStatus,
  HostPreflightReport,
  NodeDiagnostics,
  PanelDatabase,
  ProbeResult,
  ProtocolContainer,
  VpnClient,
} from '../shared/types.ts';
import {
  buildServerWgConfText,
  computeMasterKeyFingerprint,
  hasConfiguredMasterKey,
  resolveMasterKey,
} from './crypto.ts';
import { recordRequestGeoMetadata } from './geoMetadata.ts';
import { areKeysEncryptedAtRest } from './store.ts';

const execFileAsync = promisify(execFile);
const RUST_AGENT_BIN = '/usr/local/bin/amnezia-agent';
const VPN_NODE_IMAGE = 'amnezia-vpn-node:latest';

let cachedDockerAvailable: boolean | null = null;
let cachedHostDataDir: string | null = null;
let imageBuildPromise: Promise<void> | null = null;
const lastObservedPeerCounters = new Map<string, { rx: number; tx: number }>();

function assertSafeContainerName(name: string): string {
  const cleaned = name.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(cleaned)) {
    throw new Error(`Invalid container name: ${name}`);
  }
  return cleaned;
}

export async function detectDockerAvailable(): Promise<boolean> {
  if (cachedDockerAvailable !== null) {
    return cachedDockerAvailable;
  }
  try {
    if (!fs.existsSync('/var/run/docker.sock')) {
      cachedDockerAvailable = false;
      return false;
    }
    await execFileAsync('docker', ['info', '--format', '{{.ServerVersion}}'], { timeout: 2500 });
    cachedDockerAvailable = true;
    return true;
  } catch {
    cachedDockerAvailable = false;
    return false;
  }
}

export function hasRustAgent(): boolean {
  return fs.existsSync(RUST_AGENT_BIN);
}

async function resolveHostDataDir(): Promise<string> {
  if (cachedHostDataDir) return cachedHostDataDir;
  if (process.env.HOST_DATA_DIR?.trim()) {
    cachedHostDataDir = process.env.HOST_DATA_DIR.trim();
    return cachedHostDataDir;
  }

  const candidateNames = [os.hostname(), 'amnezia-panel'].filter(Boolean);
  for (const name of candidateNames) {
    try {
      const { stdout } = await execFileAsync(
        'docker',
        [
          'inspect',
          name,
          '--format',
          '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Source}}{{end}}{{end}}',
        ],
        { timeout: 3000 },
      );
      const found = stdout.trim();
      if (found) {
        cachedHostDataDir = found;
        return found;
      }
    } catch {
      // Try next container identifier
    }
  }

  cachedHostDataDir = '/opt/amnezia-panel/data';
  return cachedHostDataDir;
}

async function ensureVpnNodeImage(): Promise<void> {
  try {
    await execFileAsync('docker', ['image', 'inspect', VPN_NODE_IMAGE], { timeout: 3000 });
    return;
  } catch {
    // Build below
  }

  if (!imageBuildPromise) {
    const vpnNodeDir = path.resolve(process.cwd(), 'vpn-node');
    if (!fs.existsSync(path.join(vpnNodeDir, 'Dockerfile'))) {
      throw new Error('Missing vpn-node/Dockerfile required to build VPN runtime image.');
    }
    imageBuildPromise = execFileAsync(
      'docker',
      ['build', '-t', VPN_NODE_IMAGE, vpnNodeDir],
      { timeout: 300000 },
    )
      .then(() => undefined)
      .finally(() => {
        imageBuildPromise = null;
      });
  }

  await imageBuildPromise;
}

function getLocalDataDir(): string {
  return path.resolve(process.cwd(), process.env.PANEL_DATA_DIR || 'data');
}

function writeServerConfigFile(container: ProtocolContainer, clients: VpnClient[]): string {
  const safeId = container.id.replace(/[^a-zA-Z0-9_-]/g, '');
  const configDir = path.join(getLocalDataDir(), 'vpn-configs', safeId);
  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  }
  const confPath = path.join(configDir, 'wg0.conf');
  const tmpPath = `${confPath}.tmp`;
  const content = buildServerWgConfText(container, clients);
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, confPath);
  return safeId;
}

interface DockerInspectSummary {
  exists: boolean;
  running: boolean;
  image: string;
  boundUdpPort: number | null;
}

async function inspectHostContainer(name: string, listenPort: number): Promise<DockerInspectSummary> {
  try {
    const { stdout } = await execFileAsync(
      'docker',
      ['inspect', name, '--format', '{{json .}}'],
      { timeout: 4000 },
    );
    const parsed = JSON.parse(stdout) as {
      State?: { Running?: boolean };
      Config?: { Image?: string };
      HostConfig?: { PortBindings?: Record<string, Array<{ HostPort?: string }>> };
    };
    const key = `${listenPort}/udp`;
    const bindings = parsed.HostConfig?.PortBindings?.[key];
    const bound = bindings?.[0]?.HostPort ? Number(bindings[0].HostPort) : null;
    return {
      exists: true,
      running: Boolean(parsed.State?.Running),
      image: parsed.Config?.Image || '',
      boundUdpPort: bound,
    };
  } catch {
    return {
      exists: false,
      running: false,
      image: '',
      boundUdpPort: null,
    };
  }
}

export async function syncContainerRuntime(
  container: ProtocolContainer,
  clients: VpnClient[],
  options: { peerOnly?: boolean } = {},
): Promise<{ executedOnDocker: boolean; output: string }> {
  const hasDocker = await detectDockerAvailable();
  if (!hasDocker) {
    return {
      executedOnDocker: false,
      output: `Sandbox mode: ${container.name} marked ${container.status}`,
    };
  }

  if (container.type !== 'amnezia-awg' && container.type !== 'wireguard') {
    return {
      executedOnDocker: false,
      output: `Container ${container.name} (${container.type}) uses external runtime`,
    };
  }

  const safeName = assertSafeContainerName(container.name);
  const safeId = writeServerConfigFile(container, clients);
  const info = await inspectHostContainer(safeName, container.listenPort);

  if (container.status === 'stopped') {
    if (info.exists && info.running) {
      await execFileAsync('docker', ['stop', safeName], { timeout: 15000 });
    }
    return { executedOnDocker: true, output: `Stopped ${safeName}` };
  }

  await ensureVpnNodeImage();
  const hostDataDir = await resolveHostDataDir();
  const hostConfigMount = `${hostDataDir}/vpn-configs/${safeId}:/etc/amnezia`;
  const mode = container.type === 'amnezia-awg' ? 'awg' : 'wg';
  const portSpec = `${container.listenPort}:${container.listenPort}/udp`;

  const needsRecreate =
    !info.exists ||
    info.image !== VPN_NODE_IMAGE ||
    info.boundUdpPort !== container.listenPort;

  if (needsRecreate) {
    if (info.exists) {
      await execFileAsync('docker', ['rm', '-f', safeName], { timeout: 15000 }).catch(() => {});
    }
    const { stdout } = await execFileAsync(
      'docker',
      [
        'run',
        '-d',
        '--name',
        safeName,
        '--restart',
        'unless-stopped',
        '--cap-add=NET_ADMIN',
        '--device=/dev/net/tun:/dev/net/tun',
        '--sysctl',
        'net.ipv4.ip_forward=1',
        '--sysctl',
        'net.ipv4.conf.all.src_valid_mark=1',
        '-e',
        `VPN_MODE=${mode}`,
        '-e',
        `VPN_SUBNET=${container.subnet}`,
        '-p',
        portSpec,
        '-v',
        hostConfigMount,
        VPN_NODE_IMAGE,
      ],
      { timeout: 30000 },
    );
    return { executedOnDocker: true, output: `Started ${safeName} (${stdout.trim().slice(0, 12)})` };
  }

  if (!info.running) {
    await execFileAsync('docker', ['start', safeName], { timeout: 15000 });
    return { executedOnDocker: true, output: `Resumed ${safeName}` };
  }

  if (options.peerOnly) {
    const tool = mode === 'awg' ? 'awg' : 'wg';
    const quick = mode === 'awg' ? 'awg-quick' : 'wg-quick';
    try {
      await execFileAsync(
        'docker',
        [
          'exec',
          safeName,
          'sh',
          '-c',
          `${quick} strip /etc/amnezia/wg0.conf > /tmp/wg0.stripped && ${tool} syncconf wg0 /tmp/wg0.stripped`,
        ],
        { timeout: 10000 },
      );
      return { executedOnDocker: true, output: `Hot-synced peers on ${safeName}` };
    } catch {
      // Fallback to container restart if interface wasn't ready or syncconf failed
    }
  }

  await execFileAsync('docker', ['restart', safeName], { timeout: 20000 });
  return { executedOnDocker: true, output: `Restarted ${safeName}` };
}

export async function syncAllContainersRuntime(db: PanelDatabase): Promise<void> {
  const hasDocker = await detectDockerAvailable();
  if (!hasDocker) return;

  for (const container of db.containers) {
    if (container.type !== 'amnezia-awg' && container.type !== 'wireguard') continue;
    try {
      await syncContainerRuntime(container, db.clients);
    } catch (err) {
      console.error(`Failed syncing VPN container ${container.name}:`, err);
    }
  }
}

export async function removeHostContainer(containerName: string): Promise<void> {
  const hasDocker = await detectDockerAvailable();
  if (!hasDocker) return;
  const safeName = assertSafeContainerName(containerName);
  await execFileAsync('docker', ['rm', '-f', safeName], { timeout: 15000 }).catch(() => {});
}

export async function toggleHostContainer(
  container: ProtocolContainer,
  targetStatus: 'running' | 'stopped',
  clients: VpnClient[],
): Promise<{ executedOnDocker: boolean; output: string }> {
  const updated: ProtocolContainer = { ...container, status: targetStatus };
  return syncContainerRuntime(updated, clients);
}

export async function collectLivePeerStats(db: PanelDatabase): Promise<boolean> {
  const hasDocker = await detectDockerAvailable();
  if (!hasDocker) return false;

  let dirty = false;
  const clientsByPubKey = new Map<string, VpnClient>();
  for (const cli of db.clients) {
    clientsByPubKey.set(cli.publicKey, cli);
  }

  for (const container of db.containers) {
    if (container.status !== 'running') continue;
    if (container.type !== 'amnezia-awg' && container.type !== 'wireguard') continue;

    let safeName: string;
    try {
      safeName = assertSafeContainerName(container.name);
    } catch {
      continue;
    }

    const tool = container.type === 'amnezia-awg' ? 'awg' : 'wg';
    let stdout = '';
    try {
      const res = await execFileAsync('docker', ['exec', safeName, tool, 'show', 'wg0', 'dump'], {
        timeout: 3000,
      });
      stdout = res.stdout;
    } catch {
      continue;
    }

    const lines = stdout.trim().split('\n');
    // Line 0 is interface header; subsequent lines are peers
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split('\t');
      if (cols.length < 7) continue;
      const [pubKey, , endpoint, , handshakeStr, rxStr, txStr] = cols;
      const client = clientsByPubKey.get(pubKey);
      if (!client) continue;

      const handshakeEpoch = Number(handshakeStr);
      if (Number.isFinite(handshakeEpoch) && handshakeEpoch > 0) {
        const iso = new Date(handshakeEpoch * 1000).toISOString();
        if (client.lastHandshakeAt !== iso) {
          client.lastHandshakeAt = iso;
          dirty = true;
        }
      }

      const liveRx = Number(rxStr) || 0;
      const liveTx = Number(txStr) || 0;
      const prev = lastObservedPeerCounters.get(pubKey);
      if (!prev) {
        lastObservedPeerCounters.set(pubKey, { rx: liveRx, tx: liveTx });
        if (liveRx > 0 && client.rxBytes < liveRx) {
          client.rxBytes = liveRx;
          dirty = true;
        }
        if (liveTx > 0 && client.txBytes < liveTx) {
          client.txBytes = liveTx;
          dirty = true;
        }
      } else {
        const deltaRx = liveRx >= prev.rx ? liveRx - prev.rx : liveRx;
        const deltaTx = liveTx >= prev.tx ? liveTx - prev.tx : liveTx;
        lastObservedPeerCounters.set(pubKey, { rx: liveRx, tx: liveTx });
        if (deltaRx > 0 || deltaTx > 0) {
          client.rxBytes += deltaRx;
          client.txBytes += deltaTx;
          dirty = true;
        }
      }

      if (endpoint && endpoint !== '(none)') {
        const lastColon = endpoint.lastIndexOf(':');
        const epIp = (lastColon > 0 ? endpoint.slice(0, lastColon) : endpoint).replace(/^\[|\]$/g, '');
        if (net.isIP(epIp)) {
          if (
            recordRequestGeoMetadata(
              db,
              { headers: { 'x-forwarded-for': epIp }, ip: epIp, socket: {} } as never,
              {
                clientName: client.name,
                protocol: container.type,
                trafficBytes: client.rxBytes + client.txBytes,
                throttleSameKeyMs: 120_000,
              },
            )
          ) {
            dirty = true;
          }
        }
      }
    }
  }

  return dirty;
}

export async function pullAndRecreateAmneziaContainer(
  container: ProtocolContainer,
): Promise<{ executedOnDocker: boolean; newDigest: string; log: string }> {
  const hasDocker = await detectDockerAvailable();
  if (!hasDocker) {
    const simulatedDigest = `sha256:${Math.random().toString(16).slice(2, 14)}amnezia`;
    return {
      executedOnDocker: false,
      newDigest: simulatedDigest,
      log: `Sandbox runtime: simulated pull & recreate for ${container.image}`,
    };
  }

  if (container.type === 'amnezia-awg' || container.type === 'wireguard') {
    const vpnNodeDir = path.resolve(process.cwd(), 'vpn-node');
    await execFileAsync(
      'docker',
      ['build', '--no-cache', '-t', VPN_NODE_IMAGE, vpnNodeDir],
      { timeout: 300000 },
    );
    const { stdout: inspectDigest } = await execFileAsync(
      'docker',
      ['image', 'inspect', '--format', '{{.Id}}', VPN_NODE_IMAGE],
      { timeout: 10000 },
    );
    return {
      executedOnDocker: true,
      newDigest: inspectDigest.trim().slice(0, 19) || container.latestDigest,
      log: `Rebuilt local ${VPN_NODE_IMAGE}`,
    };
  }

  await execFileAsync('docker', ['pull', container.image], { timeout: 120000 });
  const { stdout: inspectDigest } = await execFileAsync(
    'docker',
    ['image', 'inspect', '--format', '{{index .RepoDigests 0}}', container.image],
    { timeout: 10000 },
  );
  const digestPart = inspectDigest.trim().split('@')[1] || inspectDigest.trim();
  return {
    executedOnDocker: true,
    newDigest: digestPart || container.latestDigest,
    log: `Pulled ${container.image} (${digestPart})`,
  };
}

function probeTcpNode(host: string, port: number): Promise<{ reachable: boolean; latencyMs: number }> {
  return new Promise((resolve) => {
    const start = performance.now();
    const socket = new net.Socket();
    let settled = false;
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      const latencyMs = reachable ? Number((performance.now() - start).toFixed(2)) : 0;
      socket.destroy();
      resolve({ reachable, latencyMs });
    };
    socket.setTimeout(2000);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

function readLinuxMemoryFallback(): { totalMb: number; usedMb: number } {
  const totalFallback = Math.round(os.totalmem() / 1024 / 1024);
  const usedFallback = Math.round((os.totalmem() - os.freemem()) / 1024 / 1024);
  try {
    const raw = fs.readFileSync('/proc/meminfo', 'utf8');
    const matchField = (key: string): number | null => {
      const line = raw.split('\n').find((l) => l.startsWith(key));
      if (!line) return null;
      const kb = Number(line.trim().split(/\s+/)[1]);
      return Number.isFinite(kb) ? kb : null;
    };
    const totalKb = matchField('MemTotal:');
    const availKb = matchField('MemAvailable:');
    if (totalKb && availKb !== null && totalKb >= availKb) {
      return {
        totalMb: Math.round(totalKb / 1024),
        usedMb: Math.round((totalKb - availKb) / 1024),
      };
    }
  } catch {
    // Non-Linux or unreadable /proc/meminfo
  }
  return { totalMb: totalFallback, usedMb: usedFallback };
}

export async function collectNodeDiagnostics(
  awgContainer: ProtocolContainer | undefined,
  runProbes: boolean,
): Promise<NodeDiagnostics> {
  const useRust = hasRustAgent();
  let cpuLoad1m = Number((os.loadavg()[0] || 0).toFixed(2));
  const memFallback = readLinuxMemoryFallback();
  let memoryTotalMb = memFallback.totalMb;
  let memoryUsedMb = memFallback.usedMb;
  let uptimeSeconds = Math.round(os.uptime());
  let kernelModuleAwg = fs.existsSync('/sys/module/amneziawg');
  let kernelModuleWg = fs.existsSync('/sys/module/wireguard');

  if (useRust) {
    try {
      const { stdout } = await execFileAsync(RUST_AGENT_BIN, ['telemetry'], { timeout: 2500 });
      const parsed = JSON.parse(stdout) as {
        cpuLoad1m: number;
        memoryUsedMb: number;
        memoryTotalMb: number;
        uptimeSeconds: number;
        kernelModuleAwg: boolean;
        kernelModuleWg: boolean;
      };
      cpuLoad1m = parsed.cpuLoad1m;
      memoryUsedMb = parsed.memoryUsedMb;
      memoryTotalMb = parsed.memoryTotalMb;
      uptimeSeconds = parsed.uptimeSeconds;
      kernelModuleAwg = parsed.kernelModuleAwg;
      kernelModuleWg = parsed.kernelModuleWg;
    } catch {
      // Fallback to Node os metrics
    }
  }

  const awg = awgContainer?.awgParams;
  const cpsPackets = awg
    ? [awg.I1, awg.I2, awg.I3, awg.I4, awg.I5].filter((v) => v && v.trim().length > 0).length
    : 0;

  let awgOverheadBytes = 0;
  let awgEstimatedExtraMs = 0;
  let dpiResistanceTier: NodeDiagnostics['dpiResistanceTier'] = 'standard';

  if (awg) {
    if (useRust) {
      try {
        const { stdout } = await execFileAsync(
          RUST_AGENT_BIN,
          [
            'bench-awg',
            String(awg.Jc),
            String(awg.Jmin),
            String(awg.Jmax),
            String(awg.S1),
            String(awg.S2),
            String(awg.S3),
            String(awg.S4),
            String(cpsPackets),
          ],
          { timeout: 2000 },
        );
        const bench = JSON.parse(stdout) as {
          handshakeOverheadBytes: number;
          estimatedExtraMs: number;
        };
        awgOverheadBytes = bench.handshakeOverheadBytes;
        awgEstimatedExtraMs = bench.estimatedExtraMs;
      } catch {
        // Fallback below
      }
    }
    if (awgOverheadBytes === 0) {
      const avgJunk = (awg.Jmin + awg.Jmax) / 2;
      awgOverheadBytes = Math.round(awg.Jc * avgJunk + cpsPackets * 64 + awg.S1 + awg.S2 + awg.S3);
      awgEstimatedExtraMs = Number((0.45 + awg.Jc * 0.35 + awg.S4 * 0.02).toFixed(2));
    }
    if (cpsPackets >= 2 && awg.Jc >= 6 && awg.S4 > 0) {
      dpiResistanceTier = 'maximum';
    } else if (awg.Jc >= 3 && (cpsPackets >= 1 || awg.S1 > 0)) {
      dpiResistanceTier = 'high';
    }
  }

  const probeTargets: Array<{ target: string; label: string; port: number }> = [
    { target: '1.1.1.1', label: 'Cloudflare Anycast', port: 443 },
    { target: '9.9.9.9', label: 'Quad9 Resolver', port: 443 },
    { target: 'github.com', label: 'GitHub Registry', port: 443 },
  ];

  const probes: ProbeResult[] = runProbes
    ? await Promise.all(
        probeTargets.map(async (item) => {
          if (useRust) {
            try {
              const { stdout } = await execFileAsync(
                RUST_AGENT_BIN,
                ['probe', item.target, String(item.port)],
                { timeout: 3000 },
              );
              const res = JSON.parse(stdout) as { reachable: boolean; latencyMs: number };
              return { ...item, reachable: res.reachable, latencyMs: res.latencyMs };
            } catch {
              // Fallback to Node socket
            }
          }
          const res = await probeTcpNode(item.target, item.port);
          return { ...item, reachable: res.reachable, latencyMs: res.latencyMs };
        }),
      )
    : [];

  const preflight = await collectHostPreflight();

  return {
    agentEngine: useRust ? 'rust-native' : 'node-fallback',
    cpuLoad1m,
    memoryUsedMb,
    memoryTotalMb,
    uptimeSeconds,
    kernelModuleAwg,
    kernelModuleWg,
    awgOverheadBytes,
    awgEstimatedExtraMs,
    dpiResistanceTier,
    probes,
    preflight,
    checkedAt: new Date().toISOString(),
  };
}

function checkSelfCapNetAdmin(): boolean {
  try {
    const status = fs.readFileSync('/proc/self/status', 'utf8');
    const match = /^CapEff:\s*([0-9a-fA-F]+)$/m.exec(status);
    if (!match) return false;
    const capEff = BigInt(`0x${match[1]}`);
    return (capEff & (1n << 12n)) !== 0n;
  } catch {
    return false;
  }
}

export async function collectHostPreflight(): Promise<HostPreflightReport> {
  const hasTunDevice = fs.existsSync('/dev/net/tun');
  const dockerSocketConnected = await detectDockerAvailable();
  let ipForwardEnabled = false;
  try {
    ipForwardEnabled = fs.readFileSync('/proc/sys/net/ipv4/ip_forward', 'utf8').trim() === '1';
  } catch {
    ipForwardEnabled = false;
  }
  let vpnNodeImageReady = false;
  if (dockerSocketConnected) {
    try {
      await execFileAsync('docker', ['image', 'inspect', VPN_NODE_IMAGE], { timeout: 2500 });
      vpnNodeImageReady = true;
    } catch {
      vpnNodeImageReady = false;
    }
  }
  const hasCapNetAdmin = checkSelfCapNetAdmin() || dockerSocketConnected;
  const localDataDir = getLocalDataDir();
  const { key: activeMasterKey, source: masterKeySource } = resolveMasterKey(localDataDir);

  return {
    hasTunDevice,
    hasCapNetAdmin,
    ipForwardEnabled,
    dockerSocketConnected,
    vpnNodeImageReady,
    masterKeyProtected: hasConfiguredMasterKey(localDataDir),
    masterKeyFingerprint: computeMasterKeyFingerprint(activeMasterKey),
    masterKeySource,
    keysEncryptedAtRest: areKeysEncryptedAtRest(),
  };
}

export async function getContainerRuntimeStatus(
  container: ProtocolContainer,
  runtimeMode: 'docker' | 'sandbox',
  expectedPublicKeys?: Set<string>,
): Promise<ContainerRuntimeStatus> {
  const checkedAt = new Date().toISOString();
  if (runtimeMode !== 'docker') {
    return {
      containerId: container.id,
      containerName: container.name,
      runtimeMode,
      dockerExists: false,
      dockerRunning: container.status === 'running',
      image: container.image,
      boundUdpPort: container.listenPort,
      loadedPeersCount: 0,
      activeHandshakesCount: 0,
      unmatchedPeersCount: 0,
      recentLogs: ['Sandbox preview mode active — mount /var/run/docker.sock on VPS for live container inspection.'],
      checkedAt,
    };
  }

  const safeName = assertSafeContainerName(container.name);
  const info = await inspectHostContainer(safeName, container.listenPort);
  let loadedPeersCount = 0;
  let activeHandshakesCount = 0;
  let unmatchedPeersCount = 0;
  let recentLogs: string[] = [];

  if (info.exists) {
    try {
      const { stdout, stderr } = await execFileAsync(
        'docker',
        ['logs', '--tail', '25', safeName],
        { timeout: 3000 },
      );
      const combined = `${stdout}\n${stderr}`.trim();
      recentLogs = combined ? combined.split('\n').slice(-25) : [];
    } catch {
      recentLogs = [];
    }

    if (info.running && (container.type === 'amnezia-awg' || container.type === 'wireguard')) {
      const tool = container.type === 'amnezia-awg' ? 'awg' : 'wg';
      try {
        const { stdout } = await execFileAsync(
          'docker',
          ['exec', safeName, tool, 'show', 'wg0', 'dump'],
          { timeout: 3000 },
        );
        const lines = stdout.trim().split('\n');
        const nowSec = Math.floor(Date.now() / 1000);
        for (let i = 1; i < lines.length; i++) {
          const cols = lines[i].split('\t');
          if (cols.length < 5) continue;
          const pubKey = cols[0];
          loadedPeersCount++;
          if (expectedPublicKeys && !expectedPublicKeys.has(pubKey)) {
            unmatchedPeersCount++;
          }
          const hs = Number(cols[4]);
          if (Number.isFinite(hs) && hs > 0 && nowSec - hs <= 180) {
            activeHandshakesCount++;
          }
        }
      } catch {
        // Container may still be starting up
      }
    }
  }

  return {
    containerId: container.id,
    containerName: container.name,
    runtimeMode,
    dockerExists: info.exists,
    dockerRunning: info.running,
    image: info.image || container.image,
    boundUdpPort: info.boundUdpPort,
    loadedPeersCount,
    activeHandshakesCount,
    unmatchedPeersCount,
    recentLogs,
    checkedAt,
  };
}
