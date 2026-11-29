import { useState } from 'react';
import { motion } from 'motion/react';
import { Lock, KeyRound, Eye, EyeOff } from 'lucide-react';
import { BrandMark } from './BrandMark.tsx';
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
  const [showPass, setShowPass] = useState(false);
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
    <div className="relative min-h-screen bg-[#070A10] text-slate-100 flex flex-col items-center justify-center px-4 py-10 overflow-hidden">
      {/* Subtle architectural grid with radial mask */}
      <div
        className="pointer-events-none absolute inset-0 bg-arch-grid opacity-70"
        style={{
          maskImage: 'radial-gradient(ellipse 65% 55% at 50% 35%, #000 10%, transparent 100%)',
          WebkitMaskImage: 'radial-gradient(ellipse 65% 55% at 50% 35%, #000 10%, transparent 100%)',
        }}
      />
      <div
        className="pointer-events-none absolute -top-40 left-1/2 -translate-x-1/2 w-[560px] h-[320px] rounded-full opacity-25 blur-3xl"
        style={{
          background: 'radial-gradient(circle, rgba(6, 182, 212, 0.35), transparent 70%)',
        }}
      />

      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.2 }}
        className="relative z-10 w-full max-w-md"
      >
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#0D131F] border border-cyan-500/25 flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
              <BrandMark className="w-5 h-5" />
            </div>
            <div>
              <div className="font-display text-lg font-semibold tracking-tight text-white">
                Amnezia Panel
              </div>
              <div className="text-xs text-slate-400 font-mono">
                {status.runtimeMode === 'docker' ? 'Docker Engine' : 'Preview Sandbox'}
                {' · '}
                AWG 1.5/2.0/3.1
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onToggleLang}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-white/[0.08] bg-[#0D131F] text-slate-300 hover:text-white hover:border-white/20 transition-colors whitespace-nowrap shrink-0"
          >
            {lang === 'ru' ? 'EN' : 'RU'}
          </button>
        </div>

        <div className="obsidian-panel rounded-xl p-6 sm:p-7">
          <div className="flex items-center gap-2 text-cyan-400 text-xs font-medium mb-2.5">
            {status.needsClaim ? (
              <KeyRound className="w-4 h-4 shrink-0" />
            ) : (
              <Lock className="w-4 h-4 shrink-0" />
            )}
            <span>
              {status.needsClaim
                ? lang === 'ru'
                  ? 'Первичная инициализация'
                  : 'First-run initialization'
                : lang === 'ru'
                  ? 'Защищённый вход'
                  : 'Authenticated node access'}
            </span>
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
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400 disabled:opacity-60"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300 mb-1.5">
                {t.password}
              </label>
              <div className="relative">
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 pr-10 rounded-lg bg-[#070A10] border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((prev) => !prev)}
                  aria-label={showPass ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded text-slate-400 hover:text-slate-200 transition-colors"
                >
                  {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {status.needsClaim && (
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  {t.confirmPassword}
                </label>
                <input
                  type={showPass ? 'text' : 'password'}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#070A10] border border-white/10 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-cyan-400"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold text-sm transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {loading ? '...' : status.needsClaim ? t.claimButton : t.loginButton}
            </button>
          </form>
        </div>
      </motion.div>
    </div>
  );
}
