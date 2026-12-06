import {
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { SheetChart, type ChartText } from './SheetChart';
import { DataTable } from './sheetChartUi';
import {
  MIN_SIZE,
  type ChartData,
  type ChartPos,
  type ChartSpec,
  type Geometry,
} from './sheetChartData';

/**
 * Charts sitting on the spreadsheet, as in Excel. They are drawn inside the
 * grid's own scrolling cell area (where FortuneSheet keeps its pictures), so
 * they scroll with the cells. Click a chart to select it (the Chart Design
 * bar appears and its data range is outlined in the grid: series names in
 * red, category labels in purple, values in blue); drag it to move it; drag
 * a handle to resize it; double-click a title to edit it. Delete removes the
 * selected chart and Ctrl+C copies it.
 */

export interface PlacedChart {
  spec: ChartSpec;
  data: ChartData;
  pos: ChartPos;
}

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const CURSOR: Record<Handle, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};

function handleStyle(h: Handle, w: number, hgt: number) {
  const x = h.includes('w') ? -4 : h.includes('e') ? w - 4 : w / 2 - 4;
  const y = h.includes('n') ? -4 : h.includes('s') ? hgt - 4 : hgt / 2 - 4;
  return { left: x, top: y, cursor: CURSOR[h] };
}

function resize(start: ChartPos, h: Handle, dx: number, dy: number): ChartPos {
  let { x, y, w, h: ht } = start;
  if (h.includes('e')) w = Math.max(MIN_SIZE.w, start.w + dx);
  if (h.includes('s')) ht = Math.max(MIN_SIZE.h, start.h + dy);
  if (h.includes('w')) {
    w = Math.max(MIN_SIZE.w, start.w - dx);
    x = Math.max(0, start.x + start.w - w);
  }
  if (h.includes('n')) {
    ht = Math.max(MIN_SIZE.h, start.h - dy);
    y = Math.max(0, start.y + start.h - ht);
  }
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(ht) };
}

