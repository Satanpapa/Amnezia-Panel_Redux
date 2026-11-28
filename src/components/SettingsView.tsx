import { useState } from 'react';
import { Save, Lock } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import type { PanelSettings } from '../shared/types.ts';

interface SettingsViewProps {
  lang: Lang;
  settings: PanelSettings;
  envManagedAuth: boolean;
  onSaveSettings: (payload: Partial<PanelSettings>) => Promise<void>;
  onChangePassword: (currentPassword: string, newPassword: string) => Promise<void>;
}

export function SettingsView({
  lang,
  settings,
  envManagedAuth,
  onSaveSettings,
  onChangePassword,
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
