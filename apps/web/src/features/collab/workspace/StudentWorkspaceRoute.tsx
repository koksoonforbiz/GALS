import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../../../lib/api';
import { useActivityLog } from '../../../lib/activity-log';
import { BiometricsWrapper } from '../../../components/student/BiometricsWrapper';
import {
  clearCaptureOverrides,
  setCaptureOverrides,
} from '../../../lib/recording/captureOverrides';
import CollabWorkspace, { type CaptureSettings } from './CollabWorkspace';

/** Lean replay (Prompt 9): one periodic snapshot every 10 s, plus one per panel or document switch. */
export const LEAN_SNAPSHOT_MS = 10_000;
/** The editor's pixels are masked in lean snapshots: the document is rebuilt from its edit history. */
export const COLLAB_MASK_SELECTOR = '[data-replay-mask]';
/**
 * Sensing never waits longer than this for the settings (it then starts with
 * today's defaults) or for the learning session.
 */
const SETTINGS_WAIT_MS = 5_000;

/**
 * The student workspace route (Prompt 9). The permission gate (tab sharing
 * and webcam) already covers every signed-in student page; this adds what
 * lesson pages have: webcam recording with the camera guard, eye tracking
 * and its calibration, and the sensing banner (BiometricsWrapper). The
 * course's capture settings are loaded first and set as overrides (I9), so
 * the first webcam segment already uses them; they are cleared on leaving.
 */
export default function StudentWorkspaceRoute() {
  const { courseId = '' } = useParams<{ courseId: string }>();
  const { sessionId } = useActivityLog();
  const [ready, setReady] = useState(false);
  const [waitedOut, setWaitedOut] = useState(false);
  const [capture, setCapture] = useState<CaptureSettings | null>(null);

  useEffect(() => {
    let live = true;
    const done = () => {
      if (live) setReady(true);
    };
    const timer = window.setTimeout(() => {
      done();
      if (live) setWaitedOut(true);
    }, SETTINGS_WAIT_MS);
    api
      .get<CaptureSettings>(`/collab/courses/${courseId}/capture`)
      .then((s) => {
        if (!live) return;
        setCaptureOverrides({
          ...(s.webcamKbps ? { webcamBitsPerSecond: s.webcamKbps * 1000 } : {}),
          ...(s.snapshotMode === 'lean'
            ? { snapshotIntervalMs: LEAN_SNAPSHOT_MS, maskSelector: COLLAB_MASK_SELECTOR }
            : {}),
        });
        setCapture(s);
      })
      .catch(() => {
        // today's defaults
      })
      .finally(done);
    return () => {
      live = false;
      window.clearTimeout(timer);
      clearCaptureOverrides();
    };
  }, [courseId]);

  // BiometricsWrapper renders its children bare until the session exists and
  // wraps them afterwards, which would mount the workspace twice (and clear
  // anything typed in the first second). Wait for the session, briefly.
  if (!ready || (!sessionId && !waitedOut))
    return <div className="p-6 text-sm text-gray-500">Opening the workspace...</div>;
  return (
    <BiometricsWrapper>
      <CollabWorkspace capture={capture} />
    </BiometricsWrapper>
  );
}
