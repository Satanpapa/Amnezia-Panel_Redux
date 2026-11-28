import { useState } from 'react';
import { X } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { protocolLabel } from '../lib/format.ts';
import type { ProtocolContainer } from '../shared/types.ts';

interface AddClientModalProps {
  lang: Lang;
  containers: ProtocolContainer[];
  onClose: () => void;
  onCreate: (payload: {
    name: string;
    note: string;
    containerId: string;
    trafficLimitGb: number | null;
    expiresDays: number | null;
  }) => Promise<void>;
  onCreateBatch?: (payload: {
    prefix: string;
    count: number;
    note: string;
    containerId: string;
    trafficLimitGb: number | null;
    expiresDays: number | null;
  }) => Promise<void>;
}

export function AddClientModal({
  lang,
  containers,
  onClose,
  onCreate,
  onCreateBatch,
}: AddClientModalProps) {
  const t = translations[lang].clients;
  const [mode, setMode] = useState<'single' | 'batch'>('single');
  const [name, setName] = useState('');
  const [batchCount, setBatchCount] = useState('5');
  const [note, setNote] = useState('');
  const [containerId, setContainerId] = useState(containers[0]?.id || '');
  const [trafficLimit, setTrafficLimit] = useState('0');
  const [expiresDays, setExpiresDays] = useState('0');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !containerId) return;
    setSubmitting(true);
    try {
      const limitVal = Number(trafficLimit);
      const expVal = Number(expiresDays);
      if (mode === 'batch' && onCreateBatch) {
        const count = Math.min(20, Math.max(1, Math.trunc(Number(batchCount) || 1)));
        await onCreateBatch({
          prefix: name.trim(),
          count,
          note: note.trim(),
          containerId,
          trafficLimitGb: limitVal > 0 ? limitVal : null,
          expiresDays: expVal > 0 ? expVal : null,
        });
      } else {
        await onCreate({
          name: name.trim(),
          note: note.trim(),
          containerId,
          trafficLimitGb: limitVal > 0 ? limitVal : null,
          expiresDays: expVal > 0 ? expVal : null,
        });
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs">
      <div className="w-full max-w-lg bg-[#121A2B] border border-slate-800 rounded-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display text-lg font-semibold text-white">{t.addModalTitle}</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {onCreateBatch && (
          <div className="flex items-center gap-1 p-1 bg-[#090D16] border border-slate-800 rounded-lg mb-4">
            <button
              type="button"
              onClick={() => setMode('single')}
              className={`flex-1 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'single' ? 'bg-cyan-500/15 text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              {lang === 'ru' ? 'Один клиент' : 'Single Peer'}
            </button>
            <button
              type="button"
              onClick={() => setMode('batch')}
              className={`flex-1 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                mode === 'batch' ? 'bg-cyan-500/15 text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              {lang === 'ru' ? 'Пакет (1–20)' : 'Batch (1–20)'}
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              {t.targetProtocol}
            </label>
            <select
              value={containerId}
              onChange={(e) => setContainerId(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
            >
              {containers.map((c) => (
                <option key={c.id} value={c.id}>
                  {protocolLabel(c.type)} ({c.name} · {c.transport.toUpperCase()}/{c.listenPort})
                </option>
              ))}
            </select>
          </div>

          <div className={mode === 'batch' ? 'grid grid-cols-1 sm:grid-cols-3 gap-3' : ''}>
            <div className={mode === 'batch' ? 'sm:col-span-2' : ''}>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {mode === 'batch'
                  ? lang === 'ru'
                    ? 'Префикс имени'
                    : 'Name Prefix'
                  : t.clientName}
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={mode === 'batch' ? 'Team-Device' : 'iPhone 16 · Travel'}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>

            {mode === 'batch' && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  {lang === 'ru' ? 'Кол-во (1–20)' : 'Count (1–20)'}
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  required
                  value={batchCount}
                  onChange={(e) => setBatchCount(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              {t.clientNote}
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="LTE anti-DPI"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t.trafficLimit}
              </label>
              <input
                type="number"
                min="0"
                value={trafficLimit}
                onChange={(e) => setTrafficLimit(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t.expiresDays}
              </label>
              <input
                type="number"
                min="0"
                value={expiresDays}
                onChange={(e) => setExpiresDays(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-xs font-medium text-slate-300 hover:text-white bg-slate-800/70 hover:bg-slate-800 transition-colors"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting || !name.trim()}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition-colors disabled:opacity-50"
            >
              {submitting
                ? '...'
                : mode === 'batch'
                  ? lang === 'ru'
                    ? `Создать ${Math.min(20, Math.max(1, Number(batchCount) || 1))} шт.`
                    : `Create ${Math.min(20, Math.max(1, Number(batchCount) || 1))} Peers`
                  : t.createBtn}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
