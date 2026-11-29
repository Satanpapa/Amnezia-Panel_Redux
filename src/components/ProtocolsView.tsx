import { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Power,
  Shuffle,
  Save,
  Trash2,
  Shield,
  X,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Copy,
  Check,
  FileCode2,
  Wrench,
  KeyRound,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { apiRequest } from '../lib/api.ts';
import { protocolLabel } from '../lib/format.ts';
import {
  sanitizeProtocolConfigLocal,
  type SanitizedConfigResult,
} from '../lib/wasmEngine.ts';
import type {
  AwgParams,
  ContainerRuntimeStatus,
  DnsPreset,
  ProtocolContainer,
  ProtocolType,
  SplitTunnelMode,
} from '../shared/types.ts';

interface ProtocolsViewProps {
  lang: Lang;
  containers: ProtocolContainer[];
  publicHost: string;
  selectedId: string | null;
  onSelectId: (id: string) => void;
  onToggleContainer: (container: ProtocolContainer) => Promise<void>;
  onReconcileContainer: (containerId: string) => Promise<ContainerRuntimeStatus | null>;
  onSaveContainer: (
    id: string,
    payload: {
      expectedRevision: number;
      listenPort: number;
      mtu: number;
      persistentKeepalive: number;
      ipv6Enabled: boolean;
      dnsPreset: DnsPreset;
      dns1: string;
      dns2: string;
      splitTunnelMode: SplitTunnelMode;
      allowedIps: string;
      awgParams?: AwgParams;
      openVpnParams?: ProtocolContainer['openVpnParams'];
    },
  ) => Promise<void>;
  onRotateAwg: (id: string, version: AwgParams['protocolVersion']) => Promise<void>;
  onProvisionHpk: (id: string) => Promise<void>;
  onDeployContainer: (payload: {
    type: ProtocolType;
    listenPort: number;
    subnet?: string;
    awgVersion?: '1.5' | '2.0' | '3.x';
  }) => Promise<void>;
  onDeleteContainer: (id: string) => Promise<void>;
}

const BYPASS_LAN_CIDRS =
  '1.0.0.0/8, 2.0.0.0/7, 4.0.0.0/6, 8.0.0.0/7, 11.0.0.0/8, 12.0.0.0/6, 16.0.0.0/4, 32.0.0.0/3, 64.0.0.0/2, 128.0.0.0/3, 160.0.0.0/5, 168.0.0.0/6, 172.0.0.0/12, 172.32.0.0/11, 172.64.0.0/10, 172.128.0.0/9, 173.0.0.0/8, 174.0.0.0/7, 176.0.0.0/4, 192.0.0.0/9, 192.128.0.0/11, 192.160.0.0/13, 192.169.0.0/16, 192.170.0.0/15, 192.172.0.0/14, 192.176.0.0/12, 192.192.0.0/10, 193.0.0.0/8, 194.0.0.0/7, 196.0.0.0/6, 200.0.0.0/5, 208.0.0.0/4, 224.0.0.0/3';

const JUNK_SLIDER_BOUNDS: Record<'Jc' | 'Jmin' | 'Jmax' | 'S1' | 'S2' | 'S3' | 'S4', [number, number]> = {
  Jc: [0, 32],
  Jmin: [0, 640],
  Jmax: [0, 1280],
  S1: [0, 256],
  S2: [0, 256],
  S3: [0, 256],
  S4: [0, 32],
};

export function ProtocolsView({
  lang,
  containers,
  publicHost,
  selectedId,
  onSelectId,
  onToggleContainer,
  onReconcileContainer,
  onSaveContainer,
  onRotateAwg,
  onProvisionHpk,
  onDeployContainer,
  onDeleteContainer,
}: ProtocolsViewProps) {
  const t = translations[lang].protocols;
  const active = containers.find((c) => c.id === selectedId) || containers[0] || null;

  const [listenPort, setListenPort] = useState(41820);
  const [mtu, setMtu] = useState(1380);
  const [persistentKeepalive, setPersistentKeepalive] = useState(25);
  const [ipv6Enabled, setIpv6Enabled] = useState(true);
  const [dnsPreset, setDnsPreset] = useState<DnsPreset>('cloudflare');
  const [dns1, setDns1] = useState('1.1.1.1');
  const [dns2, setDns2] = useState('1.0.0.1');
  const [splitTunnelMode, setSplitTunnelMode] = useState<SplitTunnelMode>('all');
  const [allowedIps, setAllowedIps] = useState('0.0.0.0/0, ::/0');
  const [awg, setAwg] = useState<AwgParams | undefined>(undefined);
  const [ovpn, setOvpn] = useState<ProtocolContainer['openVpnParams']>(undefined);
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [wasmSanitized, setWasmSanitized] = useState<SanitizedConfigResult | null>(null);
  const [showLivePreview, setShowLivePreview] = useState(true);
  const [copiedConf, setCopiedConf] = useState(false);
  const [copiedPubKey, setCopiedPubKey] = useState(false);
  const [provisioningHpk, setProvisioningHpk] = useState(false);
  const [runtimeStatus, setRuntimeStatus] = useState<ContainerRuntimeStatus | null>(null);
  const [loadingRuntime, setLoadingRuntime] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [showRuntimeLogs, setShowRuntimeLogs] = useState(false);

  const [showDeployModal, setShowDeployModal] = useState(false);
  const [newType, setNewType] = useState<ProtocolType>('amnezia-awg');
  const [newPort, setNewPort] = useState('41821');
  const [newSubnet, setNewSubnet] = useState('');
  const [newAwgVer, setNewAwgVer] = useState<'1.5' | '2.0' | '3.x'>('3.x');

  const fetchRuntimeStatus = async (containerId: string) => {
    setLoadingRuntime(true);
    try {
      const data = await apiRequest<ContainerRuntimeStatus>(
        `/api/containers/${containerId}/runtime`,
      );
      setRuntimeStatus(data);
    } catch {
      setRuntimeStatus(null);
    } finally {
      setLoadingRuntime(false);
    }
  };

  useEffect(() => {
    if (!active) return;
    setListenPort(active.listenPort);
    setMtu(active.mtu);
    setPersistentKeepalive(active.persistentKeepalive ?? 25);
    setIpv6Enabled(active.ipv6Enabled !== false);
    setDnsPreset(active.dnsPreset || 'cloudflare');
    setDns1(active.dns1);
    setDns2(active.dns2);
    setSplitTunnelMode(active.splitTunnelMode || 'all');
    setAllowedIps(active.allowedIps || '0.0.0.0/0, ::/0');
    setAwg(active.awgParams ? { ...active.awgParams } : undefined);
    setOvpn(active.openVpnParams ? { ...active.openVpnParams } : undefined);
    setValidationError(null);
    void fetchRuntimeStatus(active.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, active?.configRevision, active?.awgHeaderProtectionKeyConfigured]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    sanitizeProtocolConfigLocal({
      type: active.type,
      port: listenPort,
      mtu,
      allowedIps,
      awgParams: awg,
    }).then((res) => {
      if (!cancelled) setWasmSanitized(res);
    });
    return () => {
      cancelled = true;
    };
  }, [active, listenPort, mtu, allowedIps, awg]);

  const handleNormalizeLocal = async () => {
    if (!active) return;
    const res = await sanitizeProtocolConfigLocal({
      type: active.type,
      port: listenPort,
      mtu,
      allowedIps,
      awgParams: awg,
    });
    setAllowedIps(res.sanitizedAllowedIps);
    if (awg) {
      const stripCtrl = (s: string) => s.replace(/[\x00-\x1F\x7F]/g, '').trim();
      setAwg({
        ...awg,
        H1: stripCtrl(awg.H1),
        H2: stripCtrl(awg.H2),
        H3: stripCtrl(awg.H3),
        H4: stripCtrl(awg.H4),
        I1: stripCtrl(awg.I1),
        I2: stripCtrl(awg.I2),
        I3: stripCtrl(awg.I3),
        I4: stripCtrl(awg.I4),
        I5: stripCtrl(awg.I5),
      });
    }
    setWasmSanitized(res);
  };

  const handleAutoMtu = () => {
    const s4Overhead = active?.type === 'amnezia-awg' && awg ? awg.S4 : 0;
    const optimal = Math.max(1280, Math.min(1420, 1420 - s4Overhead - 24));
    setMtu(optimal);
  };

  const handleFixInvariant = () => {
    if (!awg) return;
    if (awg.S1 + 56 === awg.S2) {
      const nextS2 = awg.S2 + 12 <= 1188 ? awg.S2 + 12 : Math.max(0, awg.S2 - 12);
      setAwg({ ...awg, S2: nextS2 });
    }
  };

  const applyCpsTemplate = (kind: 'tls' | 'quic' | 'http' | 'dns' | 'clear') => {
    if (!awg) return;
    if (kind === 'clear') {
      setAwg({ ...awg, I1: '', I2: '', I3: '', I4: '', I5: '' });
      return;
    }
    if (kind === 'tls') {
      setAwg({
        ...awg,
        I1: '<b 0x16030100f1010000ed0303><r 32><t><b 0x0000>',
        I2: '<b 0x170303003a><r 48>',
      });
    } else if (kind === 'quic') {
      setAwg({
        ...awg,
        I1: '<b 0xc000000001><r 44><t>',
        I2: '<rd 8><r 24>',
      });
    } else if (kind === 'http') {
      setAwg({
        ...awg,
        I1: '<b 0x474554202f20485454502f312e310d0a><rc 16><b 0x0d0a0d0a>',
        I2: '<r 32>',
      });
    } else {
      setAwg({
        ...awg,
        I1: '<b 0x1a2b01000001000000000000><rc 12><b 0x00010001>',
        I2: '<r 24>',
      });
    }
  };

  const handleDnsPreset = (preset: DnsPreset) => {
    setDnsPreset(preset);
    if (preset === 'cloudflare') {
      setDns1('1.1.1.1');
      setDns2('1.0.0.1');
    } else if (preset === 'adguard') {
      setDns1('94.140.14.14');
      setDns2('94.140.15.15');
    } else if (preset === 'quad9') {
      setDns1('9.9.9.9');
      setDns2('149.112.112.112');
    }
  };

  const handleSplitMode = (mode: SplitTunnelMode) => {
    setSplitTunnelMode(mode);
    if (mode === 'all') {
      setAllowedIps(ipv6Enabled ? '0.0.0.0/0, ::/0' : '0.0.0.0/0');
    } else if (mode === 'bypass-lan') {
      setAllowedIps(BYPASS_LAN_CIDRS);
    }
  };

  const applyPreset = (preset: 'standard' | 'strict' | 'mobile') => {
    if (!awg) return;
    if (preset === 'standard') {
      setMtu(1380);
      setPersistentKeepalive(25);
      setAwg({
        ...awg,
        protocolVersion: '2.0',
        Jc: 5,
        Jmin: 40,
        Jmax: 80,
        S1: 24,
        S2: 52,
        S3: 20,
        S4: 12,
        I1: '<b 0x16030100a80100><t><r 40>',
        I2: '<r 28>',
      });
    } else if (preset === 'strict') {
      setMtu(1360);
      setPersistentKeepalive(20);
      setAwg({
        ...awg,
        protocolVersion: '3.x',
        Jc: 8,
        Jmin: 56,
        Jmax: 128,
        S1: 36,
        S2: 74,
        S3: 32,
        S4: 24,
        I1: '<b 0x16030100f1010000ed0303><r 32><t><b 0x0000>',
        I2: '<b 0x170303003a><r 58>',
        I3: '<rc 16><r 24>',
      });
    } else {
      setMtu(1340);
      setPersistentKeepalive(15);
      setAwg({
        ...awg,
        protocolVersion: '2.0',
        Jc: 6,
        Jmin: 32,
        Jmax: 96,
        S1: 18,
        S2: 46,
        S3: 16,
        S4: 16,
        I1: '<b 0xc000000001><r 44><t>',
        I2: '<rd 8><r 24>',
      });
    }
    setValidationError(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!active) return;
    const preflight = await sanitizeProtocolConfigLocal({
      type: active.type,
      port: listenPort,
      mtu,
      allowedIps,
      awgParams: awg,
    });
    setWasmSanitized(preflight);
    if (!preflight.valid) {
      setValidationError(preflight.errors[0] || t.wasmSanitizerErr);
      return;
    }
    setValidationError(null);
    setSaving(true);
    try {
      await onSaveContainer(active.id, {
        expectedRevision: active.configRevision,
        listenPort,
        mtu,
        persistentKeepalive,
        ipv6Enabled,
        dnsPreset,
        dns1,
        dns2,
        splitTunnelMode,
        allowedIps: preflight.sanitizedAllowedIps,
        awgParams: awg,
        openVpnParams: ovpn,
      });
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const handleDeploy = async (e: React.FormEvent) => {
    e.preventDefault();
    await onDeployContainer({
      type: newType,
      listenPort: Number(newPort) || 41821,
      subnet: newSubnet.trim() || undefined,
      awgVersion: newType === 'amnezia-awg' ? newAwgVer : undefined,
    });
    setNewSubnet('');
    setShowDeployModal(false);
  };

  const cpsCount = awg
    ? [awg.I1, awg.I2, awg.I3, awg.I4, awg.I5].filter((v) => v.trim().length > 0).length
    : 0;

  const s4Bytes = active?.type === 'amnezia-awg' && awg ? awg.S4 : 0;
  const fragmentationSafe = mtu + s4Bytes + 60 <= 1492;
  const hasS1S2Collision = Boolean(awg && awg.S1 + 56 === awg.S2);

  const liveConfPreview = useMemo(() => {
    if (!active) return '';
    if (active.type === 'openvpn' || active.type === 'openvpn-cloak') {
      const cloakOn = active.type === 'openvpn-cloak' || Boolean(ovpn?.cloakEnabled);
      return [
        `# Live Preview · ${active.name} (rev #${active.configRevision + 1})`,
        'client',
        'dev tun',
        `proto ${cloakOn ? 'tcp-client' : active.transport}`,
        `remote ${cloakOn ? '127.0.0.1' : publicHost} ${cloakOn ? 1194 : listenPort}`,
        `cipher ${ovpn?.cipher || 'AES-256-GCM'}`,
        `dhcp-option DNS ${dns1}`,
        `dhcp-option DNS ${dns2}`,
        cloakOn && ovpn
          ? `# Cloak TLS SNI=${ovpn.cloakServerName}:${ovpn.cloakPort}`
          : '# Direct OpenVPN',
      ].join('\n');
    }

    const subnetBase = active.subnet.split('/')[0].split('.').slice(0, 3).join('.');
    const addressLine = ipv6Enabled
      ? `${subnetBase}.2/32, fd00:10:8::2/128`
      : `${subnetBase}.2/32`;
    const rawAllowed = allowedIps
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const effectiveAllowed = (
      ipv6Enabled ? rawAllowed : rawAllowed.filter((c) => !c.includes(':'))
    ).join(', ') || '0.0.0.0/0';

    const lines = [
      '[Interface]',
      'PrivateKey = <client-x25519-private-key>',
      `Address = ${addressLine}`,
      `DNS = ${dns1}, ${dns2}`,
      `MTU = ${mtu}`,
    ];
    if (active.type === 'amnezia-awg' && awg) {
      lines.push(
        `Jc = ${awg.Jc}`,
        `Jmin = ${awg.Jmin}`,
        `Jmax = ${awg.Jmax}`,
        `S1 = ${awg.S1}`,
        `S2 = ${awg.S2}`,
      );
      if (awg.protocolVersion !== '1.5') {
        lines.push(`S3 = ${awg.S3}`, `S4 = ${awg.S4}`);
      }
      lines.push(`H1 = ${awg.H1}`, `H2 = ${awg.H2}`, `H3 = ${awg.H3}`, `H4 = ${awg.H4}`);
      if (awg.I1) lines.push(`I1 = ${awg.I1}`);
      if (awg.I2) lines.push(`I2 = ${awg.I2}`);
      if (awg.I3) lines.push(`I3 = ${awg.I3}`);
      if (awg.I4) lines.push(`I4 = ${awg.I4}`);
      if (awg.I5) lines.push(`I5 = ${awg.I5}`);
      if (awg.protocolVersion === '3.x') {
        const cpa = awg.contentPaddingAddition;
        const hasCpa =
          typeof cpa === 'number'
            ? cpa > 0
            : typeof cpa === 'string' && cpa.trim().length > 0 && cpa.trim() !== '0';
        if (hasCpa) {
          lines.push(`ContentPaddingAddition = ${String(cpa).trim()}`);
        }
        if (awg.randomTrailers) lines.push('RandomTrailers = true');
        if (awg.disableCookies) lines.push('DisableCookies = true');
      }
    }
    lines.push(
      '',
      '[Peer]',
      `PublicKey = ${active.publicKey}`,
      'PresharedKey = <client-preshared-key>',
      `AllowedIPs = ${effectiveAllowed}`,
      `Endpoint = ${publicHost}:${listenPort}`,
      ...(persistentKeepalive > 0 ? [`PersistentKeepalive = ${persistentKeepalive}`] : []),
    );
    return lines.join('\n');
  }, [active, allowedIps, awg, dns1, dns2, ipv6Enabled, listenPort, mtu, ovpn, persistentKeepalive, publicHost]);

  const handleCopyPreview = async () => {
    if (!liveConfPreview) return;
    await navigator.clipboard.writeText(liveConfPreview);
    setCopiedConf(true);
    setTimeout(() => setCopiedConf(false), 1600);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-white tracking-tight">
            {t.title}
          </h1>
          <p className="text-sm text-slate-400 mt-1">{t.subtitle}</p>
        </div>

        <button
          type="button"
          onClick={() => setShowDeployModal(true)}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>{t.addContainer}</span>
        </button>
      </div>

      {/* Container Selector Strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {containers.map((c) => {
          const isSelected = active?.id === c.id;
          return (
            <div
              key={c.id}
              onClick={() => onSelectId(c.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') onSelectId(c.id);
              }}
              className={`rounded-xl p-4 border text-left transition-colors cursor-pointer ${
                isSelected
                  ? 'bg-[#121C2E] border-cyan-500/60 shadow-[inset_0_1px_0_rgba(34,211,238,0.12)]'
                  : 'obsidian-panel hover:border-white/20'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="font-display text-base font-semibold text-white truncate">
                  {protocolLabel(c.type)}
                </div>
                <span
                  className={`text-xs font-medium shrink-0 ${
                    c.status === 'running' ? 'text-emerald-400' : 'text-red-400'
                  }`}
                >
                  {c.status === 'running'
                    ? lang === 'ru'
                      ? 'Активен'
                      : 'Running'
                    : lang === 'ru'
                      ? 'Остановлен'
                      : 'Stopped'}
                </span>
              </div>

              <div className="mt-1.5 font-mono tabular-nums text-xs text-slate-400 truncate">
                {c.name} · {c.transport.toUpperCase()}/{c.listenPort} · rev #{c.configRevision}
              </div>

              <div className="mt-3 pt-3 border-t border-white/[0.07] flex items-center justify-between text-xs">
                <span className="font-mono text-slate-500 truncate">{c.subnet}</span>
                <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => onToggleContainer(c)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#070A10] border border-white/10 hover:border-white/20 text-slate-200 transition-colors"
                  >
                    <Power className="w-3 h-3" />
                    <span>{c.status === 'running' ? t.stop : t.start}</span>
                  </button>
                  {containers.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onDeleteContainer(c.id)}
                      title={t.remove}
                      className="p-1 rounded-md text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Editor Panel */}
      {active && (
        <form
          onSubmit={handleSave}
          className="obsidian-panel rounded-xl p-6 space-y-6"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/[0.07]">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-cyan-400 font-mono">
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{active.image}</span>
              </div>
              <h2 className="font-display text-lg font-semibold text-white mt-1">
                {protocolLabel(active.type)} · {active.name}
              </h2>
              {active.publicKey && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
                  <span className="truncate max-w-xs sm:max-w-md">
                    PublicKey: <span className="text-slate-300">{active.publicKey}</span>
                  </span>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(active.publicKey);
                      setCopiedPubKey(true);
                      setTimeout(() => setCopiedPubKey(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 transition-colors shrink-0"
                  >
                    {copiedPubKey ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedPubKey ? translations[lang].share.copied : translations[lang].share.copy}</span>
                  </button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {active.type === 'amnezia-awg' && awg && hasS1S2Collision && (
                <button
                  type="button"
                  onClick={handleFixInvariant}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-xs font-medium text-amber-200 transition-colors whitespace-nowrap"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  <span>{t.fixInvariantBtn}</span>
                </button>
              )}
              {active.type === 'amnezia-awg' && awg && (
                <button
                  type="button"
                  onClick={() => onRotateAwg(active.id, awg.protocolVersion)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <Shuffle className="w-3.5 h-3.5 text-cyan-400" />
                  <span>{t.rotateAwg}</span>
                </button>
              )}
            </div>
          </div>

          {validationError && (
            <div className="px-4 py-3 rounded-lg bg-red-500/10 border border-red-500/30 text-sm text-red-300">
              {validationError}
            </div>
          )}

          {/* Core Network, Keepalive, IPv6 Leak Guard & Split-Tunneling */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-medium text-slate-300">{t.routingTitle}</h3>
              <span
                className={`text-xs font-mono ${
                  fragmentationSafe ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {fragmentationSafe ? t.fragFit : t.fragWarn}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  {t.listenPort}
                </label>
                <input
                  type="number"
                  value={listenPort}
                  onChange={(e) => setListenPort(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs text-slate-400">{t.mtu}</label>
                  <button
                    type="button"
                    onClick={handleAutoMtu}
                    className="text-[11px] font-mono text-cyan-400 hover:text-cyan-300"
                  >
                    {t.mtuCalcBtn}
                  </button>
                </div>
                <input
                  type="number"
                  value={mtu}
                  onChange={(e) => setMtu(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  {t.dnsPresetLabel}
                </label>
                <select
                  value={dnsPreset}
                  onChange={(e) => handleDnsPreset(e.target.value as DnsPreset)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
                >
                  <option value="cloudflare">Cloudflare (1.1.1.1)</option>
                  <option value="adguard">AdGuard AdBlock (94.140.14.14)</option>
                  <option value="quad9">Quad9 Security (9.9.9.9)</option>
                  <option value="custom">Custom DNS</option>
                </select>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1.5">
                  {t.splitModeLabel}
                </label>
                <select
                  value={splitTunnelMode}
                  onChange={(e) => handleSplitMode(e.target.value as SplitTunnelMode)}
                  className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
                >
                  <option value="all">{t.splitAll}</option>
                  <option value="bypass-lan">{t.splitBypassLan}</option>
                  <option value="custom">{t.splitCustom}</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">{t.dns1}</label>
                <input
                  type="text"
                  value={dns1}
                  onChange={(e) => {
                    setDnsPreset('custom');
                    setDns1(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">{t.dns2}</label>
                <input
                  type="text"
                  value={dns2}
                  onChange={(e) => {
                    setDnsPreset('custom');
                    setDns2(e.target.value);
                  }}
                  className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs text-slate-400">{t.keepaliveLabel}</label>
                  <span className="font-mono tabular-nums text-xs text-cyan-300">
                    {persistentKeepalive}s
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={120}
                  value={persistentKeepalive}
                  onChange={(e) => setPersistentKeepalive(Number(e.target.value))}
                  className="w-full accent-cyan-400 cursor-pointer mt-2"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1.5">{t.ipv6Label}</label>
                <button
                  type="button"
                  onClick={() => setIpv6Enabled((prev) => !prev)}
                  aria-pressed={ipv6Enabled}
                  className={`w-full px-3 py-2 rounded-lg border text-xs font-medium text-left transition-colors truncate ${
                    ipv6Enabled
                      ? 'bg-cyan-500/10 border-cyan-500/35 text-cyan-200'
                      : 'bg-[#090D16] border-slate-800 text-slate-300'
                  }`}
                >
                  {ipv6Enabled ? t.ipv6On : t.ipv6Off}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">{t.allowedIpsLabel}</label>
              <input
                type="text"
                value={allowedIps}
                onChange={(e) => {
                  setSplitTunnelMode('custom');
                  setAllowedIps(e.target.value);
                }}
                className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          {/* AmneziaWG Obfuscation Studio + Packet Visualizer */}
          {active.type === 'amnezia-awg' && awg && (
            <div className="space-y-6 pt-4 border-t border-slate-800/80">
              {/* Live On-Wire Packet Sequence Visualizer */}
              <div className="p-4 rounded-xl bg-[#090D16] border border-slate-800 space-y-3">
                <div>
                  <h3 className="font-display text-sm font-semibold text-white">
                    {t.visualizerTitle}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">{t.visualizerSub}</p>
                </div>

                <div className="space-y-2.5 text-xs font-mono">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-slate-500 font-sans w-64 shrink-0">{t.wgClassicLabel}</span>
                    <span className="px-2.5 py-1 rounded bg-red-500/10 border border-red-500/30 text-red-300">
                      Init [0x01 00 00 00] · 148 B
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-600" />
                    <span className="px-2.5 py-1 rounded bg-red-500/10 border border-red-500/30 text-red-300">
                      Data [0x04 00 00 00] · Static Header
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-cyan-300 font-sans w-64 shrink-0">{t.awgLiveLabel}</span>
                    {cpsCount > 0 && (
                      <>
                        <span className="px-2.5 py-1 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-200">
                          {t.cpsStep} ×{cpsCount} (TLS/QUIC)
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-600" />
                      </>
                    )}
                    <span className="px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-slate-200">
                      {t.junkStep} ×{awg.Jc} ({awg.Jmin}–{awg.Jmax} B)
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-600" />
                    <span className="px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-200">
                      {t.initStep} H1 · {148 + awg.S1} B
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-600" />
                    <span className="px-2.5 py-1 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-200">
                      {t.dataStep} H4 · +{awg.S4} B pad
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    {t.awgVersion}
                  </label>
                  <div className="inline-flex p-1 bg-[#090D16] border border-slate-800 rounded-lg gap-1">
                    {(['1.5', '2.0', '3.x'] as const).map((ver) => (
                      <button
                        key={ver}
                        type="button"
                        onClick={() => setAwg({ ...awg, protocolVersion: ver })}
                        className={`px-3 py-1 rounded-md text-xs font-mono font-medium transition-colors ${
                          awg.protocolVersion === ver
                            ? 'bg-cyan-500/20 text-cyan-300'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        AWG {ver}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-xs font-medium text-slate-300 mb-1.5">{t.presets}</div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => applyPreset('standard')}
                      className="px-3 py-1.5 rounded-lg bg-[#090D16] border border-slate-800 hover:border-cyan-500/50 text-xs text-slate-200 transition-colors"
                    >
                      {t.presetStandard}
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPreset('strict')}
                      className="px-3 py-1.5 rounded-lg bg-[#090D16] border border-slate-800 hover:border-cyan-500/50 text-xs text-slate-200 transition-colors"
                    >
                      {t.presetStrict}
                    </button>
                    <button
                      type="button"
                      onClick={() => applyPreset('mobile')}
                      className="px-3 py-1.5 rounded-lg bg-[#090D16] border border-slate-800 hover:border-cyan-500/50 text-xs text-slate-200 transition-colors"
                    >
                      {t.presetMobile}
                    </button>
                  </div>
                </div>
              </div>

              <div>
                <h3 className="text-xs font-medium text-slate-300 mb-3">{t.junkTitle}</h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                  {(['Jc', 'Jmin', 'Jmax', 'S1', 'S2', 'S3', 'S4'] as const).map((field) => {
                    const [min, max] = JUNK_SLIDER_BOUNDS[field];
                    return (
                      <div key={field} className="space-y-1.5">
                        <label className="block text-[11px] font-mono text-slate-400">
                          {field}
                        </label>
                        <input
                          type="number"
                          value={awg[field]}
                          onChange={(e) => setAwg({ ...awg, [field]: Number(e.target.value) })}
                          className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
                        />
                        <input
                          type="range"
                          min={min}
                          max={max}
                          value={Math.max(min, Math.min(max, awg[field]))}
                          onChange={(e) => setAwg({ ...awg, [field]: Number(e.target.value) })}
                          aria-label={`${field} slider`}
                          className="w-full accent-cyan-400 cursor-pointer"
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

              <div>
                <h3 className="text-xs font-medium text-slate-300 mb-3">{t.headersTitle}</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {(['H1', 'H2', 'H3', 'H4'] as const).map((field) => (
                    <div key={field}>
                      <label className="block text-[11px] font-mono text-slate-400 mb-1">
                        {field}
                      </label>
                      <input
                        type="text"
                        value={awg[field]}
                        onChange={(e) => setAwg({ ...awg, [field]: e.target.value })}
                        className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-xs font-mono text-white focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <h3 className="text-xs font-medium text-slate-300">{t.cpsTitle}</h3>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-slate-500 mr-1">{t.cpsTemplatesLabel}:</span>
                    {(
                      [
                        ['tls', t.cpsTls],
                        ['quic', t.cpsQuic],
                        ['http', t.cpsHttp],
                        ['dns', t.cpsDns],
                        ['clear', t.cpsClear],
                      ] as const
                    ).map(([kind, label]) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => applyCpsTemplate(kind)}
                        className="px-2.5 py-1 rounded-md bg-[#090D16] border border-slate-800 hover:border-cyan-500/50 text-[11px] text-slate-300 hover:text-white transition-colors"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {(['I1', 'I2', 'I3', 'I4', 'I5'] as const).map((field) => (
                    <div key={field}>
                      <label className="block text-[11px] font-mono text-slate-400 mb-1">
                        {field}
                      </label>
                      <input
                        type="text"
                        value={awg[field]}
                        onChange={(e) => setAwg({ ...awg, [field]: e.target.value })}
                        placeholder="<b 0x16030100a8><t><r 32>"
                        className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-xs font-mono text-white placeholder-slate-600 focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {awg.protocolVersion === '3.x' && (
                <div className="space-y-3 pt-2 border-t border-slate-800/80">
                  <h3 className="text-xs font-medium text-slate-300">
                    {lang === 'ru'
                      ? 'Защита транспорта AmneziaWG 3.1'
                      : 'AmneziaWG 3.1 Transport Protection'}
                  </h3>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
                    <div>
                      <label className="block text-[11px] font-mono text-slate-400 mb-1">
                        {lang === 'ru'
                          ? 'ContentPaddingAddition (0–65535 или min-max)'
                          : 'ContentPaddingAddition (0–65535 or min-max)'}
                      </label>
                      <input
                        type="text"
                        value={awg.contentPaddingAddition ?? 0}
                        placeholder="0 или 16-32"
                        onChange={(e) => {
                          const raw = e.target.value;
                          const trimmed = raw.trim();
                          if (/^\d+$/.test(trimmed)) {
                            setAwg({ ...awg, contentPaddingAddition: Number(trimmed) });
                          } else {
                            setAwg({ ...awg, contentPaddingAddition: raw });
                          }
                        }}
                        className="w-full px-3 py-2 rounded-lg bg-[#070A10] border border-white/10 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-400"
                      />
                    </div>

                    <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer pt-4">
                      <input
                        type="checkbox"
                        checked={Boolean(awg.randomTrailers)}
                        onChange={(e) => setAwg({ ...awg, randomTrailers: e.target.checked })}
                        className="w-4 h-4 accent-cyan-400 rounded"
                      />
                      <span className="font-mono">RandomTrailers</span>
                    </label>

                    <label className="flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer pt-4">
                      <input
                        type="checkbox"
                        checked={Boolean(awg.disableCookies)}
                        onChange={(e) => setAwg({ ...awg, disableCookies: e.target.checked })}
                        className="w-4 h-4 accent-cyan-400 rounded"
                      />
                      <span className="font-mono">DisableCookies</span>
                    </label>
                  </div>

                  <div className="p-3.5 rounded-lg bg-[#090D16] border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                        <KeyRound className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                        <span>HeaderProtectionKey (AWG 3.1)</span>
                        <span
                          className={`font-mono text-[11px] font-semibold ${
                            active.awgHeaderProtectionKeyConfigured
                              ? 'text-emerald-400'
                              : 'text-slate-500'
                          }`}
                        >
                          {active.awgHeaderProtectionKeyConfigured
                            ? lang === 'ru'
                              ? '· Активен (HPK1 AES-GCM)'
                              : '· Provisioned (HPK1 AES-GCM)'
                            : lang === 'ru'
                              ? '· Не выпущен'
                              : '· Not provisioned'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400">
                        {lang === 'ru'
                          ? 'Одноразовый выпуск: защищает заголовки пакетов и требует S1..S4 ≥ 12 (откат на AWG 1.5/2.0 блокируется).'
                          : 'One-time provisioning: protects packet headers and enforces S1..S4 ≥ 12 (downgrade below AWG 3.x locked).'}
                      </p>
                    </div>

                    {!active.awgHeaderProtectionKeyConfigured && (
                      <button
                        type="button"
                        disabled={provisioningHpk}
                        onClick={async () => {
                          setProvisioningHpk(true);
                          try {
                            await onProvisionHpk(active.id);
                          } finally {
                            setProvisioningHpk(false);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 text-xs font-semibold text-cyan-200 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>
                          {provisioningHpk
                            ? '...'
                            : lang === 'ru'
                              ? 'Выпустить HPK'
                              : 'Provision HPK'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* OpenVPN / Cloak Editor */}
          {(active.type === 'openvpn' || active.type === 'openvpn-cloak') && ovpn && (
            <div className="space-y-4 pt-4 border-t border-slate-800/80">
              <h3 className="text-xs font-medium text-slate-300">{t.cloakTitle}</h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">{t.cipher}</label>
                  <select
                    value={ovpn.cipher}
                    onChange={(e) =>
                      setOvpn({
                        ...ovpn,
                        cipher: e.target.value as 'AES-256-GCM' | 'CHACHA20-POLY1305',
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
                  >
                    <option value="AES-256-GCM">AES-256-GCM</option>
                    <option value="CHACHA20-POLY1305">CHACHA20-POLY1305</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">{t.cloakSni}</label>
                  <input
                    type="text"
                    value={ovpn.cloakServerName}
                    onChange={(e) => setOvpn({ ...ovpn, cloakServerName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>

                <div>
                  <label className="block text-xs text-slate-400 mb-1.5">{t.cloakPort}</label>
                  <input
                    type="number"
                    value={ovpn.cloakPort}
                    onChange={(e) => setOvpn({ ...ovpn, cloakPort: Number(e.target.value) })}
                    className="w-full px-3 py-2 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Live Client Profile Preview (.conf) */}
          <div className="rounded-xl bg-[#090D16] border border-slate-800 overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setShowLivePreview((prev) => !prev)}
                className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 hover:text-white"
              >
                <FileCode2 className="w-3.5 h-3.5 text-cyan-400" />
                <span>{t.liveConfTitle}</span>
              </button>

              <button
                type="button"
                onClick={handleCopyPreview}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 transition-colors"
              >
                {copiedConf ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedConf ? translations[lang].share.copied : t.copyConf}</span>
              </button>
            </div>
            {showLivePreview && (
              <pre className="p-4 text-xs font-mono text-slate-300 overflow-x-auto max-h-64 leading-relaxed">
                {liveConfPreview}
              </pre>
            )}
          </div>

          {/* Live Docker Runtime & Logs Inspection */}
          <div className="rounded-xl obsidian-subpanel overflow-hidden">
            <div className="px-4 py-3 border-b border-white/[0.07] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="inline-flex items-center gap-2 font-medium text-slate-200">
                  <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                  <span>
                    {lang === 'ru' ? 'Live-состояние Docker и логи' : 'Live Docker Runtime & Logs'}
                  </span>
                </span>
                {runtimeStatus && (
                  <span className="inline-flex flex-wrap items-center gap-2.5 font-mono tabular-nums text-[11px] text-slate-400">
                    <span className={runtimeStatus.dockerRunning ? 'text-emerald-300' : 'text-slate-400'}>
                      {runtimeStatus.dockerRunning
                        ? 'Running'
                        : runtimeStatus.runtimeMode === 'sandbox'
                          ? 'Sandbox'
                          : runtimeStatus.dockerExists
                            ? 'Stopped'
                            : 'Not created'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>UDP/{runtimeStatus.boundUdpPort ?? active.listenPort}</span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Peers: {runtimeStatus.loadedPeersCount} · Handshakes:{' '}
                      {runtimeStatus.activeHandshakesCount}
                    </span>
                    {(runtimeStatus.unmatchedPeersCount ?? 0) > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-300 font-semibold">
                          {lang === 'ru'
                            ? `Рассинхрон пиров: ${runtimeStatus.unmatchedPeersCount}`
                            : `Unmatched peers: ${runtimeStatus.unmatchedPeersCount}`}
                        </span>
                      </>
                    )}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    setReconciling(true);
                    try {
                      const updated = await onReconcileContainer(active.id);
                      if (updated) setRuntimeStatus(updated);
                    } finally {
                      setReconciling(false);
                    }
                  }}
                  disabled={reconciling || loadingRuntime}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/30 text-xs font-medium text-cyan-200 transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <Wrench className={`w-3 h-3 ${reconciling ? 'animate-spin' : ''}`} />
                  <span>{lang === 'ru' ? 'Согласовать wg0' : 'Reconcile wg0'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void fetchRuntimeStatus(active.id)}
                  disabled={loadingRuntime}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-200 transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingRuntime ? 'animate-spin' : ''}`} />
                  <span>{lang === 'ru' ? 'Обновить' : 'Refresh'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowRuntimeLogs((prev) => !prev)}
                  className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 transition-colors whitespace-nowrap"
                >
                  {showRuntimeLogs
                    ? lang === 'ru'
                      ? 'Скрыть логи'
                      : 'Hide logs'
                    : lang === 'ru'
                      ? 'Логи (25)'
                      : 'Logs (25)'}
                </button>
              </div>
            </div>

            {showRuntimeLogs && (
              <pre className="p-4 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-56 leading-relaxed">
                {runtimeStatus && runtimeStatus.recentLogs.length > 0
                  ? runtimeStatus.recentLogs.join('\n')
                  : lang === 'ru'
                    ? 'Логов контейнера пока нет (в sandbox или контейнер ещё не запущен).'
                    : 'No container logs yet (sandbox mode or container not started).'}
              </pre>
            )}
          </div>

          {wasmSanitized && (
            <div className="p-4 rounded-xl bg-[#090D16] border border-slate-800 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-medium">
                  {wasmSanitized.valid ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="text-emerald-300">{t.wasmSanitizerOk}</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                      <span className="text-amber-300">{t.wasmSanitizerErr}</span>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-mono tabular-nums text-[11px] text-slate-400">
                    {wasmSanitized.engine}
                    {wasmSanitized.offMainThread ? ' (worker)' : ''} · +{wasmSanitized.overheadBytes} B · DPI:{' '}
                    {wasmSanitized.resistanceTier} · {wasmSanitized.executionUs} μs
                  </span>
                  <button
                    type="button"
                    onClick={handleNormalizeLocal}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-cyan-200 transition-colors whitespace-nowrap"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
                    <span>{t.wasmFixCidrs}</span>
                  </button>
                </div>
              </div>

              {wasmSanitized.errors.length > 0 && (
                <ul className="space-y-1 text-xs text-amber-300/90 font-mono pl-6 list-disc">
                  {wasmSanitized.errors.map((errMsg, idx) => (
                    <li key={`${idx}-${errMsg}`}>{errMsg}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="pt-4 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <p className="text-xs text-slate-400">{t.invariantNote}</p>
            <button
              type="submit"
              disabled={saving || (wasmSanitized !== null && !wasmSanitized.valid)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-slate-950 text-xs font-semibold transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Save className="w-4 h-4" />
              <span>{saving ? '...' : t.saveApply}</span>
            </button>
          </div>
        </form>
      )}

      {/* Deploy New Container Modal */}
      {showDeployModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-xs">
          <div className="w-full max-w-md bg-[#121A2B] border border-slate-800 rounded-xl p-6">
            <div className="flex items-center justify-between mb-5">
              <h2 className="font-display text-lg font-semibold text-white">{t.newProtoModal}</h2>
              <button
                type="button"
                onClick={() => setShowDeployModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleDeploy} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Protocol
                </label>
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value as ProtocolType)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
                >
                  <option value="amnezia-awg">AmneziaWG (amneziavpn/amnezia-wg)</option>
                  <option value="wireguard">WireGuard (amneziavpn/amnezia-wireguard)</option>
                  <option value="openvpn-cloak">OpenVPN + Cloak (amneziavpn/amnezia-openvpn-cloak)</option>
                  <option value="openvpn">OpenVPN Standard (amneziavpn/amnezia-openvpn)</option>
                </select>
              </div>

              {newType === 'amnezia-awg' && (
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    {t.awgVersion}
                  </label>
                  <select
                    value={newAwgVer}
                    onChange={(e) => setNewAwgVer(e.target.value as '1.5' | '2.0' | '3.x')}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm text-white focus:outline-none focus:border-cyan-500"
                  >
                    <option value="3.x">AmneziaWG 3.x (Latest CPS + S3/S4)</option>
                    <option value="2.0">AmneziaWG 2.0 (Range Headers)</option>
                    <option value="1.5">AmneziaWG 1.5 (Legacy Compatible)</option>
                  </select>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    {t.listenPort}
                  </label>
                  <input
                    type="number"
                    value={newPort}
                    onChange={(e) => setNewPort(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono tabular-nums text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    {lang === 'ru' ? 'Подсеть (CIDR)' : 'Subnet (CIDR)'}
                  </label>
                  <input
                    type="text"
                    value={newSubnet}
                    onChange={(e) => setNewSubnet(e.target.value)}
                    placeholder="10.8.20.0/24"
                    className="w-full px-3.5 py-2.5 rounded-lg bg-[#090D16] border border-slate-800 text-sm font-mono text-white placeholder-slate-600 focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowDeployModal(false)}
                  className="px-4 py-2 rounded-lg text-xs font-medium text-slate-300 bg-slate-800 hover:bg-slate-700"
                >
                  {translations[lang].clients.cancel}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950"
                >
                  {t.addContainer}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