export function SheetChartLayer({
  target,
  charts,
  zoom,
  geo,
  selectedId,
  canEdit,
  tableFor,
  editing,
  onSelect,
  onPlace,
  onEditText,
  onEditDone,
  onKey,
  onCopy,
  svgRef,
}: {
  /** FortuneSheet's cell area (`.fortune-cell-area`); nothing is drawn until it exists. */
  target: HTMLElement | null;
  charts: PlacedChart[];
  zoom: number;
  geo: Geometry | null;
  selectedId: string | null;
  canEdit: boolean;
  tableFor: string | null;
  editing: { id: string; part: ChartText; value: string } | null;
  onSelect: (id: string | null) => void;
  onPlace: (id: string, pos: ChartPos, kind: 'moved' | 'resized') => void;
  onEditText: (id: string, part: ChartText) => void;
  onEditDone: (value: string | null) => void;
  onKey: (id: string, e: KeyboardEvent) => void;
  onCopy: (id: string, e: ClipboardEvent) => void;
  svgRef: (id: string, el: SVGSVGElement | null) => void;
}) {
  const [live, setLive] = useState<{ id: string; pos: ChartPos } | null>(null);
  const gesture = useRef<{
    id: string;
    kind: 'moved' | 'resized';
    handle?: Handle;
    x: number;
    y: number;
    start: ChartPos;
    moved: boolean;
  } | null>(null);

  if (!target) return null;

  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

  const begin = (e: PointerEvent, c: PlacedChart) => {
    // Everything here runs in the capture phase and stops there: the grid
    // underneath (its own React root, see syncRoot.tsx) never sees a press,
    // key, copy or double-click meant for a chart.
    e.stopPropagation();
    const t = e.target as Element;
    if (t.closest?.('form')) return; // the title box takes its own clicks
    if (e.button !== 0) return;
    const handle = (t.closest?.('[data-handle]')?.getAttribute('data-handle') ?? undefined) as
      | Handle
      | undefined;
    onSelect(c.spec.id);
    (e.currentTarget.closest('[data-chart-object]') as HTMLElement | null)?.focus({
      preventScroll: true,
    });
    if (!canEdit) return;
    e.preventDefault();
    // Handles are small: held at once. The chart body waits for a drag (move).
    if (handle) e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = {
      id: c.spec.id,
      kind: handle ? 'resized' : 'moved',
      handle,
      x: e.clientX,
      y: e.clientY,
      start: c.pos,
      moved: false,
    };
  };
  const move = (e: PointerEvent) => {
    const g = gesture.current;
    if (!g) return;
    const dx = (e.clientX - g.x) / zoom;
    const dy = (e.clientY - g.y) / zoom;
    if (!g.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    if (!g.moved) {
      // Captured only once a drag starts, so clicks and double-clicks (title
      // editing) still reach the chart's own parts.
      g.moved = true;
      if (!g.handle) e.currentTarget.setPointerCapture(e.pointerId);
    }
    const pos = g.handle
      ? resize(g.start, g.handle, dx, dy)
      : {
          ...g.start,
          x: Math.max(0, Math.round(g.start.x + dx)),
          y: Math.max(0, Math.round(g.start.y + dy)),
        };
    setLive({ id: g.id, pos });
  };
  const end = () => {
    const g = gesture.current;
    gesture.current = null;
    if (g?.moved && live && live.id === g.id) onPlace(g.id, live.pos, g.kind);
    setLive(null);
  };

  const rect = (r0: number, c0: number, r1: number, c1: number) => {
    if (!geo) return null;
    const x = geo.colLeft(c0);
    const y = geo.rowTop(r0);
    return {
      left: x * zoom,
      top: y * zoom,
      width: (geo.colLeft(c1 + 1) - x) * zoom,
      height: (geo.rowTop(r1 + 1) - y) * zoom,
    };
  };
  const selected = charts.find((c) => c.spec.id === selectedId);
  const outlines: Array<{ key: string; color: string; box: ReturnType<typeof rect> }> = [];
  if (selected && geo) {
    const { range, headerRow, labelCol, seriesIn } = selected.spec;
    const cols = seriesIn === 'columns';
    const nameBand = headerRow
      ? cols
        ? rect(range.r0, range.c0 + (labelCol ? 1 : 0), range.r0, range.c1)
        : rect(range.r0 + (labelCol ? 1 : 0), range.c0, range.r1, range.c0)
      : null;
    const labelBand = labelCol
      ? cols
        ? rect(range.r0 + (headerRow ? 1 : 0), range.c0, range.r1, range.c0)
        : rect(range.r0, range.c0 + (headerRow ? 1 : 0), range.r0, range.c1)
      : null;
    const values = rect(
      range.r0 + ((cols ? headerRow : labelCol) ? 1 : 0),
      range.c0 + ((cols ? labelCol : headerRow) ? 1 : 0),
      range.r1,
      range.c1,
    );
    if (nameBand) outlines.push({ key: 'names', color: '#ec4647', box: nameBand });
    if (labelBand) outlines.push({ key: 'labels', color: '#6a4ce2', box: labelBand });
    outlines.push({ key: 'values', color: '#257de0', box: values });
  }

  return createPortal(
    // Above the cells and pictures (300 when selected), below the grid's own
    // menus (1002+). The grid box is isolated (SheetEditor), so none of this
    // covers the app's popups and dialogs.
    <div
      className="collab-sheet-chart-layer"
      style={{ position: 'absolute', left: 0, top: 0, zIndex: 400 }}
    >
      {outlines.map(
        (o) =>
          o.box && (
            <div
              key={o.key}
              data-testid={`collab-sheet-chart-range-${o.key}`}
              style={{
                position: 'absolute',
                ...o.box,
                border: `2px solid ${o.color}`,
                background: `${o.color}14`,
                pointerEvents: 'none',
                zIndex: 240,
              }}
            />
          ),
      )}
      {charts.map((c) => {
        const pos = live?.id === c.spec.id ? live.pos : c.pos;
        const isSel = c.spec.id === selectedId;
        const w = pos.w * zoom;
        const h = pos.h * zoom;
        const edit = editing?.id === c.spec.id ? editing : null;
        return (
          <div
            key={c.spec.id}
            data-chart-object
            data-testid="collab-sheet-chart"
            data-chart-id={c.spec.id}
            data-selected={isSel ? '1' : '0'}
            data-pos={`${pos.x},${pos.y},${pos.w},${pos.h}`}
            tabIndex={-1}
            aria-label={`Chart: ${c.spec.title || 'Untitled'}`}
            onPointerDownCapture={(e) => begin(e, c)}
            onPointerMoveCapture={move}
            onPointerUpCapture={end}
            onPointerCancelCapture={end}
            onMouseDownCapture={stop}
            onMouseUpCapture={stop}
            onClickCapture={stop}
            onDoubleClickCapture={(e) => {
              e.stopPropagation();
              const part = (e.target as Element)
                .closest?.('[data-part]')
                ?.getAttribute('data-part');
              if (part && canEdit && !editing) onEditText(c.spec.id, part as ChartText);
            }}
            onKeyDownCapture={(e) => {
              e.stopPropagation();
              if ((e.target as Element).closest?.('form')) {
                if (e.key === 'Escape') onEditDone(null);
                return;
              }
              onKey(c.spec.id, e);
            }}
            onKeyUpCapture={stop}
            onCopyCapture={(e) => {
              e.stopPropagation();
              onCopy(c.spec.id, e);
            }}
            onCutCapture={stop}
            onPasteCapture={stop}
            onContextMenuCapture={stop}
            style={{
              position: 'absolute',
              left: pos.x * zoom,
              top: pos.y * zoom,
              width: w,
              height: h,
              zIndex: isSel ? 260 : 250,
              outline: 'none',
              cursor: canEdit ? 'move' : 'default',
            }}
          >
            <div
              className={`h-full w-full overflow-hidden bg-white ${isSel ? 'ring-1 ring-blue-600' : 'border border-gray-300'}`}
              style={{ boxShadow: isSel ? '0 1px 6px rgba(0,0,0,0.18)' : undefined }}
            >
              <SheetChart
                look={c.spec}
                data={c.data}
                width={Math.max(40, w - 2)}
                height={Math.max(40, h - 2)}
                svgRef={(el) => svgRef(c.spec.id, el)}
                onEditText={canEdit ? (part) => onEditText(c.spec.id, part) : undefined}
              />
            </div>
            {isSel &&
              canEdit &&
              HANDLES.map((hd) => (
                <div
                  key={hd}
                  data-handle={hd}
                  className="absolute h-2 w-2 rounded-sm border border-blue-600 bg-white"
                  style={handleStyle(hd, w, h)}
                />
              ))}
            {edit && (
              <form
                className="absolute left-1/2 top-1 z-10 flex -translate-x-1/2 gap-1 rounded border border-gray-300 bg-white p-1 shadow"
                onSubmit={(e) => {
                  e.preventDefault();
                  const input = e.currentTarget.elements.namedItem('text') as HTMLInputElement;
                  onEditDone(input.value);
                }}
              >
                <input
                  name="text"
                  defaultValue={edit.value}
                  autoFocus
                  maxLength={120}
                  aria-label={
                    edit.part === 'title'
                      ? 'Chart title'
                      : edit.part === 'xTitle'
                        ? 'Horizontal axis title'
                        : 'Vertical axis title'
                  }
                  className="w-56 rounded border border-gray-300 px-1.5 py-0.5 text-xs"
                />
                <button type="submit" className="rounded bg-blue-600 px-2 text-xs text-white">
                  OK
                </button>
              </form>
            )}
          </div>
        );
      })}
      {selected && tableFor === selected.spec.id && (
        <div
          onPointerDownCapture={stop}
          onMouseDownCapture={stop}
          onDoubleClickCapture={stop}
          onKeyDownCapture={stop}
          onContextMenuCapture={stop}
          style={{
            position: 'absolute',
            left: selected.pos.x * zoom,
            top: (selected.pos.y + selected.pos.h) * zoom + 6,
            width: Math.max(260, selected.pos.w * zoom),
            zIndex: 270,
          }}
        >
          <DataTable data={selected.data} />
        </div>
      )}
    </div>,
    target,
  );
}
