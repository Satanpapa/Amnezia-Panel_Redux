import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { promisify } from 'node:util';
import type {
  NodeDiagnostics,
  ProbeResult,
  ProtocolContainer,
} from '../shared/types.ts';

const execFileAsync = promisify(execFile);
const RUST_AGENT_BIN = '/usr/local/bin/amnezia-agent';

let cachedDockerAvailable: boolean | null = null;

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

export async function toggleHostContainer(
  containerName: string,
  targetStatus: 'running' | 'stopped',
): Promise<{ executedOnDocker: boolean; output: string }> {
  const hasDocker = await detectDockerAvailable();
  if (!hasDocker) {
    return {
      executedOnDocker: false,
      output: `Sandbox mode: ${containerName} marked ${targetStatus}`,
    };
  }
  const cmd = targetStatus === 'running' ? 'start' : 'stop';
  const { stdout } = await execFileAsync('docker', [cmd, containerName], { timeout: 15000 });
  return { executedOnDocker: true, output: stdout.trim() };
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

export async function collectNodeDiagnostics(
  awgContainer: ProtocolContainer | undefined,
  runProbes: boolean,
): Promise<NodeDiagnostics> {
  const useRust = hasRustAgent();
  let cpuLoad1m = Number((os.loadavg()[0] || 0).toFixed(2));
  let memoryTotalMb = Math.round(os.totalmem() / 1024 / 1024);
  let memoryUsedMb = Math.round((os.totalmem() - os.freemem()) / 1024 / 1024);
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
    checkedAt: new Date().toISOString(),
  };
}
