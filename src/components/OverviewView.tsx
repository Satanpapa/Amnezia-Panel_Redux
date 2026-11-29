import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  RefreshCw,
  Plus,
  CheckCircle2,
  AlertTriangle,
  Power,
  Cpu,
  ShieldAlert,
  Activity,
  Zap,
  Copy,
  Check,
  ArrowUpRight,
  Globe2,
  Network,
} from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { formatBytes, formatRelativeDate, protocolLabel } from '../lib/format.ts';
import {
  aggregateTrafficLogsLocal,
  generateSyntheticTrafficLogs,
  type TrafficAggregationResult,
} from '../lib/wasmEngine.ts';
import { D3TrafficTopology } from './D3TrafficTopology.tsx';
import { NetworkGeoMap } from './NetworkGeoMap.tsx';
import type {
  GatewayGeo,
  GeoOriginRecord,
  NodeDiagnostics,
  ProtocolContainer,
  TrafficPoint,
  UpdateHistoryItem,
  VpnClient,
} from '../shared/types.ts';

interface OverviewViewProps {
  lang: Lang;
  publicHost: string;
  containers: ProtocolContainer[];
  clients: VpnClient[];
  trafficSeries: TrafficPoint[];
  updateHistory: UpdateHistoryItem[];
  geoOrigins: GeoOriginRecord[];
  gatewayGeo: GatewayGeo | null;
  diagnostics: NodeDiagnostics | null;
  checkingUpdates: boolean;
  probing: boolean;
  autoHealing: boolean;
  testingSubGeo: boolean;
  clearingGeo: boolean;
  onCheckUpdates: () => void;
  onRunProbe: () => void;
  onAutoHeal: () => void;
  onAddClient: () => void;
  onToggleContainer: (container: ProtocolContainer) => Promise<void>;
  onOpenProtocols: (containerId?: string) => void;
  onTestSubPoll: () => void;
  onClearGeoOrigins: () => void;
}

type OverviewTab = 'traffic' | 'geo' | 'engine';
type ChartSeriesFilter = 'all' | 'rx' | 'tx';

