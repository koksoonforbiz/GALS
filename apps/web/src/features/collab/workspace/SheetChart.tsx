import { useRef, useState, type MouseEvent, type ReactNode, type Ref } from 'react';
import {
  PALETTE,
  formatTick,
  formatValue,
  niceTicks,
  spanTicks,
  type ChartData,
  type ChartType,
} from './sheetChartData';

/**
 * A spreadsheet chart drawn as SVG (column, bar, line, scatter, pie). Every
 * colour and font is an attribute on the SVG itself, so the same picture
 * downloads as a PNG. Hovering a mark shows its value; line charts show all
 * series at the hovered point. Two or more series always get a legend.
 */

const TEXT = '#191919';
const TEXT2 = '#666666';
const GRID = '#e5e7eb';
const AXIS = '#9ca3af';
const SURFACE = '#ffffff';
const FONT = 'Arial, Helvetica, sans-serif';
const GAP = 2;

interface Tip {
  x: number;
  y: number;
  title: string;
  rows: Array<{ color?: string; name: string; value: string }>;
}

/** Approximate width of 11 px text. */
const tw = (s: string) => s.length * 6.2;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A bar with 4 px rounded corners on its data end only (the baseline end stays square). */
function barPath(
  x: number,
  y: number,
  w: number,
  h: number,
  end: 'top' | 'bottom' | 'right' | 'left',
): string {
  const r = Math.max(0, Math.min(4, w / 2, h / 2));
  const R = x + w;
  const B = y + h;
  switch (end) {
    case 'top':
      return `M${x},${B}V${y + r}Q${x},${y} ${x + r},${y}H${R - r}Q${R},${y} ${R},${y + r}V${B}Z`;
    case 'bottom':
      return `M${x},${y}V${B - r}Q${x},${B} ${x + r},${B}H${R - r}Q${R},${B} ${R},${B - r}V${y}Z`;
    case 'right':
      return `M${x},${y}H${R - r}Q${R},${y} ${R},${y + r}V${B - r}Q${R},${B} ${R - r},${B}H${x}Z`;
    case 'left':
      return `M${R},${y}H${x + r}Q${x},${y} ${x},${y + r}V${B - r}Q${x},${B} ${x + r},${B}H${R}Z`;
  }
}

interface LegendItem {
  name: string;
  color: string;
}
/** Legend rows that wrap to the chart width; returns the items placed and the height used. */
function layoutLegend(items: LegendItem[], width: number, top: number) {
  const placed: Array<LegendItem & { x: number; y: number }> = [];
  let x = 12;
  let y = top;
  for (const it of items) {
    const label = cut(it.name, 28);
    const w = 16 + tw(label) + 14;
    if (x + w > width - 8 && x > 12) {
      x = 12;
      y += 16;
    }
    placed.push({ ...it, name: label, x, y });
    x += w;
  }
  return { placed, height: items.length ? y - top + 16 : 0 };
}

