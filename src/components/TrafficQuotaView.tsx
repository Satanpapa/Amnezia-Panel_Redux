import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  Cpu,
  Gauge,
  RotateCcw,
  Save,
  ShieldOff,
  Zap,
} from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { formatBytes, formatRelativeDate, protocolLabel } from '../lib/format.ts';
import type { QuotaEvaluationResult } from '../lib/wasmEngine.ts';
import type {
  PanelSettings,
  ProtocolContainer,
  QuotaNotification,
  VpnClient,
} from '../shared/types.ts';

interface TrafficQuotaViewProps {
  lang: Lang;
  clients: VpnClient[];
  containers: ProtocolContainer[];
  settings: PanelSettings;
  notifications: QuotaNotification[];
  evaluation: QuotaEvaluationResult | null;
  evaluating: boolean;
  onRunEvaluation: () => Promise<void>;
  onResetMonthlyCycle: () => Promise<void>;
  onSavePolicy: (payload: Partial<PanelSettings>) => Promise<void>;
  onUpdateClientLimit: (clientId: string, trafficLimitGb: number | null) => Promise<void>;
  onResetClientTraffic: (clientId: string) => Promise<void>;
  onSimulateTraffic: (clientId: string, addGb: number) => Promise<void>;
  onAckNotification: (id: string) => Promise<void>;
  onAckAllNotifications: () => Promise<void>;
}