export function OverviewView({
  lang,
  publicHost,
  containers,
  clients,
  trafficSeries,
  updateHistory,
  geoOrigins,
  gatewayGeo,
  diagnostics,
  checkingUpdates,
  probing,
  autoHealing,
  testingSubGeo,
  clearingGeo,
  onCheckUpdates,
  onRunProbe,
  onAutoHeal,
  onAddClient,
  onToggleContainer,
  onOpenProtocols,
  onTestSubPoll,
  onClearGeoOrigins,
}: OverviewViewProps) {
  const t = translations[lang].overview;

  const [activeTab, setActiveTab] = useState<OverviewTab>('traffic');
  const [chartFilter, setChartFilter] = useState<ChartSeriesFilter>('all');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [rawLogs, setRawLogs] = useState<string>(() =>
    generateSyntheticTrafficLogs(120, ['MacBook-Pro', 'iPhone-16', 'Router-AWG']),
  );
  const [wasmResult, setWasmResult] = useState<TrafficAggregationResult | null>(null);
  const [runningBench, setRunningBench] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    aggregateTrafficLogsLocal(rawLogs).then((res) => {
      if (!cancelled) setWasmResult(res);
    });
    return () => {
      cancelled = true;
    };
  }, [rawLogs]);

  const handleRunWasmBench = async () => {
    setRunningBench(true);
    try {
      const peerNames = clients.map((c) => c.name);
      const batch = generateSyntheticTrafficLogs(10000, peerNames);
      const res = await aggregateTrafficLogsLocal(batch);
      setRawLogs(batch.split('\n').slice(0, 120).join('\n'));
      setWasmResult(res);
    } finally {
      setRunningBench(false);
    }
  };

  const handleCopy = async (id: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const activeClients = clients.filter((c) => c.enabled).length;
  const totalBytes = clients.reduce((sum, c) => sum + c.rxBytes + c.txBytes, 0);
  const runningContainers = containers.filter((c) => c.status === 'running').length;
  const pendingUpdates = containers.filter((c) => c.updateAvailable).length;

  const peerRatio = clients.length > 0 ? Math.round((activeClients / clients.length) * 100) : 0;
  const containerRatio =
    containers.length > 0 ? Math.round((runningContainers / containers.length) * 100) : 0;
  const latestTraffic = trafficSeries[trafficSeries.length - 1];

  const chartWidth = 680;
  const chartHeight = 210;
  const padX = 28;
  const padY = 20;
  const maxMbps = Math.max(
    100,
    ...trafficSeries.flatMap((p) => {
      if (chartFilter === 'rx') return [p.rxMbps];
      if (chartFilter === 'tx') return [p.txMbps];
      return [p.rxMbps, p.txMbps];
    }),
  );

  const buildPath = (key: 'rxMbps' | 'txMbps') => {
    if (trafficSeries.length === 0) return '';
    return trafficSeries
      .map((pt, idx) => {
        const x =
          padX +
          (idx / Math.max(1, trafficSeries.length - 1)) * (chartWidth - padX * 2);
        const y =
          chartHeight - padY - (pt[key] / maxMbps) * (chartHeight - padY * 2);
        return `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  const buildArea = (key: 'rxMbps' | 'txMbps') => {
    const line = buildPath(key);
    if (!line || trafficSeries.length === 0) return '';
    const lastX = padX + (chartWidth - padX * 2);
    const baseY = chartHeight - padY;
    return `${line} L${lastX.toFixed(1)},${baseY} L${padX},${baseY} Z`;
  };

  const tierText =
    diagnostics?.dpiResistanceTier === 'maximum'
      ? t.tierMax
      : diagnostics?.dpiResistanceTier === 'high'
        ? t.tierHigh
        : t.tierStd;

  const workspaceTabs: Array<{ id: OverviewTab; label: string; icon: typeof Network }> = [
    {
      id: 'traffic',
      label: lang === 'ru' ? 'Трафик и туннели' : 'Traffic & Mesh',
      icon: Network,
    },
    {
      id: 'geo',
      label: lang === 'ru' ? 'География и события' : 'Geo & Activity',
      icon: Globe2,
    },
    {
      id: 'engine',
      label: lang === 'ru' ? 'Rust-агент и WASM' : 'Rust Agent & WASM',
      icon: Cpu,
    },
  ];

  return (
    <div className="space-y-6">
      {/* Node Hero Banner */}
      <div className="relative obsidian-panel rounded-xl p-6 overflow-hidden">
        <div
          className="pointer-events-none absolute inset-0 bg-arch-grid opacity-60"
          style={{
            maskImage: 'linear-gradient(125deg, transparent 25%, #000 100%)',
            WebkitMaskImage: 'linear-gradient(125deg, transparent 25%, #000 100%)',
          }}
        />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-2 min-w-0">
            <h1 className="font-display text-2xl sm:text-[26px] font-semibold text-white tracking-tight">
              {t.title}
            </h1>
            <p className="text-sm text-slate-400 max-w-2xl">{t.subtitle}</p>
            <div className="pt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-slate-300 font-mono tabular-nums">
              <button
                type="button"
                onClick={() => void handleCopy('host', publicHost)}
                className="inline-flex items-center gap-1.5 text-cyan-300 hover:text-cyan-200 transition-colors"
                title={lang === 'ru' ? 'Копировать адрес узла' : 'Copy node host'}
              >
                <span>{publicHost}</span>
                {copiedKey === 'host' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                ) : (
                  <Copy className="w-3 h-3 opacity-75" />
                )}
              </button>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span>
                {t.dpiTier}:{' '}
                <strong
                  className={
                    diagnostics?.dpiResistanceTier === 'maximum'
                      ? 'text-emerald-400 font-medium'
                      : diagnostics?.dpiResistanceTier === 'high'
                        ? 'text-cyan-300 font-medium'
                        : 'text-amber-300 font-medium'
                  }
                >
                  {tierText}
                </strong>
              </span>
              <span className="text-slate-600" aria-hidden="true">·</span>
              <span className="text-slate-400">
                {diagnostics?.kernelModuleAwg ? 'kernel-awg' : 'amneziawg-go'}
              </span>
              {latestTraffic && (
                <>
                  <span className="text-slate-600" aria-hidden="true">·</span>
                  <span className="text-slate-300">
                    RX {latestTraffic.rxMbps} / TX {latestTraffic.txMbps} Mbps
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={onCheckUpdates}
              disabled={checkingUpdates}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#070A10] hover:bg-slate-800/80 border border-white/[0.08] text-xs font-medium text-slate-200 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdates ? 'animate-spin' : ''}`} />
              <span>{t.checkUpdates}</span>
            </button>
            <button
              type="button"
              onClick={onAddClient}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t.addPeerQuick}</span>
            </button>
          </div>
        </div>
      </div>

      {/* 4-Column Telemetry Strip with baseline utilization bars */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 obsidian-panel rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-white/[0.07]">
        <div className="p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs text-slate-400">{t.activePeers}</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-mono tabular-nums text-2xl font-semibold text-white">
                {activeClients}
              </span>
              <span className="font-mono tabular-nums text-xs text-slate-500">
                / {clients.length}
              </span>
            </div>
          </div>
          <div className="h-1 w-full rounded-full bg-slate-800/80 overflow-hidden">
            <div
              className="h-full bg-cyan-400 rounded-full transition-all"
              style={{ width: `${peerRatio}%` }}
            />
          </div>
        </div>

        <div className="p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs text-slate-400">{t.totalTraffic}</div>
            <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-white">
              {formatBytes(totalBytes)}
            </div>
          </div>
          <div className="font-mono tabular-nums text-[11px] text-slate-500">
            {clients.length > 0
              ? `${clients.filter((c) => c.lastHandshakeAt).length} ${
                  lang === 'ru' ? 'с активным handshake' : 'with handshake'
                }`
              : '—'}
          </div>
        </div>

        <div className="p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs text-slate-400">{t.containersRunning}</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="font-mono tabular-nums text-2xl font-semibold text-emerald-400">
                {runningContainers}
              </span>
              <span className="font-mono tabular-nums text-xs text-slate-500">
                / {containers.length}
              </span>
            </div>
          </div>
          <div className="h-1 w-full rounded-full bg-slate-800/80 overflow-hidden">
            <div
              className="h-full bg-emerald-400 rounded-full transition-all"
              style={{ width: `${containerRatio}%` }}
            />
          </div>
        </div>

        <div className="p-5 flex flex-col justify-between gap-3">
          <div>
            <div className="text-xs text-slate-400">{t.updatesPending}</div>
            <div className="mt-2 flex items-baseline gap-2">
              <span
                className={`font-mono tabular-nums text-2xl font-semibold ${
                  pendingUpdates > 0 ? 'text-amber-400' : 'text-slate-200'
                }`}
              >
                {pendingUpdates}
              </span>
              <span className="text-xs text-slate-500">
                {pendingUpdates > 0 ? t.updateReady : t.upToDate}
              </span>
            </div>
          </div>
          <div className="font-mono tabular-nums text-[11px] text-slate-500">
            {diagnostics?.preflight?.masterKeyFingerprint
              ? `Key ${diagnostics.preflight.masterKeyFingerprint}`
              : 'AES-256-GCM'}
          </div>
        </div>
      </div>

      {/* Segmented Workspace Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label={lang === 'ru' ? 'Разделы обзора узла' : 'Overview workspace tabs'}
          className="inline-flex p-1 obsidian-panel rounded-lg gap-1 overflow-x-auto max-w-full"
        >
          {workspaceTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={isActive}
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-cyan-500/15 text-cyan-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${isActive ? 'text-cyan-400' : 'text-slate-500'}`} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="text-xs font-mono tabular-nums text-slate-500">
          {diagnostics?.agentEngine === 'rust-native'
            ? 'amnezia-agent (Rust native)'
            : 'amnezia-agent (Node adapter)'}
        </div>
      </div>

      <AnimatePresence mode="wait">
        {activeTab === 'traffic' && (
          <motion.div
            key="tab-traffic"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="space-y-6"
          >
            {/* Main Split: Bandwidth Chart + Live Tunnel Matrix */}
            <div className="grid grid-cols-1 xl:grid-cols-3 gap-6 items-stretch">
              <div className="xl:col-span-2 obsidian-panel rounded-xl p-5 flex flex-col justify-between">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                  <div className="flex flex-wrap items-baseline gap-3">
                    <h2 className="font-display text-base font-semibold text-white">
                      {t.trafficChartTitle}
                    </h2>
                    {hoverIdx !== null && trafficSeries[hoverIdx] && (
                      <span className="font-mono tabular-nums text-xs text-cyan-300">
                        {trafficSeries[hoverIdx].time} · RX {trafficSeries[hoverIdx].rxMbps} · TX{' '}
                        {trafficSeries[hoverIdx].txMbps} Mbps
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    <div className="inline-flex p-0.5 rounded-lg bg-[#070A10] border border-white/[0.07] text-[11px]">
                      {(
                        [
                          ['all', lang === 'ru' ? 'Все' : 'All'],
                          ['rx', 'RX'],
                          ['tx', 'TX'],
                        ] as const
                      ).map(([mode, label]) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setChartFilter(mode)}
                          className={`px-2.5 py-1 rounded-md font-medium transition-colors whitespace-nowrap ${
                            chartFilter === mode
                              ? 'bg-cyan-500/20 text-cyan-200'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="hidden sm:flex items-center gap-4 text-xs text-slate-400">
                      {chartFilter !== 'tx' && (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-0.5 bg-cyan-400 inline-block" />
                          {t.trafficRx}
                        </span>
                      )}
                      {chartFilter !== 'rx' && (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-0.5 bg-emerald-400 inline-block" />
                          {t.trafficTx}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="w-full overflow-hidden">
                  <svg
                    viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                    className="w-full h-56 cursor-crosshair"
                    onMouseLeave={() => setHoverIdx(null)}
                    onMouseMove={(e) => {
                      if (trafficSeries.length === 0) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const relX = ((e.clientX - rect.left) / rect.width) * chartWidth;
                      const clamped = Math.max(padX, Math.min(chartWidth - padX, relX));
                      const ratio = (clamped - padX) / Math.max(1, chartWidth - padX * 2);
                      const idx = Math.round(ratio * (trafficSeries.length - 1));
                      setHoverIdx(Math.max(0, Math.min(trafficSeries.length - 1, idx)));
                    }}
                  >
                    <defs>
                      <linearGradient id="rxGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#06B6D4" stopOpacity="0.28" />
                        <stop offset="100%" stopColor="#06B6D4" stopOpacity="0" />
                      </linearGradient>
                      <linearGradient id="txGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#10B981" stopOpacity="0.18" />
                        <stop offset="100%" stopColor="#10B981" stopOpacity="0" />
                      </linearGradient>
                    </defs>

                    {[0.25, 0.5, 0.75, 1].map((ratio) => {
                      const y = chartHeight - padY - ratio * (chartHeight - padY * 2);
                      return (
                        <g key={ratio}>
                          <line
                            x1={padX}
                            y1={y}
                            x2={chartWidth - padX}
                            y2={y}
                            stroke="rgba(148,163,184,0.09)"
                            strokeDasharray="3 3"
                          />
                          <text
                            x={4}
                            y={y + 3}
                            fill="#64748B"
                            fontSize="10"
                            fontFamily="JetBrains Mono, monospace"
                          >
                            {Math.round(maxMbps * ratio)}
                          </text>
                        </g>
                      );
                    })}

                    {chartFilter !== 'tx' && (
                      <>
                        <path d={buildArea('rxMbps')} fill="url(#rxGrad)" />
                        <path d={buildPath('rxMbps')} fill="none" stroke="#06B6D4" strokeWidth="2" />
                      </>
                    )}
                    {chartFilter !== 'rx' && (
                      <>
                        <path d={buildArea('txMbps')} fill="url(#txGrad)" />
                        <path
                          d={buildPath('txMbps')}
                          fill="none"
                          stroke="#10B981"
                          strokeWidth="1.75"
                        />
                      </>
                    )}

                    {hoverIdx !== null && trafficSeries[hoverIdx] && (() => {
                      const pt = trafficSeries[hoverIdx];
                      const hx =
                        padX +
                        (hoverIdx / Math.max(1, trafficSeries.length - 1)) * (chartWidth - padX * 2);
                      const hyRx =
                        chartHeight - padY - (pt.rxMbps / maxMbps) * (chartHeight - padY * 2);
                      const hyTx =
                        chartHeight - padY - (pt.txMbps / maxMbps) * (chartHeight - padY * 2);
                      return (
                        <g>
                          <line
                            x1={hx}
                            y1={padY}
                            x2={hx}
                            y2={chartHeight - padY}
                            stroke="rgba(6,182,212,0.45)"
                            strokeWidth="1"
                            strokeDasharray="3 3"
                          />
                          {chartFilter !== 'tx' && (
                            <circle
                              cx={hx}
                              cy={hyRx}
                              r="4.5"
                              fill="#06B6D4"
                              stroke="#070A10"
                              strokeWidth="1.5"
                            />
                          )}
                          {chartFilter !== 'rx' && (
                            <circle
                              cx={hx}
                              cy={hyTx}
                              r="4"
                              fill="#10B981"
                              stroke="#070A10"
                              strokeWidth="1.5"
                            />
                          )}
                        </g>
                      );
                    })()}

                    {trafficSeries.map((pt, idx) => {
                      if (idx % 2 !== 0 && idx !== trafficSeries.length - 1) return null;
                      const x =
                        padX +
                        (idx / Math.max(1, trafficSeries.length - 1)) * (chartWidth - padX * 2);
                      return (
                        <text
                          key={`${pt.time}-${idx}`}
                          x={x}
                          y={chartHeight - 4}
                          textAnchor="middle"
                          fill={hoverIdx === idx ? '#22D3EE' : '#64748B'}
                          fontSize="10"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {pt.time}
                        </text>
                      );
                    })}
                  </svg>
                </div>
              </div>

              {/* Live Tunnel Matrix */}
              <div className="obsidian-panel rounded-xl p-5 flex flex-col">
                <div className="flex items-center justify-between gap-2 mb-4">
                  <h2 className="font-display text-base font-semibold text-white">
                    {t.containersMatrix}
                  </h2>
                  <span className="font-mono tabular-nums text-xs text-slate-500">
                    {runningContainers}/{containers.length}
                  </span>
                </div>

                <div className="divide-y divide-white/[0.07] flex-1">
                  {containers.map((c) => {
                    const peerCount = clients.filter((cli) => cli.containerId === c.id).length;
                    return (
                      <div key={c.id} className="py-3.5 first:pt-1 last:pb-1 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => onOpenProtocols(c.id)}
                            className="inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-cyan-300 transition-colors truncate"
                          >
                            <span className="truncate">{protocolLabel(c.type)}</span>
                            <ArrowUpRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          </button>

                          <button
                            type="button"
                            disabled={togglingId === c.id}
                            onClick={async () => {
                              setTogglingId(c.id);
                              try {
                                await onToggleContainer(c);
                              } finally {
                                setTogglingId(null);
                              }
                            }}
                            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                              c.status === 'running'
                                ? 'text-emerald-400 hover:bg-emerald-500/10'
                                : 'text-red-400 hover:bg-red-500/10'
                            }`}
                          >
                            <Power className="w-3 h-3" />
                            <span>
                              {togglingId === c.id
                                ? '...'
                                : c.status === 'running'
                                  ? lang === 'ru'
                                    ? 'Работает'
                                    : 'Running'
                                  : lang === 'ru'
                                    ? 'Остановлен'
                                    : 'Stopped'}
                            </span>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
                          <span>
                            {c.transport.toUpperCase()}/{c.listenPort}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{c.subnet}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {peerCount} {lang === 'ru' ? 'пир.' : 'peers'}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>#{c.configRevision}</span>
                          {c.updateAvailable && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-400 font-sans">{t.updateReady}</span>
                            </>
                          )}
                        </div>

                        {c.publicKey && (
                          <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-500">
                            <span className="truncate">
                              key: {c.publicKey.slice(0, 16)}…
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleCopy(c.id, c.publicKey)}
                              className="inline-flex items-center gap-1 text-slate-400 hover:text-cyan-300 transition-colors shrink-0"
                              title={lang === 'ru' ? 'Копировать PublicKey' : 'Copy PublicKey'}
                            >
                              {copiedKey === c.id ? (
                                <Check className="w-3 h-3 text-emerald-400" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>{copiedKey === c.id ? 'OK' : 'Pub'}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <D3TrafficTopology
              lang={lang}
              containers={containers}
              clients={clients}
              diagnostics={diagnostics}
              onOpenProtocols={onOpenProtocols}
            />
          </motion.div>
        )}

        {activeTab === 'geo' && (
          <motion.div
            key="tab-geo"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="space-y-6"
          >
            <NetworkGeoMap
              lang={lang}
              origins={geoOrigins}
              gateway={gatewayGeo}
              canTestSub={clients.some((c) => c.enabled)}
              testingSub={testingSubGeo}
              clearing={clearingGeo}
              onTestSubPoll={onTestSubPoll}
              onClearOrigins={onClearGeoOrigins}
            />

            <div className="obsidian-panel rounded-xl p-5">
              <h2 className="font-display text-base font-semibold text-white mb-3">
                {t.recentEvents}
              </h2>
              <div className="divide-y divide-white/[0.07]">
                {updateHistory.slice(0, 8).map((ev) => (
                  <div
                    key={ev.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                  >
                    <div className="flex items-start sm:items-center gap-2.5 min-w-0">
                      {ev.status === 'success' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5 sm:mt-0" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
                      )}
                      <span className="font-mono text-xs text-cyan-300 shrink-0">{ev.target}</span>
                      <span className="text-slate-300 truncate">{ev.summary}</span>
                    </div>
                    <span className="font-mono tabular-nums text-xs text-slate-500 shrink-0">
                      {formatRelativeDate(ev.timestamp, lang)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </motion.div>
        )}

        {activeTab === 'engine' && (
          <motion.div
            key="tab-engine"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -2 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="space-y-6"
          >
            {/* Rust Node Agent & Preflight */}
            <div className="obsidian-panel rounded-xl p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-xs font-mono text-cyan-300">
                    <Cpu className="w-3.5 h-3.5" />
                    <span>
                      {diagnostics?.agentEngine === 'rust-native'
                        ? 'amnezia-agent (Rust native)'
                        : 'amnezia-agent (Preview adapter · Rust builds in Docker)'}
                    </span>
                  </div>
                  <h2 className="font-display text-base font-semibold text-white mt-1">
                    {t.agentTitle}
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">{t.agentSubtitle}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={onRunProbe}
                    disabled={probing}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#070A10] border border-white/10 hover:border-white/20 text-xs font-medium text-white transition-colors disabled:opacity-50 whitespace-nowrap"
                  >
                    <Activity className={`w-3.5 h-3.5 text-cyan-400 ${probing ? 'animate-spin' : ''}`} />
                    <span>{t.runProbe}</span>
                  </button>

                  <button
                    type="button"
                    onClick={onAutoHeal}
                    disabled={autoHealing}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-xs font-semibold text-cyan-200 transition-colors disabled:opacity-50 whitespace-nowrap"
                  >
                    <ShieldAlert className={`w-3.5 h-3.5 ${autoHealing ? 'animate-spin' : ''}`} />
                    <span>{t.autoHealBtn}</span>
                  </button>
                </div>
              </div>

              {diagnostics && (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 pt-3 border-t border-white/[0.07] text-xs">
                  <div>
                    <div className="text-slate-400">{t.cpuLoad}</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-white mt-1">
                      {diagnostics.cpuLoad1m.toFixed(2)}
                    </div>
                  </div>

                  <div>
                    <div className="text-slate-400">{t.ramUsage}</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-white mt-1">
                      {diagnostics.memoryUsedMb} / {diagnostics.memoryTotalMb} MB
                    </div>
                  </div>

                  <div>
                    <div className="text-slate-400">{t.kmodAwg}</div>
                    <div className="font-mono text-sm font-semibold text-slate-200 mt-1">
                      {diagnostics.kernelModuleAwg ? 'kernel-awg' : 'amneziawg-go'}
                    </div>
                  </div>

                  <div>
                    <div className="text-slate-400">{t.wireOverhead}</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-cyan-300 mt-1">
                      +{diagnostics.awgOverheadBytes} B · {diagnostics.awgEstimatedExtraMs} ms
                    </div>
                  </div>

                  <div>
                    <div className="text-slate-400">{t.dpiTier}</div>
                    <div
                      className={`text-sm font-semibold mt-1 ${
                        diagnostics.dpiResistanceTier === 'maximum'
                          ? 'text-emerald-400'
                          : diagnostics.dpiResistanceTier === 'high'
                            ? 'text-cyan-300'
                            : 'text-amber-300'
                      }`}
                    >
                      {tierText}
                    </div>
                  </div>
                </div>
              )}

              {diagnostics?.preflight && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-3 border-t border-white/[0.07] text-xs">
                  {(
                    [
                      {
                        label: '/dev/net/tun',
                        ok: diagnostics.preflight.hasTunDevice,
                        yes: 'OK',
                        no: lang === 'ru' ? 'Нет' : 'Missing',
                      },
                      {
                        label: 'CAP_NET_ADMIN',
                        ok: diagnostics.preflight.hasCapNetAdmin,
                        yes: 'OK',
                        no: lang === 'ru' ? 'Нет' : 'Missing',
                      },
                      {
                        label: 'ip_forward',
                        ok: diagnostics.preflight.ipForwardEnabled,
                        yes: '1',
                        no: '0',
                      },
                      {
                        label: 'Docker Socket',
                        ok: diagnostics.preflight.dockerSocketConnected,
                        yes: 'Live',
                        no: 'Sandbox',
                      },
                      {
                        label: 'vpn-node',
                        ok: diagnostics.preflight.vpnNodeImageReady,
                        yes: lang === 'ru' ? 'Готов' : 'Ready',
                        no: lang === 'ru' ? 'Не собран' : 'Not built',
                      },
                      {
                        label: 'Master Key',
                        ok: diagnostics.preflight.masterKeyProtected,
                        yes:
                          diagnostics.preflight.masterKeySource === 'env'
                            ? 'AES-GCM (env)'
                            : 'AES-GCM (keyfile)',
                        no: lang === 'ru' ? 'Нет' : 'Unset',
                      },
                      {
                        label: lang === 'ru' ? 'Отпечаток ключа' : 'Key Fingerprint',
                        ok: Boolean(diagnostics.preflight.masterKeyFingerprint),
                        yes: diagnostics.preflight.masterKeyFingerprint || 'OK',
                        no: '—',
                      },
                      {
                        label: lang === 'ru' ? 'Ключи в БД' : 'DB Keys',
                        ok: diagnostics.preflight.keysEncryptedAtRest,
                        yes: 'ENC1',
                        no: lang === 'ru' ? 'Открытые' : 'Plain',
                      },
                    ] as const
                  ).map((item) => (
                    <div
                      key={item.label}
                      className="px-3 py-2 rounded-lg obsidian-subpanel flex items-center justify-between gap-2"
                    >
                      <span className="text-slate-400 font-mono text-[11px] truncate">
                        {item.label}
                      </span>
                      <span
                        className={`font-mono text-[11px] font-semibold shrink-0 ${
                          item.ok ? 'text-emerald-300' : 'text-amber-300'
                        }`}
                      >
                        {item.ok ? item.yes : item.no}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {diagnostics && diagnostics.probes.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2">
                  {diagnostics.probes.map((p) => (
                    <div
                      key={`${p.target}-${p.port}`}
                      className="px-3.5 py-2.5 rounded-lg obsidian-subpanel flex items-center justify-between text-xs"
                    >
                      <div>
                        <div className="text-slate-200 font-medium">{p.label}</div>
                        <div className="font-mono text-slate-500">
                          {p.target}:{p.port}
                        </div>
                      </div>
                      <div
                        className={`font-mono tabular-nums font-semibold ${
                          p.reachable ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {p.reachable ? `${p.latencyMs} ms` : 'timeout'}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-slate-500">{t.probePrompt}</div>
              )}
            </div>

            {/* Local WASM Traffic Log Aggregator */}
            <div className="obsidian-panel rounded-xl p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-xs font-mono text-cyan-300">
                    <Zap className="w-3.5 h-3.5" />
                    <span>
                      {wasmResult?.engine === 'rust-wasm'
                        ? 'src/wasm/lib.rs · wasm32-unknown-unknown'
                        : 'src/wasm/lib.rs · WASM Kernel'}
                      {wasmResult?.offMainThread ? ' · Web Worker (off-main-thread)' : ''}
                    </span>
                  </div>
                  <h2 className="font-display text-base font-semibold text-white mt-1">
                    {t.wasmTitle}
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">{t.wasmSub}</p>
                </div>

                <button
                  type="button"
                  onClick={handleRunWasmBench}
                  disabled={runningBench}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#070A10] hover:bg-slate-800/80 border border-white/10 text-xs font-medium text-white transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Zap className={`w-3.5 h-3.5 text-cyan-400 ${runningBench ? 'animate-spin' : ''}`} />
                  <span>{t.wasmRunBench}</span>
                </button>
              </div>

              {wasmResult && (
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 pt-3 border-t border-white/[0.07] text-xs">
                  <div>
                    <div className="text-slate-400">{t.wasmRecords}</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-white mt-1">
                      {wasmResult.validRecords.toLocaleString()} /{' '}
                      {wasmResult.totalRecords.toLocaleString()}
                    </div>
                  </div>

                  <div>
                    <div className="text-slate-400">{t.totalTraffic}</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-cyan-300 mt-1">
                      {formatBytes(wasmResult.totalRxBytes + wasmResult.totalTxBytes)}
                    </div>
                  </div>

                  <div>
                    <div className="text-slate-400">{t.wasmTopPeer}</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-white mt-1 truncate">
                      {wasmResult.topPeer} · {formatBytes(wasmResult.topPeerBytes)}
                    </div>
                  </div>

                  <div>
                    <div className="text-slate-400">{t.wasmLatency}</div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-emerald-400 mt-1">
                      {wasmResult.avgRttMs} / {wasmResult.p95RttMs} ms
                    </div>
                  </div>

                  <div>
                    <div className="text-slate-400">
                      {t.wasmAnomalies} · {t.wasmExecTime}
                    </div>
                    <div className="font-mono tabular-nums text-sm font-semibold text-amber-300 mt-1">
                      {wasmResult.anomalies} · {wasmResult.executionMs} ms
                    </div>
                  </div>
                </div>
              )}

              {wasmResult && wasmResult.topDestinations && wasmResult.topDestinations.length > 0 && (
                <div className="pt-3 border-t border-white/[0.07] space-y-2">
                  <div className="text-xs text-slate-400">{t.wasmTopDestinations}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                    {wasmResult.topDestinations.map((dst) => (
                      <div
                        key={dst.ip}
                        className="px-3 py-2 rounded-lg obsidian-subpanel flex items-center justify-between gap-2 text-xs font-mono tabular-nums"
                      >
                        <span className="text-cyan-300 truncate">{dst.ip}</span>
                        <span className="text-slate-300 shrink-0">{formatBytes(dst.bytes)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <textarea
                  value={rawLogs}
                  onChange={(e) => setRawLogs(e.target.value)}
                  rows={4}
                  spellCheck={false}
                  aria-label={t.wasmTitle}
                  placeholder="timestamp,peer_name,dst_ip,rx_bytes,tx_bytes,rtt_ms"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-xs font-mono text-slate-300 placeholder-slate-600 focus:outline-none focus:border-cyan-400"
                />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
