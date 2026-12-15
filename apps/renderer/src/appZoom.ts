/** The bridge speaks in whole percentages. Only Electron converts to a factor. */
export interface AppZoom {
  get(): Promise<number>;
  step(delta: 1 | -1): Promise<number>;
  reset(): Promise<number>;
  onChange(listener: (percent: number) => void): () => void;
}

export type ZoomCommand = 1 | -1 | 0;

export function zoomCommand(key: string): ZoomCommand | null {
  if (key === "+" || key === "=") return 1;
  if (key === "-") return -1;
  if (key === "0") return 0;
  return null;
}

/** Start the next step on the grid even with an old fractional Chromium preference. */
export function zoomPercent(current: number, command: ZoomCommand) {
  if (!command) return 100;
  const step = command > 0 ? Math.floor(current / 10) + 1 : Math.ceil(current / 10) - 1;
  return Math.max(25, Math.min(500, step * 10));
}
