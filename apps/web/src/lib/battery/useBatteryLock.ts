/**
 * Assessment lock, browser side (docs/assessment/IMPLEMENTATION_PLAN.md §4).
 * While the learner has an open battery occasion, every other student page
 * sends them back to it, and the Layout leaves out the learner prompts and
 * the sign-out reflection. The server refuses AI help and course content
 * anyway (403 BATTERY_LOCKED); this keeps the screen in step with it.
 *
 * The lock is read fresh on every navigation, and again when the battery
 * page announces a submit, so a stale "locked" never bounces a learner back.
 */
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { BatteryLockState } from '@ats/shared';
import { api } from '../api';

export const BATTERY_LOCK_CHANGED = 'ats:battery-lock-changed';

export const batteryPath = (courseId: string, slug: string) =>
  `/student/courses/${courseId}/battery/${slug}`;

/** Test pages: no learner prompts there, locked or not (decision 9, 2026-11-26). */
export const isTestPage = (path: string) => /\/(battery|knowledge-check|puzzles)\//.test(path);

export function useBatteryLock(enabled: boolean): BatteryLockState {
  const location = useLocation();
  const navigate = useNavigate();
  const [lock, setLock] = useState<BatteryLockState>({ locked: false });
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const bump = () => setTick((t) => t + 1);
    window.addEventListener(BATTERY_LOCK_CHANGED, bump);
    return () => window.removeEventListener(BATTERY_LOCK_CHANGED, bump);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let off = false;
    api
      .get<BatteryLockState>('/battery/lock')
      .then((l) => {
        if (off) return;
        setLock(l);
        if (l.locked && l.courseId && l.slug) {
          const target = batteryPath(l.courseId, l.slug);
          if (location.pathname !== target) navigate(target, { replace: true });
        }
      })
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, [enabled, location.pathname, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  return lock;
}
