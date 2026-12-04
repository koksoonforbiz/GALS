import { Extension, type Editor } from '@tiptap/react';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';

/**
 * Page view for the shared document (Google Docs style): white A4-shaped pages
 * on grey, with a gap and a page number between pages. Drawn with widget
 * decorations only, so the shared Yjs document never changes.
 *
 * Measuring the layout forces the browser to lay the page out, so this is
 * done once typing pauses (PAGINATE_IDLE_MS) and on resize, not on every
 * keystroke; in between, the page breaks move along with the text. A manual
 * page break (the pageBreak node) always starts a new page. A block taller
 * than a page (a long table) runs over the page end, as in a browser print
 * preview.
 */

export interface PageGeometry {
  width: number;
  height: number;
  side: number;
  topBottom: number;
  gap: number;
}

const PAGINATE_IDLE_MS = 300;
export const pagesKey = new PluginKey<PagesState>('collabPages');

interface Break {
  /** Document position of the block that starts the new page. */
  pos: number;
  /** Space left on the page above the break (px), filled with page colour. */
  fill: number;
  page: number;
}
interface PagesState {
  geometry: PageGeometry;
  breaks: Break[];
  total: number;
  decorations: DecorationSet;
}

function breakWidget(b: Break, g: PageGeometry, total: number): HTMLElement {
  const el = document.createElement('div');
  el.className = 'collab-page-gap';
  el.contentEditable = 'false';
  el.setAttribute('data-page-gap', String(b.page));
  el.style.cssText = `height:${b.fill + g.topBottom + g.gap + g.topBottom}px;margin-left:-${g.side}px;margin-right:-${g.side}px;position:relative;user-select:none;pointer-events:none;`;
  el.innerHTML =
    `<div style="height:${b.fill + g.topBottom}px;position:relative">` +
    `<span class="collab-page-number" style="position:absolute;right:${g.side}px;bottom:${Math.round(g.topBottom / 2)}px">${b.page} of ${total}</span></div>` +
    `<div class="collab-page-gap-band" style="height:${g.gap}px"></div>`;
  return el;
}

function decorate(state: EditorState, g: PageGeometry, breaks: Break[], total: number) {
  return DecorationSet.create(
    state.doc,
    breaks
      .filter((b) => b.pos >= 0 && b.pos <= state.doc.content.size)
      .map((b) =>
        Decoration.widget(b.pos, () => breakWidget(b, g, total), {
          side: -1,
          key: `page-${b.page}-${b.fill}-${total}`,
          ignoreSelection: true,
        }),
      ),
  );
}

/** Where the pages break, from the rendered blocks (one layout read). */
function measure(view: EditorView, g: PageGeometry): { breaks: Break[]; total: number } {
  const content = g.height - 2 * g.topBottom;
  const breaks: Break[] = [];
  let used = 0;
  let page = 1;
  const children = Array.from(view.dom.children) as HTMLElement[];
  const blocks: Array<{ el: HTMLElement; pos: number }> = [];
  for (const el of children) {
    if (el.classList.contains('collab-page-gap')) continue;
    let pos: number;
    try {
      // The position just before the top-level node this element shows.
      const inside = view.posAtDOM(el, 0);
      const $p = view.state.doc.resolve(Math.min(inside, view.state.doc.content.size));
      pos = $p.depth > 0 ? $p.before(1) : inside;
    } catch {
      continue; // a widget or a node mid-update
    }
    blocks.push({ el, pos });
  }
  for (let i = 0; i < blocks.length; i++) {
    const { el, pos } = blocks[i]!;
    const style = window.getComputedStyle(el);
    const h =
      el.offsetHeight + parseFloat(style.marginTop || '0') + parseFloat(style.marginBottom || '0');
    const forced = el.classList.contains('collab-page-break') && i < blocks.length - 1;
    if (used > 0 && used + h > content) {
      breaks.push({ pos, fill: Math.max(0, Math.round(content - used)), page });
      page++;
      used = 0;
    }
    used += h;
    if (forced) {
      const next = blocks[i + 1]!;
      breaks.push({ pos: next.pos, fill: Math.max(0, Math.round(content - used)), page });
      page++;
      used = 0;
    }
  }
  return { breaks, total: page };
}

