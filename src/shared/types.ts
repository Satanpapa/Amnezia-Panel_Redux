export type ProtocolType = 'amnezia-awg' | 'wireguard' | 'openvpn' | 'openvpn-cloak';

export type AwgProtocolVersion = '1.5' | '2.0' | '3.x';

export type SplitTunnelMode = 'all' | 'bypass-lan' | 'custom';

export type DnsPreset = 'cloudflare' | 'adguard' | 'quad9' | 'custom';

export interface AwgParams {
  protocolVersion: AwgProtocolVersion;
  Jc: number;
  Jmin: number;
  Jmax: number;
  S1: number;
  S2: number;
  S3: number;
  S4: number;
  H1: string;
  H2: string;
  H3: string;
  H4: string;
  I1: string;
  I2: string;
  I3: string;
  I4: string;
  I5: string;
  contentPaddingAddition?: number | string;
  randomTrailers?: boolean;
  disableCookies?: boolean;
}

export interface OpenVpnParams {
  cipher: 'AES-256-GCM' | 'CHACHA20-POLY1305';
  tlsCryptEnabled: boolean;
  cloakEnabled: boolean;
  cloakServerName: string;
  cloakPort: number;
  cloakPublicKey: string;
  cloakPrivateKey: string;
  cloakAdminUid: string;
}

export interface ProtocolContainer {
  id: string;
  name: string;
  type: ProtocolType;
  image: string;
  installedDigest: string;
  latestDigest: string;
  installedVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  status: 'running' | 'stopped' | 'updating';
  listenPort: number;
  transport: 'udp' | 'tcp';
  subnet: string;
  dnsPreset?: DnsPreset;
  dns1: string;
  dns2: string;
  splitTunnelMode?: SplitTunnelMode;
  allowedIps?: string;
  mtu: number;
  persistentKeepalive?: number;
  ipv6Enabled?: boolean;
  publicKey: string;
  privateKey: string;
  awgHeaderProtectionKey?: string;
  awgHeaderProtectionKeyConfigured?: boolean;
  configRevision: number;
  lastUpdatedAt: string;
  awgParams?: AwgParams;
  openVpnParams?: OpenVpnParams;
}

export interface VpnClient {
  id: string;
  name: string;
  note: string;
  containerId: string;
  enabled: boolean;
  assignedIp: string;
  publicKey: string;
  privateKey: string;
  presharedKey: string;
  cloakUid?: string;
  subscriptionToken: string;
  configRevisionSynced: number;
  trafficLimitGb: number | null;
  rxBytes: number;
  txBytes: number;
  quotaExceededAt?: string | null;
  expiresAt: string | null;
  lastHandshakeAt: string | null;
  createdAt: string;
}

export interface QuotaNotification {
  id: string;
  clientId: string;
  clientName: string;
  severity: 'exceeded' | 'warning';
  usedBytes: number;
  limitBytes: number;
  message: string;
  webhookDelivered: boolean;
  webhookStatus?: string;
  acknowledged: boolean;
  createdAt: string;
}

export interface UpdateHistoryItem {
  id: string;
  type:
    | 'container_update'
    | 'config_revision'
    | 'client_sync'
    | 'dpi_auto_heal'
    | 'quota_enforced'
    | 'client_created'
    | 'client_disabled';
  target: string;
  summary: string;
  status: 'success' | 'failed';
  timestamp: string;
}

export interface TrafficPoint {
  time: string;
  rxMbps: number;
  txMbps: number;
}

export interface ProbeResult {
  target: string;
  label: string;
  port: number;
  reachable: boolean;
  latencyMs: number;
}

export interface HostPreflightReport {
  hasTunDevice: boolean;
  hasCapNetAdmin: boolean;
  ipForwardEnabled: boolean;
  dockerSocketConnected: boolean;
  vpnNodeImageReady: boolean;
  masterKeyProtected: boolean;
  masterKeyFingerprint?: string;
  masterKeySource?: 'env' | 'keyfile';
  keysEncryptedAtRest: boolean;
}

export interface NodeDiagnostics {
  agentEngine: 'rust-native' | 'node-fallback';
  cpuLoad1m: number;
  memoryUsedMb: number;
  memoryTotalMb: number;
  uptimeSeconds: number;
  kernelModuleAwg: boolean;
  kernelModuleWg: boolean;
  awgOverheadBytes: number;
  awgEstimatedExtraMs: number;
  dpiResistanceTier: 'standard' | 'high' | 'maximum';
  probes: ProbeResult[];
  preflight?: HostPreflightReport;
  checkedAt: string;
}

export interface ContainerRuntimeStatus {
  containerId: string;
  containerName: string;
  runtimeMode: 'docker' | 'sandbox';
  dockerExists: boolean;
  dockerRunning: boolean;
  image: string;
  boundUdpPort: number | null;
  loadedPeersCount: number;
  activeHandshakesCount: number;
  unmatchedPeersCount?: number;
  recentLogs: string[];
  checkedAt: string;
}

export interface PanelSettings {
  publicHost: string;
  panelBasePath: string;
  autoUpdateContainers: boolean;
  autoUpdateCron: string;
  dpiWatchdogEnabled: boolean;
  lastUpdateCheckAt: string;
  defaultDns1: string;
  defaultDns2: string;
  subRefreshHours: number;
  runtimeMode: 'docker' | 'sandbox';
  autoDisableOnQuota: boolean;
  defaultMonthlyLimitGb: number | null;
  quotaWarnPct: number;
  quotaResetDay: number;
  lastQuotaResetMonth: string;
  quotaWebhookUrl: string;
}

export type GeoMetadataSource =
  | 'edge-geo'
  | 'ip-prefix'
  | 'accept-language'
  | 'direct-socket';

export interface GeoOriginRecord {
  id: string;
  countryCode: string;
  countryName: string;
  city: string;
  lat: number;
  lon: number;
  maskedIp: string;
  metadataSource: GeoMetadataSource;
  headerDetected: string;
  requestCount: number;
  trafficBytes: number;
  clientNames: string[];
  protocols: ProtocolType[];
  userAgentFamily: string;
  lastSeenAt: string;
}

export interface GatewayGeo {
  countryCode: string;
  city: string;
  lat: number;
  lon: number;
  label: string;
}

export interface PanelDatabase {
  auth: {
    username: string;
    passwordHash: string | null;
    passwordSalt: string | null;
    claimedAt: string | null;
    sessionVersion?: number;
  };
  settings: PanelSettings;
  containers: ProtocolContainer[];
  clients: VpnClient[];
  updateHistory: UpdateHistoryItem[];
  quotaNotifications: QuotaNotification[];
  geoOrigins: GeoOriginRecord[];
  trafficSeries: TrafficPoint[];
}

export interface AuthStatusResponse {
  authenticated: boolean;
  needsClaim: boolean;
  envManaged: boolean;
  username: string;
  runtimeMode: 'docker' | 'sandbox';
}

export interface ClientExportBundle {
  clientId: string;
  clientName: string;
  protocol: ProtocolType;
  configRevision: number;
  vpnUri: string;
  subscriptionUrl: string;
  amneziaApiUrl: string;
  rawConfig: string;
  rawFileName: string;
  vpnJson: string;
  vpnFileName: string;
}
