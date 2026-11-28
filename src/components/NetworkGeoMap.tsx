import { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { Globe2, RotateCcw, Trash2, Radio } from 'lucide-react';
import { feature } from 'topojson-client';
import countries110m from 'world-atlas/countries-110m.json';
import { translations, type Lang } from '../i18n/translations.ts';
import { formatBytes, formatRelativeDate, protocolLabel } from '../lib/format.ts';
import type { GatewayGeo, GeoOriginRecord } from '../shared/types.ts';

interface NetworkGeoMapProps {
  lang: Lang;
  origins: GeoOriginRecord[];
  gateway: GatewayGeo | null;
  canTestSub: boolean;
  testingSub: boolean;
  clearing: boolean;
  onTestSubPoll: () => void;
  onClearOrigins: () => void;
}

function sourceColor(source: GeoOriginRecord['metadataSource']): string {
  switch (source) {
    case 'edge-geo':
      return '#06B6D4';
    case 'ip-prefix':
      return '#38BDF8';
    case 'accept-language':
      return '#F59E0B';
    case 'direct-socket':
      return '#94A3B8';
  }
}

function buildGreatCirclePoints(
  from: [number, number],
  to: [number, number],
  steps = 28,
): Array<[number, number]> {
  const interp = d3.geoInterpolate(from, to);
  const coords: Array<[number, number]> = [];
  for (let i = 0; i <= steps; i++) {
    coords.push(interp(i / steps));
  }
  return coords;
}

export function NetworkGeoMap({
  lang,
  origins,
  gateway,
  canTestSub,
  testingSub,
  clearing,
  onTestSubPoll,
  onClearOrigins,
}: NetworkGeoMapProps) {
  const t = translations[lang].overview;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomBehaviorRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);

  const [filterMode, setFilterMode] = useState<'all' | 'sub'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [zoomScale, setZoomScale] = useState(1);

  const filteredOrigins = useMemo(() => {
    if (filterMode === 'sub') {
      return origins.filter((o) => o.clientNames.length > 0 || o.protocols.length > 0);
    }
    return origins;
  }, [filterMode, origins]);

  const activeOrigin = useMemo(() => {
    if (selectedId) {
      const found = filteredOrigins.find((o) => o.id === selectedId);
      if (found) return found;
    }
    return filteredOrigins[0] || null;
  }, [filteredOrigins, selectedId]);

  const totalRequests = useMemo(
    () => filteredOrigins.reduce((acc, o) => acc + o.requestCount, 0),
    [filteredOrigins],
  );

  const worldFeatures = useMemo(() => {
    const topo = countries110m as unknown as Parameters<typeof feature>[0] & {
      objects: { countries: Parameters<typeof feature>[1] };
    };
    return feature(topo, topo.objects.countries);
  }, []);

  const sourceLabel = (source: GeoOriginRecord['metadataSource']) => {
    switch (source) {
      case 'edge-geo':
        return t.geoSourceEdge;
      case 'ip-prefix':
        return t.geoSourceIp;
      case 'accept-language':
        return t.geoSourceLang;
      case 'direct-socket':
        return t.geoSourceSocket;
    }
  };

  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const width = 920;
    const height = 430;
    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const projection = d3
      .geoNaturalEarth1()
      .fitExtent(
        [
          [14, 14],
          [width - 14, height - 14],
        ],
        { type: 'Sphere' },
      );

    const pathGen = d3.geoPath(projection);
    const viewport = svg.append('g').attr('class', 'geo-viewport');

    // Ocean sphere backdrop
    viewport
      .append('path')
      .datum({ type: 'Sphere' } as d3.GeoPermissibleObjects)
      .attr('d', (d) => pathGen(d) || '')
      .attr('fill', '#070B13')
      .attr('stroke', 'rgba(148, 163, 184, 0.16)')
      .attr('stroke-width', 1);

    // Subtle lat/lon graticule
    viewport
      .append('path')
      .datum(d3.geoGraticule10())
      .attr('d', (d) => pathGen(d) || '')
      .attr('fill', 'none')
      .attr('stroke', 'rgba(148, 163, 184, 0.06)')
      .attr('stroke-width', 0.75);

    // Highlighted country names from active request origins
    const activeCountryNames = new Set(
      filteredOrigins.map((o) => o.countryName.toLowerCase()),
    );

    const countriesGroup = viewport.append('g').attr('class', 'geo-countries');
    const featureList =
      'features' in worldFeatures && Array.isArray(worldFeatures.features)
        ? worldFeatures.features
        : [];

    countriesGroup
      .selectAll('path')
      .data(featureList)
      .enter()
      .append('path')
      .attr('d', (d) => pathGen(d as d3.GeoPermissibleObjects) || '')
      .attr('fill', (d) => {
        const props = (d as { properties?: { name?: string } }).properties;
        const name = props?.name?.toLowerCase() || '';
        const isHit =
          activeCountryNames.has(name) ||
          (name === 'united states of america' && activeCountryNames.has('united states')) ||
          (name === 'united arab emirates' && activeCountryNames.has('uae'));
        return isHit ? 'rgba(6, 182, 212, 0.16)' : '#131D31';
      })
      .attr('stroke', 'rgba(148, 163, 184, 0.16)')
      .attr('stroke-width', 0.6);

    const gwPoint: [number, number] | null = gateway ? [gateway.lon, gateway.lat] : null;
    const gwProjected = gwPoint ? projection(gwPoint) : null;

    // Geodesic traffic arcs from client origins to VPN gateway
    const arcsGroup = viewport.append('g').attr('class', 'geo-arcs');
    const arcElements: Array<{ el: SVGPathElement; color: string; weight: number }> = [];

    const maxWeight = Math.max(
      1,
      ...filteredOrigins.map((o) => o.requestCount + Math.round(o.trafficBytes / 1024 ** 3)),
    );
    const arcWidthScale = d3.scaleSqrt<number>().domain([1, maxWeight]).range([1.3, 3.2]).clamp(true);
    const nodeRadiusScale = d3
      .scaleSqrt<number>()
      .domain([1, Math.max(2, ...filteredOrigins.map((o) => o.requestCount))])
      .range([5.5, 13.5])
      .clamp(true);

    if (gwPoint) {
      filteredOrigins.forEach((origin) => {
        const dist = d3.geoDistance([origin.lon, origin.lat], gwPoint);
        if (dist < 0.02) return;
        const isSelected = activeOrigin?.id === origin.id;
        const color = sourceColor(origin.metadataSource);
        const weight = origin.requestCount + Math.round(origin.trafficBytes / 1024 ** 3);
        const lineGeo: d3.GeoPermissibleObjects = {
          type: 'LineString',
          coordinates: buildGreatCirclePoints([origin.lon, origin.lat], gwPoint),
        };
        const pathEl = arcsGroup
          .append('path')
          .datum(lineGeo)
          .attr('d', (d) => pathGen(d) || '')
          .attr('fill', 'none')
          .attr('stroke', color)
          .attr('stroke-width', isSelected ? arcWidthScale(weight) + 0.8 : arcWidthScale(weight))
          .attr('stroke-opacity', isSelected ? 0.92 : 0.45)
          .attr('stroke-linecap', 'round')
          .node();

        if (pathEl) {
          arcElements.push({ el: pathEl, color, weight });
        }
      });
    }

    // Animated geodesic traffic pulses
    const pulsesGroup = viewport.append('g').attr('class', 'geo-pulses');
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    interface PulseDot {
      el: SVGCircleElement;
      pathEl: SVGPathElement;
      offset: number;
      speed: number;
    }
    const pulses: PulseDot[] = [];

    if (!prefersReducedMotion && arcElements.length > 0) {
      arcElements.forEach((arc, idx) => {
        const circle = pulsesGroup
          .append('circle')
          .attr('r', 2.4)
          .attr('fill', arc.color)
          .attr('opacity', 0.95)
          .node() as SVGCircleElement;
        pulses.push({
          el: circle,
          pathEl: arc.el,
          offset: (idx * 0.27) % 1,
          speed: 0.00028,
        });
      });
    }

    // VPN Gateway Hub marker
    if (gateway && gwProjected) {
      const gwGroup = viewport
        .append('g')
        .attr('transform', `translate(${gwProjected[0]}, ${gwProjected[1]})`);

      gwGroup
        .append('circle')
        .attr('r', 12)
        .attr('fill', 'rgba(16, 185, 129, 0.14)')
        .attr('stroke', '#10B981')
        .attr('stroke-width', 1.2)
        .attr('stroke-dasharray', '3 2');

      gwGroup
        .append('path')
        .attr('d', 'M0,-6 L6,0 L0,6 L-6,0 Z')
        .attr('fill', '#10B981')
        .attr('stroke', '#090D16')
        .attr('stroke-width', 1.2);

      gwGroup
        .append('text')
        .attr('x', 10)
        .attr('y', -8)
        .attr('fill', '#6EE7B7')
        .attr('font-size', '10')
        .attr('font-weight', '600')
        .attr('font-family', 'JetBrains Mono, monospace')
        .text(`${t.geoGatewayLabel} · ${gateway.countryCode}`);
    }

    // Client request origin markers
    const markersGroup = viewport.append('g').attr('class', 'geo-origins');
    filteredOrigins.forEach((origin) => {
      const coords = projection([origin.lon, origin.lat]);
      if (!coords) return;
      const isSelected = activeOrigin?.id === origin.id;
      const color = sourceColor(origin.metadataSource);
      const r = nodeRadiusScale(origin.requestCount);

      const g = markersGroup
        .append('g')
        .attr('transform', `translate(${coords[0]}, ${coords[1]})`)
        .style('cursor', 'pointer')
        .on('mouseenter', () => setSelectedId(origin.id))
        .on('click', () => setSelectedId(origin.id));

      if (isSelected) {
        g.append('circle')
          .attr('r', r + 5)
          .attr('fill', 'none')
          .attr('stroke', color)
          .attr('stroke-width', 1.4)
          .attr('stroke-opacity', 0.8);
      }

      g.append('circle')
        .attr('r', r)
        .attr('fill', color)
        .attr('fill-opacity', 0.28)
        .attr('stroke', color)
        .attr('stroke-width', 1.75);

      g.append('circle').attr('r', 2.5).attr('fill', '#F8FAFC');

      if (isSelected || filteredOrigins.length <= 6) {
        g.append('text')
          .attr('x', r + 6)
          .attr('y', 3)
          .attr('fill', '#E2E8F0')
          .attr('font-size', '10')
          .attr('font-family', 'JetBrains Mono, monospace')
          .text(`${origin.city} (${origin.countryCode})`);
      }
    });

    // Zoom & pan
    const zoom = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([1, 6])
      .on('zoom', (event) => {
        viewport.attr('transform', event.transform.toString());
        setZoomScale(Number(event.transform.k.toFixed(1)));
      });

    zoomBehaviorRef.current = zoom;
    svg.call(zoom);

    let timer: d3.Timer | null = null;
    if (pulses.length > 0) {
      timer = d3.timer((elapsed) => {
        for (const p of pulses) {
          const totalLen = p.pathEl.getTotalLength();
          if (totalLen <= 0) continue;
          const pos = (p.offset + elapsed * p.speed) % 1;
          const pt = p.pathEl.getPointAtLength(pos * totalLen);
          p.el.setAttribute('cx', pt.x.toFixed(1));
          p.el.setAttribute('cy', pt.y.toFixed(1));
        }
      });
    }

    return () => {
      if (timer) timer.stop();
      svg.on('.zoom', null);
    };
  }, [activeOrigin, filteredOrigins, gateway, t.geoGatewayLabel, worldFeatures]);

  const handleResetZoom = () => {
    if (!svgRef.current || !zoomBehaviorRef.current) return;
    d3.select(svgRef.current)
      .transition()
      .duration(200)
      .call(zoomBehaviorRef.current.transform, d3.zoomIdentity);
    setZoomScale(1);
  };

  return (
    <div className="bg-[#121A2B] border border-slate-800/80 rounded-xl p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-mono text-cyan-300 tabular-nums">
            <Globe2 className="w-3.5 h-3.5 shrink-0" />
            <span>
              {t.geoOriginsCount}: {filteredOrigins.length} · {t.geoRequestsCount}: {totalRequests}
              {zoomScale > 1 ? ` · ${zoomScale}x` : ''}
            </span>
          </div>
          <h2 className="font-display text-base font-semibold text-white mt-1">
            {t.geoTitle}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">{t.geoSub}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex p-1 bg-[#090D16] border border-slate-800 rounded-lg gap-1">
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filterMode === 'all' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              {t.geoFilterAll}
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('sub')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                filterMode === 'sub' ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              {t.geoFilterSub}
            </button>
          </div>

          {canTestSub && (
            <button
              type="button"
              onClick={onTestSubPoll}
              disabled={testingSub}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-cyan-200 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Radio className={`w-3.5 h-3.5 ${testingSub ? 'animate-spin' : ''}`} />
              <span>{t.geoPingSub}</span>
            </button>
          )}

          {zoomScale > 1 && (
            <button
              type="button"
              onClick={handleResetZoom}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t.geoResetZoom}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClearOrigins}
            disabled={clearing || origins.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-300 hover:text-white transition-colors disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t.geoClearLog}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-5 items-stretch">
        <div className="xl:col-span-2 rounded-xl bg-[#090D16] border border-slate-800 overflow-hidden flex flex-col justify-between">
          <svg
            ref={svgRef}
            viewBox="0 0 920 430"
            className="w-full h-auto block cursor-grab active:cursor-grabbing"
            role="img"
            aria-label={t.geoTitle}
          />
          <div className="px-4 py-2.5 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full border border-cyan-400 bg-cyan-400/30 inline-block" />
                {t.geoLegendOrigin}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3.5 h-0.5 bg-cyan-400 inline-block" />
                {t.geoLegendFlow}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rotate-45 bg-emerald-400 inline-block" />
                {t.geoLegendGateway}
              </span>
            </div>
            {gateway && (
              <span className="font-mono tabular-nums text-slate-400 truncate">
                {gateway.city} ({gateway.lat.toFixed(2)}, {gateway.lon.toFixed(2)})
              </span>
            )}
          </div>
        </div>

        <div className="rounded-xl bg-[#090D16] border border-slate-800 p-4 flex flex-col">
          <div className="text-xs font-medium text-slate-400 pb-3 border-b border-slate-800/80">
            {t.geoSelectedOrigin}
          </div>

          {filteredOrigins.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-8 px-3">
              <div className="text-sm font-medium text-slate-200">{t.geoEmptyTitle}</div>
              <div className="text-xs text-slate-500 mt-1 max-w-xs">{t.geoEmptySub}</div>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/80 overflow-y-auto max-h-[360px] pr-1">
              {filteredOrigins.map((origin) => {
                const isSelected = activeOrigin?.id === origin.id;
                const dotColor = sourceColor(origin.metadataSource);
                return (
                  <button
                    key={origin.id}
                    type="button"
                    onClick={() => setSelectedId(origin.id)}
                    className={`w-full py-3 px-2 -mx-2 first:pt-2.5 text-left rounded-lg transition-colors ${
                      isSelected ? 'bg-slate-800/50' : 'hover:bg-slate-800/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: dotColor }}
                        />
                        <span className="text-sm font-medium text-white truncate">
                          {origin.city}, {origin.countryCode}
                        </span>
                      </div>
                      <span className="font-mono tabular-nums text-xs text-cyan-300 shrink-0">
                        {origin.requestCount} req
                      </span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-400 font-mono tabular-nums">
                      <span>{origin.maskedIp}</span>
                      <span aria-hidden="true">·</span>
                      <span>{sourceLabel(origin.metadataSource)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{origin.headerDetected}</span>
                    </div>

                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 font-mono tabular-nums">
                      <span className="truncate">
                        {origin.protocols.length > 0
                          ? origin.protocols.map((p) => protocolLabel(p)).join(', ')
                          : origin.userAgentFamily}
                        {origin.trafficBytes > 0 ? ` · ${formatBytes(origin.trafficBytes)}` : ''}
                      </span>
                      <span className="shrink-0">{formatRelativeDate(origin.lastSeenAt, lang)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