export function TrafficQuotaView({
  lang,
  clients,
  containers,
  settings,
  notifications,
  evaluation,
  evaluating,
  onRunEvaluation,
  onResetMonthlyCycle,
  onSavePolicy,
  onUpdateClientLimit,
  onResetClientTraffic,
  onSimulateTraffic,
  onAckNotification,
  onAckAllNotifications,
}: TrafficQuotaViewProps) {
  const t = translations[lang].quotas;

  const [autoDisableOnQuota, setAutoDisableOnQuota] = useState(settings.autoDisableOnQuota);
  const [defaultLimitGb, setDefaultLimitGb] = useState(
    settings.defaultMonthlyLimitGb ? String(settings.defaultMonthlyLimitGb) : '0',
  );
  const [warnPct, setWarnPct] = useState(String(settings.quotaWarnPct));
  const [resetDay, setResetDay] = useState(String(settings.quotaResetDay));
  const [webhookUrl, setWebhookUrl] = useState(settings.quotaWebhookUrl || '');
  const [savingPolicy, setSavingPolicy] = useState(false);

  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    setAutoDisableOnQuota(settings.autoDisableOnQuota);
    setDefaultLimitGb(settings.defaultMonthlyLimitGb ? String(settings.defaultMonthlyLimitGb) : '0');
    setWarnPct(String(settings.quotaWarnPct));
    setResetDay(String(settings.quotaResetDay));
    setWebhookUrl(settings.quotaWebhookUrl || '');
  }, [settings]);

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const c of clients) {
      next[c.id] = c.trafficLimitGb ? String(c.trafficLimitGb) : '0';
    }
    setLimitDrafts(next);
  }, [clients]);

  const containerMap = useMemo(() => {
    const map = new Map<string, ProtocolContainer>();
    for (const c of containers) map.set(c.id, c);
    return map;
  }, [containers]);

  const clientMap = useMemo(() => {
    const map = new Map<string, VpnClient>();
    for (const c of clients) map.set(c.id, c);
    return map;
  }, [clients]);

  const unackedCount = notifications.filter((n) => !n.acknowledged).length;

  const handlePolicySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPolicy(true);
    try {
      const parsedDefault = Number(defaultLimitGb);
      await onSavePolicy({
        autoDisableOnQuota,
        defaultMonthlyLimitGb: parsedDefault > 0 ? Math.round(parsedDefault) : null,
        quotaWarnPct: Math.min(99, Math.max(10, Math.round(Number(warnPct) || 80))),
        quotaResetDay: Math.min(28, Math.max(1, Math.round(Number(resetDay) || 1))),
        quotaWebhookUrl: webhookUrl.trim(),
      });
    } finally {
      setSavingPolicy(false);
    }
  };

  const rows = useMemo(() => {
    if (evaluation && evaluation.clients.length > 0) {
      return evaluation.clients
        .map((ev) => ({ ev, client: clientMap.get(ev.id) }))
        .filter((item): item is { ev: typeof item.ev; client: VpnClient } => Boolean(item.client));
    }
    return clients.map((client) => {
      const usedBytes = client.rxBytes + client.txBytes;
      const effGb = client.trafficLimitGb ?? settings.defaultMonthlyLimitGb ?? 0;
      const limitBytes = effGb > 0 ? Math.round(effGb * 1024 ** 3) : 0;
      const pct = limitBytes > 0 ? Number(((usedBytes / limitBytes) * 100).toFixed(1)) : 0;
      const status: 'unlimited' | 'ok' | 'warning' | 'exceeded' =
        limitBytes === 0
          ? 'unlimited'
          : usedBytes >= limitBytes
            ? 'exceeded'
            : pct >= settings.quotaWarnPct
              ? 'warning'
              : 'ok';
      return {
        client,
        ev: {
          id: client.id,
          name: client.name,
          enabled: client.enabled,
          usedBytes,
          limitBytes,
          effectiveLimitGb: effGb,
          utilizationPct: pct,
          status,
          shouldDisable: false,
        },
      };
    });
  }, [clientMap, clients, evaluation, settings.defaultMonthlyLimitGb, settings.quotaWarnPct]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            {t.title}
          </h1>
          <p className="text-sm text-slate-400 mt-1">{t.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => void onResetMonthlyCycle()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#121A2B] hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{t.resetMonthBtn}</span>
          </button>

          <button
            type="button"
            onClick={() => void onRunEvaluation()}
            disabled={evaluating}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Zap className={`w-3.5 h-3.5 ${evaluating ? 'animate-spin' : ''}`} />
            <span>{t.runEvalBtn}</span>
          </button>
        </div>
      </div>

      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 bg-[#121A2B] border border-slate-800/80 rounded-xl divide-y sm:divide-y-0 sm:divide-x divide-slate-800/80">
        <div className="p-5">
          <div className="text-xs text-slate-400">{t.evaluatedPeers}</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="font-mono tabular-nums text-2xl font-semibold text-white">
              {evaluation?.totalEvaluated ?? clients.length}
            </span>
            <span className="font-mono tabular-nums text-xs text-slate-500">
              ({evaluation?.unlimitedCount ?? 0} {t.unlimitedLabel})
            </span>
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs text-slate-400">{t.exceededPeers}</div>
          <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-red-400">
            {evaluation?.exceededCount ?? clients.filter((c) => c.quotaExceededAt).length}
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs text-slate-400">{t.nearLimitPeers}</div>
          <div className="mt-2 font-mono tabular-nums text-2xl font-semibold text-amber-300">
            {evaluation?.warningCount ?? 0}
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs text-slate-400 flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-cyan-400" />
            <span>{t.wasmLatency}</span>
          </div>
          <div className="mt-2 font-mono tabular-nums text-sm font-semibold text-cyan-300">
            {evaluation
              ? `${evaluation.engine} · ${evaluation.executionUs} µs`
              : 'src/wasm/lib.rs'}
          </div>
        </div>
      </div>

      {/* Policy + Notifications Split */}
      <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
        <form
          onSubmit={handlePolicySubmit}
          className="xl:col-span-2 bg-[#121A2B] border border-slate-800/80 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center gap-2">
            <Gauge className="w-4 h-4 text-cyan-400 shrink-0" />
            <h2 className="font-display text-base font-semibold text-white">{t.policyTitle}</h2>
          </div>

          <label className="flex items-start gap-3 p-3 rounded-lg bg-[#090D16] border border-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={autoDisableOnQuota}
              onChange={(e) => setAutoDisableOnQuota(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-cyan-400 rounded shrink-0"
            />
            <span className="text-xs text-slate-200 leading-relaxed">{t.autoDisableLabel}</span>
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1.5">
                {t.defaultLimitLabel}
              </label>
              <input
                type="number"
                min={0}
                max={100000}
                value={defaultLimitGb}
                onChange={(e) => setDefaultLimitGb(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1.5">{t.warnPctLabel}</label>
              <input
                type="number"
                min={10}
                max={99}
                value={warnPct}
                onChange={(e) => setWarnPct(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1.5">{t.resetDayLabel}</label>
              <input
                type="number"
                min={1}
                max={28}
                value={resetDay}
                onChange={(e) => setResetDay(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1.5">{t.webhookLabel}</label>
            <input
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder={t.webhookPlaceholder}
              className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-xs font-mono text-white placeholder-slate-600 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <button
            type="submit"
            disabled={savingPolicy}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{savingPolicy ? '...' : t.savePolicyBtn}</span>
          </button>
        </form>

        {/* Live Quota Notifications Feed */}
        <div className="xl:col-span-3 bg-[#121A2B] border border-slate-800/80 rounded-xl p-5 flex flex-col">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-cyan-400 shrink-0" />
              <h2 className="font-display text-base font-semibold text-white">
                {t.notificationsTitle}
              </h2>
              {unackedCount > 0 && (
                <span className="font-mono tabular-nums text-xs text-amber-300">
                  ({unackedCount})
                </span>
              )}
            </div>

            {unackedCount > 0 && (
              <button
                type="button"
                onClick={() => void onAckAllNotifications()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
              >
                <CheckCheck className="w-3.5 h-3.5 text-cyan-400" />
                <span>{t.ackAllBtn}</span>
              </button>
            )}
          </div>

          {notifications.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-10 text-xs text-slate-500 text-center">
              {t.noNotifications}
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80 max-h-72 overflow-y-auto pr-1">
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`py-3 flex items-start justify-between gap-3 text-xs ${
                    n.acknowledged ? 'opacity-60' : ''
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {n.severity === 'exceeded' ? (
                      <ShieldOff className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0">
                      <div className="text-slate-200 leading-snug">{n.message}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 font-mono tabular-nums text-[11px] text-slate-500">
                        <span>{formatRelativeDate(n.createdAt, lang)}</span>
                        {n.webhookStatus && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span
                              className={
                                n.webhookDelivered ? 'text-emerald-400' : 'text-amber-400'
                              }
                            >
                              webhook: {n.webhookStatus}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {!n.acknowledged && (
                    <button
                      type="button"
                      onClick={() => void onAckNotification(n.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Check className="w-3 h-3 text-emerald-400" />
                      <span>{t.ackBtn}</span>
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Per-Client Quota Table */}
      <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-800/80 flex items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold text-white">{t.peersTableTitle}</h2>
          <span className="font-mono tabular-nums text-xs text-slate-400">
            cycle {settings.lastQuotaResetMonth} (reset day {settings.quotaResetDay})
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800/80 text-xs text-slate-400 font-medium">
                <th className="py-3 px-4">{t.colPeer}</th>
                <th className="py-3 px-4">{t.colUsed}</th>
                <th className="py-3 px-4">{t.colMonthlyLimit}</th>
                <th className="py-3 px-4">{t.colStatus}</th>
                <th className="py-3 px-4 text-right">{t.colAction}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-sm">
              {rows.map(({ client, ev }) => {
                const container = containerMap.get(client.containerId);
                const barWidth = Math.min(100, Math.round(ev.utilizationPct));
                const draftVal = limitDrafts[client.id] ?? '0';

                return (
                  <tr key={client.id} className="hover:bg-slate-800/20 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-medium text-white">{client.name}</div>
                      <div className="font-mono tabular-nums text-xs text-slate-400 mt-0.5">
                        {client.assignedIp}
                        {container ? ` · ${protocolLabel(container.type)}` : ''}
                      </div>
                    </td>

                    <td className="py-3 px-4 min-w-[200px]">
                      <div className="flex items-center justify-between font-mono tabular-nums text-xs">
                        <span className="text-slate-200">{formatBytes(ev.usedBytes)}</span>
                        <span className="text-slate-400">
                          {ev.limitBytes > 0
                            ? `${ev.effectiveLimitGb} GB (${ev.utilizationPct}%)`
                            : t.statusUnlimited}
                        </span>
                      </div>
                      {ev.limitBytes > 0 && (
                        <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all ${
                              ev.status === 'exceeded'
                                ? 'bg-red-400'
                                : ev.status === 'warning'
                                  ? 'bg-amber-400'
                                  : 'bg-cyan-400'
                            }`}
                            style={{ width: `${barWidth}%` }}
                          />
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          min={0}
                          max={100000}
                          value={draftVal}
                          onChange={(e) =>
                            setLimitDrafts((prev) => ({ ...prev, [client.id]: e.target.value }))
                          }
                          aria-label={`${client.name} monthly limit GB`}
                          className="w-20 px-2.5 py-1.5 rounded-lg bg-[#090D16] border border-slate-800 text-xs font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const val = Number(draftVal);
                            void onUpdateClientLimit(client.id, val > 0 ? val : null);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-cyan-200 transition-colors whitespace-nowrap shrink-0"
                        >
                          {t.applyLimit}
                        </button>
                      </div>
                    </td>

                    <td className="py-3 px-4">
                      <span
                        className={`text-xs font-medium whitespace-nowrap ${
                          ev.status === 'exceeded' || client.quotaExceededAt
                            ? 'text-red-400'
                            : ev.status === 'warning'
                              ? 'text-amber-300'
                              : ev.status === 'unlimited'
                                ? 'text-slate-400'
                                : 'text-emerald-400'
                        }`}
                      >
                        {ev.status === 'exceeded' || client.quotaExceededAt
                          ? t.statusExceeded
                          : ev.status === 'warning'
                            ? t.statusWarning
                            : ev.status === 'unlimited'
                              ? t.statusUnlimited
                              : t.statusOk}
                      </span>
                    </td>

                    <td className="py-3 px-4">
                      <div className="flex items-center justify-end gap-2">
                        {settings.runtimeMode === 'sandbox' && client.enabled && (
                          <button
                            type="button"
                            onClick={() => void onSimulateTraffic(client.id, 25)}
                            className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
                          >
                            {t.simulateSpike}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void onResetClientTraffic(client.id)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-xs font-medium text-cyan-200 transition-colors whitespace-nowrap shrink-0"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>{t.resetAndEnable}</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
