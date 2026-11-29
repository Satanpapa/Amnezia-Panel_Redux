import { apiRequest } from './api.ts';
import type { AwgParams, ProtocolType } from '../shared/types.ts';

export interface DestinationTrafficStat {
  ip: string;
  bytes: number;
  hits: number;
}

export interface TrafficAggregationResult {
  engine: 'rust-wasm' | 'wasm-kernel';
  offMainThread: boolean;
  executionMs: number;
  totalRecords: number;
  validRecords: number;
  totalRxBytes: number;
  totalTxBytes: number;
  totalBytes: number;
  avgRttMs: number;
  p95RttMs: number;
  anomalies: number;
  topPeer: string;
  topPeerBytes: number;
  topDestinations: DestinationTrafficStat[];
}

export interface SanitizeConfigInput {
  type: ProtocolType;
  port: number;
  mtu: number;
  allowedIps: string;
  awgParams?: AwgParams;
}

export interface SanitizedConfigResult {
  engine: 'rust-wasm' | 'wasm-kernel';
  offMainThread: boolean;
  executionUs: number;
  valid: boolean;
  errors: string[];
  sanitizedAllowedIps: string;
  overheadBytes: number;
  resistanceTier: 'standard' | 'high' | 'maximum';
}

export interface QuotaEvaluationClient {
  id: string;
  name: string;
  enabled: boolean;
  usedBytes: number;
  limitBytes: number;
  effectiveLimitGb: number;
  utilizationPct: number;
  status: 'unlimited' | 'ok' | 'warning' | 'exceeded';
  shouldDisable: boolean;
}

export interface QuotaEvaluationResult {
  engine: 'rust-wasm' | 'wasm-kernel';
  offMainThread: boolean;
  executionUs: number;
  totalEvaluated: number;
  unlimitedCount: number;
  withinLimitCount: number;
  warningCount: number;
  exceededCount: number;
  totalUsedBytes: number;
  totalAllocatedLimitBytes: number;
  disableIds: string[];
  warningIds: string[];
  clients: QuotaEvaluationClient[];
}

export interface QuotaEvaluationInput {
  clients: Array<{
    id: string;
    name: string;
    enabled: boolean;
    rxBytes: number;
    txBytes: number;
    trafficLimitGb: number | null;
  }>;
  defaultMonthlyLimitGb: number | null;
  warnPct: number;
  autoDisable: boolean;
}

interface RustWasmExports {
  memory: WebAssembly.Memory;
  wasm_alloc: (size: number) => number;
  wasm_free: (ptr: number, size: number) => void;
  summarize_vpn_traffic?: (ptr: number, len: number) => number;
  aggregate_traffic_logs: (ptr: number, len: number) => number;
  sanitize_protocol_config: (ptr: number, len: number) => number;
  evaluate_traffic_quotas?: (ptr: number, len: number) => number;
  last_output_ptr: () => number;
  last_output_len: () => number;
}

// Fallback minimal WebAssembly kernel used when Web Worker or compiled .wasm is unavailable
const EMBEDDED_WASM_KERNEL = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x07, 0x01, 0x60, 0x02, 0x7e, 0x7e, 0x01, 0x7e,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x09, 0x01, 0x05, 0x61, 0x64, 0x64, 0x36, 0x34, 0x00, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x7c, 0x0b,
]);

let wasmUrlPromise: Promise<string | null> | null = null;
let workerInstance: Worker | null = null;
let nextRequestId = 1;
const pendingRequests = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (reason?: unknown) => void }
>();

function resolveCompiledWasmUrl(): Promise<string | null> {
  if (!wasmUrlPromise) {
    wasmUrlPromise = apiRequest<{ rustWasmCompiled: boolean; wasmUrl: string }>('/api/wasm/status')
      .then((status) => (status.rustWasmCompiled ? status.wasmUrl : null))
      .catch(() => null);
  }
  return wasmUrlPromise;
}

function getWasmWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (workerInstance) return workerInstance;

  try {
    const worker = new Worker(new URL('./wasmWorker.ts', import.meta.url), {
      type: 'module',
    });
    worker.onmessage = (
      event: MessageEvent<{ id: number; ok: boolean; result?: unknown; error?: string }>,
    ) => {
      const msg = event.data;
      const pending = pendingRequests.get(msg.id);
      if (!pending) return;
      pendingRequests.delete(msg.id);
      if (msg.ok) {
        pending.resolve(msg.result);
      } else {
        pending.reject(new Error(msg.error || 'WASM worker failed'));
      }
    };
    worker.onerror = () => {
      for (const [id, pending] of pendingRequests.entries()) {
        pendingRequests.delete(id);
        pending.reject(new Error('WASM Web Worker error'));
      }
      workerInstance = null;
    };
    workerInstance = worker;
    return workerInstance;
  } catch {
    return null;
  }
}

async function runInWorker<T>(
  payload:
    | { op: 'aggregate'; logText: string; wasmUrl: string | null }
    | { op: 'sanitize'; input: SanitizeConfigInput; wasmUrl: string | null }
    | { op: 'evaluateQuotas'; input: QuotaEvaluationInput; wasmUrl: string | null },
): Promise<T | null> {
  const worker = getWasmWorker();
  if (!worker) return null;

  const id = nextRequestId++;
  return new Promise<T>((resolve, reject) => {
    pendingRequests.set(id, {
      resolve: resolve as (v: unknown) => void,
      reject,
    });
    worker.postMessage({ id, ...payload });
  }).catch(() => null);
}

let rustExportsFallbackPromise: Promise<RustWasmExports | null> | null = null;
let kernelFallbackPromise: Promise<((a: bigint, b: bigint) => bigint) | null> | null = null;

function getKernelAdd64(): Promise<((a: bigint, b: bigint) => bigint) | null> {
  if (!kernelFallbackPromise) {
    kernelFallbackPromise = WebAssembly.instantiate(EMBEDDED_WASM_KERNEL)
      .then((res) => res.instance.exports.add64 as (a: bigint, b: bigint) => bigint)
      .catch(() => null);
  }
  return kernelFallbackPromise;
}

function getRustExportsFallback(wasmUrl: string | null): Promise<RustWasmExports | null> {
  if (!wasmUrl) return Promise.resolve(null);
  if (!rustExportsFallbackPromise) {
    rustExportsFallbackPromise = fetch(wasmUrl)
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((buf) => (buf ? WebAssembly.instantiate(buf) : null))
      .then((res) => (res ? (res.instance.exports as unknown as RustWasmExports) : null))
      .catch(() => null);
  }
  return rustExportsFallbackPromise;
}

function callRustStringFn(
  exports: RustWasmExports,
  fnName:
    | 'summarize_vpn_traffic'
    | 'aggregate_traffic_logs'
    | 'sanitize_protocol_config'
    | 'evaluate_traffic_quotas',
  input: string,
): unknown {
  const fn = exports[fnName];
  if (!fn) throw new Error(`Missing WASM export: ${fnName}`);
  const encoded = new TextEncoder().encode(input);
  const ptr = exports.wasm_alloc(encoded.length);
  if (!ptr) throw new Error('WASM allocation failed');
  try {
    new Uint8Array(exports.memory.buffer, ptr, encoded.length).set(encoded);
    fn(ptr, encoded.length);
    const outPtr = exports.last_output_ptr();
    const outLen = exports.last_output_len();
    const outBytes = new Uint8Array(exports.memory.buffer, outPtr, outLen);
    return JSON.parse(new TextDecoder().decode(outBytes));
  } finally {
    exports.wasm_free(ptr, encoded.length);
  }
}

