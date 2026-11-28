import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { X, Copy, Check, Download, RefreshCw } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { apiRequest } from '../lib/api.ts';
import { protocolLabel } from '../lib/format.ts';
import type { ClientExportBundle, VpnClient } from '../shared/types.ts';

interface ClientShareModalProps {
  lang: Lang;
  client: VpnClient;
  onClose: () => void;
  onRotatedToken: () => void;
}

export function ClientShareModal({
  lang,
  client,
  onClose,
  onRotatedToken,
}: ClientShareModalProps) {
  const t = translations[lang].share;
  const [bundle, setBundle] = useState<ClientExportBundle | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);

  const loadExport = async () => {
    setLoadError(null);
    try {
      const data = await apiRequest<ClientExportBundle>(`/api/clients/${client.id}/export`);
      setBundle(data);
      const url = await QRCode.toDataURL(data.vpnUri, {
        margin: 2,
        width: 220,
        color: { dark: '#090D16', light: '#FFFFFF' },
      });
      setQrDataUrl(url);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load client profile');
    }
  };

  useEffect(() => {
    void loadExport();
  }, [client.id]);

  const handleCopy = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedField(key);
    setTimeout(() => setCopiedField(null), 1600);
  };

  const handleDownload = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleRotateSub = async () => {
    setRotating(true);
    setLoadError(null);
    try {
      await apiRequest(`/api/clients/${client.id}/rotate-sub-token`, { method: 'POST' });
      await loadExport();
      onRotatedToken();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to rotate token');
    } finally {
      setRotating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-xs overflow-y-auto">
      <div className="w-full max-w-2xl bg-[#121A2B] border border-slate-800 rounded-xl p-6 my-8">
        <div className="flex items-start justify-between gap-4 mb-5">
          <div>
            <h2 className="font-display text-lg font-semibold text-white">
              {t.title} · {client.name}
            </h2>
            <p className="text-xs text-slate-400 mt-1">{t.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {loadError ? (
          <div className="py-6 px-4 rounded-lg bg-red-500/10 border border-red-500/30 text-sm text-red-300">
            {loadError}
          </div>
        ) : !bundle ? (
          <div className="py-12 text-center text-sm text-slate-400">Loading profile...</div>
        ) : (
          <div className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-center">
              <div className="bg-white rounded-xl p-3 flex flex-col items-center justify-center">
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt={`AmneziaVPN QR for ${client.name}`}
                    className="w-44 h-44"
                  />
                )}
              </div>

              <div className="md:col-span-2 space-y-3">
                <div className="text-xs text-slate-400">
                  {protocolLabel(bundle.protocol)} · rev #{bundle.configRevision} · {t.qrCaption}
                </div>

                <div>
                  <label className="block text-xs font-medium text-cyan-300 mb-1">
                    {t.subUrlLabel}
                  </label>
                  <div className="flex gap-2">
                    <input
                      readOnly
                      value={bundle.subscriptionUrl}
                      className="flex-1 px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-xs font-mono text-slate-200 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopy('sub', bundle.subscriptionUrl)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0"
                    >
                      {copiedField === 'sub' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedField === 'sub' ? t.copied : t.copy}</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    {t.apiUrlLabel}
                  </label>
                  <div className="flex gap-2">
                    <input
                      readOnly
                      value={bundle.amneziaApiUrl}
                      className="flex-1 px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-xs font-mono text-slate-300 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopy('api', bundle.amneziaApiUrl)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium whitespace-nowrap shrink-0"
                    >
                      {copiedField === 'api' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedField === 'api' ? t.copied : t.copy}</span>
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">
                    {t.vpnUriLabel}
                  </label>
                  <div className="flex gap-2">
                    <input
                      readOnly
                      value={bundle.vpnUri}
                      className="flex-1 px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-xs font-mono text-slate-300 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopy('vpn', bundle.vpnUri)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium whitespace-nowrap shrink-0"
                    >
                      {copiedField === 'vpn' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedField === 'vpn' ? t.copied : t.copy}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div>
              <div className="text-xs font-medium text-slate-400 mb-1.5">{t.rawPreview}</div>
              <pre className="p-3.5 rounded-lg bg-[#090D16] border border-slate-800 text-xs font-mono text-slate-300 max-h-40 overflow-auto whitespace-pre-wrap break-all">
                {bundle.rawConfig}
              </pre>
            </div>

            <div className="px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800/80 text-xs text-slate-400">
              {bundle.protocol === 'amnezia-awg'
                ? lang === 'ru'
                  ? 'Совместимость: AmneziaVPN (любая платформа) или WireSock Secure Connect 3.5+ на Windows. Для обычного WireGuard-клиента используйте контейнер WireGuard (UDP/51820).'
                  : 'Compatibility: AmneziaVPN (all platforms) or WireSock Secure Connect 3.5+ on Windows. For standard WireGuard clients, use a WireGuard (UDP/51820) container.'
                : bundle.protocol === 'wireguard'
                  ? lang === 'ru'
                    ? 'Совместимость: официальный WireGuard, WireSock Secure Connect и AmneziaVPN (IPv4-only профиль без чёрных дыр IPv6).'
                    : 'Compatibility: official WireGuard, WireSock Secure Connect, and AmneziaVPN (IPv4-only default avoids IPv6 blackholing).'
                  : lang === 'ru'
                    ? 'Совместимость: AmneziaVPN и OpenVPN Connect.'
                    : 'Compatibility: AmneziaVPN and OpenVPN Connect.'}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <button
                type="button"
                onClick={handleRotateSub}
                disabled={rotating}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-700 bg-slate-800/60 hover:bg-slate-800 text-xs font-medium text-slate-200 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rotating ? 'animate-spin' : ''}`} />
                <span>{t.rotateSub}</span>
              </button>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => handleDownload(bundle.rawFileName, bundle.rawConfig)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{t.downloadConf} ({bundle.rawFileName.split('.').pop()})</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownload(bundle.vpnFileName, bundle.vpnJson)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-xs font-semibold text-slate-950 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{t.downloadVpn}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
