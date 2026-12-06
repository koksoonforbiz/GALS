import { useEffect, useLayoutEffect, useRef, type ReactElement } from 'react';
import { render, unmountComponentAtNode } from 'react-dom';

/**
 * Renders its element in a separate, synchronous (legacy mode) React root.
 *
 * FortuneSheet 1.0.4 runs its keyboard handling inside a state updater and
 * reads the cell editor's text from the page there. In React 18's concurrent
 * mode an updater can run again later (when a lower-priority update in the
 * same queue is processed), by which time the editor is closed: the replayed
 * Enter or Delete then writes an empty cell, and a member's own typing
 * vanished from their grid while teammates had the sheet open. A legacy root
 * processes every update at once, in order, so updaters never run again.
 */
export function SyncRoot({
  element,
  className,
}: {
  element: ReactElement | null;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (host.current) render(element ?? <></>, host.current);
  }, [element]);
  useEffect(() => {
    const h = host.current;
    return () => {
      if (h) window.setTimeout(() => unmountComponentAtNode(h), 0);
    };
  }, []);
  return <div ref={host} className={className} />;
}
