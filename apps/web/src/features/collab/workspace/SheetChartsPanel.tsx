import { useEffect, useMemo, useRef, useState } from 'react';
import type { Sheet } from '@fortune-sheet/core';
import { SheetChart } from './SheetChart';
import {
  CHART_TYPES,
  chartData,
  downloadChartPng,
  formatValue,
  parseA1,
  rangeToA1,
  type ChartData,
  type ChartSpec,
} from './sheetChartData';

/** The charts side panel of a group spreadsheet, and the dialog to insert or edit a chart. */

const PANEL_CHART_W = 340;
const PANEL_CHART_H = 240;

function Notes({ data }: { data: ChartData }) {
  if (!data.dropped && !data.truncated) return null;
  return (
    <p className="mt-1 text-xs text-gray-500">
      {data.dropped > 0 &&
        `${data.dropped} more series not shown (this chart type shows up to ${data.series.length}). `}
      {data.truncated > 0 && `Only the first 500 rows are drawn.`}
    </p>
  );
}

function DataTable({ data }: { data: ChartData }) {
  return (
    <div className="mt-2 max-h-48 overflow-auto rounded border border-gray-200">
      <table className="w-full text-xs" data-testid="collab-sheet-chart-table">
        <thead className="bg-gray-50 text-gray-600">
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

function ChartCard({
  spec,
  sheet,
  canEdit,
  onEdit,
  onDelete,
}: {
  spec: ChartSpec;
  sheet: Sheet | undefined;
  canEdit: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [table, setTable] = useState(false);
  const data = sheet ? chartData(sheet, spec) : null;
  const btn = 'rounded border border-gray-300 px-1.5 py-0.5 text-xs hover:bg-gray-50';
  return (
    <li
      className="rounded border border-gray-200 bg-white p-2"
      data-testid="collab-sheet-chart"
      data-chart-id={spec.id}
    >
      <div className="mb-1 flex items-center gap-1 text-xs text-gray-500">
        <span className="truncate" title={`Last saved by ${spec.n}`}>
          {sheet ? `${sheet.name}!${rangeToA1(spec.range)}` : 'Sheet deleted'}
        </span>
        <span className="ml-auto flex gap-1">
          {data && (
            <>
              <button
                type="button"
                className={btn}
                onClick={() => setTable((t) => !t)}
                aria-pressed={table}
              >
                Table
              </button>
              <button
                type="button"
                className={btn}
                onClick={() =>
                  svg.current && void downloadChartPng(svg.current, spec.title || 'chart')
                }
              >
                PNG
              </button>
            </>
          )}
          {canEdit && (
            <>
              <button type="button" className={btn} onClick={onEdit} disabled={!sheet}>
                Edit
              </button>
              <button
                type="button"
                className={`${btn} text-red-700`}
                onClick={onDelete}
                aria-label={`Delete chart ${spec.title}`}
              >
                Delete
              </button>
            </>
          )}
        </span>
      </div>
      {data ? (
        <>
          <SheetChart
            type={spec.type}
            title={spec.title}
            data={data}
            width={PANEL_CHART_W}
            height={PANEL_CHART_H}
            svgRef={svg}
          />
          <Notes data={data} />
          {table && <DataTable data={data} />}
        </>
      ) : (
        <p className="p-4 text-sm text-gray-500">The sheet this chart drew from was deleted.</p>
      )}
    </li>
  );
}

export function ChartsPanel({
  charts,
  sheets,
  canEdit,
  onEdit,
  onDelete,
  onClose,
}: {
  charts: ChartSpec[];
  sheets: Sheet[];
  canEdit: boolean;
  onEdit: (spec: ChartSpec) => void;
  onDelete: (spec: ChartSpec) => void;
  onClose: () => void;
}) {
  const byId = new Map(sheets.map((s) => [s.id, s]));
  return (
    <aside
      className="flex w-[366px] shrink-0 flex-col border-l border-gray-200 bg-gray-50"
      aria-label="Charts"
      data-testid="collab-sheet-charts"
    >
      <div className="flex items-center border-b border-gray-200 px-3 py-1.5 text-sm">
        <span className="font-medium text-gray-800">Charts ({charts.length})</span>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto rounded px-2 text-xs text-gray-600 hover:bg-gray-200"
        >
          Hide
        </button>
      </div>
      {charts.length === 0 ? (
        <p className="p-3 text-sm text-gray-500">
          {canEdit
            ? 'No charts yet. Select some cells and choose Insert chart.'
            : 'This spreadsheet has no charts.'}
        </p>
      ) : (
        <ul className="flex-1 space-y-2 overflow-y-auto p-2">
          {charts.map((c) => (
            <ChartCard
              key={c.id}
              spec={c}
              sheet={byId.get(c.sheetId)}
              canEdit={canEdit}
              onEdit={() => onEdit(c)}
              onDelete={() => onDelete(c)}
            />
          ))}
        </ul>
      )}
    </aside>
  );
}

export function ChartDialog({
  draft,
  sheets,
  isNew,
  onSave,
  onCancel,
}: {
  draft: ChartSpec;
  sheets: Sheet[];
  isNew: boolean;
  onSave: (spec: ChartSpec) => void;
  onCancel: () => void;
}) {
  const [spec, setSpec] = useState(draft);
  const [rangeText, setRangeText] = useState(rangeToA1(draft.range));
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialog.current?.querySelector<HTMLElement>('select, input')?.focus();
  }, []);
  const range = parseA1(rangeText);
  const sheet = sheets.find((s) => s.id === spec.sheetId);
  const data = useMemo(
    () => (sheet && range ? chartData(sheet, { ...spec, range }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sheet, rangeText, spec.type, spec.headerRow, spec.labelCol, spec.seriesIn],
  );
  const error = !range
    ? 'Enter a cell range such as A1:C10.'
    : data && (!data.series.length || !data.categories.length)
      ? 'This range has no numbers to chart.'
      : null;
  const inColumns = spec.seriesIn === 'columns';
  const set = (p: Partial<ChartSpec>) => setSpec((s) => ({ ...s, ...p }));
  const save = () => {
    if (!range || error) return;
    onSave({ ...spec, range, title: spec.title.trim() });
  };

  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-black/30 p-4"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="collab-chart-dialog-title"
        className="flex max-h-full w-[860px] max-w-full flex-col overflow-auto rounded-lg bg-white p-4 shadow-xl"
        data-testid="collab-sheet-chart-dialog"
      >
        <h2 id="collab-chart-dialog-title" className="mb-3 text-base font-semibold text-gray-900">
          {isNew ? 'Insert chart' : 'Edit chart'}
        </h2>
        <div className="flex flex-wrap gap-4">
          <form
            className="w-[300px] space-y-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <fieldset>
              <legend className="mb-1 text-gray-700">Chart type</legend>
              <div className="flex flex-wrap gap-1">
                {CHART_TYPES.map((t) => (
                  <label
                    key={t.id}
                    className={`cursor-pointer rounded border px-2 py-1 text-xs ${spec.type === t.id ? 'border-blue-600 bg-blue-50 text-blue-800' : 'border-gray-300 text-gray-700 hover:bg-gray-50'}`}
                  >
                    <input
                      type="radio"
                      name="collab-chart-type"
                      value={t.id}
                      checked={spec.type === t.id}
                      onChange={() => set({ type: t.id })}
                      className="sr-only"
                    />
                    {t.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="block">
              <span className="text-gray-700">Title</span>
              <input
                value={spec.title}
                onChange={(e) => set({ title: e.target.value.slice(0, 120) })}
                className="mt-1 w-full rounded border border-gray-300 px-2 py-1"
                placeholder="Chart title"
              />
            </label>
            <div className="flex gap-2">
              <label className="block flex-1">
                <span className="text-gray-700">Sheet</span>
                <select
                  value={spec.sheetId}
                  onChange={(e) => set({ sheetId: e.target.value })}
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
                <span className="text-gray-700">Data range</span>
                <input
                  value={rangeText}
                  onChange={(e) => setRangeText(e.target.value.toUpperCase())}
                  className="mt-1 w-full rounded border border-gray-300 px-2 py-1 font-mono"
                  placeholder="A1:C10"
                  aria-invalid={!range}
                />
              </label>
            </div>
            {spec.type !== 'scatter' && spec.type !== 'pie' && (
              <label className="block">
                <span className="text-gray-700">Series are in</span>
                <select
                  value={spec.seriesIn}
                  onChange={(e) => set({ seriesIn: e.target.value as ChartSpec['seriesIn'] })}
                  className="mt-1 w-full rounded border border-gray-300 px-1 py-1"
                >
                  <option value="columns">Columns</option>
                  <option value="rows">Rows</option>
                </select>
              </label>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={spec.headerRow}
                onChange={(e) => set({ headerRow: e.target.checked })}
              />
              <span>Use the first {inColumns ? 'row' : 'column'} as series names</span>
            </label>
            {spec.type !== 'scatter' ? (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={spec.labelCol}
                  onChange={(e) => set({ labelCol: e.target.checked })}
                />
                <span>Use the first {inColumns ? 'column' : 'row'} as labels</span>
              </label>
            ) : (
              <p className="text-xs text-gray-500">
                The first {inColumns ? 'column' : 'row'} gives the x values; each further one is a
                series of y values (up to 3).
              </p>
            )}
            {spec.type === 'pie' && (
              <p className="text-xs text-gray-500">
                A pie shows the first series. Up to 8 slices; smaller ones are grouped as Other.
                Pies are hard to compare when values are close: a bar chart is easier to read.
              </p>
            )}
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
                {isNew ? 'Insert' : 'Save'}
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
          <div className="min-w-0 flex-1" aria-label="Preview">
            <p className="mb-1 text-xs text-gray-500">Preview</p>
            {data ? (
              <>
                <SheetChart
                  type={spec.type}
                  title={spec.title.trim()}
                  data={data}
                  width={500}
                  height={320}
                />
                <Notes data={data} />
              </>
            ) : (
              <div className="flex h-[320px] w-[500px] items-center justify-center rounded border border-dashed border-gray-300 text-sm text-gray-500">
                {sheet ? 'Enter a range to see the chart.' : 'Choose a sheet.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
