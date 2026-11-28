export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** idx;
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function formatRelativeDate(iso: string | null, lang: 'ru' | 'en'): string {
  if (!iso) return lang === 'ru' ? 'Никогда' : 'Never';
  const ts = new Date(iso).getTime();
  const diffSec = Math.round((ts - Date.now()) / 1000);
  const absSec = Math.abs(diffSec);

  if (absSec < 60) {
    return lang === 'ru' ? 'только что' : 'just now';
  }
  if (absSec < 3600) {
    const m = Math.round(absSec / 60);
    return diffSec < 0
      ? lang === 'ru'
        ? `${m} мин назад`
        : `${m}m ago`
      : lang === 'ru'
        ? `через ${m} мин`
        : `in ${m}m`;
  }
  if (absSec < 86400) {
    const h = Math.round(absSec / 3600);
    return diffSec < 0
      ? lang === 'ru'
        ? `${h} ч назад`
        : `${h}h ago`
      : lang === 'ru'
        ? `через ${h} ч`
        : `in ${h}h`;
  }
  const d = Math.round(absSec / 86400);
  return diffSec < 0
    ? lang === 'ru'
      ? `${d} дн назад`
      : `${d}d ago`
    : lang === 'ru'
      ? `через ${d} дн`
      : `in ${d}d`;
}

export function protocolLabel(type: string): string {
  switch (type) {
    case 'amnezia-awg':
      return 'AmneziaWG';
    case 'wireguard':
      return 'WireGuard';
    case 'openvpn':
      return 'OpenVPN';
    case 'openvpn-cloak':
      return 'OpenVPN + Cloak';
    default:
      return type;
  }
}