export function SheetChart({
  type,
  title,
  data,
  width,
  height,
  svgRef,
}: {
  type: ChartType;
  title: string;
  data: ChartData;
  width: number;
  height: number;
  svgRef?: Ref<SVGSVGElement>;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [cross, setCross] = useState<number | null>(null);

  const show = (e: MouseEvent, t: Omit<Tip, 'x' | 'y'>) => {
    const box = wrap.current?.getBoundingClientRect();
    if (!box) return;
    setTip({ ...t, x: e.clientX - box.left, y: e.clientY - box.top });
  };
  const hide = () => {
    setTip(null);
    setCross(null);
  };

  const n = data.categories.length;
  const series = data.series;
  const empty = !series.length || !n;
  const titleH = title ? 26 : 8;
  const legendItems: LegendItem[] =
    type === 'pie'
      ? data.categories.map((name, i) => ({ name, color: PALETTE[i % PALETTE.length]! }))
      : series.map((s, i) => ({ name: s.name, color: PALETTE[i]! }));
  const legend = layoutLegend(legendItems.length >= 2 ? legendItems : [], width, titleH + 4);
  const top = titleH + legend.height + 12;

  let body: ReactNode = null;

  if (!empty && (type === 'column' || type === 'line')) {
    const vals = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
    const ticks = niceTicks(Math.min(...vals), Math.max(...vals));
    const y0 = ticks[0]!;
    const y1 = ticks[ticks.length - 1]!;
    // Lines with four or fewer series carry their names at the end of the line.
    const endLabels = type === 'line' && series.length >= 2 && series.length <= 4;
    const right = endLabels
      ? Math.min(90, Math.max(...series.map((s) => tw(cut(s.name, 14))))) + 14
      : 14;
    const left = Math.max(...ticks.map((t) => tw(formatTick(t)))) + 14;
    const bottom = 26;
    const plotW = Math.max(10, width - left - right);
    const plotH = Math.max(10, height - top - bottom);
    const ys = (v: number) => top + plotH - ((v - y0) / (y1 - y0)) * plotH;
    const base = ys(Math.max(y0, Math.min(0, y1)));
    const band = plotW / n;
    const px = (i: number) =>
      type === 'column'
        ? left + band * (i + 0.5)
        : left + (n === 1 ? plotW / 2 : (i * plotW) / (n - 1));
    const labelW = Math.min(80, Math.max(...data.categories.map((c) => tw(cut(c, 12))))) + 8;
    const step = type === 'column' ? band : n > 1 ? plotW / (n - 1) : plotW;
    const every = Math.max(1, Math.ceil(labelW / step));

    const grid = (
      <g>
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={left}
              x2={left + plotW}
              y1={ys(t)}
              y2={ys(t)}
              stroke={t === 0 ? AXIS : GRID}
              strokeWidth={1}
            />
            <text x={left - 6} y={ys(t) + 4} textAnchor="end" fontSize={11} fill={TEXT2}>
              {formatTick(t)}
            </text>
          </g>
        ))}
        {data.categories.map((c, i) =>
          i % every === 0 ? (
            <text
              key={i}
              x={px(i)}
              y={top + plotH + 16}
              textAnchor="middle"
              fontSize={11}
              fill={TEXT2}
            >
              {cut(c, 12)}
            </text>
          ) : null,
        )}
      </g>
    );

    if (type === 'column') {
      const k = series.length;
      const inner = band * (n === 1 ? 0.5 : 0.75);
      const barW = Math.max(1, (inner - GAP * (k - 1)) / k);
      body = (
        <g>
          {grid}
          {data.categories.map((cat, i) =>
            series.map((s, j) => {
              const v = s.values[i];
              const x = left + band * i + (band - inner) / 2 + j * (barW + GAP);
              const tipRows = [{ color: PALETTE[j], name: s.name, value: formatValue(v ?? null) }];
              return (
                <g key={`${i}-${j}`}>
                  {v !== null && v !== undefined && v !== 0 && (
                    <path
                      d={
                        v > 0
                          ? barPath(x, ys(v), barW, base - ys(v), 'top')
                          : barPath(x, base, barW, ys(v) - base, 'bottom')
                      }
                      fill={PALETTE[j]}
                    />
                  )}
                  <rect
                    x={x - GAP / 2}
                    y={top}
                    width={barW + GAP}
                    height={plotH}
                    fill="transparent"
                    onMouseMove={(e) => show(e, { title: cat, rows: tipRows })}
                    onMouseLeave={hide}
                  />
                </g>
              );
            }),
          )}
        </g>
      );
    } else {
      const markers = n <= 40;
      body = (
        <g>
          {grid}
          {cross !== null && (
            <line
              x1={px(cross)}
              x2={px(cross)}
              y1={top}
              y2={top + plotH}
              stroke={AXIS}
              strokeWidth={1}
            />
          )}
          {series.map((s, j) => {
            // Blanks break the line.
            const parts: string[] = [];
            let open = false;
            s.values.forEach((v, i) => {
              if (v === null) {
                open = false;
                return;
              }
              parts.push(`${open ? 'L' : 'M'}${px(i)},${ys(v)}`);
              open = true;
            });
            let last = -1;
            s.values.forEach((v, i) => {
              if (v !== null) last = i;
            });
            return (
              <g key={j}>
                <path
                  d={parts.join('')}
                  fill="none"
                  stroke={PALETTE[j]}
                  strokeWidth={2}
                  strokeLinejoin="round"
                />
                {s.values.map((v, i) =>
                  v !== null && (markers || i === cross) ? (
                    <circle
                      key={i}
                      cx={px(i)}
                      cy={ys(v)}
                      r={4}
                      fill={PALETTE[j]}
                      stroke={SURFACE}
                      strokeWidth={2}
                    />
                  ) : null,
                )}
                {endLabels && last >= 0 && (
                  <text x={px(last) + 8} y={ys(s.values[last]!) + 4} fontSize={11} fill={TEXT}>
                    {cut(s.name, 14)}
                  </text>
                )}
              </g>
            );
          })}
          <rect
            x={left - step / 2}
            y={top}
            width={plotW + step}
            height={plotH}
            fill="transparent"
            onMouseMove={(e) => {
              const box = (
                e.currentTarget as SVGRectElement
              ).ownerSVGElement!.getBoundingClientRect();
              const mx = ((e.clientX - box.left) / box.width) * width;
              const i =
                n === 1
                  ? 0
                  : Math.max(0, Math.min(n - 1, Math.round(((mx - left) / plotW) * (n - 1))));
              setCross(i);
              show(e, {
                title: data.categories[i] ?? '',
                rows: series.map((s, j) => ({
                  color: PALETTE[j],
                  name: s.name,
                  value: formatValue(s.values[i] ?? null),
                })),
              });
            }}
            onMouseLeave={hide}
          />
        </g>
      );
    }
  }

  if (!empty && type === 'bar') {
    const vals = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
    const ticks = niceTicks(Math.min(...vals), Math.max(...vals), 4);
    const x0 = ticks[0]!;
    const x1 = ticks[ticks.length - 1]!;
    const left = Math.min(110, Math.max(...data.categories.map((c) => tw(cut(c, 16))))) + 12;
    const right = 16;
    const bottom = 24;
    const plotW = Math.max(10, width - left - right);
    const plotH = Math.max(10, height - top - bottom);
    const xs = (v: number) => left + ((v - x0) / (x1 - x0)) * plotW;
    const base = xs(Math.max(x0, Math.min(0, x1)));
    const band = plotH / n;
    const k = series.length;
    const inner = band * (n === 1 ? 0.5 : 0.75);
    const barH = Math.max(1, (inner - GAP * (k - 1)) / k);
    const every = Math.max(1, Math.ceil(14 / band));
    body = (
      <g>
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={xs(t)}
              x2={xs(t)}
              y1={top}
              y2={top + plotH}
              stroke={t === 0 ? AXIS : GRID}
              strokeWidth={1}
            />
            <text x={xs(t)} y={top + plotH + 16} textAnchor="middle" fontSize={11} fill={TEXT2}>
              {formatTick(t)}
            </text>
          </g>
        ))}
        {data.categories.map((cat, i) => (
          <g key={i}>
            {i % every === 0 && (
              <text
                x={left - 6}
                y={top + band * (i + 0.5) + 4}
                textAnchor="end"
                fontSize={11}
                fill={TEXT2}
              >
                {cut(cat, 16)}
              </text>
            )}
            {series.map((s, j) => {
              const v = s.values[i];
              const y = top + band * i + (band - inner) / 2 + j * (barH + GAP);
              return (
                <g key={j}>
                  {v !== null && v !== undefined && v !== 0 && (
                    <path
                      d={
                        v > 0
                          ? barPath(base, y, xs(v) - base, barH, 'right')
                          : barPath(xs(v), y, base - xs(v), barH, 'left')
                      }
                      fill={PALETTE[j]}
                    />
                  )}
                  <rect
                    x={left}
                    y={y - GAP / 2}
                    width={plotW}
                    height={barH + GAP}
                    fill="transparent"
                    onMouseMove={(e) =>
                      show(e, {
                        title: cat,
                        rows: [{ color: PALETTE[j], name: s.name, value: formatValue(v ?? null) }],
                      })
                    }
                    onMouseLeave={hide}
                  />
                </g>
              );
            })}
          </g>
        ))}
      </g>
    );
  }

  if (!empty && type === 'scatter') {
    const xsVals = (data.xs ?? []).filter((v): v is number => v !== null);
    const yVals = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
    if (xsVals.length && yVals.length) {
      const xt = spanTicks(Math.min(...xsVals), Math.max(...xsVals));
      const yt = spanTicks(Math.min(...yVals), Math.max(...yVals));
      const left = Math.max(...yt.map((t) => tw(formatTick(t)))) + 14;
      const right = 16;
      const bottom = 26;
      const plotW = Math.max(10, width - left - right);
      const plotH = Math.max(10, height - top - bottom);
      const sx = (v: number) => left + ((v - xt[0]!) / (xt[xt.length - 1]! - xt[0]!)) * plotW;
      const sy = (v: number) =>
        top + plotH - ((v - yt[0]!) / (yt[yt.length - 1]! - yt[0]!)) * plotH;
      body = (
        <g>
          {yt.map((t) => (
            <g key={`y${t}`}>
              <line
                x1={left}
                x2={left + plotW}
                y1={sy(t)}
                y2={sy(t)}
                stroke={GRID}
                strokeWidth={1}
              />
              <text x={left - 6} y={sy(t) + 4} textAnchor="end" fontSize={11} fill={TEXT2}>
                {formatTick(t)}
              </text>
            </g>
          ))}
          {xt.map((t) => (
            <text
              key={`x${t}`}
              x={sx(t)}
              y={top + plotH + 16}
              textAnchor="middle"
              fontSize={11}
              fill={TEXT2}
            >
              {formatTick(t)}
            </text>
          ))}
          <line
            x1={left}
            x2={left + plotW}
            y1={top + plotH}
            y2={top + plotH}
            stroke={AXIS}
            strokeWidth={1}
          />
          {series.map((s, j) =>
            s.values.map((v, i) => {
              const x = data.xs?.[i];
              if (v === null || x === null || x === undefined) return null;
              return (
                <g key={`${j}-${i}`}>
                  <circle
                    cx={sx(x)}
                    cy={sy(v)}
                    r={4.5}
                    fill={PALETTE[j]}
                    stroke={SURFACE}
                    strokeWidth={2}
                  />
                  <circle
                    cx={sx(x)}
                    cy={sy(v)}
                    r={10}
                    fill="transparent"
                    onMouseMove={(e) =>
                      show(e, {
                        title: s.name,
                        rows: [
                          { name: 'x', value: formatValue(x) },
                          { color: PALETTE[j], name: 'y', value: formatValue(v) },
                        ],
                      })
                    }
                    onMouseLeave={hide}
                  />
                </g>
              );
            }),
          )}
        </g>
      );
    }
  }

  if (!empty && type === 'pie') {
    const values = series[0]!.values.map((v) => v ?? 0);
    const total = values.reduce((a, b) => a + b, 0);
    const plotH = height - top - 8;
    const r = Math.max(10, Math.min(width - 24, plotH) / 2 - 20);
    const cx = width / 2;
    const cy = top + plotH / 2;
    let a = -Math.PI / 2;
    body = (
      <g>
        {values.map((v, i) => {
          const sweep = total ? (v / total) * Math.PI * 2 : 0;
          const a0 = a;
          const a1 = a + sweep;
          a = a1;
          const mid = (a0 + a1) / 2;
          const p = (ang: number, rad: number) =>
            `${cx + rad * Math.cos(ang)},${cy + rad * Math.sin(ang)}`;
          const d =
            sweep >= Math.PI * 2 - 1e-9
              ? `M${cx - r},${cy}A${r},${r} 0 1 1 ${cx + r},${cy}A${r},${r} 0 1 1 ${cx - r},${cy}Z`
              : `M${cx},${cy}L${p(a0, r)}A${r},${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${p(a1, r)}Z`;
          const pct = total ? (v / total) * 100 : 0;
          const lx = cx + (r + 12) * Math.cos(mid);
          const ly = cy + (r + 12) * Math.sin(mid);
          return (
            <g key={i}>
              <path
                d={d}
                fill={PALETTE[i % PALETTE.length]}
                stroke={SURFACE}
                strokeWidth={GAP}
                onMouseMove={(e) =>
                  show(e, {
                    title: data.categories[i] ?? '',
                    rows: [
                      {
                        color: PALETTE[i % PALETTE.length],
                        name: series[0]!.name,
                        value: `${formatValue(v)} (${pct.toFixed(1)}%)`,
                      },
                    ],
                  })
                }
                onMouseLeave={hide}
              />
              {sweep > 0.25 && (
                <text
                  x={lx}
                  y={ly + 4}
                  textAnchor={
                    Math.cos(mid) > 0.2 ? 'start' : Math.cos(mid) < -0.2 ? 'end' : 'middle'
                  }
                  fontSize={11}
                  fill={TEXT2}
                >
                  {`${Math.round(pct)}%`}
                </text>
              )}
            </g>
          );
        })}
      </g>
    );
  }

  return (
    <div ref={wrap} className="relative" style={{ width, height }}>
      <svg
        ref={svgRef}
        xmlns="http://www.w3.org/2000/svg"
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        fontFamily={FONT}
        role="img"
        aria-label={`${title || 'Chart'} (${type} chart)`}
        data-testid="collab-sheet-chart-svg"
        data-chart-type={type}
        data-series={series.map((s) => s.name).join('|')}
      >
        <rect width={width} height={height} fill={SURFACE} />
        {title && (
          <text x={12} y={18} fontSize={13} fontWeight="bold" fill={TEXT}>
            {cut(title, Math.floor((width - 24) / 7.5))}
          </text>
        )}
        {legend.placed.map((it, i) => (
          <g key={i}>
            <rect x={it.x} y={it.y + 1} width={10} height={10} rx={2} fill={it.color} />
            <text x={it.x + 15} y={it.y + 10} fontSize={11} fill={TEXT}>
              {it.name}
            </text>
          </g>
        ))}
        {body}
        {empty && (
          <text x={width / 2} y={height / 2} textAnchor="middle" fontSize={12} fill={TEXT2}>
            No numbers in this range to chart.
          </text>
        )}
      </svg>
      {tip && (
        <div
          className="pointer-events-none absolute z-10 rounded border border-gray-200 bg-white px-2 py-1 text-xs shadow"
          style={{
            left: Math.min(tip.x + 12, width - 150),
            top: Math.max(0, tip.y - 12 - 18 * (tip.rows.length + 1)),
          }}
          data-testid="collab-sheet-chart-tip"
        >
          <div className="font-medium text-gray-900">{tip.title}</div>
          {tip.rows.map((r, i) => (
            <div key={i} className="flex items-center gap-1.5 text-gray-700">
              {r.color && (
                <span className="inline-block h-2 w-2 rounded-sm" style={{ background: r.color }} />
              )}
              <span>{r.name}:</span> <span className="font-medium text-gray-900">{r.value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
