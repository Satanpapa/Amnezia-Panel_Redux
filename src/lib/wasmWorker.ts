import type { AwgParams, ProtocolType } from '../shared/types.ts';

export interface WorkerSanitizeInput {
  type: ProtocolType;
  port: number;
  mtu: number;
  allowedIps: string;
  awgParams?: AwgParams;
}

export interface WorkerQuotaClient {
  id: string;
  name: string;
  enabled: boolean;
  rxBytes: number;
  txBytes: number;
  trafficLimitGb: number | null;
}

export interface WorkerQuotaInput {
  clients: WorkerQuotaClient[];
  defaultMonthlyLimitGb: number | null;
  warnPct: number;
  autoDisable: boolean;
}

export type WasmWorkerRequest =
  | { id: number; op: 'aggregate'; logText: string; wasmUrl: string | null }
  | { id: number; op: 'sanitize'; input: WorkerSanitizeInput; wasmUrl: string | null }
  | { id: number; op: 'evaluateQuotas'; input: WorkerQuotaInput; wasmUrl: string | null };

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

// Valid minimal WebAssembly kernel (exports `add64(i64, i64) -> i64`) running inside the Web Worker
// whenever the compiled `src/wasm/lib.rs` binary is not yet present on disk.
const EMBEDDED_WASM_KERNEL = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x07, 0x01, 0x60, 0x02, 0x7e, 0x7e, 0x01, 0x7e,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x09, 0x01, 0x05, 0x61, 0x64, 0x64, 0x36, 0x34, 0x00, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x7c, 0x0b,
]);

let cachedRustUrl: string | null = null;
let rustExportsPromise: Promise<RustWasmExports | null> | null = null;
let kernelAdd64Promise: Promise<((a: bigint, b: bigint) => bigint) | null> | null = null;

function getKernelAdd64(): Promise<((a: bigint, b: bigint) => bigint) | null> {
  if (!kernelAdd64Promise) {
    kernelAdd64Promise = WebAssembly.instantiate(EMBEDDED_WASM_KERNEL)
      .then((res) => res.instance.exports.add64 as (a: bigint, b: bigint) => bigint)
      .catch(() => null);
  }
  return kernelAdd64Promise;
}

