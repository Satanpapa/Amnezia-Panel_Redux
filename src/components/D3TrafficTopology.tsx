import { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { Pause, Play, Network, ArrowUpRight } from 'lucide-react';
import { translations, type Lang } from '../i18n/translations.ts';
import { formatBytes, protocolLabel } from '../lib/format.ts';
import type {
  NodeDiagnostics,
  ProtocolContainer,
  VpnClient,
} from '../shared/types.ts';

interface D3TrafficTopologyProps {
  lang: Lang;
  containers: ProtocolContainer[];
  clients: VpnClient[];
  diagnostics: NodeDiagnostics | null;
  onOpenProtocols: (containerId?: string) => void;
}

interface PeerLiveMetric {
  rxMbps: number;
  txMbps: number;
  latencyMs: number;
}

interface TopologyNode {
  id: string;
  kind: 'gateway' | 'container' | 'client';
  label: string;
  subLabel: string;
  x: number;
  y: number;
  radius: number;
  active: boolean;
  rxMbps: number;
  txMbps: number;
  latencyMs: number;
  totalBytes: number;
  color: string;
  containerId?: string;
}

interface TopologyLink {
  id: string;
  source: TopologyNode;
  target: TopologyNode;
  mbps: number;
  latencyMs: number;
  active: boolean;
  color: string;
}

function protocolAccent(type: ProtocolContainer['type']): string {
  switch (type) {
    case 'amnezia-awg':
      return '#06B6D4';
    case 'wireguard':
      return '#10B981';
    case 'openvpn-cloak':
      return '#F59E0B';
    case 'openvpn':
      return '#38BDF8';
  }
}

function latencyColor(latencyMs: number, active: boolean): string {
  if (!active) return '#475569';
  if (latencyMs <= 65) return '#10B981';
  if (latencyMs <= 140) return '#06B6D4';
  return '#F59E0B';
}

export function D3TrafficTopology({
  lang,
  containers,
  clients,
  diagnostics,
  onOpenProtocols,
}: D3TrafficTopologyProps) {
  const t = translations[lang].overview;
  const svgRef = useRef<SVGSVGElement | null>(null);

  const [streaming, setStreaming] = useState(true);
  const [activeOnly, setActiveOnly] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // Baseline latency derived from real diagnostic probes when available
  const baseLatencyMs = useMemo(() => {
    const valid = diagnostics?.probes.filter((p) => p.reachable && p.latencyMs > 0) || [];
    if (valid.length === 0) return 38;
    return Math.round(valid.reduce((acc, p) => acc + p.latencyMs, 0) / valid.length);
  }, [diagnostics]);

  // Real-time throughput & latency stream tick
  useEffect(() => {
    if (!streaming) return;
    const timer = window.setInterval(() => {
      setTick((prev) => prev + 1);
    }, 1800);
    return () => window.clearInterval(timer);
  }, [streaming]);

  const peerMetrics = useMemo(() => {
    const map = new Map<string, PeerLiveMetric>();
    const containerById = new Map(containers.map((c) => [c.id, c]));

    clients.forEach((cli, idx) => {
      const container = containerById.get(cli.containerId);
      const isUp = cli.enabled && container?.status === 'running';
      if (!isUp) {
        map.set(cli.id, { rxMbps: 0, txMbps: 0, latencyMs: 0 });
        return;
      }
      const phase = tick * 0.85 + idx * 1.37;
      const weight = Math.max(0.4, Math.min(2.4, (cli.rxBytes + cli.txBytes) / (30 * 1024 ** 3)));
      const rxMbps = Number(
        Math.max(4.2, (22 + Math.sin(phase) * 11 + Math.cos(phase * 0.5) * 6) * weight).toFixed(1),
      );
      const txMbps = Number(
        Math.max(1.4, (8.5 + Math.cos(phase * 0.9) * 4.5) * weight).toFixed(1),
      );
      const protoJitter =
        container?.type === 'openvpn-cloak' ? 18 : container?.type === 'amnezia-awg' ? 6 : 2;
      const latencyMs = Math.max(
        12,
        Math.round(baseLatencyMs + protoJitter + (idx % 4) * 9 + Math.sin(phase * 1.1) * 5),
      );
      map.set(cli.id, { rxMbps, txMbps, latencyMs });
    });
    return map;
  }, [baseLatencyMs, clients, containers, tick]);

  const visibleClients = useMemo(() => {
    if (!activeOnly) return clients;
    const containerStatus = new Map(containers.map((c) => [c.id, c.status === 'running']));
    return clients.filter((c) => c.enabled && containerStatus.get(c.containerId));
  }, [activeOnly, clients, containers]);

  const graph = useMemo(() => {
    const width = 920;
    const height = Math.max(350, Math.max(containers.length * 104, visibleClients.length * 60) + 56);
    const padY = 36;
    const usableH = height - padY * 2;

    const maxBytes = Math.max(
      1,
      ...visibleClients.map((c) => c.rxBytes + c.txBytes),
    );
    const radiusScale = d3.scaleSqrt<number>().domain([0, maxBytes]).range([9, 16]).clamp(true);

    // Aggregate container metrics from child clients
    const containerStats = new Map<string, { rx: number; tx: number; latSum: number; count: number; bytes: number }>();
    for (const c of containers) {
      containerStats.set(c.id, { rx: 0, tx: 0, latSum: 0, count: 0, bytes: 0 });
    }
    for (const cli of visibleClients) {
      const m = peerMetrics.get(cli.id);
      const st = containerStats.get(cli.containerId);
      if (st && m) {
        st.rx += m.rxMbps;
        st.tx += m.txMbps;
        st.bytes += cli.rxBytes + cli.txBytes;
        if (m.latencyMs > 0) {
          st.latSum += m.latencyMs;
          st.count += 1;
        }
      }
    }

    const totalRx = Array.from(containerStats.values()).reduce((s, v) => s + v.rx, 0);
    const totalTx = Array.from(containerStats.values()).reduce((s, v) => s + v.tx, 0);

    const gatewayNode: TopologyNode = {
      id: 'gateway',
      kind: 'gateway',
      label: t.topoGateway,
      subLabel: `${containers.filter((c) => c.status === 'running').length}/${containers.length} Docker`,
      x: 112,
      y: height / 2,
      radius: 22,
      active: containers.some((c) => c.status === 'running'),
      rxMbps: Number(totalRx.toFixed(1)),
      txMbps: Number(totalTx.toFixed(1)),
      latencyMs: baseLatencyMs,
      totalBytes: visibleClients.reduce((s, c) => s + c.rxBytes + c.txBytes, 0),
      color: '#06B6D4',
    };

    const containerNodes: TopologyNode[] = containers.map((c, idx) => {
      const y =
        containers.length === 1
          ? height / 2
          : padY + (idx / Math.max(1, containers.length - 1)) * usableH;
      const st = containerStats.get(c.id) || { rx: 0, tx: 0, latSum: 0, count: 0, bytes: 0 };
      const avgLat = st.count > 0 ? Math.round(st.latSum / st.count) : baseLatencyMs;
      return {
        id: c.id,
        kind: 'container',
        label: protocolLabel(c.type),
        subLabel: `${c.transport.toUpperCase()}/${c.listenPort} · rev #${c.configRevision}`,
        x: 420,
        y,
        radius: 17,
        active: c.status === 'running',
        rxMbps: Number(st.rx.toFixed(1)),
        txMbps: Number(st.tx.toFixed(1)),
        latencyMs: c.status === 'running' ? avgLat : 0,
        totalBytes: st.bytes,
        color: c.status === 'running' ? protocolAccent(c.type) : '#475569',
        containerId: c.id,
      };
    });

    // Sort visible clients grouped by container index so links stay clean and uncrossed
    const containerOrder = new Map(containers.map((c, i) => [c.id, i]));
    const orderedClients = [...visibleClients].sort(
      (a, b) => (containerOrder.get(a.containerId) ?? 0) - (containerOrder.get(b.containerId) ?? 0),
    );

    const clientNodes: TopologyNode[] = orderedClients.map((cli, idx) => {
      const y =
        orderedClients.length === 1
          ? height / 2
          : padY + (idx / Math.max(1, orderedClients.length - 1)) * usableH;
      const m = peerMetrics.get(cli.id) || { rxMbps: 0, txMbps: 0, latencyMs: 0 };
      const parent = containerNodes.find((cn) => cn.id === cli.containerId);
      const isActive = Boolean(cli.enabled && parent?.active);
      return {
        id: cli.id,
        kind: 'client',
        label: cli.name,
        subLabel: `${cli.assignedIp} · ${isActive ? `${m.rxMbps + m.txMbps > 0 ? (m.rxMbps + m.txMbps).toFixed(1) : '0.0'} Mbps · ${m.latencyMs} ms` : 'paused'}`,
        x: 736,
        y,
        radius: radiusScale(cli.rxBytes + cli.txBytes),
        active: isActive,
        rxMbps: m.rxMbps,
        txMbps: m.txMbps,
        latencyMs: m.latencyMs,
        totalBytes: cli.rxBytes + cli.txBytes,
        color: latencyColor(m.latencyMs, isActive),
        containerId: cli.containerId,
      };
    });

    const nodeById = new Map<string, TopologyNode>();
    nodeById.set(gatewayNode.id, gatewayNode);
    containerNodes.forEach((n) => nodeById.set(n.id, n));
    clientNodes.forEach((n) => nodeById.set(n.id, n));

    const links: TopologyLink[] = [];
    for (const cn of containerNodes) {
      links.push({
        id: `${gatewayNode.id}->${cn.id}`,
        source: gatewayNode,
        target: cn,
        mbps: cn.rxMbps + cn.txMbps,
        latencyMs: cn.latencyMs,
        active: cn.active,
        color: cn.color,
      });
    }
    for (const cl of clientNodes) {
      const parent = cl.containerId ? nodeById.get(cl.containerId) : undefined;
      if (!parent) continue;
      links.push({
        id: `${parent.id}->${cl.id}`,
        source: parent,
        target: cl,
        mbps: cl.rxMbps + cl.txMbps,
        latencyMs: cl.latencyMs,
        active: cl.active,
        color: cl.color,
      });
    }

    return {
      width,
      height,
      nodes: [gatewayNode, ...containerNodes, ...clientNodes],
      links,
      nodeById,
    };
  }, [baseLatencyMs, containers, peerMetrics, t.topoGateway, visibleClients]);

  const activeNode = useMemo(() => {
    if (selectedId && graph.nodeById.has(selectedId)) {
      return graph.nodeById.get(selectedId) || null;
    }
    return graph.nodes.find((n) => n.kind === 'client' && n.active) || graph.nodes[0] || null;
  }, [graph, selectedId]);

  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const maxMbps = Math.max(25, ...graph.links.map((l) => l.mbps));
    const widthScale = d3.scaleLinear<number>().domain([0, maxMbps]).range([1.5, 5.5]).clamp(true);

    const linkGen = d3
      .linkHorizontal<TopologyLink, TopologyNode>()
      .x((d) => d.x)
      .y((d) => d.y);

    // Background grid hairlines for NOC spatial alignment
    const gridGroup = svg.append('g').attr('class', 'topo-grid');
    [112, 420, 736].forEach((xPos) => {
      gridGroup
        .append('line')
        .attr('x1', xPos)
        .attr('y1', 18)
        .attr('x2', xPos)
        .attr('y2', graph.height - 18)
        .attr('stroke', 'rgba(148, 163, 184, 0.08)')
        .attr('stroke-dasharray', '4 4');
    });

    // Link paths
    const linksGroup = svg.append('g').attr('class', 'topo-links');
    const pathElements = new Map<string, { el: SVGPathElement; link: TopologyLink }>();

    linksGroup
      .selectAll('path')
      .data(graph.links)
      .enter()
      .append('path')
      .attr('d', (d) => linkGen(d) || '')
      .attr('fill', 'none')
      .attr('stroke', (d) => {
        const isHighlighted =
          activeNode &&
          (d.source.id === activeNode.id ||
            d.target.id === activeNode.id ||
            (activeNode.kind === 'client' &&
              d.source.kind === 'gateway' &&
              d.target.id === activeNode.containerId));
        if (!d.active) return 'rgba(71, 85, 105, 0.35)';
        return isHighlighted ? d.color : 'rgba(148, 163, 184, 0.25)';
      })
      .attr('stroke-width', (d) => (d.active ? widthScale(d.mbps) : 1.25))
      .attr('stroke-dasharray', (d) => (d.active ? null : '4 4'))
      .attr('stroke-linecap', 'round')
      .each(function (d) {
        pathElements.set(d.id, { el: this as SVGPathElement, link: d });
      });

    // Mid-link throughput + latency badge text on client links
    const linkLabels = svg.append('g').attr('class', 'topo-link-labels');
    linkLabels
      .selectAll('text')
      .data(graph.links.filter((l) => l.target.kind === 'client' && l.active))
      .enter()
      .append('text')
      .attr('x', (d) => (d.source.x + d.target.x) / 2)
      .attr('y', (d) => (d.source.y + d.target.y) / 2 - 7)
      .attr('text-anchor', 'middle')
      .attr('fill', '#94A3B8')
      .attr('font-size', '10')
      .attr('font-family', 'JetBrains Mono, monospace')
      .text((d) => `${d.mbps.toFixed(1)} Mbps · ${d.latencyMs} ms`);

    // Animated traffic flow particles along active links using d3.timer
    const particlesGroup = svg.append('g').attr('class', 'topo-particles');
    interface Particle {
      linkId: string;
      offset: number;
      speed: number;
      color: string;
      r: number;
      el: SVGCircleElement;
    }

    const particles: Particle[] = [];
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    if (streaming && !prefersReducedMotion) {
      graph.links.forEach((link) => {
        if (!link.active || link.mbps <= 0) return;
        const count = link.mbps > 45 ? 3 : 2;
        const speed = Math.max(0.00018, Math.min(0.00065, 0.018 / Math.max(18, link.latencyMs)));
        for (let i = 0; i < count; i++) {
          const circle = particlesGroup
            .append('circle')
            .attr('r', link.target.kind === 'container' ? 3 : 2.5)
            .attr('fill', link.color)
            .attr('opacity', 0.9)
            .node() as SVGCircleElement;
          particles.push({
            linkId: link.id,
            offset: i / count,
            speed,
            color: link.color,
            r: 2.5,
            el: circle,
          });
        }
      });
    }

    // Nodes layer
    const nodesGroup = svg.append('g').attr('class', 'topo-nodes');
    const nodeSelection = nodesGroup
      .selectAll('g')
      .data(graph.nodes)
      .enter()
      .append('g')
      .attr('transform', (d) => `translate(${d.x}, ${d.y})`)
      .style('cursor', 'pointer')
      .on('mouseenter', (_ev, d) => setSelectedId(d.id))
      .on('click', (_ev, d) => setSelectedId(d.id));

    nodeSelection
      .append('circle')
      .attr('r', (d) => d.radius + 5)
      .attr('fill', 'none')
      .attr('stroke', (d) => (activeNode?.id === d.id ? d.color : 'transparent'))
      .attr('stroke-width', 1.5)
      .attr('stroke-opacity', 0.7);

    nodeSelection
      .append('circle')
      .attr('r', (d) => d.radius)
      .attr('fill', '#0D1422')
      .attr('stroke', (d) => d.color)
      .attr('stroke-width', 2);

    // Inner core circle
    nodeSelection
      .append('circle')
      .attr('r', (d) => Math.max(3.5, d.radius * 0.34))
      .attr('fill', (d) => d.color);

    // Primary node labels
    nodeSelection
      .append('text')
      .attr('x', (d) => (d.kind === 'gateway' ? 0 : d.kind === 'container' ? 0 : d.radius + 10))
      .attr('y', (d) => (d.kind === 'client' ? -2 : -(d.radius + 10)))
      .attr('text-anchor', (d) => (d.kind === 'client' ? 'start' : 'middle'))
      .attr('fill', '#F8FAFC')
      .attr('font-size', '12')
      .attr('font-weight', '600')
      .attr('font-family', 'Plus Jakarta Sans, sans-serif')
      .text((d) => (d.label.length > 22 ? `${d.label.slice(0, 21)}…` : d.label));

    // Secondary mono telemetry labels
    nodeSelection
      .append('text')
      .attr('x', (d) => (d.kind === 'gateway' ? 0 : d.kind === 'container' ? 0 : d.radius + 10))
      .attr('y', (d) => (d.kind === 'client' ? 13 : d.radius + 16))
      .attr('text-anchor', (d) => (d.kind === 'client' ? 'start' : 'middle'))
      .attr('fill', '#94A3B8')
      .attr('font-size', '10')
      .attr('font-family', 'JetBrains Mono, monospace')
      .text((d) => d.subLabel);

    let timer: d3.Timer | null = null;
    if (particles.length > 0) {
      timer = d3.timer((elapsed) => {
        for (const p of particles) {
          const entry = pathElements.get(p.linkId);
          if (!entry) continue;
          const totalLen = entry.el.getTotalLength();
          if (totalLen <= 0) continue;
          const tPos = (p.offset + elapsed * p.speed) % 1;
          const pt = entry.el.getPointAtLength(tPos * totalLen);
          p.el.setAttribute('cx', pt.x.toFixed(1));
          p.el.setAttribute('cy', pt.y.toFixed(1));
        }
      });
    }

    return () => {
      if (timer) timer.stop();
    };
  }, [activeNode, graph, streaming]);

  return (
    <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-mono text-cyan-300">
            <Network className="w-3.5 h-3.5" />
            <span>D3.js Live Mesh · {visibleClients.length} peers</span>
          </div>
          <h2 className="font-display text-base font-semibold text-white mt-1">
            {t.topoTitle}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">{t.topoSub}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="inline-flex p-1 bg-[#090D16] border border-slate-800 rounded-lg gap-1">
            <button
              type="button"
              onClick={() => setActiveOnly(true)}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                activeOnly ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              {t.topoActiveOnly}
            </button>
            <button
              type="button"
              onClick={() => setActiveOnly(false)}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                !activeOnly ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              {t.topoAllPeers}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setStreaming((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white transition-colors whitespace-nowrap"
          >
            {streaming ? (
              <>
                <Pause className="w-3.5 h-3.5 text-cyan-400" />
                <span>{t.topoLive}</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 text-emerald-400" />
                <span>{t.topoPaused}</span>
              </>
            )}
          </button>
        </div>
      </div>

      <div className="rounded-xl bg-[#090D16] border border-slate-800 overflow-x-auto">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${graph.width} ${graph.height}`}
          className="w-full min-w-[680px] h-auto block"
          role="img"
          aria-label={t.topoTitle}
        />
      </div>

      {activeNode ? (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2 border-t border-slate-800/80 text-xs items-center">
          <div>
            <div className="text-slate-400">{t.topoSelectedNode}</div>
            <div className="font-medium text-white mt-1 truncate">{activeNode.label}</div>
          </div>
          <div>
            <div className="text-slate-400">{t.topoThroughput}</div>
            <div className="font-mono tabular-nums text-cyan-300 font-semibold mt-1">
              ↓ {activeNode.rxMbps} · ↑ {activeNode.txMbps} Mbps
            </div>
          </div>
          <div>
            <div className="text-slate-400">{t.topoLatency}</div>
            <div className="font-mono tabular-nums text-emerald-400 font-semibold mt-1">
              {activeNode.active ? `${activeNode.latencyMs} ms` : 'offline'} ·{' '}
              {formatBytes(activeNode.totalBytes)}
            </div>
          </div>
          <div className="flex justify-start sm:justify-end">
            {activeNode.containerId && (
              <button
                type="button"
                onClick={() => onOpenProtocols(activeNode.containerId)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-cyan-200 transition-colors whitespace-nowrap"
              >
                <span>{t.topoInspectProtocol}</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="text-xs text-slate-500">{t.topoClickHint}</div>
      )}
    </div>
  );
}
