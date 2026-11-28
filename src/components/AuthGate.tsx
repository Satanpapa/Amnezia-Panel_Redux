import { useState } from 'react';
import { Shield, Lock, KeyRound } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import type { AuthStatusResponse } from '../shared/types.ts';

interface AuthGateProps {
  status: AuthStatusResponse;
  lang: Lang;
  onToggleLang: () => void;
  onAuthenticated: (username: string) => void;
}

export function AuthGate({ status, lang, onToggleLang, onAuthenticated }: AuthGateProps) {
  const t = translations[lang].auth;
  const [username, setUsername] = useState(status.username || 'admin');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (status.needsClaim) {
      if (password.length < 6) {
        setError(t.minLength);
        return;
      }
      if (password !== confirmPassword) {
        setError(t.mismatch);
        return;
      }
    }

    setLoading(true);
    try {
      const endpoint = status.needsClaim ? '/api/auth/claim' : '/api/auth/login';
      const res = await apiRequest<{ token: string; username: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.username);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100 flex flex-col items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-lg bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <div className="font-display text-lg font-semibold tracking-tight text-white">
                Amnezia Panel
              </div>
              <div className="text-xs text-slate-400 font-mono">
                {status.runtimeMode === 'docker' ? 'Docker Engine' : 'Preview Sandbox'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleLang}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-800 bg-[#121A2B] text-slate-300 hover:text-white hover:border-slate-700 transition-colors whitespace-nowrap shrink-0"
          >
            {lang === 'ru' ? 'EN' : 'RU'}
          </button>
        </div>

        <div className="bg-[#121A2B] border border-slate-800/90 rounded-xl p-6">
          <div className="flex items-center gap-2.5 text-cyan-400 text-xs font-medium mb-2">
            {status.needsClaim ? <KeyRound className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            <span>{status.needsClaim ? (lang === 'ru' ? 'Первый запуск' : 'First-run setup') : (lang === 'ru' ? 'Доступ к узлу' : 'Node access')}</span>
          </div>

          <h1 className="font-display text-xl font-semibold text-white mb-2">
            {status.needsClaim ? t.claimTitle : t.loginTitle}
          </h1>
          <p className="text-sm text-slate-400 leading-relaxed mb-6">
            {status.needsClaim ? t.claimSubtitle : t.loginSubtitle}
          </p>

          {error && (
            <div className="mb-4 px-3.5 py-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-sm">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t.username}
              </label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                disabled={status.envManaged}
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500 disabled:opacity-60"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t.password}
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
              />
            </div>

            {status.needsClaim && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  {t.confirmPassword}
                </label>
                <input
                  type="password"
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-500"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-sm transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {loading
                ? '...'
                : status.needsClaim
                  ? t.claimButton
                  : t.loginButton}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
