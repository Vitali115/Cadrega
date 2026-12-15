import path from "node:path";

/**
 * The file of the renderer's folder a request's path names, or none when it leads outside it (or
 * is the folder itself). Confined by the platform's own separator: on Windows `resolve` writes
 * backslashes, so a check for `root + "/"` refused every file there (every page and asset of the
 * window answered 403). A backslash or `..` encoded in the path is resolved first, then confined.
 * `paths` is node:path (the tests give `path.win32` and `path.posix`).
 */
export function rendererFile(root: string, pathname: string, paths: Pick<typeof path, "resolve" | "sep"> = path): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname === "/" ? "/index.html" : pathname);
  } catch {
    return undefined;
  }
  // A NUL ends a name for the system: never a file's.
  if (decoded.includes("\0")) return undefined;
  const base = paths.resolve(root);
  const file = paths.resolve(base, "." + decoded);
  return file.startsWith(base.endsWith(paths.sep) ? base : base + paths.sep) ? file : undefined;
}
