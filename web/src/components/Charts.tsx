import { useEffect, useId, useMemo, useRef, useState } from 'react';

/** Categorical slots, assigned in fixed order (validated palette; see the dataviz reference). */
export const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];

const fmt = (n: number) => n.toLocaleString();

/** "Nice" axis maximum and ticks for counts. */
function niceTicks(max: number, count = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const s = Math.max(1, Math.ceil(step));
  const ticks: number[] = [];
  for (let v = 0; v <= max + s - 1 && ticks.length < 8; v += s) ticks.push(v);
  if (ticks[ticks.length - 1]! < max) ticks.push(ticks[ticks.length - 1]! + s);
  return ticks;
}

export interface LineSeries {
  key: string;
  label: string;
  values: number[];
}

/**
 * Multi-series line chart over time buckets, one shared count axis.
 * Hover (or arrow keys when focused) moves a crosshair; the tooltip lists every series at that point.
 */
export function LineChart({ labels, series, formatLabel, height = 240 }: { labels: string[]; series: LineSeries[]; formatLabel: (l: string) => string; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const ref = useRef<SVGSVGElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Draw at the real pixel width so text and strokes keep their size.
  const [W, setW] = useState(760);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && e.contentRect.width > 0 && setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [showTable]);
  const H = height;
  const pad = { l: 44, r: 16, t: 12, b: 28 };
  const max = Math.max(0, ...series.flatMap((s) => s.values));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1]!;
  const n = labels.length;
  const x = (i: number) => pad.l + (n <= 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (n - 1));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(W / 90))));

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = ref.current!.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = n <= 1 ? 0 : Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (n - 1));
    setHover(Math.min(n - 1, Math.max(0, i)));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowRight') setHover((h) => Math.min(n - 1, (h ?? -1) + 1));
    else if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? n) - 1));
    else if (e.key === 'Escape') setHover(null);
  };

  const tipLeft = hover !== null ? (x(hover) / W) * 100 : 0;

  return (
    <div className="viz">
      <div className="viz-legend">
        {series.map((s, i) => (
          <span key={s.key} className="viz-key">
            <span className="viz-swatch-line" style={{ background: SERIES[i] }} />
            {s.label}
          </span>
        ))}
        <span className="grow" />
        <button className="link-btn small" onClick={() => setShowTable(!showTable)}>
          {showTable ? 'Show chart' : 'Show as table'}
        </button>
      </div>
      {showTable ? (
        <div className="scroll-x viz-table">
          <table className="table">
            <thead>
              <tr>
                <th>Period</th>
                {series.map((s) => (
                  <th key={s.key} className="num">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {labels.map((l, i) => (
                <tr key={l}>
                  <td>{formatLabel(l)}</td>
                  {series.map((s) => (
                    <td key={s.key} className="num">
                      {fmt(s.values[i] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="viz-plot" ref={boxRef}>
          <svg
            ref={ref}
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-labelledby={titleId}
            tabIndex={0}
            onPointerMove={onMove}
            onPointerLeave={() => setHover(null)}
            onKeyDown={onKey}
            onBlur={() => setHover(null)}
          >
            <title id={titleId}>{`${series.map((s) => s.label).join(' and ')} over time`}</title>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="viz-grid" />
                <text x={pad.l - 8} y={y(t)} className="viz-axis" textAnchor="end" dominantBaseline="middle">
                  {fmt(t)}
                </text>
              </g>
            ))}
            {labels.map((l, i) =>
              (i % labelEvery === 0 && (i === n - 1 || n - 1 - i >= labelEvery * 0.75)) || i === n - 1 ? (
                <text key={l} x={x(i)} y={H - 8} className="viz-axis" textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}>
                  {formatLabel(l)}
                </text>
              ) : null,
            )}
            {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={H - pad.b} className="viz-crosshair" />}
            {series.map((s, si) => (
              <g key={s.key}>
                <polyline
                  fill="none"
                  stroke={SERIES[si]}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')}
                />
                {(n <= 1 || hover !== null) && (
                  <circle cx={x(hover ?? 0)} cy={y(s.values[hover ?? 0] ?? 0)} r={4.5} fill={SERIES[si]} stroke="#fff" strokeWidth={2} />
                )}
              </g>
            ))}
          </svg>
          {hover !== null && (
            <div className="viz-tip" style={{ left: `${tipLeft}%`, transform: `translateX(${tipLeft > 70 ? '-105%' : '5%'})` }}>
              <div className="viz-tip-title">{formatLabel(labels[hover]!)}</div>
              {series.map((s, i) => (
                <div key={s.key} className="viz-tip-row">
                  <span className="viz-swatch-line" style={{ background: SERIES[i] }} />
                  <strong>{fmt(s.values[hover] ?? 0)}</strong>
                  <span className="muted">{s.label}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Ranked horizontal bars (one measure). Labels and values are text, so it reads without hover. */
export function BarList({ items, color = SERIES[0], valueLabel, empty = 'No data for this period.' }: { items: { label: string; value: number; note?: string }[]; color?: string; valueLabel: string; empty?: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length) return <div className="muted small">{empty}</div>;
  return (
    <ul className="barlist" aria-label={valueLabel}>
      {items.map((it) => (
        <li key={it.label} title={`${it.label}: ${fmt(it.value)} ${valueLabel}${it.note ? ` · ${it.note}` : ''}`}>
          <div className="barlist-head">
            <span className="ellipsis">{it.label}</span>
            <span className="barlist-val">
              <strong>{fmt(it.value)}</strong>
              {it.note && <span className="muted small"> · {it.note}</span>}
            </span>
          </div>
          <div className="barlist-track">
            <div className="barlist-bar" style={{ width: `${(it.value / max) * 100}%`, background: color }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** One stacked bar of parts of a whole (e.g. leads by status), with a legend that carries the numbers. */
export function StackBar({ parts }: { parts: { key: string; label: string; value: number }[] }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  const [hover, setHover] = useState<string | null>(null);
  const shown = useMemo(() => parts.map((p, i) => ({ ...p, color: SERIES[i]! })), [parts]);
  return (
    <div>
      <div className="stackbar" role="img" aria-label={shown.map((p) => `${p.label} ${p.value}`).join(', ')}>
        {total === 0 ? (
          <div className="stackbar-empty" />
        ) : (
          shown
            .filter((p) => p.value > 0)
            .map((p) => (
              <div
                key={p.key}
                className={`stackbar-seg${hover && hover !== p.key ? ' dim' : ''}`}
                style={{ flexGrow: p.value, background: p.color }}
                title={`${p.label}: ${fmt(p.value)} (${Math.round((p.value / total) * 100)}%)`}
                onPointerEnter={() => setHover(p.key)}
                onPointerLeave={() => setHover(null)}
              />
            ))
        )}
      </div>
      <div className="viz-legend stack-legend">
        {shown.map((p) => (
          <span key={p.key} className="viz-key" onPointerEnter={() => setHover(p.key)} onPointerLeave={() => setHover(null)}>
            <span className="viz-swatch" style={{ background: p.color }} />
            {p.label} <strong>{fmt(p.value)}</strong>
            <span className="muted">{total ? ` ${Math.round((p.value / total) * 100)}%` : ''}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/** Headline number with the change against the comparison period. */
export function StatTile({ label, value, previous, suffix = '', hint }: { label: string; value: number; previous?: number; suffix?: string; hint?: string }) {
  let delta: React.ReactNode = null;
  if (previous !== undefined) {
    if (previous === 0) delta = value > 0 ? <span className="delta muted">new this period</span> : <span className="delta muted">no change</span>;
    else {
      // Rates change by percentage points; counts by percent.
      const d = suffix === '%' ? Math.round((value - previous) * 10) / 10 : Math.round(((value - previous) / previous) * 1000) / 10;
      delta = (
        <span className={`delta ${d > 0 ? 'up' : d < 0 ? 'down' : 'muted'}`}>
          {d > 0 ? '▲' : d < 0 ? '▼' : '■'} {Math.abs(d)}
          {suffix === '%' ? ' pts' : '%'} <span className="muted">vs previous</span>
        </span>
      );
    }
  }
  return (
    <div className="stat" title={hint}>
      <span className="stat-label">{label}</span>
      <div className="stat-value">
        {suffix === '%' ? value.toFixed(1) : fmt(value)}
        {suffix}
      </div>
      {delta}
    </div>
  );
}