export function pagesExtension(initial: PageGeometry) {
  return Extension.create({
    name: 'collabPages',
    addProseMirrorPlugins() {
      return [
        new Plugin<PagesState>({
          key: pagesKey,
          state: {
            init: (_, state) => ({
              geometry: initial,
              breaks: [],
              total: 1,
              decorations: decorate(state, initial, [], 1),
            }),
            apply(tr, prev, _old, state) {
              const meta = tr.getMeta(pagesKey) as
                | { geometry?: PageGeometry; breaks?: Break[]; total?: number }
                | undefined;
              if (meta) {
                const geometry = meta.geometry ?? prev.geometry;
                const breaks = meta.breaks ?? (meta.geometry ? [] : prev.breaks);
                const total = meta.total ?? (meta.geometry ? 1 : prev.total);
                return {
                  geometry,
                  breaks,
                  total,
                  decorations: decorate(state, geometry, breaks, total),
                };
              }
              if (!tr.docChanged) return prev;
              // Until the next measurement, breaks move with the text.
              const breaks = prev.breaks.map((b) => ({ ...b, pos: tr.mapping.map(b.pos, -1) }));
              return { ...prev, breaks, decorations: prev.decorations.map(tr.mapping, tr.doc) };
            },
          },
          props: {
            decorations: (state) => pagesKey.getState(state)?.decorations,
            attributes: (state) => {
              const g = pagesKey.getState(state)?.geometry ?? initial;
              return {
                class: 'collab-paged',
                style: `width:${g.width}px;min-height:${g.height}px;padding:${g.topBottom}px ${g.side}px;box-sizing:border-box;`,
              };
            },
          },
          view: (view) => {
            let timer = 0;
            const run = () => {
              timer = 0;
              if (view.isDestroyed) return;
              const s = pagesKey.getState(view.state);
              if (!s) return;
              const { breaks, total } = measure(view, s.geometry);
              const same =
                total === s.total &&
                breaks.length === s.breaks.length &&
                breaks.every(
                  (b, i) => b.pos === s.breaks[i]!.pos && Math.abs(b.fill - s.breaks[i]!.fill) < 2,
                );
              if (!same)
                view.dispatch(
                  view.state.tr.setMeta(pagesKey, { breaks, total }).setMeta('addToHistory', false),
                );
            };
            const schedule = (delay = PAGINATE_IDLE_MS) => {
              if (timer) window.clearTimeout(timer);
              timer = window.setTimeout(run, delay);
            };
            // Images load later and change heights.
            const onLoad = (e: Event) => {
              if ((e.target as HTMLElement)?.tagName === 'IMG') schedule(50);
            };
            view.dom.addEventListener('load', onLoad, true);
            schedule(50);
            return {
              update: (v, prevState) => {
                const s = pagesKey.getState(v.state);
                const p = pagesKey.getState(prevState);
                if (v.state.doc !== prevState.doc || s?.geometry !== p?.geometry) schedule();
              },
              destroy: () => {
                if (timer) window.clearTimeout(timer);
                view.dom.removeEventListener('load', onLoad, true);
              },
            };
          },
        }),
      ];
    },
  });
}

/** Change the page size (when the panel is resized); pages are measured again. */
export function setPageGeometry(editor: Editor, g: PageGeometry) {
  editor.view.dispatch(
    editor.state.tr.setMeta(pagesKey, { geometry: g }).setMeta('addToHistory', false),
  );
}

export function pageCount(editor: Editor | null): number {
  return editor ? (pagesKey.getState(editor.state)?.total ?? 1) : 1;
}
