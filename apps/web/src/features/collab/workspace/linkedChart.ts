import { Node, mergeAttributes } from '@tiptap/react';
import type * as Y from 'yjs';
import type { ChartData, ChartLook } from './sheetChartData';

/**
 * A spreadsheet chart pasted into a document, linked to its table (Excel's
 * linked chart in Word). The node holds only the link; what the chart looked
 * like when it was last brought up to date is kept beside the text, in the
 * document's `chartSnapshots` map (keyed by the node's linkId), so the
 * submitted copy, the teacher's export and the AI assistant can read it
 * without opening the spreadsheet. While the document is open the chart is
 * drawn from the live spreadsheet and redraws when the table changes.
 *
 * The node view is plain DOM; the chart itself is drawn by a React view
 * loaded on first use (linkedChartView.tsx), so documents without charts load
 * nothing more.
 */

export const SNAPSHOT_MAP = 'chartSnapshots';
/** Origin of snapshot writes: not counted as typing by the edit capture. */
export const SNAPSHOT_ORIGIN = 'chart-snapshot';

export interface ChartSnap {
  look: ChartLook;
  data: ChartData;
  sheetTitle: string;
  /** When it was brought up to date (ms) and by whom. */
  at: number;
  by: string;
}

export interface ChartNodeAttrs {
  linkId: string;
  sheetDocId: string;
  chartId: string;
  groupId: string;
  linked: boolean;
  /** Width on the page (px; never wider than the page). */
  width: number;
  /** Height as a share of the width. */
  ratio: number;
  title: string;
}

export type DocChartChange = 'pasted' | 'unlinked' | 'refreshed' | 'resized';

/** What the chart views need from the open document. Mutated in place as props change. */
export interface ChartContext {
  ydoc: Y.Doc | null;
  canEdit: () => boolean;
  me: { id: string; name: string };
  groupId: string;
  openSheet?: (sheetDocId: string, chartId: string) => void;
  changed?: (change: DocChartChange, attrs: ChartNodeAttrs) => void;
}

export const SIZES = { S: 320, M: 480, L: 640 } as const;

export function snapshots(ydoc: Y.Doc): Y.Map<ChartSnap> {
  return ydoc.getMap<ChartSnap>(SNAPSHOT_MAP);
}

export function writeSnapshot(ydoc: Y.Doc, linkId: string, snap: ChartSnap) {
  ydoc.transact(() => snapshots(ydoc).set(linkId, snap), SNAPSHOT_ORIGIN);
}

/** True when the snapshot already shows this chart. */
export function sameChart(snap: ChartSnap | undefined, look: ChartLook, data: ChartData) {
  return !!snap && JSON.stringify([snap.look, snap.data]) === JSON.stringify([look, data]);
}

type ViewModule = typeof import('./linkedChartView');
let viewModule: Promise<ViewModule> | null = null;
const loadView = () => (viewModule ??= import('./linkedChartView'));

export const SheetChartNode = Node.create<{ ctx: ChartContext | null }>({
  name: 'sheetChart',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addOptions() {
    return { ctx: null };
  },
  addAttributes() {
    return {
      linkId: { default: '' },
      sheetDocId: { default: '' },
      chartId: { default: '' },
      groupId: { default: '' },
      linked: { default: true },
      width: { default: SIZES.M },
      ratio: { default: 0.6 },
      title: { default: '' },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'figure[data-sheet-chart]',
        getAttrs: (el) => {
          const e = el as HTMLElement;
          return {
            linkId: e.getAttribute('data-sheet-chart') ?? '',
            sheetDocId: e.getAttribute('data-sheet-doc') ?? '',
            chartId: e.getAttribute('data-chart') ?? '',
            groupId: e.getAttribute('data-group') ?? '',
            linked: e.getAttribute('data-linked') !== 'false',
            width: Number(e.getAttribute('data-width')) || SIZES.M,
            ratio: Number(e.getAttribute('data-ratio')) || 0.6,
            title: e.getAttribute('data-title') ?? '',
          };
        },
      },
    ];
  },
  renderHTML({ HTMLAttributes: a }) {
    return [
      'figure',
      mergeAttributes({
        'data-sheet-chart': a.linkId,
        'data-sheet-doc': a.sheetDocId,
        'data-chart': a.chartId,
        'data-group': a.groupId,
        'data-linked': String(a.linked),
        'data-width': String(a.width),
        'data-ratio': String(a.ratio),
        'data-title': a.title,
      }),
      ['figcaption', {}, a.title || 'Chart'],
    ];
  },
  addNodeView() {
    const ctx = this.options.ctx;
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('figure');
      dom.className = 'collab-doc-chart';
      dom.contentEditable = 'false';
      dom.setAttribute('data-testid', 'collab-doc-chart');
      const mount = document.createElement('div');
      dom.appendChild(mount);
      let attrs = node.attrs as ChartNodeAttrs;
      let selected = false;
      let alive = true;
      let render: ((p: Parameters<ViewModule['renderChartView']>[1]) => void) | null = null;
      let unmount: (() => void) | null = null;
      const setAttrs = (patch: Partial<ChartNodeAttrs>) => {
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if (pos === undefined || !editor.isEditable) return;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...attrs, ...patch }));
      };
      const select = () => {
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if (pos !== undefined) editor.commands.setNodeSelection(pos);
      };
      const props = () => ({ attrs, selected, ctx, setAttrs, select });
      const stamp = () => {
        dom.setAttribute('data-link-id', attrs.linkId);
        dom.setAttribute('data-linked', attrs.linked ? '1' : '0');
        dom.setAttribute('data-chart-id', attrs.chartId);
      };
      stamp();
      void loadView().then((m) => {
        if (!alive) return;
        const view = m.renderChartView(mount, props());
        render = view.render;
        unmount = view.unmount;
      });
      return {
        dom,
        ignoreMutation: () => true,
        stopEvent: (e) => {
          // Clicks on the chart's own buttons stay with them; dragging the
          // figure still moves the node.
          const t = e.target as HTMLElement | null;
          return !!t?.closest?.('button, input, select, [data-chart-tools]');
        },
        update: (next) => {
          if (next.type.name !== 'sheetChart') return false;
          attrs = next.attrs as ChartNodeAttrs;
          stamp();
          render?.(props());
          return true;
        },
        selectNode: () => {
          selected = true;
          dom.classList.add('ProseMirror-selectednode');
          render?.(props());
        },
        deselectNode: () => {
          selected = false;
          dom.classList.remove('ProseMirror-selectednode');
          render?.(props());
        },
        destroy: () => {
          alive = false;
          // Unmounting during a React render warns; wait a tick.
          const u = unmount;
          if (u) window.setTimeout(u, 0);
        },
      };
    };
  },
});
