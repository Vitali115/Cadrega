import { constants, realpathSync } from "node:fs";
import { access, lstat, readdir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { z } from "zod";
import type { BinaryProvider, ProviderVersion } from "@cadrega/contracts";
import { environmentBinary, programNames } from "../../providers/src/provider-binary";
import { MISTRAL_SYSTEM_FOLDERS } from "../../providers/src/mistral-protocol";
import { homeOf, pathFolders, programFiles } from "../../providers/src/program-path";
import { jsonFile } from "./json-file";

const pathField = z.string().max(1024).optional();
const schema = z.strictObject({ codex: pathField, opencode: pathField, grok: pathField, meta: pathField, mistral: pathField });
type Overrides = z.infer<typeof schema>;

export interface Binary {
  path: string;
  real: string;
}

export async function executable(path: string): Promise<Binary | null> {
  try {
    if (!isAbsolute(path)) return null;
    const link = await lstat(path);
    if (!link.isFile() && !link.isSymbolicLink()) return null;
    const real = await realpath(path);
    if (!(await stat(real)).isFile()) return null;
    await access(real, constants.X_OK);
    return { path, real };
  } catch {
    return null;
  }
}

const stem = (path: string) => basename(path).replace(/\.(exe|cmd)$/i, "");
// The user's path must have the exact launcher name. Allow the corresponding package
// entry points behind symlinks, never a launcher named "codex" pointing at /bin/sh.
function allowedTarget(provider: BinaryProvider, real: string) {
  const name = stem(real);
  if (name === programNames[provider]) return true;
  switch (provider) {
    case "codex": return /^(codex\.js|codex-(aarch64|x86_64|arm64)-[a-z0-9-]+)$/.test(name);
    case "grok": return /^grok(-\d+[.\w-]*|\.js)$/.test(name);
    case "meta": return /^muse(-bin(-\d+[.\w-]*)?|\.js)$/.test(name);
    case "opencode": return /^opencode(\.js|-(darwin|linux|windows)-[\w-]+)$/.test(name);
    // A Python entry point keeps its name in every layout (uv tool, pipx, Homebrew, a venv).
    case "mistral": return false;
  }
}

export async function validBinary(provider: BinaryProvider, path: string) {
  if (path.length > 1024 || /[\0\r\n]/.test(path) || path.split(/[\\/]/).includes("..") || stem(path) !== programNames[provider]) return false;
  const binary = await executable(path);
  return !!binary && allowedTarget(provider, binary.real);
}

export class ProviderBinaries {
  private file;
  private paths: Overrides = {};
  constructor(dataDir: string) {
    this.file = jsonFile(dataDir, "provider-binaries", schema);
  }

  async load() {
    const saved = await this.file.get().catch(() => null);
    this.paths = {};
    for (const provider of Object.keys(programNames) as BinaryProvider[]) {
      const path = saved?.[provider];
      if (path && await validBinary(provider, path)) this.paths[provider] = path;
    }
  }

  configured(provider: BinaryProvider) {
    return this.paths[provider];
  }

  get(provider: BinaryProvider) {
    const path = this.paths[provider];
    if (path) {
      // Recheck the target at launch: package managers routinely repoint links.
      if (!allowedTarget(provider, realpathSync(path))) throw new Error("Invalid CLI target");
    }
    return path;
  }

  async set(provider: BinaryProvider, path: string | null) {
    if (path !== null && !(await validBinary(provider, path))) throw new Error("Invalid CLI executable");
    await this.file.update(current => {
      const next = { ...current };
      if (path === null) delete next[provider];
      else next[provider] = path;
      return schema.parse(next);
    });
    if (path === null) delete this.paths[provider];
    else this.paths[provider] = path;
  }
}

export function installMethod(binary: Binary): NonNullable<ProviderVersion["installMethod"]> {
  const real = binary.real.replaceAll("\\", "/");
  const path = binary.path.replaceAll("\\", "/");
  if (real.includes(".app/Contents/") || path.includes(".app/Contents/")) return "app";
  if (real.includes("pnpm")) return "pnpm";
  if (real.includes("/.bun/")) return "bun";
  if (real.includes("/node_modules/")) return "npm";
  if (/\/(Cellar|Caskroom|homebrew|\.?linuxbrew)\//.test(real)) return "brew";
  if ([path, real].some(p => /\/(\.local\/bin|\.opencode\/bin|standalone\/releases)\//.test(p))) return "standalone";
  return "unknown";
}

export function binarySource(binary: Binary): string {
  const method = installMethod(binary);
  if (method === "brew") return "homebrew";
  if (method === "app") return "codex-app";
  if (method === "unknown" || method === "standalone") return binary.path.includes("/.local/bin/") ? "local-bin" : "path";
  return method;
}

export async function pathCommand(name: string, env: NodeJS.ProcessEnv) {
  const dirs = pathFolders(env).filter(isAbsolute);
  if (name === "npm" || name === "node") dirs.push(...await extraFolders(homeOf(env)));
  for (const dir of new Set(dirs)) {
    for (const file of programFiles(name, env)) {
      const bin = await executable(join(dir, file));
      if (bin) return bin;
    }
  }
  return null;
}

async function extraFolders(home: string | undefined, provider?: BinaryProvider) {
  const dirs = ["/opt/homebrew/bin", "/usr/local/bin", "/home/linuxbrew/.linuxbrew/bin"];
  if (home && isAbsolute(home)) {
    dirs.push(join(home, ".local/bin"), join(home, ".volta/bin"));
    if (provider) {
      for (const sub of [".opencode/bin", ".grok/bin", ".bun/bin", "Library/pnpm", ".local/share/pnpm"]) dirs.push(join(home, sub));
    }
    for (const sub of [".nvm/versions/node", ".fnm/node-versions", ".local/share/fnm/node-versions", "Library/Application Support/fnm/node-versions", ".volta/tools/image/node"]) {
      const dir = join(home, sub);
      for (const v of await readdir(dir).catch(() => [])) {
        if (/^v?\d+[.\d]*$/.test(v)) dirs.push(join(dir, v, sub.includes("fnm") ? "installation/bin" : "bin"));
      }
    }
  }
  if (provider === "codex" && process.platform === "darwin") {
    const resources = "Applications/Codex.app/Contents/Resources";
    dirs.push(join("/", resources));
    if (home) dirs.push(join(home, resources));
  }
  return dirs;
}

/** Preserve launch order. Additional discoveries are choices, never launched or auto-selected. */
export async function discover(provider: BinaryProvider, env: NodeJS.ProcessEnv, custom?: string) {
  const named = environmentBinary(provider, env);
  // An empty CADREGA_MISTRAL_BINARY names nothing, as the adapter reads it.
  const override = (provider === "mistral" ? named?.trim() || undefined : named) ?? custom;
  const home = homeOf(env);
  const names = programFiles(programNames[provider], env);
  const inFolders = (dirs: string[]) => dirs.filter(isAbsolute).flatMap(dir => names.map(name => join(dir, name)));
  const normal = inFolders(pathFolders(env));
  if (home && (provider === "opencode" || provider === "meta")) {
    normal.push(...inFolders([join(home, provider === "opencode" ? ".opencode" : ".local", "bin")]));
  }
  // The order the Mistral Vibe adapter starts it in (mistral-protocol.ts `findMistralBinary`): where
  // Mistral's installer and the package managers put it, then PATH.
  if (provider === "mistral")
    normal.unshift(...inFolders([...(home ? [join(home, ".local", "bin")] : []), ...(process.platform === "win32" ? [] : MISTRAL_SYSTEM_FOLDERS)]));
  const active = override === undefined ? normal : [override];
  const paths = new Set([...active, ...normal, ...inFolders(await extraFolders(home, provider))]);
  const found = new Map<string, Binary>();
  for (const bin of await Promise.all([...paths].map(executable))) {
    if (!bin || found.has(bin.real)) continue;
    if (bin.path === custom && !allowedTarget(provider, bin.real)) continue;
    found.set(bin.real, bin);
  }
  const copies = [...found.values()];
  const binary = copies.find(b => active.includes(b.path)) ?? null;
  const alternatives = copies.filter(b => b !== binary && stem(b.path) === programNames[provider] && allowedTarget(provider, b.real));
  return { binary, alternatives, override };
}
