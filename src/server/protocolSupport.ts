import type { ProtocolType } from '../shared/types.ts';

export type RuntimeMode = 'docker' | 'sandbox';

const LIVE_DOCKER_PROTOCOLS = new Set<ProtocolType>(['amnezia-awg', 'wireguard']);

export function getLiveRuntimeUnsupportedMessage(
  runtimeMode: RuntimeMode,
  protocol: ProtocolType,
): string | null {
  if (runtimeMode !== 'docker' || LIVE_DOCKER_PROTOCOLS.has(protocol)) {
    return null;
  }

  return `${protocol} is not available in the live Docker runtime yet. Live deployment currently supports AmneziaWG and WireGuard; OpenVPN/Cloak remains preview-only until its server PKI and runtime lifecycle are implemented.`;
}
