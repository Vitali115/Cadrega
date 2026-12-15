/** A file field's `accept` as the panel's filters: its extensions, and the usual ones of its image, audio and video kinds. */
export function acceptFilters(accept: string): Array<{ name: string; extensions: string[] }> {
  const kinds: Record<string, string[]> = {
    image: ["png", "jpg", "jpeg", "gif", "webp", "heic", "svg", "bmp", "tiff"],
    audio: ["mp3", "m4a", "wav", "aac", "ogg", "flac"],
    video: ["mp4", "mov", "m4v", "webm", "mkv"],
  };
  const named: Record<string, string[]> = { jpeg: ["jpg", "jpeg"], "svg+xml": ["svg"], quicktime: ["mov"], mpeg: ["mp3", "mpeg"], plain: ["txt"] };
  const extensions = new Set<string>();
  for (const part of accept.split(",").map((p) => p.trim().toLowerCase()).filter(Boolean)) {
    if (part.startsWith(".")) extensions.add(part.slice(1));
    else {
      const [kind, sub] = part.split("/");
      if (!sub) continue;
      if (sub === "*") {
        // A kind without usual extensions (application/*): every file.
        if (!kinds[kind]) return [];
        kinds[kind].forEach((e) => extensions.add(e));
      } else (named[sub] ?? [sub]).forEach((e) => extensions.add(e));
    }
  }
  return extensions.size ? [{ name: "Files", extensions: [...extensions] }] : [];
}
