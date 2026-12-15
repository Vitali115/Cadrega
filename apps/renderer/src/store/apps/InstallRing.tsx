/** The circle's length for r = 9.5 in a 24 × 24 box. */
export const RING_LENGTH = 2 * Math.PI * 9.5;
export const clampProgress = (value: number | undefined) => (value === undefined || !Number.isFinite(value) ? 0 : Math.max(0, Math.min(1, value)));

/**
 * The ring a «Ottieni» or «Aggiorna» pill becomes (frames 13 and 14): the share done drawn round, a
 * stop square in the middle. The arc eases between the core's pushes, so it never jumps.
 */
export function InstallRing({ progress, label, onStop }: { progress: number; label: string; onStop?: () => void }) {
  const offset = RING_LENGTH * (1 - clampProgress(progress));
  const body = (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle className="tr" cx="12" cy="12" r="9.5" />
      <circle className="pg" cx="12" cy="12" r="9.5" style={{ strokeDashoffset: offset }} />
      <rect x="9" y="9" width="6" height="6" rx="1.2" />
    </svg>
  );
  const value = Math.round(clampProgress(progress) * 100);
  return onStop ? (
    <button type="button" className="ax-ringbtn" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label={`${label}: ${value}%`} onClick={onStop}>
      {body}
    </button>
  ) : (
    <span className="ax-ringbtn" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label={`${label}: ${value}%`}>
      {body}
    </span>
  );
}

/** Before the first share is known: a turning arc. */
export function PrepSpinner({ label }: { label: string }) {
  return (
    <span className="ax-prep" role="status" aria-label={label}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="9.5" />
      </svg>
    </span>
  );
}
