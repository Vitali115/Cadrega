// A document-owner fixture loads the production preload as an Electron main frame.
export async function loadMainFramePreload<T>(load: () => Promise<T>): Promise<T> {
  const previous = Object.getOwnPropertyDescriptor(process, "isMainFrame");
  Object.defineProperty(process, "isMainFrame", { configurable: true, value: true });
  try {
    return await load();
  } finally {
    if (previous) Object.defineProperty(process, "isMainFrame", previous);
    else Reflect.deleteProperty(process, "isMainFrame");
  }
}
