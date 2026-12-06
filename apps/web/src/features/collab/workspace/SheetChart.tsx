import { useRef, useState, type MouseEvent, type ReactNode, type Ref } from 'react';
import {
  PALETTE,
  formatTick,
  formatValue,
  isRound,
  niceTicks,
  resolvedLook,
  spanTicks,
  stackLayout,
  type ChartData,
  type ChartLook,
} from './sheetChartData';

/**
 * A spreadsheet chart drawn as SVG, with Excel's chart types (clustered,
 * stacked and 100% stacked column, bar and area; line with or without
 * markers; pie and doughnut; scatter with or without lines) and chart
 * elements (title, axis titles, legend in four positions, data labels,
 * gridlines, axes). Every colour and font is an attribute on the SVG itself,
 * so the same picture downloads, copies and prints as it shows. Hovering a
 * mark shows its value; line and area charts show all series at the hovered
 * point. Double-clicking a title asks to edit it (onEditText).
 */

const TEXT = '#191919';
const TEXT2 = '#666666';
const GRID = '#e5e7eb';
const AXIS = '#9ca3af';
const SURFACE = '#ffffff';
const FONT = 'Arial, Helvetica, sans-serif';
const GAP = 2;

export type ChartText = 'title' | 'xTitle' | 'yTitle';

interface Tip {
  x: number;
  y: number;
  title: string;
  rows: Array<{ color?: string; name: string; value: string }>;
}

