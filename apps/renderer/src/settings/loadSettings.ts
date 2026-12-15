// Share Vite's import promise (including its stylesheet) with the native surface's preload.
let pending: Promise<typeof import("./Settings")> | undefined;
export const loadSettings = () => (pending ??= import("./Settings"));
