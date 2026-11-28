import { useEffect, useState } from 'react';
import { Save, Lock, Download, Upload, ShieldCheck } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import type { PanelSettings } from '../shared/types.ts';

interface SettingsViewProps {
  lang: Lang;
  settings: PanelSettings;
  envManagedAuth: boolean;
  onSaveSettings: (payload: Partial<PanelSettings>) => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  onExportBackup: (passphrase: string) => Promise<void>;
  onRestoreBackup: (archive: string, passphrase: string) => Promise<void>;
}

export function SettingsView({
  lang,
  settings,
  envManagedAuth,
  onSaveSettings,
  onChangePassword,
  onExportBackup,
  onRestoreBackup,
}: SettingsViewProps) {
  const t = translations[lang].settings;
  const [publicHost, setPublicHost] = useState(settings.publicHost);
  const [panelBasePath, setPanelBasePath] = useState(settings.panelBasePath);
  const [defaultDns1, setDefaultDns1] = useState(settings.defaultDns1);
  const [defaultDns2, setDefaultDns2] = useState(settings.defaultDns2);
  const [saving, setSaving] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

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
  }, [settings.publicHost, settings.panelBasePath, settings.defaultDns1, settings.defaultDns2]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSettings({ publicHost, panelBasePath, defaultDns1, defaultDns2 });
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

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
          {t.title}
        </h1>
        <p className="text-sm text-slate-400 mt-1">{t.subtitle}</p>
      </div>

      <form
        onSubmit={handleSaveSettings}
        className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-6 space-y-4"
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
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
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
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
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
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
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
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
            />
          </div>
        </div>

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? '...' : t.saveSettings}</span>
          </button>
        </div>
      </form>

      <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-6 space-y-5">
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

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2 border-t border-slate-800/80">
          <form onSubmit={handleExport} className="space-y-3">
            <label className="block text-xs font-medium text-slate-300">
              {lang === 'ru' ? 'Пароль шифрования архива (мин. 6 символов)' : 'Archive Passphrase (min 6 chars)'}
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={backupPass}
              onChange={(e) => setBackupPass(e.target.value)}
              placeholder="••••••••"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
            />
            <button
              type="submit"
              disabled={backupBusy || backupPass.trim().length < 6}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white transition-colors disabled:opacity-50 whitespace-nowrap"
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
              <label className="flex-1 px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 hover:border-slate-700 text-xs font-mono text-slate-300 cursor-pointer truncate">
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
                {restoreFileName || (lang === 'ru' ? 'Выбрать файл .amzbak...' : 'Choose .amzbak file...')}
              </label>
            </div>
            <input
              type="password"
              required
              minLength={6}
              value={restorePass}
              onChange={(e) => setRestorePass(e.target.value)}
              placeholder={lang === 'ru' ? 'Пароль от архива' : 'Archive passphrase'}
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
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

      <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-6">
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
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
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
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
              />
            </div>

            <button
              type="submit"
              disabled={pwBusy}
              className="px-4 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white transition-colors"
            >
              {pwBusy ? '...' : t.updatePass}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
