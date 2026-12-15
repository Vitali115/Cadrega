import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { BrowserError } from "./errors";

const inside = (root: string, path: string) => {
  const rest = relative(root, path);
  return rest !== "" && !rest.startsWith("..") && !isAbsolute(rest);
};
const rejected = (message: string) =>
  new BrowserError("UploadRejected", message, { phase: "upload" });

/**
 * The files an agent may hand to a page: regular files of the conversation's
 * workspace, given relative to it or as absolute paths inside it, followed
 * through symlinks only while they stay inside. No size cap: the page reads
 * them when it submits.
 */
export async function workspaceFiles(cwd: string, paths: string[]) {
  if (!cwd)
    throw rejected("This conversation has no workspace folder to upload from.");
  const root = await realpath(cwd).catch(() => {
    throw rejected("The conversation's workspace folder does not exist.");
  });
  const lexicalRoot = resolve(cwd);
  const files: string[] = [];
  for (const path of paths) {
    const lexical = isAbsolute(path) ? resolve(path) : resolve(root, path);
    if (!inside(root, lexical) && !inside(lexicalRoot, lexical))
      throw rejected(
        `${path} is outside the workspace (${cwd}). Upload files from the workspace, or copy the file there first.`,
      );
    const real = await realpath(lexical).catch(() => {
      throw rejected(`${path} does not exist in the workspace.`);
    });
    if (!inside(root, real))
      throw rejected(`${path} links outside the workspace; upload the file itself.`);
    const info = await stat(real);
    if (!info.isFile()) throw rejected(`${path} is not a regular file.`);
    if (!files.includes(real)) files.push(real);
  }
  return files;
}
