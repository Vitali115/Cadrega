/** A path as the eye reads it: the folder quiet, the file name bright. */
export function splitPath(path: string) {
  const slash = path.lastIndexOf("/");
  return { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}
