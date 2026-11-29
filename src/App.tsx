import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Menu, Plus } from 'lucide-react';
import { AddClientModal } from './components/AddClientModal.tsx';
import { AuthGate } from './components/AuthGate.tsx';
import { AutoUpdateView } from './components/AutoUpdateView.tsx';
import { ClientShareModal } from './components/ClientShareModal.tsx';
import { ClientsView } from './components/ClientsView.tsx';
import { OverviewView } from './components/OverviewView.tsx';
import { ProtocolsView } from './components/ProtocolsView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { Sidebar, type NavSection } from './components/Sidebar.tsx';
import { TrafficQuotaView } from './components/TrafficQuotaView.tsx';
import { VpsDeployView } from './components/VpsDeployView.tsx';
import { translations, type Lang } from './i18n/translations.ts';
import { apiRequest, setAuthToken, setUnauthorizedHandler } from './lib/api.ts';
import {
  evaluateTrafficQuotasLocal,
  type QuotaEvaluationResult,
} from './lib/wasmEngine.ts';
import type {
  AuthStatusResponse,
  AwgParams,
  ClientExportBundle,
  ContainerRuntimeStatus,
  GatewayGeo,
  GeoOriginRecord,
  NodeDiagnostics,
  PanelSettings,
  ProtocolContainer,
  ProtocolType,
  QuotaNotification,
  TrafficPoint,
  UpdateHistoryItem,
  VpnClient,
} from './shared/types.ts';

interface DashboardPayload {
  settings: PanelSettings;
  containers: ProtocolContainer[];
  clients: VpnClient[];
  updateHistory: UpdateHistoryItem[];
  quotaNotifications: QuotaNotification[];
  geoOrigins: GeoOriginRecord[];
  gatewayGeo: GatewayGeo;
  trafficSeries: TrafficPoint[];
}

const SECTION_SHORTCUTS: Record<string, NavSection> = {
  '1': 'overview',
  '2': 'clients',
  '3': 'quotas',
  '4': 'protocols',
  '5': 'updates',
  '6': 'deploy',
  '7': 'settings',
};

