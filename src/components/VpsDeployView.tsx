import { useEffect, useState } from 'react';
import { Copy, Check, Download, Terminal, Package } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { apiRequest } from '../lib/api.ts';

interface VpsDeployViewProps {
  lang: Lang;
}

export function VpsDeployView({ lang }: VpsDeployViewProps) {
  const t = translations[lang].deploy;
  const [sourceMode, setSourceMode] = useState<'direct' | 'github'>('github');
  const [repoSlug, setRepoSlug] = useState('Satanpapa/Amnezia-Panel_Redux');
  const [branch, setBranch] = useState('main');
  const [files, setFiles] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<string>('install.sh');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    void apiRequest<{ files: Record<string, string> }>('/api/deploy/files')
      .then((res) => {
        setFiles(res.files);
      })
      .catch((err) => {
        setLoadError(err instanceof Error ? err.message : 'Failed to load deploy files');
      });
  }, []);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://your-panel.example';
  const cleanSlug =
    repoSlug.replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').trim() ||
    'Satanpapa/Amnezia-Panel_Redux';

  const directOneLiner = `bash <(curl -Ls ${origin}/install.sh)`;
  const githubOneLiner =
    cleanSlug === 'Satanpapa/Amnezia-Panel_Redux' && branch === 'main'
      ? `bash <(curl -Ls https://raw.githubusercontent.com/Satanpapa/Amnezia-Panel_Redux/main/install.sh)`
      : `AMNEZIA_PANEL_REPO="https://github.com/${cleanSlug}.git" AMNEZIA_PANEL_BRANCH="${branch}" bash <(curl -Ls https://raw.githubusercontent.com/${cleanSlug}/${branch}/install.sh)`;
  const activeCommand = sourceMode === 'direct' ? directOneLiner : githubOneLiner;

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  const downloadFile = (name: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name.split('/').pop() || name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const fileNames = Object.keys(files);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            {t.title}
          </h1>
          <p className="text-sm text-slate-400 mt-1">{t.subtitle}</p>
        </div>

        <a
          href="/api/deploy/bundle.tar.gz"
          download="amnezia-panel-bundle.tar.gz"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#121A2B] hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
        >
          <Package className="w-3.5 h-3.5 text-cyan-400" />
          <span>{t.downloadBundle}</span>
        </a>
      </div>

      {/* One-Command Installer Box */}
      <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-5 space-y-4">
        <div className="inline-flex p-1 bg-[#090D16] border border-slate-800 rounded-lg gap-1">
          <button
            type="button"
            onClick={() => setSourceMode('direct')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              sourceMode === 'direct' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
            }`}
          >
            {t.modeDirect}
          </button>
          <button
            type="button"
            onClick={() => setSourceMode('github')}
            className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
              sourceMode === 'github' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
            }`}
          >
            {t.modeGithub}
          </button>
        </div>

        {sourceMode === 'direct' ? (
          <p className="text-xs text-slate-300">{t.directHint}</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t.repoInput}
              </label>
              <input
                type="text"
                value={repoSlug}
                onChange={(e) => setRepoSlug(e.target.value)}
                className="w-full px-3.5 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                Branch
              </label>
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                className="w-full px-3.5 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>
        )}

        <div>
          <div className="text-xs font-medium text-cyan-300 mb-2">{t.oneLinerTitle}</div>
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="flex-1 px-3.5 py-3 rounded-lg bg-[#090D16] border border-slate-800 font-mono text-xs text-emerald-300 overflow-x-auto whitespace-nowrap">
              {activeCommand}
            </div>
            <button
              type="button"
              onClick={() => copyText('oneliner', activeCommand)}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              {copiedKey === 'oneliner' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              <span>{copiedKey === 'oneliner' ? translations[lang].share.copied : t.copyCmd}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Interactive CLI Summary */}
      <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-5">
        <div className="flex items-center gap-2 text-white font-display text-base font-semibold mb-3">
          <Terminal className="w-4 h-4 text-cyan-400" />
          <span>{t.cliTitle}</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs font-mono">
          {[
            ['amnezia-panel', lang === 'ru' ? 'Интерактивное меню (порт, путь, пароль)' : 'Interactive menu (port, path, password)'],
            ['amnezia-panel status', lang === 'ru' ? 'Статус панели и контейнеров' : 'Panel & Amnezia container status'],
            ['amnezia-panel update', lang === 'ru' ? 'Обновить панель и образы' : 'Update panel & pull images'],
            ['amnezia-panel logs', lang === 'ru' ? 'Логи в реальном времени' : 'Stream live service logs'],
          ].map(([cmd, desc]) => (
            <div key={cmd} className="p-3 rounded-lg bg-[#090D16] border border-slate-800">
              <div className="text-cyan-300">{cmd}</div>
              <div className="text-slate-400 font-sans mt-1">{desc}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Bundled Repository Files Viewer */}
      <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#090D16] rounded-lg overflow-x-auto">
            {fileNames.map((fn) => (
              <button
                key={fn}
                type="button"
                onClick={() => setActiveFile(fn)}
                className={`px-3 py-1.5 rounded-md text-xs font-mono transition-colors whitespace-nowrap shrink-0 ${
                  activeFile === fn
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {fn}
              </button>
            ))}
          </div>

          {files[activeFile] && (
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => copyText('file', files[activeFile])}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 whitespace-nowrap shrink-0"
              >
                {copiedKey === 'file' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{translations[lang].share.copy}</span>
              </button>
              <button
                type="button"
                onClick={() => downloadFile(activeFile, files[activeFile])}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{t.downloadFile}</span>
              </button>
            </div>
          )}
        </div>

        <pre className="p-5 text-xs font-mono text-slate-300 overflow-x-auto max-h-96 bg-[#090D16]/70">
          {loadError ? loadError : files[activeFile] || 'Loading...'}
        </pre>
      </div>
    </div>
  );
}
