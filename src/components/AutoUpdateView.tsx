import { useState } from 'react';
import { RefreshCw, DownloadCloud, CheckCircle2, Clock } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { formatRelativeDate, protocolLabel } from '../lib/format.ts';
import type { PanelSettings, ProtocolContainer, UpdateHistoryItem } from '../shared/types.ts';

interface AutoUpdateViewProps {
  lang: Lang;
  containers: ProtocolContainer[];
  settings: PanelSettings;
  history: UpdateHistoryItem[];
  onCheckUpdates: () => Promise<void>;
  onUpdateContainer: (id: string) => Promise<void>;
  onUpdateAll: () => Promise<void>;
  onSaveSchedule: (payload: {
    autoUpdateContainers: boolean;
    autoUpdateCron: string;
    subRefreshHours: number;
  }) => Promise<void>;
}

export function AutoUpdateView({
  lang,
  containers,
  settings,
  history,
  onCheckUpdates,
  onUpdateContainer,
  onUpdateAll,
  onSaveSchedule,
}: AutoUpdateViewProps) {
  const t = translations[lang].updates;
  const [autoEnabled, setAutoEnabled] = useState(settings.autoUpdateContainers);
  const [cron, setCron] = useState(settings.autoUpdateCron);
  const [refreshHours, setRefreshHours] = useState(settings.subRefreshHours);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const pendingCount = containers.filter((c) => c.updateAvailable).length;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSchedule({
        autoUpdateContainers: autoEnabled,
        autoUpdateCron: cron,
        subRefreshHours: Number(refreshHours) || 6,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            {t.title}
          </h1>
          <p className="text-sm text-slate-400 mt-1">{t.subtitle}</p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={async () => {
              setBusyId('check');
              try {
                await onCheckUpdates();
              } finally {
                setBusyId(null);
              }
            }}
            disabled={busyId !== null}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#121A2B] hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyId === 'check' ? 'animate-spin' : ''}`} />
            <span>{t.checkNow}</span>
          </button>

          {pendingCount > 0 && (
            <button
              type="button"
              onClick={async () => {
                setBusyId('all');
                try {
                  await onUpdateAll();
                } finally {
                  setBusyId(null);
                }
              }}
              disabled={busyId !== null}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap"
            >
              <DownloadCloud className="w-4 h-4" />
              <span>{t.updateAll} ({pendingCount})</span>
            </button>
          )}
        </div>
      </div>

      {/* Schedule Config */}
      <form
        onSubmit={handleSave}
        className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-5 space-y-4"
      >
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <label className="inline-flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={autoEnabled}
              onChange={(e) => setAutoEnabled(e.target.checked)}
              className="w-4 h-4 accent-cyan-500 rounded"
            />
            <span className="text-sm font-medium text-white">{t.autoToggle}</span>
          </label>

          <span className="text-xs font-mono text-slate-400">
            Last check: {formatRelativeDate(settings.lastUpdateCheckAt, lang)}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 items-end">
          <div>
            <label className="block text-xs text-slate-400 mb-1.5">{t.cronLabel}</label>
            <input
              type="text"
              value={cron}
              onChange={(e) => setCron(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1.5">{t.refreshHours}</label>
            <input
              type="number"
              min="1"
              max="168"
              value={refreshHours}
              onChange={(e) => setRefreshHours(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white transition-colors"
            >
              {saving ? '...' : t.saveSchedule}
            </button>
          </div>
        </div>
      </form>

      {/* Container Version Table */}
      <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800/80 text-xs text-slate-400 font-medium">
                <th className="py-3 px-4">Container</th>
                <th className="py-3 px-4">Docker Image</th>
                <th className="py-3 px-4">Installed</th>
                <th className="py-3 px-4">Upstream</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60 text-sm">
              {containers.map((c) => (
                <tr key={c.id} className="hover:bg-slate-800/20">
                  <td className="py-3.5 px-4">
                    <div className="font-medium text-white">{protocolLabel(c.type)}</div>
                    <div className="font-mono text-xs text-slate-400">{c.name}</div>
                  </td>
                  <td className="py-3.5 px-4 font-mono text-xs text-slate-300">{c.image}</td>
                  <td className="py-3.5 px-4">
                    <div className="text-xs text-slate-200">{c.installedVersion}</div>
                    <div className="font-mono text-[11px] text-slate-500">{c.installedDigest}</div>
                  </td>
                  <td className="py-3.5 px-4">
                    <div className={`text-xs ${c.updateAvailable ? 'text-amber-300' : 'text-emerald-400'}`}>
                      {c.latestVersion}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">{c.latestDigest}</div>
                  </td>
                  <td className="py-3.5 px-4 text-right">
                    {c.updateAvailable ? (
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={async () => {
                          setBusyId(c.id);
                          try {
                            await onUpdateContainer(c.id);
                          } finally {
                            setBusyId(null);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-medium whitespace-nowrap"
                      >
                        <DownloadCloud className="w-3.5 h-3.5" />
                        <span>{busyId === c.id ? '...' : t.updateOne}</span>
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {translations[lang].overview.upToDate}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* History */}
      <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-5">
        <h2 className="font-display text-base font-semibold text-white mb-3">{t.historyTitle}</h2>
        <div className="divide-y divide-slate-800/70">
          {history.map((item) => (
            <div key={item.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm">
              <div className="flex items-center gap-2.5 min-w-0">
                <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                <span className="font-mono text-xs text-cyan-300 shrink-0">{item.target}</span>
                <span className="text-slate-300 truncate">{item.summary}</span>
              </div>
              <span className="font-mono tabular-nums text-xs text-slate-500 shrink-0">
                {formatRelativeDate(item.timestamp, lang)}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
