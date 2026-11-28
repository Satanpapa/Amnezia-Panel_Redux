import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Trash2,
  Users,
  Link2,
  KeyRound,
} from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { formatBytes, formatRelativeDate, protocolLabel } from '../lib/format.ts';
import type { ProtocolContainer, ProtocolType, VpnClient } from '../shared/types.ts';

interface ClientsViewProps {
  lang: Lang;
  clients: VpnClient[];
  containers: ProtocolContainer[];
  onAddClient: () => void;
  onShareClient: (client: VpnClient) => void;
  onCopySubLink: (client: VpnClient) => void;
  onCopyVpnUri: (client: VpnClient) => void;
  onToggleClient: (client: VpnClient) => void;
  onRotateKeys: (client: VpnClient) => void;
  onResetTraffic: (client: VpnClient) => void;
  onDeleteClient: (client: VpnClient) => void;
}

type StatusFilter = 'all' | 'active' | 'paused' | 'outdated';

export function ClientsView({
  lang,
  clients,
  containers,
  onAddClient,
  onShareClient,
  onCopySubLink,
  onCopyVpnUri,
  onToggleClient,
  onRotateKeys,
  onResetTraffic,
  onDeleteClient,
}: ClientsViewProps) {
  const t = translations[lang].clients;
  const [search, setSearch] = useState('');
  const [protocolFilter, setProtocolFilter] = useState<'all' | ProtocolType>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === '/' &&
        document.activeElement?.tagName !== 'INPUT' &&
        document.activeElement?.tagName !== 'TEXTAREA'
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const containerMap = useMemo(() => {
    const map = new Map<string, ProtocolContainer>();
    for (const c of containers) map.set(c.id, c);
    return map;
  }, [containers]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return clients.filter((cli) => {
      const container = containerMap.get(cli.containerId);
      if (protocolFilter !== 'all' && container?.type !== protocolFilter) {
        return false;
      }
      if (statusFilter === 'active' && !cli.enabled) return false;
      if (statusFilter === 'paused' && cli.enabled) return false;
      if (statusFilter === 'outdated') {
        const synced = container ? cli.configRevisionSynced >= container.configRevision : true;
        if (synced) return false;
      }
      if (!q) return true;
      return (
        cli.name.toLowerCase().includes(q) ||
        cli.note.toLowerCase().includes(q) ||
        cli.assignedIp.toLowerCase().includes(q)
      );
    });
  }, [clients, containerMap, protocolFilter, statusFilter, search]);

  const filterTabs: Array<{ id: 'all' | ProtocolType; label: string }> = [
    { id: 'all', label: t.filterAll },
    { id: 'amnezia-awg', label: 'AmneziaWG' },
    { id: 'wireguard', label: 'WireGuard' },
    { id: 'openvpn-cloak', label: 'OpenVPN + Cloak' },
  ];

  const statusTabs: Array<{ id: StatusFilter; label: string }> = [
    { id: 'all', label: t.statusAll },
    { id: 'active', label: t.statusActive },
    { id: 'paused', label: t.statusPaused },
    { id: 'outdated', label: t.statusOutdated },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            {t.title}
          </h1>
          <p className="text-sm text-slate-400 mt-1">{t.subtitle}</p>
        </div>

        <button
          type="button"
          onClick={onAddClient}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>{translations[lang].topbar.newClient}</span>
        </button>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 bg-[#121A2B] border border-slate-800/80 rounded-lg overflow-x-auto">
            {filterTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setProtocolFilter(tab.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  protocolFilter === tab.id
                    ? 'bg-cyan-500/15 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#121A2B] border border-slate-800/80 rounded-lg overflow-x-auto">
            {statusTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === tab.id
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative w-full xl:w-80">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`${t.searchPlaceholder} (${t.searchHint})`}
            className="w-full pl-9 pr-3.5 py-2 rounded-lg bg-[#121A2B] border border-slate-800/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
          />
        </div>
      </div>

      {/* Table */}
      {filtered.length === 0 ? (
        <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-10 text-center">
          <Users className="w-8 h-8 text-slate-500 mx-auto mb-3" />
          <div className="font-display text-base font-semibold text-white">{t.emptyTitle}</div>
          <p className="text-sm text-slate-400 mt-1 mb-5 max-w-md mx-auto">{t.emptyDesc}</p>
          <button
            type="button"
            onClick={onAddClient}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>{t.createBtn}</span>
          </button>
        </div>
      ) : (
        <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800/80 text-xs text-slate-400 font-medium">
                  <th className="py-3 px-4">{t.colClient}</th>
                  <th className="py-3 px-4">{t.colProtocol}</th>
                  <th className="py-3 px-4">{t.colTraffic}</th>
                  <th className="py-3 px-4">{t.colSync}</th>
                  <th className="py-3 px-4">{t.colState}</th>
                  <th className="py-3 px-4 text-right">{t.colActions}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-sm">
                {filtered.map((cli) => {
                  const container = containerMap.get(cli.containerId);
                  const totalBytes = cli.rxBytes + cli.txBytes;
                  const limitBytes = cli.trafficLimitGb ? cli.trafficLimitGb * 1024 ** 3 : null;
                  const pct = limitBytes ? Math.min(100, Math.round((totalBytes / limitBytes) * 100)) : null;
                  const isSynced = container ? cli.configRevisionSynced >= container.configRevision : true;
                  const handshakeAgeMs = cli.lastHandshakeAt
                    ? Date.now() - Date.parse(cli.lastHandshakeAt)
                    : null;
                  const isLiveOnline = Boolean(
                    cli.enabled && handshakeAgeMs !== null && handshakeAgeMs >= 0 && handshakeAgeMs <= 180_000,
                  );

                  return (
                    <tr key={cli.id} className="hover:bg-slate-800/25 transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              isLiveOnline
                                ? 'bg-emerald-400'
                                : cli.lastHandshakeAt
                                  ? 'bg-slate-500'
                                  : 'bg-slate-700'
                            }`}
                            title={
                              isLiveOnline
                                ? lang === 'ru'
                                  ? 'Активный handshake (< 3 мин)'
                                  : 'Active handshake (< 3 min)'
                                : cli.lastHandshakeAt
                                  ? lang === 'ru'
                                    ? 'Последний handshake'
                                    : 'Last handshake'
                                  : lang === 'ru'
                                    ? 'Ожидает первого подключения'
                                    : 'Waiting for handshake'
                            }
                          />
                          <span className="font-medium text-white">{cli.name}</span>
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-2">
                          <span>{cli.note || (cli.expiresAt ? formatRelativeDate(cli.expiresAt, lang) : t.neverExpires)}</span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-mono tabular-nums ${
                              isLiveOnline ? 'text-emerald-400' : 'text-slate-500'
                            }`}
                          >
                            {cli.lastHandshakeAt
                              ? `${isLiveOnline ? 'Online' : 'Idle'} · ${formatRelativeDate(cli.lastHandshakeAt, lang)}`
                              : lang === 'ru'
                                ? 'Ожидает handshake'
                                : 'No handshake'}
                          </span>
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <div className="text-slate-200">
                          {container ? protocolLabel(container.type) : cli.containerId}
                        </div>
                        <div className="font-mono tabular-nums text-xs text-slate-400 mt-0.5">
                          {cli.assignedIp}
                          {container ? ` · ${container.transport.toUpperCase()}/${container.listenPort}` : ''}
                        </div>
                      </td>

                      <td className="py-3 px-4 min-w-[180px]">
                        <div className="flex items-center justify-between font-mono tabular-nums text-xs">
                          <span className="text-slate-200">{formatBytes(totalBytes)}</span>
                          <span className="text-slate-500">
                            {cli.trafficLimitGb ? `${cli.trafficLimitGb} GB` : t.unlimited}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono tabular-nums text-[11px] text-slate-500">
                          ↓ {formatBytes(cli.rxBytes)} · ↑ {formatBytes(cli.txBytes)}
                        </div>
                        {pct !== null && (
                          <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                pct >= 100 ? 'bg-red-400' : pct > 85 ? 'bg-amber-400' : 'bg-cyan-400'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4">
                        <div className="font-mono tabular-nums text-xs text-slate-200">
                          rev #{cli.configRevisionSynced}
                          {container ? ` / #${container.configRevision}` : ''}
                        </div>
                        <div
                          className={`text-xs mt-0.5 ${
                            isSynced ? 'text-emerald-400' : 'text-amber-400'
                          }`}
                        >
                          {isSynced ? t.synced : t.outdated}
                        </div>
                      </td>

                      <td className="py-3 px-4">
                        <button
                          type="button"
                          onClick={() => onToggleClient(cli)}
                          aria-pressed={cli.enabled}
                          className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                            cli.enabled
                              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                              : cli.quotaExceededAt
                                ? 'bg-red-500/10 border-red-500/30 text-red-300'
                                : 'bg-slate-800/70 border-slate-700 text-slate-400'
                          }`}
                        >
                          {cli.enabled
                            ? lang === 'ru'
                              ? 'Активен'
                              : 'Enabled'
                            : cli.quotaExceededAt
                              ? t.quotaExceeded
                              : lang === 'ru'
                                ? 'Отключён'
                                : 'Paused'}
                        </button>
                      </td>

                      <td className="py-3 px-4">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onCopySubLink(cli)}
                            title={t.copySub}
                            className="p-1.5 rounded-lg text-slate-300 hover:text-cyan-300 hover:bg-slate-800 transition-colors"
                          >
                            <Link2 className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onCopyVpnUri(cli)}
                            title={t.copyVpn}
                            className="p-1.5 rounded-lg text-slate-300 hover:text-cyan-300 hover:bg-slate-800 transition-colors"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onShareClient(cli)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 text-xs font-medium transition-colors whitespace-nowrap"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            <span>{t.shareBtn}</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => onRotateKeys(cli)}
                            title={t.rotateKeys}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onResetTraffic(cli)}
                            title={t.resetTraffic}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => onDeleteClient(cli)}
                            title={t.deleteClient}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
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
      )}
    </div>
  );
}