/** Approximate width of 11 px text. */
const tw = (s: string) => s.length * 6.2;
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(1, n - 1))}…` : s);
/** Text inside a filled mark: white, except dark on the yellow slot (palette rule). */
const inkOn = (fill: string) => (fill === PALETTE[3] ? '#0b0b0b' : '#ffffff');

/** A bar with 4 px rounded corners on its data end only (the baseline end stays square). */
function barPath(
  x: number,
  y: number,
  w: number,
  h: number,
  end: 'top' | 'bottom' | 'right' | 'left' | 'none',
): string {
  const r = end === 'none' ? 0 : Math.max(0, Math.min(4, w / 2, h / 2));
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
    default:
      return `M${x},${y}H${R}V${B}H${x}Z`;
  }
}

interface LegendItem {
  name: string;
  color: string;
}
interface PlacedLegend {
  items: Array<LegendItem & { x: number; y: number }>;
  /** Space the legend takes on its side. */
  size: number;
}

/** Rows of legend entries, each row centred, wrapping to the chart width. */
function legendRows(items: LegendItem[], width: number, top: number): PlacedLegend {
  const rows: Array<Array<LegendItem & { w: number }>> = [[]];
  let used = 0;
  for (const it of items) {
    const name = cut(it.name, 28);
    const w = 16 + tw(name) + 14;
    if (used + w > width - 16 && rows[rows.length - 1]!.length) {
      rows.push([]);
      used = 0;
    }
    rows[rows.length - 1]!.push({ ...it, name, w });
    used += w;
  }
  const placed: PlacedLegend['items'] = [];
  rows.forEach((row, k) => {
    const total = row.reduce((t, it) => t + it.w, 0) - 14;
    let x = Math.max(8, (width - total) / 2);
    for (const it of row) {
      placed.push({ name: it.name, color: it.color, x, y: top + k * 16 });
      x += it.w;
    }
  });
  return { items: placed, size: items.length ? rows.length * 16 + 6 : 0 };
}

/** A column of legend entries at the left or right edge, vertically centred. */
function legendColumn(
  items: LegendItem[],
  width: number,
  top: number,
  bottom: number,
  side: 'left' | 'right',
): PlacedLegend {
  const maxW = Math.max(60, width * 0.35);
  const chars = Math.max(4, Math.floor((maxW - 26) / 6.2));
  const named = items.map((it) => ({ ...it, name: cut(it.name, chars) }));
  const w = Math.min(maxW, Math.max(...named.map((it) => tw(it.name))) + 26);
  const fits = Math.max(1, Math.floor((bottom - top) / 16));
  const shown = named.slice(0, fits);
  const y0 = top + Math.max(0, (bottom - top - shown.length * 16) / 2);
  const x = side === 'left' ? 8 : width - w + 4;
  return {
    items: shown.map((it, k) => ({ ...it, x, y: y0 + k * 16 })),
    size: w + 6,
  };
}

export function SheetChart({
  look,
  data,
  width,
  height,
  svgRef,
  interactive = true,
  onEditText,
}: {
  look: ChartLook;
  data: ChartData;
  width: number;
  height: number;
  svgRef?: Ref<SVGSVGElement>;
  /** Tooltips on hover (off for gallery thumbnails). */
  interactive?: boolean;
  /** Double-click on the chart title or an axis title. */
  onEditText?: (part: ChartText) => void;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const [cross, setCross] = useState<number | null>(null);
  const type = look.type;
  const el = resolvedLook(look, data);

  const show = (e: MouseEvent, t: Omit<Tip, 'x' | 'y'>) => {
    if (!interactive) return;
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
  const round = isRound(type);
  const colorOf = (j: number) => PALETTE[j % PALETTE.length]!;

  // Title.
  const titleText = el.showTitle ? look.title || 'Chart Title' : '';
  const titleH = titleText ? 28 : 8;

  // Legend.
  const legendItems: LegendItem[] = round
    ? data.categories.map((name, i) => ({ name, color: colorOf(i) }))
    : series.map((s, i) => ({ name: s.name, color: colorOf(i) }));
  const legendOn = el.legend !== 'none' && legendItems.length > 0 && !empty;
  let legend: PlacedLegend = { items: [], size: 0 };
  let top = titleH + 4;
  let bottomEdge = height - 6;
  let leftEdge = 0;
  let rightEdge = width;
  if (legendOn) {
    if (el.legend === 'top') {
      legend = legendRows(legendItems, width, top);
      top += legend.size;
    } else if (el.legend === 'bottom') {
      // Placed after measuring; reserve its height first.
      const probe = legendRows(legendItems, width, 0);
      bottomEdge -= probe.size;
      legend = legendRows(legendItems, width, bottomEdge + 4);
    } else {
      legend = legendColumn(
        legendItems,
        width,
        top,
        bottomEdge,
        el.legend === 'left' ? 'left' : 'right',
      );
      if (el.legend === 'left') leftEdge += legend.size;
      else rightEdge -= legend.size;
    }
  }

  // Axis titles take a line each.
  const xTitleH = el.xTitle !== null ? 18 : 0;
  const yTitleW = el.yTitle !== null ? 18 : 0;
  const plotTop = top + 6;

  let body: ReactNode = null;
  let axisTitlePos: { x: { x: number; y: number }; y: { x: number; y: number } } | null = null;

  const valueLabel = (v: number) => formatTick(v);

  if (!empty && (type === 'column' || type === 'line' || type === 'area')) {
    const stacked = type !== 'line' && el.variant !== 'clustered';
    const percent = el.variant === 'percent' && type !== 'line';
    const stacks = stacked ? stackLayout(series, n, el.variant) : null;
    let lo = 0;
    let hi = 0;
    if (stacks) {
      for (const row of stacks)
        for (const seg of row) {
          if (!seg) continue;
          lo = Math.min(lo, seg.from, seg.to);
          hi = Math.max(hi, seg.from, seg.to);
        }
    } else {
      const vals = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
      lo = Math.min(...vals);
      hi = Math.max(...vals);
    }
    const ticks = percent
      ? lo < 0
        ? [-100, -50, 0, 50, 100]
        : [0, 20, 40, 60, 80, 100]
      : niceTicks(lo, hi);
    const tickText = (t: number) => (percent ? `${t}%` : formatTick(t));
    const y0 = ticks[0]!;
    const y1 = ticks[ticks.length - 1]!;
    // Lines with four or fewer series and no legend beside them carry their names at the end.
    const endLabels =
      type === 'line' && series.length >= 2 && series.length <= 4 && el.legend !== 'right';
    const right =
      (endLabels ? Math.min(90, Math.max(...series.map((s) => tw(cut(s.name, 14))))) + 14 : 14) +
      (width - rightEdge);
    const left =
      leftEdge + yTitleW + (el.axes ? Math.max(...ticks.map((t) => tw(tickText(t)))) + 14 : 10);
    const bottom = (el.axes ? 22 : 8) + xTitleH;
    const plotW = Math.max(10, width - left - right);
    const plotH = Math.max(10, bottomEdge - plotTop - bottom);
    const ys = (v: number) => plotTop + plotH - ((v - y0) / (y1 - y0 || 1)) * plotH;
    const base = ys(Math.max(y0, Math.min(0, y1)));
    const band = plotW / n;
    const px = (i: number) =>
      type === 'column'
        ? left + band * (i + 0.5)
        : left + (n === 1 ? plotW / 2 : (i * plotW) / (n - 1));
    const labelW = Math.min(80, Math.max(...data.categories.map((c) => tw(cut(c, 12))))) + 8;
    const step = type === 'column' ? band : n > 1 ? plotW / (n - 1) : plotW;
    const every = Math.max(1, Math.ceil(labelW / step));
    axisTitlePos = {
      x: { x: left + plotW / 2, y: plotTop + plotH + bottom - 4 },
      y: { x: leftEdge + 12, y: plotTop + plotH / 2 },
    };

    const grid = (
      <g>
        {ticks.map((t) => (
          <g key={t}>
            {(el.gridlines || t === 0) && (
              <line
                x1={left}
                x2={left + plotW}
                y1={ys(t)}
                y2={ys(t)}
                stroke={t === 0 ? AXIS : GRID}
                strokeWidth={1}
              />
            )}
            {el.axes && (
              <text x={left - 6} y={ys(t) + 4} textAnchor="end" fontSize={11} fill={TEXT2}>
                {tickText(t)}
              </text>
            )}
          </g>
        ))}
        {el.axes &&
          data.categories.map((c, i) =>
            i % every === 0 ? (
              <text
                key={i}
                x={px(i)}
                y={plotTop + plotH + 16}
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
      const barW = stacked ? inner : Math.max(1, (inner - GAP * (k - 1)) / k);
      body = (
        <g>
          {grid}
          {data.categories.map((cat, i) =>
            series.map((s, j) => {
              const v = s.values[i];
              const seg = stacks?.[j]?.[i] ?? null;
              const x = left + band * i + (band - inner) / 2 + (stacked ? 0 : j * (barW + GAP));
              const tipRows = [{ color: colorOf(j), name: s.name, value: formatValue(v ?? null) }];
              let mark: ReactNode = null;
              let label: ReactNode = null;
              if (seg && seg.to !== seg.from) {
                // Segments are separated by a 2 px gap; only the outermost gets rounded ends.
                const yTop = ys(Math.max(seg.from, seg.to));
                const yBot = ys(Math.min(seg.from, seg.to));
                const outer =
                  seg.to >= 0
                    ? !series.some((_, jj) => jj > j && (stacks![jj]![i]?.to ?? 0) > 0)
                    : !series.some((_, jj) => jj > j && (stacks![jj]![i]?.to ?? 0) < 0);
                const h = Math.max(0, yBot - yTop - (seg.from !== 0 ? GAP : 0));
                const yy = seg.to >= 0 ? yTop : yTop + (seg.from !== 0 ? GAP : 0);
                mark = (
                  <path
                    d={barPath(x, yy, barW, h, outer ? (seg.to >= 0 ? 'top' : 'bottom') : 'none')}
                    fill={colorOf(j)}
                  />
                );
                if (el.dataLabels && h >= 14)
                  label = (
                    <text
                      x={x + barW / 2}
                      y={yy + h / 2 + 4}
                      textAnchor="middle"
                      fontSize={10}
                      fill={inkOn(colorOf(j))}
                      pointerEvents="none"
                    >
                      {valueLabel(v ?? 0)}
                    </text>
                  );
              } else if (!stacked && v !== null && v !== undefined && v !== 0) {
                mark = (
                  <path
                    d={
                      v > 0
                        ? barPath(x, ys(v), barW, base - ys(v), 'top')
                        : barPath(x, base, barW, ys(v) - base, 'bottom')
                    }
                    fill={colorOf(j)}
                  />
                );
                if (el.dataLabels)
                  label = (
                    <text
                      x={x + barW / 2}
                      y={v > 0 ? ys(v) - 4 : ys(v) + 12}
                      textAnchor="middle"
                      fontSize={10}
                      fill={TEXT}
                      pointerEvents="none"
                    >
                      {valueLabel(v)}
                    </text>
                  );
              }
              return (
                <g key={`${i}-${j}`}>
                  {mark}
                  {label}
                  <rect
                    x={x - GAP / 2}
                    y={plotTop}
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
      // Line and area.
      const markers = type === 'line' && (look.markers ?? n <= 40);
      const yOf = (j: number, i: number): number | null => {
        if (stacks) {
          const seg = stacks[j]?.[i];
          return seg ? seg.to : null;
        }
        const v = series[j]!.values[i];
        return v === null || v === undefined ? null : v;
      };
      const paths = series.map((_, j) => {
        const parts: string[] = [];
        let open = false;
        for (let i = 0; i < n; i++) {
          const v = yOf(j, i);
          if (v === null) {
            open = false;
            continue;
          }
          parts.push(`${open ? 'L' : 'M'}${px(i)},${ys(v)}`);
          open = true;
        }
        return parts.join('');
      });
      // Area fill: down to the series below (stacked) or the zero line.
      const areaPath = (j: number) => {
        const pts: string[] = [];
        const back: string[] = [];
        for (let i = 0; i < n; i++) {
          const v = yOf(j, i);
          const from = stacks ? (stacks[j]?.[i]?.from ?? null) : 0;
          if (v === null || from === null) continue;
          pts.push(`${px(i)},${ys(v)}`);
          back.unshift(`${px(i)},${ys(from)}`);
        }
        return pts.length ? `M${pts.join('L')}L${back.join('L')}Z` : '';
      };
      body = (
        <g>
          {grid}
          {type === 'area' &&
            series.map((_, j) => (
              <path
                key={`a${j}`}
                d={areaPath(j)}
                fill={colorOf(j)}
                fillOpacity={stacks ? 1 : 0.75}
                stroke={SURFACE}
                strokeWidth={stacks ? 1 : 0}
              />
            ))}
          {cross !== null && (
            <line
              x1={px(cross)}
              x2={px(cross)}
              y1={plotTop}
              y2={plotTop + plotH}
              stroke={AXIS}
              strokeWidth={1}
            />
          )}
          {series.map((s, j) => {
            let last = -1;
            for (let i = 0; i < n; i++) if (yOf(j, i) !== null) last = i;
            return (
              <g key={j}>
                {type === 'line' && (
                  <path
                    d={paths[j]}
                    fill="none"
                    stroke={colorOf(j)}
                    strokeWidth={2}
                    strokeLinejoin="round"
                  />
                )}
                {s.values.map((v, i) => {
                  const y = yOf(j, i);
                  if (y === null) return null;
                  return (
                    <g key={i}>
                      {(markers || i === cross) && (
                        <circle
                          cx={px(i)}
                          cy={ys(y)}
                          r={4}
                          fill={colorOf(j)}
                          stroke={SURFACE}
                          strokeWidth={2}
                        />
                      )}
                      {el.dataLabels && n <= 60 && (
                        <text
                          x={px(i)}
                          y={ys(y) - 8}
                          textAnchor="middle"
                          fontSize={10}
                          fill={TEXT}
                          pointerEvents="none"
                        >
                          {valueLabel(v ?? 0)}
                        </text>
                      )}
                    </g>
                  );
                })}
                {endLabels && last >= 0 && (
                  <text x={px(last) + 8} y={ys(yOf(j, last)!) + 4} fontSize={11} fill={TEXT}>
                    {cut(s.name, 14)}
                  </text>
                )}
              </g>
            );
          })}
          <rect
            x={left - step / 2}
            y={plotTop}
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
              if (interactive) setCross(i);
              show(e, {
                title: data.categories[i] ?? '',
                rows: series.map((s, j) => ({
                  color: colorOf(j),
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
    const stacked = el.variant !== 'clustered';
    const percent = el.variant === 'percent';
    const stacks = stacked ? stackLayout(series, n, el.variant) : null;
    let lo = 0;
    let hi = 0;
    if (stacks) {
      for (const row of stacks)
        for (const seg of row) {
          if (!seg) continue;
          lo = Math.min(lo, seg.from, seg.to);
          hi = Math.max(hi, seg.from, seg.to);
        }
    } else {
      const vals = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
      lo = Math.min(...vals);
      hi = Math.max(...vals);
    }
    const ticks = percent
      ? lo < 0
        ? [-100, -50, 0, 50, 100]
        : [0, 25, 50, 75, 100]
      : niceTicks(lo, hi, 4);
    const tickText = (t: number) => (percent ? `${t}%` : formatTick(t));
    const x0 = ticks[0]!;
    const x1 = ticks[ticks.length - 1]!;
    const left =
      leftEdge +
      yTitleW +
      (el.axes ? Math.min(110, Math.max(...data.categories.map((c) => tw(cut(c, 16))))) + 12 : 10);
    const right = 16 + (width - rightEdge);
    const bottom = (el.axes ? 22 : 8) + xTitleH;
    const plotW = Math.max(10, width - left - right);
    const plotH = Math.max(10, bottomEdge - plotTop - bottom);
    const xs = (v: number) => left + ((v - x0) / (x1 - x0 || 1)) * plotW;
    const base = xs(Math.max(x0, Math.min(0, x1)));
    const band = plotH / n;
    const k = series.length;
    const inner = band * (n === 1 ? 0.5 : 0.75);
    const barH = stacked ? inner : Math.max(1, (inner - GAP * (k - 1)) / k);
    const every = Math.max(1, Math.ceil(14 / band));
    axisTitlePos = {
      x: { x: left + plotW / 2, y: plotTop + plotH + bottom - 4 },
      y: { x: leftEdge + 12, y: plotTop + plotH / 2 },
    };
    body = (
      <g>
        {ticks.map((t) => (
          <g key={t}>
            {(el.gridlines || t === 0) && (
              <line
                x1={xs(t)}
                x2={xs(t)}
                y1={plotTop}
                y2={plotTop + plotH}
                stroke={t === 0 ? AXIS : GRID}
                strokeWidth={1}
              />
            )}
            {el.axes && (
              <text
                x={xs(t)}
                y={plotTop + plotH + 16}
                textAnchor="middle"
                fontSize={11}
                fill={TEXT2}
              >
                {tickText(t)}
              </text>
            )}
          </g>
        ))}
        {data.categories.map((cat, i) => (
          <g key={i}>
            {el.axes && i % every === 0 && (
              <text
                x={left - 6}
                y={plotTop + band * (i + 0.5) + 4}
                textAnchor="end"
                fontSize={11}
                fill={TEXT2}
              >
                {cut(cat, 16)}
              </text>
            )}
            {series.map((s, j) => {
              const v = s.values[i];
              const seg = stacks?.[j]?.[i] ?? null;
              const y = plotTop + band * i + (band - inner) / 2 + (stacked ? 0 : j * (barH + GAP));
              let mark: ReactNode = null;
              let label: ReactNode = null;
              if (seg && seg.to !== seg.from) {
                const xl = xs(Math.min(seg.from, seg.to));
                const xr = xs(Math.max(seg.from, seg.to));
                const outer =
                  seg.to >= 0
                    ? !series.some((_, jj) => jj > j && (stacks![jj]![i]?.to ?? 0) > 0)
                    : !series.some((_, jj) => jj > j && (stacks![jj]![i]?.to ?? 0) < 0);
                const w = Math.max(0, xr - xl - (seg.from !== 0 ? GAP : 0));
                const xx = seg.to >= 0 ? xl + (seg.from !== 0 ? GAP : 0) : xl;
                mark = (
                  <path
                    d={barPath(xx, y, w, barH, outer ? (seg.to >= 0 ? 'right' : 'left') : 'none')}
                    fill={colorOf(j)}
                  />
                );
                if (el.dataLabels && w >= 26)
                  label = (
                    <text
                      x={xx + w / 2}
                      y={y + barH / 2 + 4}
                      textAnchor="middle"
                      fontSize={10}
                      fill={inkOn(colorOf(j))}
                      pointerEvents="none"
                    >
                      {valueLabel(v ?? 0)}
                    </text>
                  );
              } else if (!stacked && v !== null && v !== undefined && v !== 0) {
                mark = (
                  <path
                    d={
                      v > 0
                        ? barPath(base, y, xs(v) - base, barH, 'right')
                        : barPath(xs(v), y, base - xs(v), barH, 'left')
                    }
                    fill={colorOf(j)}
                  />
                );
                if (el.dataLabels)
                  label = (
                    <text
                      x={v > 0 ? xs(v) + 4 : xs(v) - 4}
                      y={y + barH / 2 + 4}
                      textAnchor={v > 0 ? 'start' : 'end'}
                      fontSize={10}
                      fill={TEXT}
                      pointerEvents="none"
                    >
                      {valueLabel(v)}
                    </text>
                  );
              }
              return (
                <g key={j}>
                  {mark}
                  {label}
                  <rect
                    x={left}
                    y={y - GAP / 2}
                    width={plotW}
                    height={barH + GAP}
                    fill="transparent"
                    onMouseMove={(e) =>
                      show(e, {
                        title: cat,
                        rows: [{ color: colorOf(j), name: s.name, value: formatValue(v ?? null) }],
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
      const left =
        leftEdge + yTitleW + (el.axes ? Math.max(...yt.map((t) => tw(formatTick(t)))) + 14 : 10);
      const right = 16 + (width - rightEdge);
      const bottom = (el.axes ? 22 : 8) + xTitleH;
      const plotW = Math.max(10, width - left - right);
      const plotH = Math.max(10, bottomEdge - plotTop - bottom);
      const sx = (v: number) => left + ((v - xt[0]!) / (xt[xt.length - 1]! - xt[0]! || 1)) * plotW;
      const sy = (v: number) =>
        plotTop + plotH - ((v - yt[0]!) / (yt[yt.length - 1]! - yt[0]! || 1)) * plotH;
      axisTitlePos = {
        x: { x: left + plotW / 2, y: plotTop + plotH + bottom - 4 },
        y: { x: leftEdge + 12, y: plotTop + plotH / 2 },
      };
      body = (
        <g>
          {yt.map((t) => (
            <g key={`y${t}`}>
              {el.gridlines && (
                <line
                  x1={left}
                  x2={left + plotW}
                  y1={sy(t)}
                  y2={sy(t)}
                  stroke={GRID}
                  strokeWidth={1}
                />
              )}
              {el.axes && (
                <text x={left - 6} y={sy(t) + 4} textAnchor="end" fontSize={11} fill={TEXT2}>
                  {formatTick(t)}
                </text>
              )}
            </g>
          ))}
          {el.axes &&
            xt.map((t) => (
              <text
                key={`x${t}`}
                x={sx(t)}
                y={plotTop + plotH + 16}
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
            y1={plotTop + plotH}
            y2={plotTop + plotH}
            stroke={AXIS}
            strokeWidth={1}
          />
          {look.lines &&
            series.map((s, j) => {
              const pts = s.values
                .map((v, i) => {
                  const x = data.xs?.[i];
                  return v === null || x === null || x === undefined ? null : `${sx(x)},${sy(v)}`;
                })
                .filter(Boolean);
              return pts.length > 1 ? (
                <path
                  key={`l${j}`}
                  d={`M${pts.join('L')}`}
                  fill="none"
                  stroke={colorOf(j)}
                  strokeWidth={2}
                  strokeLinejoin="round"
                />
              ) : null;
            })}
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
                    fill={colorOf(j)}
                    stroke={SURFACE}
                    strokeWidth={2}
                  />
                  {el.dataLabels && (
                    <text
                      x={sx(x) + 7}
                      y={sy(v) - 6}
                      fontSize={10}
                      fill={TEXT}
                      pointerEvents="none"
                    >
                      {valueLabel(v)}
                    </text>
                  )}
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
                          { color: colorOf(j), name: 'y', value: formatValue(v) },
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

  if (!empty && round) {
    const values = series[0]!.values.map((v) => v ?? 0);
    const total = values.reduce((a, b) => a + b, 0);
    const areaW = rightEdge - leftEdge;
    const plotH = bottomEdge - plotTop - 4;
    const r = Math.max(10, Math.min(areaW - 24, plotH) / 2 - (el.dataLabels ? 20 : 6));
    const inner = type === 'doughnut' ? r * 0.55 : 0;
    const cx = leftEdge + areaW / 2;
    const cy = plotTop + plotH / 2;
    let a = -Math.PI / 2;
    const p = (ang: number, rad: number) =>
      `${cx + rad * Math.cos(ang)},${cy + rad * Math.sin(ang)}`;
    body = (
      <g>
        {values.map((v, i) => {
          const sweep = total ? (v / total) * Math.PI * 2 : 0;
          const a0 = a;
          const a1 = a + sweep;
          a = a1;
          const mid = (a0 + a1) / 2;
          const big = sweep > Math.PI ? 1 : 0;
          let d: string;
          if (sweep >= Math.PI * 2 - 1e-9) {
            d = `M${cx - r},${cy}A${r},${r} 0 1 1 ${cx + r},${cy}A${r},${r} 0 1 1 ${cx - r},${cy}Z`;
            if (inner)
              d += `M${cx - inner},${cy}A${inner},${inner} 0 1 0 ${cx + inner},${cy}A${inner},${inner} 0 1 0 ${cx - inner},${cy}Z`;
          } else if (inner) {
            d = `M${p(a0, r)}A${r},${r} 0 ${big} 1 ${p(a1, r)}L${p(a1, inner)}A${inner},${inner} 0 ${big} 0 ${p(a0, inner)}Z`;
          } else {
            d = `M${cx},${cy}L${p(a0, r)}A${r},${r} 0 ${big} 1 ${p(a1, r)}Z`;
          }
          const pct = total ? (v / total) * 100 : 0;
          const lx = cx + (r + 12) * Math.cos(mid);
          const ly = cy + (r + 12) * Math.sin(mid);
          return (
            <g key={i}>
              <path
                d={d}
                fill={colorOf(i)}
                fillRule="evenodd"
                stroke={SURFACE}
                strokeWidth={GAP}
                onMouseMove={(e) =>
                  show(e, {
                    title: data.categories[i] ?? '',
                    rows: [
                      {
                        color: colorOf(i),
                        name: series[0]!.name,
                        value: `${formatValue(v)} (${pct.toFixed(1)}%)`,
                      },
                    ],
                  })
                }
                onMouseLeave={hide}
              />
              {el.dataLabels && sweep > 0.25 && (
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

  const editable = (part: ChartText) =>
    onEditText
      ? {
          onDoubleClick: (e: MouseEvent) => {
            e.stopPropagation();
            onEditText(part);
          },
          style: { cursor: 'text' },
        }
      : {};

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
        aria-label={`${titleText || 'Chart'} (${type} chart)`}
        data-testid="collab-sheet-chart-svg"
        data-chart-type={type}
        data-variant={el.variant}
        data-legend={legendOn ? el.legend : 'none'}
        data-labels={el.dataLabels ? '1' : '0'}
        data-series={series.map((s) => s.name).join('|')}
      >
        <rect width={width} height={height} fill={SURFACE} />
        {titleText && (
          <text
            x={width / 2}
            y={20}
            textAnchor="middle"
            fontSize={14}
            fill={TEXT}
            data-part="title"
            {...editable('title')}
          >
            {cut(titleText, Math.floor((width - 24) / 8))}
          </text>
        )}
        {legend.items.map((it, i) => (
          <g key={i}>
            <rect x={it.x} y={it.y + 1} width={10} height={10} rx={2} fill={it.color} />
            <text x={it.x + 15} y={it.y + 10} fontSize={11} fill={TEXT}>
              {it.name}
            </text>
          </g>
        ))}
        {body}
        {axisTitlePos && el.xTitle !== null && (
          <text
            x={axisTitlePos.x.x}
            y={axisTitlePos.x.y}
            textAnchor="middle"
            fontSize={11}
            fill={TEXT}
            data-part="xTitle"
            {...editable('xTitle')}
          >
            {cut(el.xTitle || 'Axis Title', 40)}
          </text>
        )}
        {axisTitlePos && el.yTitle !== null && (
          <text
            x={axisTitlePos.y.x}
            y={axisTitlePos.y.y}
            textAnchor="middle"
            fontSize={11}
            fill={TEXT}
            transform={`rotate(-90 ${axisTitlePos.y.x} ${axisTitlePos.y.y})`}
            data-part="yTitle"
            {...editable('yTitle')}
          >
            {cut(el.yTitle || 'Axis Title', 40)}
          </text>
        )}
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
            left: Math.max(0, Math.min(tip.x + 12, width - 150)),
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