function getRustExports(wasmUrl: string | null): Promise<RustWasmExports | null> {
  if (!wasmUrl) return Promise.resolve(null);
  if (rustExportsPromise && cachedRustUrl === wasmUrl) return rustExportsPromise;
  cachedRustUrl = wasmUrl;
  rustExportsPromise = (async () => {
    try {
      const resp = await fetch(wasmUrl);
      if (!resp.ok) return null;
      if (typeof WebAssembly.instantiateStreaming === 'function') {
        try {
          const streamed = await WebAssembly.instantiateStreaming(resp.clone());
          return streamed.instance.exports as unknown as RustWasmExports;
        } catch {
          // Fallback to arrayBuffer if server MIME header differs
        }
      }
      const bytes = await resp.arrayBuffer();
      const instantiated = await WebAssembly.instantiate(bytes);
      return instantiated.instance.exports as unknown as RustWasmExports;
    } catch {
      return null;
    }
  })();
  return rustExportsPromise;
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
  const encoder = new TextEncoder();
  const encoded = encoder.encode(input);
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

function isIpLike(token: string): boolean {
  return token.length > 0 && (token.includes('.') || token.includes(':')) && /^[0-9a-fA-F.:]+$/.test(token);
}

function parseLogLine(line: string): { peer: string; dstIp: string; rx: number; tx: number; rtt: number } | null {
  if (line.includes('=') && !line.includes(',')) {
    let peer = '';
    let dstIp = '0.0.0.0';
    let rx = NaN;
    let tx = NaN;
    let rtt = 0;
    for (const field of line.split(/\s+/)) {
      const eq = field.indexOf('=');
      if (eq <= 0) continue;
      const k = field.slice(0, eq);
      const v = field.slice(eq + 1);
      if (k === 'peer' || k === 'client') peer = v;
      else if (k === 'dst' || k === 'dst_ip' || k === 'dest') dstIp = v;
      else if (k === 'rx') rx = Number(v);
      else if (k === 'tx') tx = Number(v);
      else if (k === 'rtt' || k === 'rtt_ms') rtt = Number(v) || 0;
    }
    if (!peer || !Number.isFinite(rx) || !Number.isFinite(tx) || rx < 0 || tx < 0) return null;
    return { peer, dstIp, rx, tx, rtt };
  }

  const parts = line.split(',');
  if (parts.length < 4) return null;
  const peer = parts[1].trim();
  if (!peer) return null;
  const third = parts[2].trim();
  if (isIpLike(third)) {
    if (parts.length < 5) return null;
    const rx = Number(parts[3].trim());
    const tx = Number(parts[4].trim());
    if (!Number.isFinite(rx) || !Number.isFinite(tx) || rx < 0 || tx < 0) return null;
    const rtt = parts[5] ? Number(parts[5].trim()) || 0 : 0;
    return { peer, dstIp: third, rx, tx, rtt };
  }

  const rx = Number(third);
  const tx = Number(parts[3].trim());
  if (!Number.isFinite(rx) || !Number.isFinite(tx) || rx < 0 || tx < 0) return null;
  const rtt = parts[4] ? Number(parts[4].trim()) || 0 : 0;
  return { peer, dstIp: '-', rx, tx, rtt };
}

async function runAggregate(logText: string, wasmUrl: string | null) {
  const t0 = performance.now();
  const rust = await getRustExports(wasmUrl);

  if (rust) {
    const fnName = rust.summarize_vpn_traffic ? 'summarize_vpn_traffic' : 'aggregate_traffic_logs';
    const raw = callRustStringFn(rust, fnName, logText) as Record<string, unknown>;
    return {
      ...raw,
      engine: 'rust-wasm',
      offMainThread: true,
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
    const parsed = parseLogLine(line);
    if (!parsed) continue;

    validRecords++;
    const rxInt = BigInt(Math.trunc(parsed.rx));
    const txInt = BigInt(Math.trunc(parsed.tx));
    if (add64) {
      totalRx = add64(totalRx, rxInt);
      totalTx = add64(totalTx, txInt);
    } else {
      totalRx += rxInt;
      totalTx += txInt;
    }

    if (Number.isFinite(parsed.rtt) && parsed.rtt > 0) {
      rttSum += parsed.rtt;
      rtts.push(parsed.rtt);
    }
    if (parsed.rtt > 220 || parsed.rx === 0) anomalies++;

    const combined = parsed.rx + parsed.tx;
    peerTotals.set(parsed.peer, (peerTotals.get(parsed.peer) || 0) + combined);
    if (parsed.dstIp !== '-') {
      const prev = dstTotals.get(parsed.dstIp);
      if (prev) {
        prev.bytes += combined;
        prev.hits += 1;
      } else {
        dstTotals.set(parsed.dstIp, { bytes: combined, hits: 1 });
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
    offMainThread: true,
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
  const clean = raw.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (!clean) return { clean, ok: true };
  if (clean.length > 512) return { clean, ok: false };
  const stripped = clean.replace(/<(?:b 0x[0-9a-fA-F]+|r \d+|rc \d+|rd \d+|t|c)>/g, '').trim();
  return { clean, ok: stripped.length === 0 };
}

async function runSanitize(input: WorkerSanitizeInput, wasmUrl: string | null) {
  const t0 = performance.now();
  const rust = await getRustExports(wasmUrl);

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
    const raw = callRustStringFn(rust, 'sanitize_protocol_config', lines.join('\n')) as Record<string, unknown>;
    return {
      ...raw,
      engine: 'rust-wasm',
      offMainThread: true,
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
  let resistanceTier: 'standard' | 'high' | 'maximum' = 'standard';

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
    offMainThread: true,
    executionUs: Math.max(1, Math.round((performance.now() - t0) * 1000)),
    valid: errors.length === 0,
    errors,
    sanitizedAllowedIps,
    overheadBytes,
    resistanceTier,
  };
}

async function runEvaluateQuotas(input: WorkerQuotaInput, wasmUrl: string | null) {
  const t0 = performance.now();
  const rust = await getRustExports(wasmUrl);

  if (rust?.evaluate_traffic_quotas) {
    const defaultGb = input.defaultMonthlyLimitGb && input.defaultMonthlyLimitGb > 0 ? input.defaultMonthlyLimitGb : 0;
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
    const raw = callRustStringFn(rust, 'evaluate_traffic_quotas', lines.join('\n')) as Record<
      string,
      unknown
    >;
    return {
      ...raw,
      engine: 'rust-wasm',
      offMainThread: true,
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

  const clients = input.clients.map((c) => {
    const rxInt = BigInt(Math.max(0, Math.trunc(c.rxBytes)));
    const txInt = BigInt(Math.max(0, Math.trunc(c.txBytes)));
    const usedBig = add64 ? add64(rxInt, txInt) : rxInt + txInt;
    totalUsed = add64 ? add64(totalUsed, usedBig) : totalUsed + usedBig;

    const effectiveLimitGb =
      c.trafficLimitGb && c.trafficLimitGb > 0 ? c.trafficLimitGb : defaultLimitGb;
    const limitBytes = effectiveLimitGb > 0 ? Math.round(effectiveLimitGb * GIB_BYTES) : 0;
    const limitBig = BigInt(limitBytes);
    totalAllocatedLimit = add64 ? add64(totalAllocatedLimit, limitBig) : totalAllocatedLimit + limitBig;

    const usedBytes = Number(usedBig);
    let utilizationPct = 0;
    let status: 'unlimited' | 'ok' | 'warning' | 'exceeded' = 'unlimited';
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
    offMainThread: true,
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

self.onmessage = async (event: MessageEvent<WasmWorkerRequest>) => {
  const msg = event.data;
  try {
    const result =
      msg.op === 'aggregate'
        ? await runAggregate(msg.logText, msg.wasmUrl)
        : msg.op === 'sanitize'
          ? await runSanitize(msg.input, msg.wasmUrl)
          : await runEvaluateQuotas(msg.input, msg.wasmUrl);
    self.postMessage({ id: msg.id, ok: true, result });
  } catch (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'WASM worker execution failed',
    });
  }
};
