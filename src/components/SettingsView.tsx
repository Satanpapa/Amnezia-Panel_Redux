import { useEffect, useState } from 'react';
import { Save, Lock, Download, Upload, ShieldCheck, KeyRound, RefreshCw } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import type { NodeDiagnostics, PanelSettings } from '../shared/types.ts';

interface SettingsViewProps {
  lang: Lang;
  settings: PanelSettings;
  diagnostics: NodeDiagnostics | null;
  envManagedAuth: boolean;
  onSaveSettings: (payload: Partial<PanelSettings>) => Promise<void>;
  onRotateMasterKey: () => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onExportBackup: (passphrase: string) => Promise<void>;
  onRestoreBackup: (archive: string, passphrase: string) => Promise<void>;
}

export function SettingsView({
  lang,
  settings,
  diagnostics,
  envManagedAuth,
  onSaveSettings,
  onRotateMasterKey,
  onChangePassword,
  onExportBackup,
  onRestoreBackup,
}: SettingsViewProps) {
  const t = translations[lang].settings;
  const [publicHost, setPublicHost] = useState(settings.publicHost);
  const [panelBasePath, setPanelBasePath] = useState(settings.panelBasePath);
  const [defaultDns1, setDefaultDns1] = useState(settings.defaultDns1);
  const [defaultDns2, setDefaultDns2] = useState(settings.defaultDns2);
  const [subRefreshHours, setSubRefreshHours] = useState(String(settings.subRefreshHours || 6));
  const [saving, setSaving] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [rotatingMasterKey, setRotatingMasterKey] = useState(false);

  const [backupPass, setBackupPass] = useState('');
  const [restorePass, setRestorePass] = useState('');
  const [restoreFileText, setRestoreFileText] = useState('');
  const [restoreFileName, setRestoreFileName] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);

  useEffect(() => {
    setPublicHost(settings.publicHost);
    setPanelBasePath(settings.panelBasePath);
    setDefaultDns1(settings.defaultDns1);
    setDefaultDns2(settings.defaultDns2);
    setSubRefreshHours(String(settings.subRefreshHours || 6));
  }, [
    settings.publicHost,
    settings.panelBasePath,
    settings.defaultDns1,
    settings.defaultDns2,
    settings.subRefreshHours,
  ]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const parsedRefresh = Math.min(168, Math.max(1, Math.round(Number(subRefreshHours) || 6)));
      await onSaveSettings({
        publicHost,
        panelBasePath,
        defaultDns1,
        defaultDns2,
        subRefreshHours: parsedRefresh,
      });
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwBusy(true);
    try {
      await onChangePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
    } finally {
      setPwBusy(false);
    }
  };

  const handleExport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (backupPass.trim().length < 6) return;
    setBackupBusy(true);
    try {
      await onExportBackup(backupPass.trim());
      setBackupPass('');
    } finally {
      setBackupBusy(false);
    }
  };

  const handleRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!restoreFileText || restorePass.trim().length < 6) return;
    setBackupBusy(true);
    try {
      await onRestoreBackup(restoreFileText, restorePass.trim());
      setRestorePass('');
      setRestoreFileText('');
      setRestoreFileName('');
    } finally {
      setBackupBusy(false);
    }
  };

  const preflight = diagnostics?.preflight;
  const isEnvMasterKey = preflight?.masterKeySource === 'env';

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
          {t.title}
        </h1>
        <p className="text-sm text-slate-400 mt-1">{t.subtitle}</p>
      </div>

      <form
        onSubmit={handleSaveSettings}
        className="obsidian-panel rounded-xl p-6 space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              {t.publicHost}
            </label>
            <input
              type="text"
              required
              value={publicHost}
              onChange={(e) => setPublicHost(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm font-mono text-white focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              {t.basePath}
            </label>
            <input
              type="text"
              required
              value={panelBasePath}
              onChange={(e) => setPanelBasePath(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm font-mono text-white focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              {t.defaultDns1}
            </label>
            <input
              type="text"
              required
              value={defaultDns1}
              onChange={(e) => setDefaultDns1(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm font-mono text-white focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              {t.defaultDns2}
            </label>
            <input
              type="text"
              required
              value={defaultDns2}
              onChange={(e) => setDefaultDns2(e.target.value)}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm font-mono text-white focus:outline-none focus:border-cyan-400"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              {t.subRefreshHours}
            </label>
            <input
              type="number"
              min={1}
              max={168}
              step={1}
              required
              value={subRefreshHours}
              onChange={(e) => setSubRefreshHours(e.target.value)}
              className="w-full sm:max-w-xs px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400"
            />
          </div>
        </div>

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? '...' : t.saveSettings}</span>
          </button>
        </div>
      </form>

      {/* Master Key Protection & Atomic Rotation */}
      <div className="obsidian-panel rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 font-display text-base font-semibold text-white">
              <KeyRound className="w-4 h-4 text-cyan-400" />
              <span>
                {lang === 'ru'
                  ? 'Защита мастер-ключа и перешифрование БД'
                  : 'Master Key Protection & Rotation'}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              {lang === 'ru'
                ? 'Все приватные ключи WireGuard/AWG, PSK и HPK хранятся в БД в конвертах ENC1/HPK1 (AES-256-GCM).'
                : 'All WireGuard/AWG private keys, PSKs, and HPKs are sealed at rest in ENC1/HPK1 AES-256-GCM envelopes.'}
            </p>
          </div>

          <button
            type="button"
            disabled={rotatingMasterKey || isEnvMasterKey}
            onClick={async () => {
              setRotatingMasterKey(true);
              try {
                await onRotateMasterKey();
              } finally {
                setRotatingMasterKey(false);
              }
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-xs font-semibold text-cyan-200 transition-colors disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${rotatingMasterKey ? 'animate-spin' : ''}`} />
            <span>
              {rotatingMasterKey
                ? '...'
                : lang === 'ru'
                  ? 'Перевыпустить файл мастер-ключа'
                  : 'Rotate File Master Key'}
            </span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-white/[0.07] text-xs">
          <div className="px-3.5 py-2.5 rounded-lg obsidian-subpanel">
            <div className="text-slate-400">
              {lang === 'ru' ? 'Отпечаток ключа (SHA-256)' : 'Key Fingerprint (SHA-256)'}
            </div>
            <div className="font-mono tabular-nums text-sm font-semibold text-cyan-300 mt-1">
              {preflight?.masterKeyFingerprint || '—'}
            </div>
          </div>

          <div className="px-3.5 py-2.5 rounded-lg obsidian-subpanel">
            <div className="text-slate-400">
              {lang === 'ru' ? 'Источник ключа' : 'Key Source'}
            </div>
            <div className="font-mono text-sm font-semibold text-white mt-1">
              {isEnvMasterKey
                ? 'ENV (WIREGUARD_MASTER_KEY)'
                : preflight?.masterKeySource === 'keyfile'
                  ? '.master.key (auto-managed)'
                  : '—'}
            </div>
          </div>

          <div className="px-3.5 py-2.5 rounded-lg obsidian-subpanel">
            <div className="text-slate-400">
              {lang === 'ru' ? 'Состояние хранилища' : 'Vault Status'}
            </div>
            <div
              className={`font-mono text-sm font-semibold mt-1 ${
                preflight?.keysEncryptedAtRest ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              {preflight?.keysEncryptedAtRest
                ? 'ENC1 / HPK1 Protected'
                : lang === 'ru'
                  ? 'Проверка...'
                  : 'Checking...'}
            </div>
          </div>
        </div>

        {isEnvMasterKey && (
          <p className="text-[11px] text-amber-300/90 font-mono">
            {lang === 'ru'
              ? 'Ротация через UI отключена, пока ключ задан переменной окружения WIREGUARD_MASTER_KEY.'
              : 'UI rotation is disabled while WIREGUARD_MASTER_KEY is explicitly configured in environment variables.'}
          </p>
        )}
      </div>

      {/* Encrypted Backup & Restore */}
      <div className="obsidian-panel rounded-xl p-6 space-y-5">
        <div>
          <div className="flex items-center gap-2 font-display text-base font-semibold text-white">
            <ShieldCheck className="w-4 h-4 text-cyan-400" />
            <span>
              {lang === 'ru'
                ? 'Зашифрованный бэкап и миграция (.amzbak)'
                : 'Encrypted Backup & Server Migration (.amzbak)'}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            {lang === 'ru'
              ? 'Экспортирует все контейнеры, ключи (ENC1/HPK1), клиентов и настройки в файл с AES-256-GCM шифрованием по паролю для переноса на другой VPS.'
              : 'Exports all containers, keys, peers, and settings into an AES-256-GCM passphrase-encrypted archive portable across VPS nodes.'}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-3 border-t border-white/[0.07]">
          <form onSubmit={handleExport} className="space-y-3">
            <label className="block text-xs font-medium text-slate-300">
              {lang === 'ru'
                ? 'Пароль шифрования архива (мин. 6 символов)'
                : 'Archive Passphrase (min 6 chars)'}
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={backupPass}
              onChange={(e) => setBackupPass(e.target.value)}
              placeholder="••••••••"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm text-white focus:outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              disabled={backupBusy || backupPass.trim().length < 6}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#070A10] hover:bg-slate-800 border border-white/10 text-xs font-medium text-white transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-cyan-400" />
              <span>{lang === 'ru' ? 'Скачать .amzbak бэкап' : 'Download .amzbak Backup'}</span>
            </button>
          </form>

          <form onSubmit={handleRestore} className="space-y-3">
            <label className="block text-xs font-medium text-slate-300">
              {lang === 'ru' ? 'Восстановить из .amzbak файла' : 'Restore from .amzbak File'}
            </label>
            <div className="flex items-center gap-2">
              <label className="flex-1 px-3 py-2 rounded-lg bg-[#070A10] border border-white/10 hover:border-white/20 text-xs font-mono text-slate-300 cursor-pointer truncate">
                <input
                  type="file"
                  accept=".amzbak,.txt"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    setRestoreFileName(file.name);
                    void file.text().then((txt) => setRestoreFileText(txt));
                  }}
                />
                {restoreFileName ||
                  (lang === 'ru' ? 'Выбрать файл .amzbak...' : 'Choose .amzbak file...')}
              </label>
            </div>
            <input
              type="password"
              required
              minLength={6}
              value={restorePass}
              onChange={(e) => setRestorePass(e.target.value)}
              placeholder={lang === 'ru' ? 'Пароль от архива' : 'Archive passphrase'}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm text-white focus:outline-none focus:border-cyan-400"
            />
            <button
              type="submit"
              disabled={backupBusy || !restoreFileText || restorePass.trim().length < 6}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-xs font-semibold text-cyan-200 transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>
                {lang === 'ru' ? 'Восстановить и синхронизировать' : 'Restore & Resync Node'}
              </span>
            </button>
          </form>
        </div>
      </div>

      {/* Password Rotation */}
      <div className="obsidian-panel rounded-xl p-6">
        <div className="flex items-center gap-2 font-display text-base font-semibold text-white mb-4">
          <Lock className="w-4 h-4 text-cyan-400" />
          <span>{t.securityTitle}</span>
        </div>

        {envManagedAuth ? (
          <p className="text-sm text-slate-400">{t.envManagedNote}</p>
        ) : (
          <form onSubmit={handlePasswordSubmit} className="space-y-4 max-w-md">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t.currentPass}
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm text-white focus:outline-none focus:border-cyan-400"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t.newPass}
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm text-white focus:outline-none focus:border-cyan-400"
              />
            </div>

            <button
              type="submit"
              disabled={pwBusy}
              className="px-4 py-2.5 rounded-lg bg-[#070A10] hover:bg-slate-800 border border-white/10 text-xs font-medium text-white transition-colors"
            >
              {pwBusy ? '...' : t.updatePass}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
