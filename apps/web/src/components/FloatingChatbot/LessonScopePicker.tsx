import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Layers, X } from 'lucide-react';
import {
  composeScopeText,
  currentSection,
  quickPickKeys,
  scopeWordCount,
  sectionEligibleKeys,
  type LessonOutline,
  type OutlineSection,
} from '../interactive-lesson/lessonScope';

/**
 * "Choose slides" for the learning assistant on an interactive lesson: tick
 * single slides, whole sub-sections or the whole topic, then ask a question
 * or start a learning strategy on exactly that material. Shift-click ticks a
 * range of slides. Transfer tasks are listed but cannot be chosen (no AI help).
 */
export interface LessonScopePickerProps {
  outline: LessonOutline;
  currentKey: string | null;
  initialKeys: string[];
  /** Button text, e.g. "Ask about these slides" or "Start Practice". */
  actionLabel: string;
  onApply: (keys: string[]) => void;
  onCancel: () => void;
}

function SectionCheckbox({
  checked,
  partial,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  partial: boolean;
  onChange: () => void;
  label: string;
  disabled: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = partial;
  }, [partial]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={onChange}
      className="h-3.5 w-3.5 shrink-0 accent-blue-600"
    />
  );
}

export function LessonScopePicker({
  outline,
  currentKey,
  initialKeys,
  actionLabel,
  onApply,
  onCancel,
}: LessonScopePickerProps) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialKeys));
  const here = currentSection(outline, currentKey);
  const [open, setOpen] = useState<Set<string>>(() => new Set(here ? [here.id] : []));
  const lastClicked = useRef<number | null>(null);
  const bySection = useMemo(
    () =>
      new Map(
        outline.sections.map((sec) => [
          sec.id,
          outline.slides.filter((s) => s.sectionId === sec.id),
        ]),
      ),
    [outline],
  );

  const keys = outline.slides.filter((s) => selected.has(s.key)).map((s) => s.key);
  const words = scopeWordCount(outline, keys);
  const tooLong = keys.length > 0 && composeScopeText(outline, keys, '').truncated;

  const toggleSlide = (index: number, shift: boolean) => {
    const target = outline.slides[index];
    if (!target || target.noAi) return;
    // Read the anchor now: the state updater below runs later, after
    // lastClicked has already moved to this slide.
    const anchor = shift ? lastClicked.current : null;
    const from = anchor !== null ? Math.min(anchor, index) : index;
    const to = anchor !== null ? Math.max(anchor, index) : index;
    setSelected((prev) => {
      const next = new Set(prev);
      const on = !prev.has(target.key);
      for (let i = from; i <= to; i++) {
        const s = outline.slides[i];
        if (!s || s.noAi) continue;
        if (on) next.add(s.key);
        else next.delete(s.key);
      }
      return next;
    });
    lastClicked.current = index;
  };

  const toggleSection = (sec: OutlineSection) => {
    const own = sectionEligibleKeys(outline, sec.id);
    setSelected((prev) => {
      const next = new Set(prev);
      const all = own.every((k) => prev.has(k));
      own.forEach((k) => (all ? next.delete(k) : next.add(k)));
      return next;
    });
  };

  const quick = (pick: 'slide' | 'subsection' | 'so-far' | 'topic') => {
    setSelected(new Set(quickPickKeys(outline, pick, currentKey)));
    if (pick === 'subsection' && here) setOpen((o) => new Set(o).add(here.id));
  };

  const chip =
    'rounded-full border border-blue-200 bg-white px-2 py-0.5 text-[11px] text-blue-700 hover:bg-blue-50 disabled:opacity-40 disabled:hover:bg-white';

  return (
    <div
      role="dialog"
      aria-label="Choose slides for the assistant"
      className="absolute inset-0 z-30 flex flex-col bg-white"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
    >
      <div className="flex items-center gap-2 border-b border-gray-200 px-3 py-2">
        <Layers size={14} className="text-blue-600" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-gray-800">Choose slides</div>
          <div className="truncate text-[10px] text-gray-500">{outline.topicTitle}</div>
        </div>
        <button
          type="button"
          aria-label="Close"
          onClick={onCancel}
          className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex flex-wrap gap-1 border-b border-gray-100 px-3 py-2">
        <button
          type="button"
          className={chip}
          onClick={() => quick('slide')}
          disabled={!quickPickKeys(outline, 'slide', currentKey).length}
        >
          This slide
        </button>
        <button type="button" className={chip} onClick={() => quick('subsection')} disabled={!here}>
          This sub-section
        </button>
        <button
          type="button"
          className={chip}
          onClick={() => quick('so-far')}
          disabled={!currentKey}
        >
          Slides so far
        </button>
        <button type="button" className={chip} onClick={() => quick('topic')}>
          Whole topic
        </button>
        <button
          type="button"
          className={chip}
          onClick={() => setSelected(new Set())}
          disabled={!keys.length}
        >
          Clear
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 py-1" data-testid="scope-picker-list">
        {outline.sections.map((sec) => {
          const own = sectionEligibleKeys(outline, sec.id);
          const n = own.filter((k) => selected.has(k)).length;
          const isOpen = open.has(sec.id);
          return (
            <div key={sec.id} className="py-0.5">
              <div className="flex items-center gap-1.5 rounded px-1 py-1 hover:bg-gray-50">
                <button
                  type="button"
                  aria-label={isOpen ? `Collapse ${sec.title}` : `Expand ${sec.title}`}
                  aria-expanded={isOpen}
                  onClick={() =>
                    setOpen((o) => {
                      const next = new Set(o);
                      if (next.has(sec.id)) next.delete(sec.id);
                      else next.add(sec.id);
                      return next;
                    })
                  }
                  className="text-gray-400 hover:text-gray-700"
                >
                  {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                <SectionCheckbox
                  label={`Select ${sec.title}`}
                  checked={own.length > 0 && n === own.length}
                  partial={n > 0 && n < own.length}
                  disabled={own.length === 0}
                  onChange={() => toggleSection(sec)}
                />
                <span
                  className={`min-w-0 flex-1 truncate text-[11px] font-medium ${own.length ? 'text-gray-800' : 'text-gray-400'}`}
                  title={sec.title}
                >
                  {sec.title}
                </span>
                {here?.id === sec.id && (
                  <span className="rounded bg-blue-50 px-1 text-[9px] font-medium text-blue-600">
                    you are here
                  </span>
                )}
                <span className="shrink-0 text-[10px] text-gray-400">
                  {n > 0 ? `${n}/` : ''}
                  {(bySection.get(sec.id) ?? []).length}
                </span>
              </div>
              {isOpen && (
                <ul className="ml-6 border-l border-gray-100 pl-1">
                  {(bySection.get(sec.id) ?? []).map((s) => (
                    <li key={s.key}>
                      <label
                        className={`flex select-none items-center gap-1.5 rounded px-1 py-0.5 text-[11px] ${
                          s.noAi
                            ? 'cursor-not-allowed text-gray-400'
                            : 'cursor-pointer text-gray-700 hover:bg-gray-50'
                        }`}
                        title={s.noAi ? 'No AI help for this task' : s.label}
                      >
                        <input
                          type="checkbox"
                          aria-label={`Slide ${s.index + 1}: ${s.label}`}
                          checked={selected.has(s.key)}
                          disabled={s.noAi}
                          // Shift-click on the box ticks the range since the last click.
                          onChange={(e) =>
                            toggleSlide(s.index, (e.nativeEvent as MouseEvent).shiftKey === true)
                          }
                          className="h-3.5 w-3.5 shrink-0 accent-blue-600"
                        />
                        <span className="w-5 shrink-0 text-right text-gray-400">
                          {s.index + 1}.
                        </span>
                        <span className="min-w-0 flex-1 truncate">{s.label}</span>
                        {s.key === currentKey && (
                          <span className="rounded bg-blue-50 px-1 text-[9px] text-blue-600">
                            on screen
                          </span>
                        )}
                        {s.noAi && <span className="text-[9px]">no AI</span>}
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>

      <div className="border-t border-gray-200 px-3 py-2">
        <div className="mb-1.5 text-[10px] text-gray-500" aria-live="polite">
          {keys.length
            ? `${keys.length} slide${keys.length === 1 ? '' : 's'} selected, about ${words.toLocaleString()} words`
            : 'Nothing selected yet. Tick slides or a sub-section. Shift-click picks a range.'}
          {tooLong && (
            <span className="block text-amber-700">
              That is a lot of text: only the first part will be used.
            </span>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg px-3 py-1 text-xs text-gray-600 hover:bg-gray-100"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!keys.length}
            onClick={() => onApply(keys)}
            className="rounded-lg bg-blue-600 px-3 py-1 text-xs font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-gray-300"
          >
            {actionLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export default LessonScopePicker;
