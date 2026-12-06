import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Sheet } from '@fortune-sheet/core';
import { SheetChart } from './SheetChart';
import {
  GALLERY,
  chartData,
  formatValue,
  galleryKey,
  insertedLook,
  isRound,
  parseA1,
  rangeToA1,
  resolvedLook,
  withType,
  type ChartData,
  type ChartLook,
  type ChartSpec,
  type GalleryItem,
  type LegendPos,
} from './sheetChartData';

/**
 * The Excel-style controls of spreadsheet charts: the Insert Chart (and
 * Change Chart Type) gallery with a live preview, the Chart Design bar shown
 * while a chart is selected, the Chart Elements menu, Select Data, and the
 * data table view.
 */

export function Notes({ data }: { data: ChartData }) {
  if (!data.dropped && !data.truncated) return null;
  return (
    <p className="mt-1 text-xs text-gray-500">
      {data.dropped > 0 &&
        `${data.dropped} more series not shown (this chart type shows up to ${data.series.length}). `}
      {data.truncated > 0 && `Only the first 500 rows are drawn.`}
    </p>
  );
}

export function DataTable({ data }: { data: ChartData }) {
  return (
    <div className="max-h-56 overflow-auto rounded border border-gray-200 bg-white">
      <table className="w-full text-xs" data-testid="collab-sheet-chart-table">
        <thead className="sticky top-0 bg-gray-50 text-gray-600">
          <tr>
            <th className="px-2 py-1 text-left font-medium">{data.xs ? 'x' : 'Label'}</th>
            {data.series.map((s) => (
              <th key={s.name} className="px-2 py-1 text-right font-medium">
                {s.name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.categories.map((c, i) => (
            <tr key={i} className="border-t border-gray-100">
              <td className="px-2 py-0.5 text-gray-700">{c}</td>
              {data.series.map((s) => (
                <td key={s.name} className="px-2 py-0.5 text-right tabular-nums text-gray-900">
                  {formatValue(s.values[i] ?? null)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Modal({
  title,
  testId,
  wide,
  onCancel,
  children,
}: {
  title: string;
  testId: string;
  wide?: boolean;
  onCancel: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('[data-autofocus], input, select, button')?.focus();
  }, []);
  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/30 p-4"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onCancel();
        }
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`flex max-h-full ${wide ? 'w-[920px]' : 'w-[560px]'} max-w-full flex-col overflow-auto rounded-lg bg-white p-4 shadow-xl`}
        data-testid={testId}
      >
        <h2 className="mb-3 text-base font-semibold text-gray-900">{title}</h2>
        {children}
      </div>
    </div>
  );
}

const GROUPS: GalleryItem['group'][] = ['Column', 'Bar', 'Line', 'Area', 'Pie', 'Scatter'];

/**
 * Insert Chart (or Change Chart Type): every chart type drawn small from the
 * selected data, a large preview of the highlighted one, and Excel's
 * recommended type marked and highlighted first. Double-click or OK inserts.
 */
export function ChartGallery({
  sheet,
  base,
  current,
  recommendedKey,
  onPick,
  onCancel,
}: {
  sheet: Sheet;
  base: Pick<ChartSpec, 'range' | 'headerRow' | 'labelCol' | 'seriesIn'>;
  /** The chart being changed (Change Chart Type); unset when inserting. */
  current?: ChartLook;
  recommendedKey: string;
  onPick: (item: GalleryItem) => void;
  onCancel: () => void;
}) {
  const [key, setKey] = useState(current ? galleryKey(current) : recommendedKey);
  const item = GALLERY.find((g) => g.key === key) ?? GALLERY[0]!;
  const dataFor = useMemo(() => {
    const memo = new Map<string, ChartData>();
    return (type: ChartLook['type']) => {
      const k = type === 'scatter' ? 'scatter' : isRound(type) ? 'round' : 'series';
      let d = memo.get(k);
      if (!d) {
        d = chartData(sheet, { ...base, type });
        memo.set(k, d);
      }
      return d;
    };
  }, [sheet, base]);
  const lookFor = (g: GalleryItem): ChartLook => {
    const d = dataFor(g.look.type);
    return current ? withType(current, g) : insertedLook(g, d);
  };
  const previewData = dataFor(item.look.type);
  const unusable = !previewData.series.length || !previewData.categories.length;
  return (
    <Modal
      title={current ? 'Change Chart Type' : 'Insert Chart'}
      testId="collab-sheet-chart-gallery"
      wide
      onCancel={onCancel}
    >
      <div className="flex gap-4">
        <div className="w-[380px] shrink-0 space-y-2 overflow-auto" style={{ maxHeight: 460 }}>
          {GROUPS.map((group) => (
            <div key={group}>
              <p className="mb-1 text-xs font-semibold text-gray-700">{group}</p>
              <div className="flex flex-wrap gap-1.5" role="listbox" aria-label={`${group} charts`}>
                {GALLERY.filter((g) => g.group === group).map((g) => (
                  <button
                    key={g.key}
                    type="button"
                    role="option"
                    aria-selected={g.key === key}
                    title={g.label}
                    aria-label={g.label}
                    data-gallery={g.key}
                    onClick={() => setKey(g.key)}
                    onDoubleClick={() => onPick(g)}
                    className={`relative rounded border p-0.5 ${g.key === key ? 'border-blue-600 ring-2 ring-blue-200' : 'border-gray-200 hover:border-gray-400'}`}
                  >
                    <SheetChart
                      look={{
                        ...lookFor(g),
                        showTitle: false,
                        legend: 'none',
                        axes: false,
                        gridlines: false,
                        dataLabels: false,
                        xTitle: null,
                        yTitle: null,
                      }}
                      data={dataFor(g.look.type)}
                      width={110}
                      height={70}
                      interactive={false}
                    />
                    {g.key === recommendedKey && !current && (
                      <span className="absolute right-0.5 top-0.5 rounded bg-blue-600 px-1 text-[9px] text-white">
                        Recommended
                      </span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <p
            className="mb-1 text-sm font-medium text-gray-900"
            data-testid="collab-sheet-gallery-name"
          >
            {item.label}
            {item.key === recommendedKey && !current ? ' (recommended for your data)' : ''}
          </p>
          <SheetChart look={lookFor(item)} data={previewData} width={480} height={300} />
          <Notes data={previewData} />
          {isRound(item.look.type) && (
            <p className="mt-1 text-xs text-gray-500">
              Pie and doughnut charts show the first series, up to 8 slices (smaller ones are
              grouped as Other). When values are close, a bar chart is easier to compare.
            </p>
          )}
          {item.look.type === 'scatter' && (
            <p className="mt-1 text-xs text-gray-500">
              The first column gives the x values; each further column is a series of y values (up
              to 3).
            </p>
          )}
          {unusable && (
            <p className="mt-1 text-xs text-red-700" role="alert">
              This range has no numbers to chart.
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={unusable}
              onClick={() => onPick(item)}
              className="rounded bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-700 disabled:opacity-50"
              data-testid="collab-sheet-gallery-ok"
            >
              OK
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="rounded border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/** Select Data: the range, where the series are, and which row and column name them. */
export function SelectDataDialog({
  spec,
  sheets,
  onSave,
  onCancel,
}: {
  spec: ChartSpec;
  sheets: Sheet[];
  onSave: (
    patch: Pick<ChartSpec, 'sheetId' | 'range' | 'headerRow' | 'labelCol' | 'seriesIn'>,
  ) => void;
  onCancel: () => void;
}) {
  const [sheetId, setSheetId] = useState(spec.sheetId);
  const [rangeText, setRangeText] = useState(rangeToA1(spec.range));
  const [opts, setOpts] = useState({
    headerRow: spec.headerRow,
    labelCol: spec.labelCol,
    seriesIn: spec.seriesIn,
  });
  const range = parseA1(rangeText);
  const sheet = sheets.find((s) => s.id === sheetId);
  const data = sheet && range ? chartData(sheet, { type: spec.type, range, ...opts }) : null;
  const error = !range
    ? 'Enter a cell range such as A1:C10.'
    : data && (!data.series.length || !data.categories.length)
      ? 'This range has no numbers to chart.'
      : null;
  const inColumns = opts.seriesIn === 'columns';
  return (
    <Modal title="Select Data Source" testId="collab-sheet-select-data" wide onCancel={onCancel}>
      <div className="flex flex-wrap gap-4">
        <form
          className="w-[300px] space-y-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (range && !error) onSave({ sheetId, range, ...opts });
          }}
        >
          <div className="flex gap-2">
            <label className="block flex-1">
              <span className="text-gray-700">Sheet</span>
              <select
                value={sheetId}
                onChange={(e) => setSheetId(e.target.value)}
                className="mt-1 w-full rounded border border-gray-300 px-1 py-1"
              >
                {sheets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block flex-1">
              <span className="text-gray-700">Chart data range</span>
              <input
                data-autofocus
                value={rangeText}
                onChange={(e) => setRangeText(e.target.value.toUpperCase())}
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1 font-mono"
                placeholder="A1:C10"
                aria-invalid={!range}
              />
            </label>
          </div>
          <label className="block">
            <span className="text-gray-700">Series are in</span>
            <select
              value={opts.seriesIn}
              onChange={(e) =>
                setOpts((o) => ({ ...o, seriesIn: e.target.value as ChartSpec['seriesIn'] }))
              }
              className="mt-1 w-full rounded border border-gray-300 px-1 py-1"
            >
              <option value="columns">Columns</option>
              <option value="rows">Rows</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={opts.headerRow}
              onChange={(e) => setOpts((o) => ({ ...o, headerRow: e.target.checked }))}
            />
            <span>Use the first {inColumns ? 'row' : 'column'} as series names</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={opts.labelCol}
              onChange={(e) => setOpts((o) => ({ ...o, labelCol: e.target.checked }))}
            />
            <span>Use the first {inColumns ? 'column' : 'row'} as labels</span>
          </label>
          {error && (
            <p className="text-xs text-red-700" role="alert">
              {error}
            </p>
          )}
          <div className="flex gap-2 pt-1">
            <button
              type="submit"
              disabled={!!error}
              className="rounded bg-blue-600 px-3 py-1.5 text-white hover:bg-blue-700 disabled:opacity-50"
            >
              OK
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="rounded border border-gray-300 px-3 py-1.5 hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </form>
        <div className="min-w-0 flex-1">
          {data ? (
            <>
              <SheetChart look={spec} data={data} width={480} height={300} />
              <Notes data={data} />
            </>
          ) : (
            <div className="flex h-[300px] w-[480px] items-center justify-center rounded border border-dashed border-gray-300 text-sm text-gray-500">
              Enter a range to see the chart.
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** A small menu that closes on an outside click or Escape. */
export function Menu({
  label,
  testId,
  children,
  disabled,
}: {
  label: ReactNode;
  testId: string;
  children: (close: () => void) => ReactNode;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="rounded border border-gray-300 bg-white px-2 py-0.5 hover:bg-gray-50 disabled:opacity-50"
        data-testid={testId}
      >
        {label} <span aria-hidden>&#9662;</span>
      </button>
      {open && (
        <div
          role="menu"
          className="absolute left-0 top-full z-[400] mt-1 min-w-[220px] rounded border border-gray-200 bg-white py-1 text-xs shadow-lg"
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

const LEGEND_POS: Array<[LegendPos, string]> = [
  ['none', 'None'],
  ['right', 'Right'],
  ['top', 'Top'],
  ['left', 'Left'],
  ['bottom', 'Bottom'],
];

/** Excel's Chart Elements: tick an element to show it; Legend has a position. */
export function ElementsList({
  look,
  data,
  onChange,
}: {
  look: ChartLook;
  data: ChartData;
  onChange: (patch: Partial<ChartLook>) => void;
}) {
  const el = resolvedLook(look, data);
  const round = isRound(look.type);
  const row = (
    label: string,
    checked: boolean,
    toggle: (on: boolean) => void,
    disabled = false,
  ) => (
    <label
      className={`flex items-center gap-2 px-3 py-1 ${disabled ? 'text-gray-400' : 'hover:bg-gray-50'}`}
      role="menuitemcheckbox"
      aria-checked={checked}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => toggle(e.target.checked)}
      />
      {label}
    </label>
  );
  return (
    <div data-testid="collab-sheet-chart-elements">
      {row('Axes', el.axes, (on) => onChange({ axes: on }), round)}
      {row(
        'Axis Titles',
        el.xTitle !== null || el.yTitle !== null,
        (on) =>
          onChange(
            on
              ? { xTitle: look.xTitle || 'Axis Title', yTitle: look.yTitle || 'Axis Title' }
              : { xTitle: null, yTitle: null },
          ),
        round,
      )}
      {row('Chart Title', el.showTitle, (on) =>
        onChange({ showTitle: on, title: on && !look.title ? 'Chart Title' : look.title }),
      )}
      {row('Data Labels', el.dataLabels, (on) => onChange({ dataLabels: on }))}
      {row('Gridlines', el.gridlines, (on) => onChange({ gridlines: on }), round)}
      <div className="px-3 py-1">
        <span className="text-gray-700">Legend</span>
        <div className="mt-1 flex flex-wrap gap-1" role="radiogroup" aria-label="Legend position">
          {LEGEND_POS.map(([pos, label]) => (
            <label
              key={pos}
              className={`cursor-pointer rounded border px-1.5 py-0.5 ${el.legend === pos ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-gray-300 hover:bg-gray-50'}`}
            >
              <input
                type="radio"
                name="collab-chart-legend"
                className="sr-only"
                checked={el.legend === pos}
                onChange={() => onChange({ legend: pos })}
              />
              {label}
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}

export type DesignAction =
  | 'type'
  | 'switch'
  | 'data'
  | 'copy'
  | 'png'
  | 'table'
  | 'delete'
  | 'deselect';

/**
 * The Chart Design bar shown while a chart is selected (Excel's contextual
 * ribbon tab): chart elements, chart type, switch row/column, select data,
 * then copy, picture download, the data table and delete.
 */
export function ChartDesignBar({
  spec,
  data,
  canEdit,
  tableOpen,
  onLook,
  onAction,
}: {
  spec: ChartSpec;
  data: ChartData;
  canEdit: boolean;
  tableOpen: boolean;
  onLook: (patch: Partial<ChartLook>) => void;
  onAction: (a: DesignAction) => void;
}) {
  const btn =
    'rounded border border-gray-300 bg-white px-2 py-0.5 hover:bg-gray-50 disabled:opacity-50';
  return (
    <div
      className="flex min-h-[40px] flex-wrap items-center gap-1.5 border-b border-blue-200 bg-blue-50 px-3 py-1 text-xs"
      data-testid="collab-sheet-chart-design"
      role="toolbar"
      aria-label="Chart Design"
    >
      <span className="mr-1 font-semibold text-blue-900">Chart Design</span>
      {canEdit && (
        <>
          <Menu label="Add Chart Element" testId="collab-sheet-chart-add-element">
            {() => <ElementsList look={spec} data={data} onChange={onLook} />}
          </Menu>
          <button type="button" className={btn} onClick={() => onAction('type')}>
            Change Chart Type
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => onAction('switch')}
            disabled={spec.type === 'scatter'}
          >
            Switch Row/Column
          </button>
          <button type="button" className={btn} onClick={() => onAction('data')}>
            Select Data
          </button>
          <span className="mx-1 h-4 w-px bg-blue-200" aria-hidden />
        </>
      )}
      <button
        type="button"
        className="rounded border border-blue-700 bg-blue-600 px-2 py-0.5 font-medium text-white hover:bg-blue-700"
        onClick={() => onAction('copy')}
        title="Copy the chart, then paste it into a document (Ctrl+V). It stays linked to this table."
        data-testid="collab-sheet-chart-copy"
      >
        Copy chart
      </button>
      <button type="button" className={btn} onClick={() => onAction('png')}>
        Download picture
      </button>
      <button
        type="button"
        className={`${btn} ${tableOpen ? 'border-blue-600 text-blue-800' : ''}`}
        aria-pressed={tableOpen}
        onClick={() => onAction('table')}
      >
        Data table
      </button>
      {canEdit && (
        <button
          type="button"
          className={`${btn} text-red-700`}
          onClick={() => onAction('delete')}
          aria-label={`Delete chart ${spec.title || 'Untitled'}`}
        >
          Delete
        </button>
      )}
      <button
        type="button"
        className="ml-auto rounded px-2 py-0.5 text-gray-600 hover:bg-blue-100"
        onClick={() => onAction('deselect')}
        aria-label="Close Chart Design"
      >
        Done
      </button>
    </div>
  );
}