export default function App() {
  const [lang, setLang] = useState<Lang>('ru');
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authLoadError, setAuthLoadError] = useState<string | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [section, setSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [diagnostics, setDiagnostics] = useState<NodeDiagnostics | null>(null);
  const [selectedContainerId, setSelectedContainerId] = useState<string | null>(null);
  const [showAddClient, setShowAddClient] = useState(false);
  const [shareClient, setShareClient] = useState<VpnClient | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [probing, setProbing] = useState(false);
  const [autoHealing, setAutoHealing] = useState(false);
  const [quotaEval, setQuotaEval] = useState<QuotaEvaluationResult | null>(null);
  const [evaluatingQuotas, setEvaluatingQuotas] = useState(false);
  const [testingSubGeo, setTestingSubGeo] = useState(false);
  const [clearingGeo, setClearingGeo] = useState(false);
  const enforcingRef = useRef(false);
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);

  const showToast = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ msg, kind });
    setTimeout(() => setToast(null), 3200);
  }, []);

  const fetchAuthStatus = useCallback(async () => {
    try {
      setAuthLoadError(null);
      const status = await apiRequest<AuthStatusResponse>('/api/auth/status');
      setAuthStatus(status);
      setAuthenticated(status.authenticated);
    } catch (err) {
      setAuthLoadError(err instanceof Error ? err.message : 'Unable to reach panel backend');
    }
  }, []);

  const fetchDashboard = useCallback(async () => {
    try {
      const [data, diag] = await Promise.all([
        apiRequest<DashboardPayload>('/api/dashboard'),
        apiRequest<NodeDiagnostics>('/api/diagnostics'),
      ]);
      setDashboard(data);
      setDiagnostics((prev) => ({
        ...diag,
        probes: prev?.probes && diag.probes.length === 0 ? prev.probes : diag.probes,
      }));
      setSelectedContainerId((prev) => prev || data.containers[0]?.id || null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to refresh dashboard', 'err');
    }
  }, [showToast]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthenticated(false);
      setDashboard(null);
      setShowAddClient(false);
      setShareClient(null);
      showToast(
        lang === 'ru'
          ? 'Сессия истекла — пожалуйста, войдите снова'
          : 'Session expired — please sign in again',
        'err',
      );
    });
    return () => setUnauthorizedHandler(null);
  }, [lang, showToast]);

  useEffect(() => {
    void fetchAuthStatus();
  }, [fetchAuthStatus]);

  useEffect(() => {
    if (!authenticated) return;
    void fetchDashboard();
    const timer = setInterval(() => {
      void fetchDashboard();
    }, 15000);
    return () => clearInterval(timer);
  }, [authenticated, fetchDashboard]);

  // Keyboard shortcuts 1..7 for section navigation
  useEffect(() => {
    if (!authenticated) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (document.activeElement?.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const target = SECTION_SHORTCUTS[e.key];
      if (target) {
        e.preventDefault();
        setSection(target);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [authenticated]);

  const runQuotaEnforcement = useCallback(
    async (explicit = false) => {
      if (!dashboard) return;
      if (explicit) setEvaluatingQuotas(true);
      try {
        const res = await evaluateTrafficQuotasLocal({
          clients: dashboard.clients.map((c) => ({
            id: c.id,
            name: c.name,
            enabled: c.enabled,
            rxBytes: c.rxBytes,
            txBytes: c.txBytes,
            trafficLimitGb: c.trafficLimitGb,
          })),
          defaultMonthlyLimitGb: dashboard.settings.defaultMonthlyLimitGb,
          warnPct: dashboard.settings.quotaWarnPct,
          autoDisable: dashboard.settings.autoDisableOnQuota,
        });
        setQuotaEval(res);

        if ((res.disableIds.length > 0 || explicit) && !enforcingRef.current) {
          enforcingRef.current = true;
          try {
            const enforced = await apiRequest<{
              disabledIds: string[];
              newNotifications: QuotaNotification[];
              quotaNotifications: QuotaNotification[];
              clients: VpnClient[];
            }>('/api/quotas/enforce', {
              method: 'POST',
              body: JSON.stringify({
                wasmEngine: res.engine,
                executionUs: res.executionUs,
              }),
            });

            if (enforced.disabledIds.length > 0 || enforced.newNotifications.length > 0) {
              setDashboard((prev) =>
                prev
                  ? {
                      ...prev,
                      clients: enforced.clients,
                      quotaNotifications: enforced.quotaNotifications,
                    }
                  : prev,
              );
              const firstNotif = enforced.newNotifications[0];
              if (firstNotif) {
                showToast(firstNotif.message, firstNotif.severity === 'exceeded' ? 'err' : 'ok');
              }
            } else if (explicit) {
              showToast(
                lang === 'ru'
                  ? `WASM-проверка завершена (${res.executionUs} мкс): нарушений нет`
                  : `WASM check complete (${res.executionUs} µs): all peers within quota`,
              );
            }
          } finally {
            enforcingRef.current = false;
          }
        }
      } catch (err) {
        if (explicit) {
          showToast(err instanceof Error ? err.message : 'Quota evaluation failed', 'err');
        }
      } finally {
        if (explicit) setEvaluatingQuotas(false);
      }
    },
    [dashboard, lang, showToast],
  );

  useEffect(() => {
    if (!authenticated || !dashboard) return;
    let cancelled = false;
    evaluateTrafficQuotasLocal({
      clients: dashboard.clients.map((c) => ({
        id: c.id,
        name: c.name,
        enabled: c.enabled,
        rxBytes: c.rxBytes,
        txBytes: c.txBytes,
        trafficLimitGb: c.trafficLimitGb,
      })),
      defaultMonthlyLimitGb: dashboard.settings.defaultMonthlyLimitGb,
      warnPct: dashboard.settings.quotaWarnPct,
      autoDisable: dashboard.settings.autoDisableOnQuota,
    }).then((res) => {
      if (cancelled) return;
      setQuotaEval(res);
      if (res.disableIds.length > 0 && !enforcingRef.current) {
        void runQuotaEnforcement(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    authenticated,
    dashboard?.clients,
    dashboard?.settings.autoDisableOnQuota,
    dashboard?.settings.defaultMonthlyLimitGb,
    dashboard?.settings.quotaWarnPct,
    runQuotaEnforcement,
  ]);

  const runAction = useCallback(
    async (fn: () => Promise<void>, successMsg?: string) => {
      try {
        await fn();
        if (successMsg) showToast(successMsg);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Action failed', 'err');
      }
    },
    [showToast],
  );

  if (authLoadError) {
    return (
      <div className="min-h-screen bg-[#070A10] flex flex-col items-center justify-center gap-4 px-4 text-center">
        <div className="text-sm text-red-300">{authLoadError}</div>
        <button
          type="button"
          onClick={() => void fetchAuthStatus()}
          className="px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold"
        >
          {lang === 'ru' ? 'Повторить' : 'Retry'}
        </button>
      </div>
    );
  }

  if (!authStatus) {
    return (
      <div className="min-h-screen bg-[#070A10] flex items-center justify-center text-sm text-slate-400">
        Loading Amnezia Panel...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <AuthGate
        status={authStatus}
        lang={lang}
        onToggleLang={() => setLang((prev) => (prev === 'ru' ? 'en' : 'ru'))}
        onAuthenticated={(username) => {
          setAuthStatus((prev) =>
            prev ? { ...prev, authenticated: true, needsClaim: false, username } : prev,
          );
          setAuthenticated(true);
        }}
      />
    );
  }

  const t = translations[lang];
  const pendingUpdatesCount =
    dashboard?.containers.filter((c) => c.updateAvailable).length || 0;
  const unackedQuotaCount =
    dashboard?.quotaNotifications?.filter((n) => !n.acknowledged).length || 0;

  const handleCheckUpdates = async () => {
    setCheckingUpdates(true);
    try {
      await apiRequest('/api/updates/check', { method: 'POST' });
      await fetchDashboard();
      showToast(lang === 'ru' ? 'Образы amneziavpn/* проверены' : 'Checked upstream amneziavpn/* images');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Check failed', 'err');
    } finally {
      setCheckingUpdates(false);
    }
  };

  const handleRunProbe = async () => {
    setProbing(true);
    try {
      const diag = await apiRequest<NodeDiagnostics>('/api/diagnostics/probe', { method: 'POST' });
      setDiagnostics(diag);
      showToast(lang === 'ru' ? 'Замер канала и DPI завершён' : 'Live probe completed');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Probe failed', 'err');
    } finally {
      setProbing(false);
    }
  };

  const handleAutoHeal = async () => {
    setAutoHealing(true);
    try {
      const res = await apiRequest<{ container: ProtocolContainer; diagnostics: NodeDiagnostics }>(
        '/api/diagnostics/auto-heal',
        { method: 'POST' },
      );
      setDiagnostics(res.diagnostics);
      await fetchDashboard();
      showToast(
        lang === 'ru'
          ? `DPI Auto-Heal выполнен · ревизия #${res.container.configRevision}`
          : `DPI Auto-Heal complete · rev #${res.container.configRevision}`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Auto-heal failed', 'err');
    } finally {
      setAutoHealing(false);
    }
  };

  const handleTestSubPoll = async () => {
    const activeClient = dashboard?.clients.find((c) => c.enabled);
    if (!activeClient) return;
    setTestingSubGeo(true);
    try {
      await fetch(`/api/v1/request/${encodeURIComponent(activeClient.subscriptionToken)}`);
      const geoRes = await apiRequest<{ origins: GeoOriginRecord[]; gateway: GatewayGeo }>('/api/geo/origins');
      setDashboard((prev) =>
        prev ? { ...prev, geoOrigins: geoRes.origins, gatewayGeo: geoRes.gateway } : prev,
      );
      showToast(
        lang === 'ru'
          ? `Входящий /sub запрос для ${activeClient.name} зафиксирован`
          : `Recorded incoming /sub request for ${activeClient.name}`,
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Subscription probe failed', 'err');
    } finally {
      setTestingSubGeo(false);
    }
  };

  const handleClearGeoOrigins = async () => {
    setClearingGeo(true);
    try {
      const geoRes = await apiRequest<{ origins: GeoOriginRecord[]; gateway: GatewayGeo }>('/api/geo/origins', {
        method: 'DELETE',
      });
      setDashboard((prev) =>
        prev ? { ...prev, geoOrigins: geoRes.origins, gatewayGeo: geoRes.gateway } : prev,
      );
      showToast(lang === 'ru' ? 'Журнал геоисточников очищен' : 'Cleared geo-origin log');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to clear geo log', 'err');
    } finally {
      setClearingGeo(false);
    }
  };

  const handleToggleContainer = async (container: ProtocolContainer) => {
    await runAction(async () => {
      await apiRequest(`/api/containers/${container.id}/toggle`, { method: 'POST' });
      await fetchDashboard();
    });
  };

  const handleReconcileContainer = async (containerId: string): Promise<ContainerRuntimeStatus | null> => {
    let updatedRuntime: ContainerRuntimeStatus | null = null;
    await runAction(
      async () => {
        const res = await apiRequest<{ ok: boolean; runtime: ContainerRuntimeStatus }>(
          `/api/containers/${containerId}/reconcile`,
          { method: 'POST' },
        );
        updatedRuntime = res.runtime;
        await fetchDashboard();
      },
      lang === 'ru'
        ? 'Пиры wg0 согласованы с базой панели'
        : 'Reconciled live wg0 peers with panel database',
    );
    return updatedRuntime;
  };

  const handleRotateMasterKey = async () => {
    await runAction(
      async () => {
        const res = await apiRequest<{ ok: boolean; fingerprint: string }>(
          '/api/settings/rotate-master-key',
          { method: 'POST' },
        );
        await fetchDashboard();
        showToast(
          lang === 'ru'
            ? `Мастер-ключ перевыпущен (${res.fingerprint}) · БД перешифрована`
            : `Master key rotated (${res.fingerprint}) · vault re-encrypted`,
        );
      },
    );
  };

  return (
    <div className="min-h-screen bg-[#070A10] text-slate-100 flex">
      <Sidebar
        active={section}
        onSelect={setSection}
        lang={lang}
        username={authStatus.username}
        runtimeMode={dashboard?.settings.runtimeMode || authStatus.runtimeMode}
        pendingUpdatesCount={pendingUpdatesCount}
        unackedQuotaCount={unackedQuotaCount}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onSignOut={() => {
          setAuthToken(null);
          setAuthenticated(false);
          setDashboard(null);
        }}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Clean 3-zone Top Bar */}
        <header className="h-16 px-4 sm:px-8 border-b border-white/[0.07] bg-[#0A0F1A]/95 backdrop-blur-sm flex items-center justify-between gap-6 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm font-medium text-slate-400 truncate">
              {t.brand} <span className="text-slate-600 mx-1.5">/</span>{' '}
              <span className="text-white">{t.nav[section]}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setLang((prev) => (prev === 'ru' ? 'en' : 'ru'))}
              className="px-3 py-1.5 rounded-lg border border-white/[0.08] bg-[#0D131F] hover:border-white/20 text-xs font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              {lang === 'ru' ? 'RU / EN' : 'EN / RU'}
            </button>

            <button
              type="button"
              onClick={() => setShowAddClient(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t.topbar.newClient}</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1400px] w-full mx-auto">
          {!dashboard ? (
            <div className="space-y-4">
              <div className="h-24 rounded-xl obsidian-panel animate-pulse" />
              <div className="h-64 rounded-xl obsidian-panel animate-pulse" />
            </div>
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={section}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -2 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
              >
                {section === 'overview' && (
                  <OverviewView
                    lang={lang}
                    publicHost={dashboard.settings.publicHost}
                    containers={dashboard.containers}
                    clients={dashboard.clients}
                    trafficSeries={dashboard.trafficSeries}
                    updateHistory={dashboard.updateHistory}
                    geoOrigins={dashboard.geoOrigins || []}
                    gatewayGeo={dashboard.gatewayGeo || null}
                    diagnostics={diagnostics}
                    checkingUpdates={checkingUpdates}
                    probing={probing}
                    autoHealing={autoHealing}
                    testingSubGeo={testingSubGeo}
                    clearingGeo={clearingGeo}
                    onCheckUpdates={handleCheckUpdates}
                    onRunProbe={handleRunProbe}
                    onAutoHeal={handleAutoHeal}
                    onAddClient={() => setShowAddClient(true)}
                    onToggleContainer={handleToggleContainer}
                    onOpenProtocols={(id) => {
                      if (id) setSelectedContainerId(id);
                      setSection('protocols');
                    }}
                    onTestSubPoll={() => void handleTestSubPoll()}
                    onClearGeoOrigins={() => void handleClearGeoOrigins()}
                  />
                )}

                {section === 'clients' && (
                  <ClientsView
                    lang={lang}
                    clients={dashboard.clients}
                    containers={dashboard.containers}
                    onAddClient={() => setShowAddClient(true)}
                    onShareClient={(cli) => setShareClient(cli)}
                    onCopySubLink={(cli) => {
                      const url = `${window.location.origin}/sub/${cli.subscriptionToken}`;
                      void runAction(
                        async () => {
                          await navigator.clipboard.writeText(url);
                        },
                        lang === 'ru'
                          ? `Ссылка /sub для ${cli.name} скопирована`
                          : `Copied /sub URL for ${cli.name}`,
                      );
                    }}
                    onCopyAllSubs={(list) => {
                      const text = list
                        .map(
                          (cli) =>
                            `${cli.name}: ${window.location.origin}/sub/${cli.subscriptionToken}`,
                        )
                        .join('\n');
                      void runAction(
                        async () => {
                          await navigator.clipboard.writeText(text);
                        },
                        lang === 'ru'
                          ? `Скопировано ${list.length} /sub ссылок`
                          : `Copied ${list.length} /sub URLs`,
                      );
                    }}
                    onCopyVpnUri={(cli) => {
                      void runAction(
                        async () => {
                          const bundle = await apiRequest<ClientExportBundle>(
                            `/api/clients/${cli.id}/export`,
                          );
                          await navigator.clipboard.writeText(bundle.vpnUri);
                        },
                        lang === 'ru'
                          ? `Ключ vpn:// для ${cli.name} скопирован`
                          : `Copied vpn:// URI for ${cli.name}`,
                      );
                    }}
                    onToggleClient={(cli) =>
                      void runAction(async () => {
                        await apiRequest(`/api/clients/${cli.id}`, {
                          method: 'PATCH',
                          body: JSON.stringify({ enabled: !cli.enabled }),
                        });
                        await fetchDashboard();
                      })
                    }
                    onEditClient={(clientId, payload) =>
                      runAction(
                        async () => {
                          await apiRequest(`/api/clients/${clientId}`, {
                            method: 'PATCH',
                            body: JSON.stringify(payload),
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? 'Параметры клиента обновлены' : 'Client settings updated',
                      )
                    }
                    onRotateKeys={(cli) =>
                      void runAction(
                        async () => {
                          await apiRequest(`/api/clients/${cli.id}/rotate-keys`, {
                            method: 'POST',
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru'
                          ? `Ключи ${cli.name} перевыпущены`
                          : `Rotated keys for ${cli.name}`,
                      )
                    }
                    onResetTraffic={(cli) =>
                      void runAction(
                        async () => {
                          await apiRequest(`/api/clients/${cli.id}/reset-traffic`, {
                            method: 'POST',
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? 'Счётчик трафика сброшен' : 'Traffic counters reset',
                      )
                    }
                    onDeleteClient={(cli) =>
                      void runAction(
                        async () => {
                          await apiRequest(`/api/clients/${cli.id}`, { method: 'DELETE' });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? `Клиент ${cli.name} удалён` : `Deleted ${cli.name}`,
                      )
                    }
                  />
                )}

                {section === 'quotas' && (
                  <TrafficQuotaView
                    lang={lang}
                    clients={dashboard.clients}
                    containers={dashboard.containers}
                    settings={dashboard.settings}
                    notifications={dashboard.quotaNotifications || []}
                    evaluation={quotaEval}
                    evaluating={evaluatingQuotas}
                    onRunEvaluation={() => runQuotaEnforcement(true)}
                    onResetMonthlyCycle={() =>
                      runAction(
                        async () => {
                          await apiRequest('/api/quotas/reset-monthly', { method: 'POST' });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? 'Месячные счётчики сброшены' : 'Monthly quota cycle reset',
                      )
                    }
                    onSavePolicy={(payload) =>
                      runAction(
                        async () => {
                          await apiRequest('/api/settings', {
                            method: 'PATCH',
                            body: JSON.stringify(payload),
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? 'Политика квот сохранена' : 'Quota policy saved',
                      )
                    }
                    onUpdateClientLimit={(clientId, trafficLimitGb) =>
                      runAction(
                        async () => {
                          await apiRequest(`/api/clients/${clientId}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ trafficLimitGb }),
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? 'Месячный лимит обновлён' : 'Monthly limit updated',
                      )
                    }
                    onResetClientTraffic={(clientId) =>
                      runAction(
                        async () => {
                          await apiRequest(`/api/clients/${clientId}/reset-traffic`, {
                            method: 'POST',
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru'
                          ? 'Трафик сброшен, клиент включён'
                          : 'Traffic reset and client re-enabled',
                      )
                    }
                    onSimulateTraffic={(clientId, addGb) =>
                      runAction(async () => {
                        await apiRequest('/api/quotas/simulate-usage', {
                          method: 'POST',
                          body: JSON.stringify({ clientId, addGb }),
                        });
                        await fetchDashboard();
                      })
                    }
                    onAckNotification={(id) =>
                      runAction(async () => {
                        await apiRequest(`/api/quotas/notifications/${id}/ack`, {
                          method: 'POST',
                        });
                        await fetchDashboard();
                      })
                    }
                    onAckAllNotifications={() =>
                      runAction(async () => {
                        await apiRequest('/api/quotas/notifications/ack-all', { method: 'POST' });
                        await fetchDashboard();
                      })
                    }
                  />
                )}

                {section === 'protocols' && (
                  <ProtocolsView
                    lang={lang}
                    containers={dashboard.containers}
                    publicHost={dashboard.settings.publicHost}
                    selectedId={selectedContainerId}
                    onSelectId={setSelectedContainerId}
                    onToggleContainer={handleToggleContainer}
                    onReconcileContainer={handleReconcileContainer}
                    onSaveContainer={async (id, payload) => {
                      await apiRequest(`/api/containers/${id}`, {
                        method: 'PATCH',
                        body: JSON.stringify(payload),
                      });
                      await fetchDashboard();
                      showToast(
                        lang === 'ru'
                          ? 'Параметры сохранены, ревизия подписки обновлена'
                          : 'Saved & bumped subscription revision',
                      );
                    }}
                    onRotateAwg={(id, version: AwgParams['protocolVersion']) =>
                      runAction(
                        async () => {
                          await apiRequest(`/api/containers/${id}/rotate-awg`, {
                            method: 'POST',
                            body: JSON.stringify({ protocolVersion: version }),
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru'
                          ? 'Параметры AWG перемешаны, подписки обновлены'
                          : 'Rotated AWG obfuscation & bumped revision',
                      )
                    }
                    onProvisionHpk={(id) =>
                      runAction(
                        async () => {
                          await apiRequest(`/api/containers/${id}/awg-header-protection-key`, {
                            method: 'POST',
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru'
                          ? 'HeaderProtectionKey (AWG 3.1) выпущен и зашифрован'
                          : 'HeaderProtectionKey (AWG 3.1) provisioned & encrypted',
                      )
                    }
                    onDeployContainer={(payload: {
                      type: ProtocolType;
                      listenPort: number;
                      subnet?: string;
                      awgVersion?: '1.5' | '2.0' | '3.x';
                    }) =>
                      runAction(async () => {
                        const created = await apiRequest<ProtocolContainer>('/api/containers', {
                          method: 'POST',
                          body: JSON.stringify(payload),
                        });
                        await fetchDashboard();
                        setSelectedContainerId(created.id);
                        showToast(
                          lang === 'ru'
                            ? `Контейнер ${created.name} развёрнут`
                            : `Provisioned ${created.name}`,
                        );
                      })
                    }
                    onDeleteContainer={(id) =>
                      runAction(async () => {
                        await apiRequest(`/api/containers/${id}`, { method: 'DELETE' });
                        setSelectedContainerId(null);
                        await fetchDashboard();
                      })
                    }
                  />
                )}

                {section === 'updates' && (
                  <AutoUpdateView
                    lang={lang}
                    containers={dashboard.containers}
                    settings={dashboard.settings}
                    history={dashboard.updateHistory}
                    onCheckUpdates={handleCheckUpdates}
                    onUpdateContainer={(id) =>
                      runAction(
                        async () => {
                          await apiRequest(`/api/containers/${id}/update-image`, {
                            method: 'POST',
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? 'Контейнер обновлён' : 'Container updated',
                      )
                    }
                    onUpdateAll={() =>
                      runAction(
                        async () => {
                          await apiRequest('/api/updates/run-all', { method: 'POST' });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? 'Все контейнеры обновлены' : 'All containers updated',
                      )
                    }
                    onSaveSchedule={(payload) =>
                      runAction(
                        async () => {
                          await apiRequest('/api/settings', {
                            method: 'PATCH',
                            body: JSON.stringify(payload),
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? 'Расписание сохранено' : 'Schedule saved',
                      )
                    }
                  />
                )}

                {section === 'deploy' && <VpsDeployView lang={lang} />}

                {section === 'settings' && (
                  <SettingsView
                    lang={lang}
                    settings={dashboard.settings}
                    diagnostics={diagnostics}
                    envManagedAuth={authStatus.envManaged}
                    onSaveSettings={(payload) =>
                      runAction(
                        async () => {
                          await apiRequest('/api/settings', {
                            method: 'PATCH',
                            body: JSON.stringify(payload),
                          });
                          await fetchDashboard();
                        },
                        lang === 'ru' ? 'Настройки сохранены' : 'Settings saved',
                      )
                    }
                    onRotateMasterKey={handleRotateMasterKey}
                    onChangePassword={(currentPassword, newPassword) =>
                      runAction(
                        async () => {
                          const res = await apiRequest<{
                            ok: boolean;
                            token?: string;
                            username?: string;
                          }>('/api/auth/change-password', {
                            method: 'POST',
                            body: JSON.stringify({ currentPassword, newPassword }),
                          });
                          if (res.token) {
                            setAuthToken(res.token);
                          }
                        },
                        lang === 'ru'
                          ? 'Пароль обновлён, прочие сессии завершены'
                          : 'Password updated and other sessions revoked',
                      )
                    }
                    onExportBackup={(passphrase) =>
                      runAction(
                        async () => {
                          const res = await apiRequest<{ fileName: string; archive: string }>(
                            '/api/backup/export',
                            {
                              method: 'POST',
                              body: JSON.stringify({ passphrase }),
                            },
                          );
                          const blob = new Blob([res.archive], {
                            type: 'text/plain;charset=utf-8',
                          });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = url;
                          a.download = res.fileName;
                          a.click();
                          URL.revokeObjectURL(url);
                        },
                        lang === 'ru'
                          ? 'Зашифрованный бэкап .amzbak сохранён'
                          : 'Encrypted .amzbak backup downloaded',
                      )
                    }
                    onRestoreBackup={(archive, passphrase) =>
                      runAction(async () => {
                        const res = await apiRequest<{
                          ok: boolean;
                          containersRestored: number;
                          clientsRestored: number;
                          token?: string;
                          username?: string;
                        }>('/api/backup/restore', {
                          method: 'POST',
                          body: JSON.stringify({ archive, passphrase }),
                        });
                        if (res.token) {
                          setAuthToken(res.token);
                        }
                        await fetchDashboard();
                        showToast(
                          lang === 'ru'
                            ? `Восстановлено: ${res.containersRestored} конт., ${res.clientsRestored} пиров`
                            : `Restored ${res.containersRestored} containers & ${res.clientsRestored} peers`,
                        );
                      })
                    }
                  />
                )}
              </motion.div>
            </AnimatePresence>
          )}
        </main>
      </div>

      {showAddClient && dashboard && (
        <AddClientModal
          lang={lang}
          containers={dashboard.containers}
          onClose={() => setShowAddClient(false)}
          onCreate={async (payload) => {
            await runAction(async () => {
              const created = await apiRequest<VpnClient>('/api/clients', {
                method: 'POST',
                body: JSON.stringify(payload),
              });
              await fetchDashboard();
              setShareClient(created);
              showToast(lang === 'ru' ? `Клиент ${created.name} создан` : `Created ${created.name}`);
            });
          }}
          onCreateBatch={async (payload) => {
            await runAction(async () => {
              const res = await apiRequest<{ count: number; clients: VpnClient[] }>(
                '/api/clients/bulk',
                {
                  method: 'POST',
                  body: JSON.stringify(payload),
                },
              );
              await fetchDashboard();
              showToast(
                lang === 'ru'
                  ? `Создано ${res.count} клиентов и синхронизировано в WireGuard`
                  : `Provisioned ${res.count} peers and synced WireGuard`,
              );
            });
          }}
        />
      )}

      {shareClient && (
        <ClientShareModal
          lang={lang}
          client={shareClient}
          onClose={() => setShareClient(null)}
          onRotatedToken={() => {
            void fetchDashboard();
            showToast(lang === 'ru' ? 'Токен подписки перевыпущен' : 'Subscription token rotated');
          }}
        />
      )}

      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.16 }}
            className={`fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-lg border text-xs font-medium shadow-xl ${
              toast.kind === 'ok'
                ? 'bg-[#0D131F] border-cyan-500/40 text-cyan-200'
                : 'bg-[#0D131F] border-red-500/40 text-red-300'
            }`}
          >
            {toast.msg}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
