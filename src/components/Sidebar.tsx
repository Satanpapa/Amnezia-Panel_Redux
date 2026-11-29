import {
  Activity,
  Users,
  ShieldCheck,
  RefreshCw,
  Terminal,
  Settings,
  Gauge,
  X,
  LogOut,
} from 'lucide-react';
import { BrandMark } from './BrandMark.tsx';
import { translations, type Lang } from '../i18n/translations.ts';

export type NavSection =
  | 'overview'
  | 'clients'
  | 'quotas'
  | 'protocols'
  | 'updates'
  | 'deploy'
  | 'settings';

interface SidebarProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  lang: Lang;
  username: string;
  runtimeMode: 'docker' | 'sandbox';
  pendingUpdatesCount: number;
  unackedQuotaCount: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onSignOut: () => void;
}

export function Sidebar({
  active,
  onSelect,
  lang,
  username,
  runtimeMode,
  pendingUpdatesCount,
  unackedQuotaCount,
  mobileOpen,
  onCloseMobile,
  onSignOut,
}: SidebarProps) {
  const t = translations[lang];

  const items: Array<{
    id: NavSection;
    label: string;
    icon: typeof Activity;
    shortcut: string;
    count?: number;
  }> = [
    { id: 'overview', label: t.nav.overview, icon: Activity, shortcut: '1' },
    { id: 'clients', label: t.nav.clients, icon: Users, shortcut: '2' },
    { id: 'quotas', label: t.nav.quotas, icon: Gauge, shortcut: '3', count: unackedQuotaCount },
    { id: 'protocols', label: t.nav.protocols, icon: ShieldCheck, shortcut: '4' },
    { id: 'updates', label: t.nav.updates, icon: RefreshCw, shortcut: '5', count: pendingUpdatesCount },
    { id: 'deploy', label: t.nav.deploy, icon: Terminal, shortcut: '6' },
    { id: 'settings', label: t.nav.settings, icon: Settings, shortcut: '7' },
  ];

  const navContent = (
    <div className="flex flex-col h-full bg-[#0A0F1A] border-r border-white/[0.07] w-64">
      <div className="h-16 px-5 flex items-center justify-between border-b border-white/[0.07] shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <BrandMark className="w-5 h-5 shrink-0" />
          <span className="font-display text-base font-semibold tracking-tight text-white whitespace-nowrap truncate">
            {t.brand}
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          aria-label="Close menu"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Main navigation">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelect(item.id);
                onCloseMobile();
              }}
              className={`relative w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap group ${
                isActive
                  ? 'bg-cyan-500/10 text-cyan-200 border border-cyan-500/20'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.03] border border-transparent'
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-cyan-400"
                />
              )}
              <span className="flex items-center gap-3 min-w-0">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-cyan-400' : 'text-slate-500 group-hover:text-slate-300'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </span>
              <span className="flex items-center gap-2 shrink-0 ml-2">
                {item.count !== undefined && item.count > 0 && (
                  <span className="font-mono tabular-nums text-xs text-amber-400">
                    {item.count}
                  </span>
                )}
                <span className="hidden lg:inline font-mono text-[10px] text-slate-600 group-hover:text-slate-400">
                  {item.shortcut}
                </span>
              </span>
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-white/[0.07] space-y-3 shrink-0">
        <div className="text-xs text-slate-400 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-slate-200 font-medium">{username}</span>
            <span className="font-mono text-[11px] text-slate-500 shrink-0">
              {runtimeMode === 'docker' ? 'Docker' : 'Sandbox'}
            </span>
          </div>
          <div className="text-[11px] text-slate-500 truncate">
            {runtimeMode === 'docker' ? t.topbar.dockerTag : t.topbar.sandboxTag}
          </div>
        </div>

        <button
          type="button"
          onClick={onSignOut}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-slate-300 hover:text-white bg-[#0D131F] hover:bg-slate-800/80 border border-white/[0.08] transition-colors whitespace-nowrap"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span>{t.topbar.signOut}</span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0">{navContent}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{navContent}</div>
        </div>
      )}
    </>
  );
}