export async function aggregateTrafficLogsLocal(logText: string): Promise<TrafficAggregationResult> {
  const wasmUrl = await resolveCompiledWasmUrl();
  const workerRes = await runInWorker<TrafficAggregationResult>({
    op: 'aggregate',
    logText,
    wasmUrl,
  });
  if (workerRes) return workerRes;

  const t0 = performance.now();
  const rust = await getRustExportsFallback(wasmUrl);
  if (rust) {
    const fnName = rust.summarize_vpn_traffic ? 'summarize_vpn_traffic' : 'aggregate_traffic_logs';
    const raw = callRustStringFn(rust, fnName, logText) as Omit<
      TrafficAggregationResult,
      'engine' | 'offMainThread' | 'executionMs'
    >;
    return {
      ...raw,
      engine: 'rust-wasm',
      offMainThread: false,
      executionMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  const add64 = await getKernelAdd64();
  let totalRecords = 0;
  let validRecords = 0;
  let totalRx = 0n;
  let totalTx = 0n;
  let rttSum = 0;
  const rtts: number[] = [];
  let anomalies = 0;
  const peerTotals = new Map<string, number>();
  const dstTotals = new Map<string, { bytes: number; hits: number }>();

  let start = 0;
  const len = logText.length;
  while (start < len) {
    let end = logText.indexOf('\n', start);
    if (end === -1) end = len;
    const line = logText.slice(start, end).trim();
    start = end + 1;
    if (!line || line.startsWith('#')) continue;

    totalRecords++;
    const parts = line.split(',');
    if (parts.length < 4) continue;
    const peer = parts[1].trim();
    if (!peer) continue;
    const third = parts[2].trim();
    const hasDst = (third.includes('.') || third.includes(':')) && /^[0-9a-fA-F.:]+$/.test(third);
    if (hasDst && parts.length < 5) continue;

    const dstIp = hasDst ? third : '-';
    const rx = Number((hasDst ? parts[3] : third).trim());
    const tx = Number((hasDst ? parts[4] : parts[3]).trim());
    if (!Number.isFinite(rx) || !Number.isFinite(tx) || rx < 0 || tx < 0) continue;
    const rtt = (hasDst ? parts[5] : parts[4]) ? Number((hasDst ? parts[5] : parts[4]).trim()) || 0 : 0;

    validRecords++;
    const rxInt = BigInt(Math.trunc(rx));
    const txInt = BigInt(Math.trunc(tx));
    if (add64) {
      totalRx = add64(totalRx, rxInt);
      totalTx = add64(totalTx, txInt);
    } else {
      totalRx += rxInt;
      totalTx += txInt;
    }

    if (Number.isFinite(rtt) && rtt > 0) {
      rttSum += rtt;
      rtts.push(rtt);
    }
    if (rtt > 220 || rx === 0) anomalies++;
    const combined = rx + tx;
    peerTotals.set(peer, (peerTotals.get(peer) || 0) + combined);
    if (dstIp !== '-') {
      const prev = dstTotals.get(dstIp);
      if (prev) {
        prev.bytes += combined;
        prev.hits += 1;
      } else {
        dstTotals.set(dstIp, { bytes: combined, hits: 1 });
      }
    }
  }

  rtts.sort((a, b) => a - b);
  const p95RttMs =
    rtts.length > 0 ? Number(rtts[Math.min(rtts.length - 1, Math.floor(rtts.length * 0.95))].toFixed(2)) : 0;
  const avgRttMs = validRecords > 0 ? Number((rttSum / validRecords).toFixed(2)) : 0;

  let topPeer = '-';
  let topPeerBytes = 0;
  for (const [peer, bytes] of peerTotals.entries()) {
    if (bytes > topPeerBytes) {
      topPeer = peer;
      topPeerBytes = bytes;
    }
  }

  const topDestinations = Array.from(dstTotals.entries())
    .map(([ip, stat]) => ({ ip, bytes: stat.bytes, hits: stat.hits }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 5);

  const totalRxBytes = Number(totalRx);
  const totalTxBytes = Number(totalTx);

  return {
    engine: 'wasm-kernel',
    offMainThread: false,
    executionMs: Number((performance.now() - t0).toFixed(2)),
    totalRecords,
    validRecords,
    totalRxBytes,
    totalTxBytes,
    totalBytes: totalRxBytes + totalTxBytes,
    avgRttMs,
    p95RttMs,
    anomalies,
    topPeer,
    topPeerBytes,
    topDestinations,
  };
}

function parseHeaderRangeLocal(val: string): [number, number] | null {
  const t = val.trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    return n >= 5 && n <= 2147483647 ? [n, n] : null;
  }
  const m = /^(\d+)-(\d+)$/.exec(t);
  if (!m) return null;
  const min = Number(m[1]);
  const max = Number(m[2]);
  return min >= 5 && max <= 2147483647 && min < max ? [min, max] : null;
}

function isValidCpsLocal(raw: string): { clean: string; ok: boolean } {
  if (/[\r\n]/.test(raw)) return { clean: raw.trim(), ok: false };
  const clean = raw.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!clean) return { clean, ok: true };
  if (clean.length > 512) return { clean, ok: false };
  const tagRegex = /<(?:b 0x([0-9a-fA-F]+)|r (\d+)|rc (\d+)|rd (\d+)|t|c)>/g;
  let match: RegExpExecArray | null;
  let covered = '';
  while ((match = tagRegex.exec(clean)) !== null) {
    if (match[1] !== undefined && (match[1].length % 2 !== 0 || match[1].length === 0)) {
      return { clean, ok: false };
    }
    const countStr = match[2] ?? match[3] ?? match[4];
    if (countStr !== undefined && Number(countStr) < 1) {
      return { clean, ok: false };
    }
    covered += match[0];
  }
  return { clean, ok: covered.length === clean.length };
}

function isValidContentPaddingLocal(val: number | string | undefined): boolean {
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
  const m = /^(\d+)-(\d+)$/.exec(trimmed);
  if (!m) return false;
  const min = Number(m[1]);
  const max = Number(m[2]);
  return min >= 0 && max <= 65535 && min <= max;
}

export async function sanitizeProtocolConfigLocal(
  input: SanitizeConfigInput,
): Promise<SanitizedConfigResult> {
  const wasmUrl = await resolveCompiledWasmUrl();
  const workerRes = await runInWorker<SanitizedConfigResult>({
    op: 'sanitize',
    input,
    wasmUrl,
  });
  if (workerRes) return workerRes;

  const t0 = performance.now();
  const rust = await getRustExportsFallback(wasmUrl);

  if (rust) {
    const lines = [
      `type=${input.type}`,
      `port=${input.port}`,
      `mtu=${input.mtu}`,
      `allowedIps=${input.allowedIps}`,
    ];
    if (input.awgParams) {
      const a = input.awgParams;
      lines.push(
        `Jc=${a.Jc}`,
        `Jmin=${a.Jmin}`,
        `Jmax=${a.Jmax}`,
        `S1=${a.S1}`,
        `S2=${a.S2}`,
        `S3=${a.S3}`,
        `S4=${a.S4}`,
        `H1=${a.H1}`,
        `H2=${a.H2}`,
        `H3=${a.H3}`,
        `H4=${a.H4}`,
        `I1=${a.I1}`,
        `I2=${a.I2}`,
        `I3=${a.I3}`,
        `I4=${a.I4}`,
        `I5=${a.I5}`,
      );
    }
    const raw = callRustStringFn(rust, 'sanitize_protocol_config', lines.join('\n')) as Omit<
      SanitizedConfigResult,
      'engine' | 'offMainThread' | 'executionUs'
    >;
    return {
      ...raw,
      engine: 'rust-wasm',
      offMainThread: false,
      executionUs: Math.max(1, Math.round((performance.now() - t0) * 1000)),
    };
  }

  const errors: string[] = [];
  if (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535) {
    errors.push('Port must be between 1 and 65535.');
  }
  if (!Number.isInteger(input.mtu) || input.mtu < 1200 || input.mtu > 1500) {
    errors.push('MTU must be between 1200 and 1500.');
  }

  const cidrTokens = input.allowedIps
    .split(/[,;\n]/)
    .map((s) => s.replace(/[\x00-\x1F\x7F\s]/g, ''))
    .filter(Boolean);
  const ipsValid =
    cidrTokens.length > 0 && cidrTokens.every((c) => /^[0-9a-fA-F:.]+\/\d{1,3}$/.test(c));
  if (!ipsValid) {
    errors.push('AllowedIPs contains invalid CIDR entries.');
  }
  const sanitizedAllowedIps = cidrTokens.length > 0 ? cidrTokens.join(', ') : '0.0.0.0/0, ::/0';

  let overheadBytes = 0;
  let resistanceTier: SanitizedConfigResult['resistanceTier'] = 'standard';

  if (input.type === 'amnezia-awg' && input.awgParams) {
    const a = input.awgParams;
    if (a.Jc < 0 || a.Jc > 128) errors.push('Jc must be between 0 and 128.');
    if (a.Jmin < 0 || a.Jmax > 1280 || a.Jmin > a.Jmax) {
      errors.push('Jmin/Jmax must satisfy 0 <= Jmin <= Jmax <= 1280.');
    }
    if (a.S1 < 0 || a.S1 > 1132 || a.S2 < 0 || a.S2 > 1188) {
      errors.push('S1/S2 padding values are out of range.');
    }
    if (a.S1 + 56 === a.S2) {
      errors.push('AmneziaWG invariant violated: S1 + 56 must not equal S2.');
    }
    if (a.S4 < 0 || a.S4 > 32) {
      errors.push('S4 transport padding must be between 0 and 32 bytes.');
    }
    if (!isValidContentPaddingLocal(a.contentPaddingAddition)) {
      errors.push('ContentPaddingAddition must be 0..65535 or a valid min-max range.');
    }
    const headers = [a.H1, a.H2, a.H3, a.H4];
    const headerRanges: Array<[number, number]> = [];
    let hasOverlap = false;
    for (const h of headers) {
      const r = parseHeaderRangeLocal(h);
      if (!r) {
        errors.push(`Invalid magic header "${h}".`);
      } else {
        if (headerRanges.some(([min, max]) => r[0] <= max && min <= r[1])) {
          hasOverlap = true;
        }
        headerRanges.push(r);
      }
    }
    if (hasOverlap) {
      errors.push('Magic headers H1-H4 values and ranges must not overlap.');
    }
    let activeCps = 0;
    [a.I1, a.I2, a.I3, a.I4, a.I5].forEach((val, idx) => {
      const res = isValidCpsLocal(val);
      if (!res.ok) errors.push(`Invalid CPS syntax in I${idx + 1}.`);
      if (res.clean) activeCps++;
    });

    overheadBytes = Math.round(
      a.Jc * ((a.Jmin + a.Jmax) / 2) + activeCps * 64 + a.S1 + a.S2 + a.S3,
    );
    if (activeCps >= 2 && a.Jc >= 6 && a.S4 > 0) {
      resistanceTier = 'maximum';
    } else if (a.Jc >= 3 && (activeCps >= 1 || a.S1 > 0)) {
      resistanceTier = 'high';
    }
  }

  return {
    engine: 'wasm-kernel',
    offMainThread: false,
    executionUs: Math.max(1, Math.round((performance.now() - t0) * 1000)),
    valid: errors.length === 0,
    errors,
    sanitizedAllowedIps,
    overheadBytes,
    resistanceTier,
  };
}

export async function evaluateTrafficQuotasLocal(
  input: QuotaEvaluationInput,
): Promise<QuotaEvaluationResult> {
  const wasmUrl = await resolveCompiledWasmUrl();
  const workerRes = await runInWorker<QuotaEvaluationResult>({
    op: 'evaluateQuotas',
    input,
    wasmUrl,
  });
  if (workerRes) return workerRes;

  const t0 = performance.now();
  const rust = await getRustExportsFallback(wasmUrl);
  if (rust?.evaluate_traffic_quotas) {
    const defaultGb =
      input.defaultMonthlyLimitGb && input.defaultMonthlyLimitGb > 0 ? input.defaultMonthlyLimitGb : 0;
    const lines = [
      `policy|default_limit_gb=${defaultGb}|warn_pct=${input.warnPct}|auto_disable=${input.autoDisable ? 1 : 0}`,
    ];
    for (const c of input.clients) {
      const cleanName = c.name.replace(/[\t\r\n]/g, ' ');
      const limitGb = c.trafficLimitGb && c.trafficLimitGb > 0 ? c.trafficLimitGb : 0;
      lines.push(
        `${c.id}\t${cleanName}\t${c.enabled ? 1 : 0}\t${Math.max(0, Math.trunc(c.rxBytes))}\t${Math.max(0, Math.trunc(c.txBytes))}\t${limitGb}`,
      );
    }
    const raw = callRustStringFn(rust, 'evaluate_traffic_quotas', lines.join('\n')) as Omit<
      QuotaEvaluationResult,
      'engine' | 'offMainThread' | 'executionUs'
    >;
    return {
      ...raw,
      engine: 'rust-wasm',
      offMainThread: false,
      executionUs: Math.max(1, Math.round((performance.now() - t0) * 1000)),
    };
  }

  const add64 = await getKernelAdd64();
  const GIB_BYTES = 1024 * 1024 * 1024;
  const defaultLimitGb =
    input.defaultMonthlyLimitGb && input.defaultMonthlyLimitGb > 0 ? input.defaultMonthlyLimitGb : 0;
  const warnPct = Math.min(99, Math.max(10, input.warnPct || 80));

  let unlimitedCount = 0;
  let withinLimitCount = 0;
  let warningCount = 0;
  let exceededCount = 0;
  let totalUsed = 0n;
  let totalAllocatedLimit = 0n;
  const disableIds: string[] = [];
  const warningIds: string[] = [];

  const clients: QuotaEvaluationClient[] = input.clients.map((c) => {
    const rxInt = BigInt(Math.max(0, Math.trunc(c.rxBytes)));
    const txInt = BigInt(Math.max(0, Math.trunc(c.txBytes)));
    const usedBig = add64 ? add64(rxInt, txInt) : rxInt + txInt;
    totalUsed = add64 ? add64(totalUsed, usedBig) : totalUsed + usedBig;

    const effectiveLimitGb =
      c.trafficLimitGb && c.trafficLimitGb > 0 ? c.trafficLimitGb : defaultLimitGb;
    const limitBytes = effectiveLimitGb > 0 ? Math.round(effectiveLimitGb * GIB_BYTES) : 0;
    const limitBig = BigInt(limitBytes);
    totalAllocatedLimit = add64
      ? add64(totalAllocatedLimit, limitBig)
      : totalAllocatedLimit + limitBig;

    const usedBytes = Number(usedBig);
    let utilizationPct = 0;
    let status: QuotaEvaluationClient['status'] = 'unlimited';
    let shouldDisable = false;

    if (limitBytes === 0) {
      unlimitedCount++;
    } else {
      utilizationPct = Number(((usedBytes / limitBytes) * 100).toFixed(1));
      if (usedBytes >= limitBytes) {
        status = 'exceeded';
        exceededCount++;
        if (c.enabled && input.autoDisable) {
          shouldDisable = true;
          disableIds.push(c.id);
        }
      } else if (utilizationPct >= warnPct) {
        status = 'warning';
        warningCount++;
        if (c.enabled) {
          warningIds.push(c.id);
        }
      } else {
        status = 'ok';
        withinLimitCount++;
      }
    }

    return {
      id: c.id,
      name: c.name,
      enabled: c.enabled,
      usedBytes,
      limitBytes,
      effectiveLimitGb: Number(effectiveLimitGb.toFixed(2)),
      utilizationPct,
      status,
      shouldDisable,
    };
  });

  clients.sort((a, b) => b.utilizationPct - a.utilizationPct || b.usedBytes - a.usedBytes);

  return {
    engine: 'wasm-kernel',
    offMainThread: false,
    executionUs: Math.max(1, Math.round((performance.now() - t0) * 1000)),
    totalEvaluated: clients.length,
    unlimitedCount,
    withinLimitCount,
    warningCount,
    exceededCount,
    totalUsedBytes: Number(totalUsed),
    totalAllocatedLimitBytes: Number(totalAllocatedLimit),
    disableIds,
    warningIds,
    clients,
  };
}

export function generateSyntheticTrafficLogs(count: number, peerNames: string[]): string {
  const peers = peerNames.length > 0 ? peerNames : ['MacBook-Pro', 'iPhone-16', 'Router-AWG'];
  const dstIps = [
    '1.1.1.1',
    '142.250.185.78',
    '104.16.132.229',
    '140.82.121.4',
    '151.101.1.69',
    '185.199.108.153',
  ];
  const baseTs = Math.floor(Date.now() / 1000) - count;
  const lines: string[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const peer = peers[i % peers.length];
    const dst = dstIps[(i * 3 + (i % 5)) % dstIps.length];
    const rx = 24000 + ((i * 7919) % 480000);
    const tx = 8000 + ((i * 3571) % 140000);
    const rtt = i % 47 === 0 ? 245.5 : 18 + ((i * 13) % 42);
    lines[i] = `${baseTs + i},${peer},${dst},${rx},${tx},${rtt}`;
  }
  return lines.join('\n');
}
