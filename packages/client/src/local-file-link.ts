/** Absolute Markdown file links are files, never routes below the renderer. */
export function localFileLink(
  href: string,
): { cwd: string; path: string } | null {
  let path = href;
  try {
    if (path.startsWith("file:")) {
      const url = new URL(path);
      if (url.hostname && url.hostname !== "localhost") return null;
      path = url.pathname;
    }
    if (!path.startsWith("/") || path.startsWith("//")) return null;
    // Line references belong to the link, not to the filename.
    path = decodeURIComponent(
      path.replace(/#L\d+(?:C\d+)?$/, "").replace(/:\d+(?::\d+)?$/, ""),
    );
    if (/[\x00-\x1f]/.test(path) || path.endsWith("/")) return null;
    const slash = path.lastIndexOf("/");
    return { cwd: path.slice(0, slash) || "/", path: path.slice(slash + 1) };
  } catch {
    return null;
  }
}
