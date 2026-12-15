import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, writeFile, copyFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  cadregaAppSchema,
  type AppStoreChangelogEntry,
  type AppStoreInfo,
  type AppStoreMedia,
  type CadregaApp,
} from "@cadrega/contracts";
import { normalizeEntry, type Normalized } from "../wallet/scan";
import { excluded, readFolder } from "../../../shared/src/folder-scope";
import type { AdmittedFolder } from "../folder-rule";

/**
 * What a package on disk says it is (docs/apps.md). The format is Agent Plugins 1.0
 * (`plugin.json`, `mcp.json`, `skills/`), with `com.cadrega/app.json` for what only Cadrega
 * has. Codex's and Claude's own manifests are read too, so what those apps already have can
 * come along. Reading runs nothing: a package is only ever text until the person installs it.
 */

const AGENT_PLUGIN_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const AGENT_MCP_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
const NAME = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;
const MAX_FILES = 20_000;
const MAX_BYTES = 500_000_000;
const STORE_DESC_CHARS = 4_000;
const STORE_STORY_CHARS = 12_000;
const STORE_CHANGELOG_CHARS = 16_000;
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"]);
const MEDIA_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MEDIA_VIDEO_EXTS = new Set([".mp4", ".webm", ".mov"]);

export type PackageFormat = "agent-plugins" | "codex" | "claude";
export type PackageServer = { name: string; raw: Record<string, unknown> };
export type PackageSkill = { name: string; description: string; directory: string };
export type AppPackage = {
  root: string;
  format: PackageFormat;
  name: string;
  displayName: string;
  description: string;
  version?: string;
  color?: string;
  author?: string;
  keywords?: string[];
  sizeBytes: number;
  servers: PackageServer[];
  skills: PackageSkill[];
  cadrega: CadregaApp;
  /** Validated optional Store listing metadata with package-relative POSIX asset paths. */
  store?: AppStoreInfo;
  /** It points at apps only ChatGPT can reach, and brings nothing else. */
  chatgptOnly: boolean;
  /** What could not be used, in words for the person. One bad part does not stop the rest. */
  problems: string[];
};

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

async function readJson(root: string, candidate: string): Promise<unknown | undefined> {
  const path = await inside(root, candidate);
  if (!path) return undefined;
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
/** Inside the package once links are followed, or nothing. */
async function inside(root: string, path: string) {
  try {
    const real = await realpath(path);
    const base = await realpath(root);
    return real === base || real.startsWith(base + sep) ? real : undefined;
  } catch {
    return undefined;
  }
}

/** Strip raw HTML, embedded Markdown images, and unsafe link schemes from untrusted Store Markdown. */
export function sanitizeStoreMarkdown(raw: string, maxChars = STORE_DESC_CHARS): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, href: string) => {
      const target = href.trim();
      return /^https:\/\//i.test(target) ? `[${label}](${target})` : label;
    })
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .trim()
    .slice(0, maxChars);
}

/** Parse Keep-a-Changelog headings (`## [0.1.0] - 2026-12-06` or `## 0.1.0`) into structured entries. */
export function parseChangelog(raw: string): AppStoreChangelogEntry[] {
  const clean = sanitizeStoreMarkdown(raw, STORE_CHANGELOG_CHARS);
  const lines = clean.split("\n");
  const entries: AppStoreChangelogEntry[] = [];
  let current: { version: string; date?: string; lines: string[] } | null = null;
  for (const line of lines) {
    const match = /^##\s+\[?([^\]\s]+)\]?(?:\s*[-–—]\s*(\d{4}-\d{2}-\d{2}))?\s*$/.exec(line.trim());
    if (match) {
      if (current) entries.push({ version: current.version, ...(current.date ? { date: current.date } : {}), notes: current.lines.join("\n").trim() });
      current = { version: match[1]!.slice(0, 40), ...(match[2] ? { date: match[2] } : {}), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) entries.push({ version: current.version, ...(current.date ? { date: current.date } : {}), notes: current.lines.join("\n").trim() });
  return entries.filter((entry) => entry.version && entry.notes).slice(0, 20);
}

async function packageSizeBytes(root: string): Promise<number> {
  const base = await realpath(root).catch(() => undefined);
  if (!base) return 0;
  let total = 0;
  let count = 0;
  const walk = async (dir: string) => {
    if (await realpath(dir).catch(() => null) !== dir) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      if (++count > MAX_FILES) return;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const info = await lstat(full).catch(() => undefined);
        if (info?.isFile()) total += info.size;
      }
    }
  };
  await walk(base);
  return total;
}

async function resolveInsideAsset(
  root: string,
  rel: string,
  allowedExts: ReadonlySet<string> | null,
  label: string,
  problems: string[],
): Promise<{ abs: string; rel: string } | undefined> {
  if (isAbsolute(rel) || /^[a-z][a-z0-9+.-]*:/i.test(rel) || rel.includes("\\") || rel.split("/").includes("..")) {
    problems.push(`Store ${label} must be a relative path inside the package.`);
    return undefined;
  }
  const abs = await inside(root, join(root, rel));
  if (!abs) {
    problems.push(`Store ${label} (${rel}) is missing or points outside the package.`);
    return undefined;
  }
  const info = await lstat(abs).catch(() => undefined);
  if (!info?.isFile()) {
    problems.push(`Store ${label} (${rel}) is not a file.`);
    return undefined;
  }
  if (allowedExts && !allowedExts.has(extname(abs).toLowerCase())) {
    problems.push(`Store ${label} (${rel}) uses an unsupported file type.`);
    return undefined;
  }
  const base = await realpath(root);
  return { abs, rel: relative(base, abs).split(sep).join("/") };
}

async function readStoreMeta(
  root: string,
  cadrega: CadregaApp,
  author: string | undefined,
  keywords: string[] | undefined,
  face: Record<string, unknown> | undefined,
  problems: string[],
): Promise<AppStoreInfo | undefined> {
  const raw = cadrega.store ?? {};
  const out: AppStoreInfo = {
    ...(author ? { author } : {}),
    ...(keywords?.length ? { keywords } : {}),
  };
  const publisher = raw.author ?? text(face?.developerName)?.slice(0, 80);
  if (publisher) out.author = publisher;
  const color = raw.brandColorDark ?? text(face?.brandColorDark);
  if (color && /^#[0-9a-f]{6}$/i.test(color)) out.brandColorDark = color;
  const description = text(face?.longDescription);
  if (!raw.description && description) out.description = sanitizeStoreMarkdown(description, STORE_DESC_CHARS);
  if (raw.tagline) out.tagline = raw.tagline.trim().slice(0, 80);
  const category = raw.category ?? text(face?.category)?.slice(0, 80);
  if (category) out.category = category;
  if (raw.repository) out.repository = raw.repository;
  if (raw.homepage) out.homepage = raw.homepage;
  if (raw.license) out.license = raw.license.trim().slice(0, 60);
  if (raw.platforms?.length) out.platforms = raw.platforms.slice(0, 12);

  for (const [field, fallback] of [["icon", "logo"], ["iconDark", "logoDark"], ["composerIcon", "composerIcon"]] as const) {
    const path = raw[field] ?? text(face?.[fallback]);
    if (!path) continue;
    const resolved = await resolveInsideAsset(root, path, IMAGE_EXTS, field, problems);
    if (resolved) out[field] = resolved.rel;
  }
  if (raw.description) {
    const resolved = await resolveInsideAsset(root, raw.description, null, "description", problems);
    if (resolved) {
      const content = await readFile(resolved.abs, "utf8").catch(() => undefined);
      if (content !== undefined) {
        const clean = sanitizeStoreMarkdown(content, STORE_DESC_CHARS);
        if (clean) out.description = clean;
      }
    }
  }
  if (raw.media?.length) {
    const media: AppStoreMedia[] = [];
    for (const item of raw.media.slice(0, 8)) {
      const exts = item.kind === "video" ? MEDIA_VIDEO_EXTS : MEDIA_IMAGE_EXTS;
      const src = await resolveInsideAsset(root, item.src, exts, `media (${item.kind})`, problems);
      if (!src) continue;
      if (item.kind === "video") {
        let poster: string | undefined;
        if (item.poster) {
          const resolvedPoster = await resolveInsideAsset(root, item.poster, MEDIA_IMAGE_EXTS, "video poster", problems);
          if (resolvedPoster) poster = resolvedPoster.rel;
        }
        media.push({ kind: "video", src: src.rel, ...(poster ? { poster } : {}), ...(item.caption ? { caption: item.caption.trim().slice(0, 240) } : {}) });
      } else {
        media.push({ kind: "image", src: src.rel, ...(item.caption ? { caption: item.caption.trim().slice(0, 240) } : {}) });
      }
    }
    if (media.length) out.media = media;
  }
  if (raw.story) {
    const bodyFile = await resolveInsideAsset(root, raw.story.body, null, "story body", problems);
    const bodyText = bodyFile ? await readFile(bodyFile.abs, "utf8").catch(() => undefined) : undefined;
    const cleanBody = bodyText ? sanitizeStoreMarkdown(bodyText, STORE_STORY_CHARS) : undefined;
    let art: string | undefined;
    if (raw.story.art) {
      const resolvedArt = await resolveInsideAsset(root, raw.story.art, MEDIA_IMAGE_EXTS, "story art", problems);
      if (resolvedArt) art = resolvedArt.rel;
    }
    if (cleanBody) {
      out.story = {
        eyebrow: raw.story.eyebrow.trim().slice(0, 60),
        title: raw.story.title.trim().slice(0, 120),
        ...(raw.story.subtitle ? { subtitle: raw.story.subtitle.trim().slice(0, 200) } : {}),
        ...(art ? { art } : {}),
        body: cleanBody,
      };
    }
  }
  if (raw.changelog) {
    const resolved = await resolveInsideAsset(root, raw.changelog, null, "changelog", problems);
    if (resolved) {
      const content = await readFile(resolved.abs, "utf8").catch(() => undefined);
      if (content) {
        const parsed = parseChangelog(content);
        if (parsed.length) out.changelog = parsed;
      }
    }
  }
  if (raw.docs) {
    if (raw.docs.startsWith("https://")) out.docs = raw.docs;
    else {
      const resolved = await resolveInsideAsset(root, raw.docs, null, "docs", problems);
      if (resolved) out.docs = resolved.rel;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** The frontmatter fields of a SKILL.md: `name:` and `description:` lines, quoted or not. */
export function skillFrontmatter(content: string) {
  const block = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1];
  if (!block) return {};
  const field = (name: string) => {
    const line = new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(block)?.[1]?.trim();
    if (!line) return undefined;
    const quoted = /^(["'])(.*)\1$/.exec(line);
    return quoted ? quoted[2] : line;
  };
  return { name: field("name"), description: field("description") };
}

async function readSkills(root: string, relativePath: string, problems: string[]): Promise<PackageSkill[]> {
  const folder = join(root, relativePath);
  const base = await inside(root, folder);
  if (!base) return [];
  const skills: PackageSkill[] = [];
  const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const directory = join(base, entry.name);
    const file = await inside(root, join(directory, "SKILL.md"));
    if (!file) {
      if (entry.isSymbolicLink()) problems.push(`The skill ${entry.name} points outside the package.`);
      continue;
    }
    const { name, description } = skillFrontmatter(await readFile(file, "utf8"));
    if (!name || !description) {
      problems.push(`The skill ${entry.name} says no name or description.`);
      continue;
    }
    skills.push({ name: name.slice(0, 80), description: description.slice(0, 600), directory });
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

/** `mcp.json` is strict in Agent Plugins; `.mcp.json` of the other two is whatever they accept. */
async function readServers(root: string, manifest: Record<string, unknown>, format: PackageFormat, problems: string[]): Promise<PackageServer[]> {
  let raw: unknown;
  try {
    if (format === "agent-plugins") {
      raw = await readJson(root, join(root, "mcp.json"));
      if (raw === undefined) return [];
      const holder = record(raw);
      if (holder?.$schema !== AGENT_MCP_SCHEMA || !record(holder.mcpServers)) {
        problems.push("mcp.json is not the Agent Plugins format, so its servers were left out.");
        return [];
      }
    } else {
      const declared = manifest.mcpServers;
      if (record(declared)) raw = declared;
      else if (typeof declared === "string") {
        raw = await readJson(root, join(root, declared));
      } else raw = await readJson(root, join(root, ".mcp.json"));
    }
  } catch {
    problems.push("Its MCP configuration could not be read.");
    return [];
  }
  const holder = record(raw);
  const servers = record(holder?.mcpServers) ?? holder;
  if (!servers) return [];
  const list: PackageServer[] = [];
  for (const [name, entry] of Object.entries(servers)) {
    if (name.startsWith("$")) continue;
    const server = record(entry);
    if (!server) {
      problems.push(`The server ${name} could not be read.`);
      continue;
    }
    if (server.type === "sse") {
      problems.push(`The server ${name} uses the old HTTP+SSE transport, which Cadrega does not carry.`);
      continue;
    }
    list.push({ name, raw: server });
  }
  return list;
}

export async function readPackage(root: string): Promise<AppPackage> {
  const problems: string[] = [];
  const standard = await inside(root, join(root, "plugin.json"));
  const candidates: [PackageFormat, string][] = standard
    ? [["agent-plugins", standard]]
    : [
        ["codex", join(root, ".codex-plugin/plugin.json")],
        ["claude", join(root, ".claude-plugin/plugin.json")],
      ];
  let format: PackageFormat | undefined;
  let manifest: Record<string, unknown> | undefined;
  for (const [kind, path] of candidates) {
    const parsed = await readJson(root, path).catch(() => {
      throw new Error("Its manifest is not valid JSON.");
    });
    if (parsed === undefined) continue;
    manifest = record(parsed);
    format = kind;
    break;
  }
  if (!manifest || !format) throw new Error("This folder has no plugin.json, so it is not a package.");
  if (format === "agent-plugins") {
    if (manifest.$schema !== AGENT_PLUGIN_SCHEMA) throw new Error("plugin.json does not declare the Agent Plugins version Cadrega reads.");
    if (typeof manifest.name !== "string" || !NAME.test(manifest.name) || /--|\.\./.test(manifest.name)) throw new Error("plugin.json has no valid name.");
  }
  const name = text(manifest.name)?.toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 64);
  if (!name) throw new Error("plugin.json has no name.");
  const face = record(manifest.interface);
  const authorObj = record(manifest.author);
  const author = (text(authorObj?.name) ?? text(manifest.author))?.slice(0, 80);
  const keywords = Array.isArray(manifest.keywords)
    ? manifest.keywords.filter((item): item is string => typeof item === "string" && !!item.trim()).map((item) => item.trim().slice(0, 40)).slice(0, 12)
    : undefined;

  const skillsPath = format === "agent-plugins" ? "skills" : (text(manifest.skills)?.replace(/^\.\//, "") ?? "skills");
  const skills = await readSkills(root, skillsPath, problems);
  const servers = await readServers(root, manifest, format, problems);

  // The manifest's `extensions` and the folder are the two forms the standard gives a client.
  let cadrega: CadregaApp = {};
  const extension = record(record(manifest.extensions)?.["com.cadrega"]);
  const file = await readJson(root, join(root, "com.cadrega/app.json")).catch(() => {
    problems.push("com.cadrega/app.json is not valid JSON.");
    return undefined;
  });
  const declared = file ?? extension;
  if (declared !== undefined) {
    const parsed = cadregaAppSchema.safeParse(declared);
    if (parsed.success) cadrega = parsed.data;
    else problems.push(`Its Cadrega settings could not be read, so it shows only what the standard says. ${parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".") || "app.json"}: ${issue.message}.`).join(" ")}`);
  }

  if (format === "claude" && !servers.length && !skills.length && !cadrega.surfaces?.tab && !cadrega.surfaces?.activity) {
    const commands = await inside(root, join(root, "commands"));
    if (commands && (await readdir(commands).catch(() => [])).length) {
      problems.push("Cadrega cannot import Claude commands. This plugin provides no importable tools or skills.");
    }
  }

  const [store, sizeBytes] = await Promise.all([
    readStoreMeta(root, cadrega, author, keywords, format === "codex" ? face : undefined, problems),
    packageSizeBytes(root),
  ]);

  const apps = await readJson(root, join(root, typeof manifest.apps === "string" ? manifest.apps : ".app.json")).catch(() => undefined);
  const hostedApps = !!record(record(apps)?.apps) && Object.keys(record(record(apps)?.apps)!).length > 0;
  return {
    root,
    format,
    name,
    displayName: (cadrega.label ?? text(face?.displayName) ?? text(manifest.displayName) ?? name).slice(0, 80),
    description: (text(face?.shortDescription) ?? text(manifest.description) ?? "").slice(0, 400),
    ...(text(manifest.version) ? { version: text(manifest.version)!.slice(0, 40) } : {}),
    ...(typeof face?.brandColor === "string" && /^#[0-9a-f]{6}$/i.test(face.brandColor) ? { color: face.brandColor } : {}),
    ...(author ? { author } : {}),
    ...(keywords?.length ? { keywords } : {}),
    sizeBytes,
    servers,
    skills,
    cadrega,
    ...(store ? { store } : {}),
    chatgptOnly: hostedApps && !servers.length && !skills.length,
    problems,
  };
}

/** A server of a package, ready for the Wallet: placeholders filled, paths inside the version it belongs to. */
export function packagedServer(server: PackageServer, root: string, data: string): (Normalized & { name: string; environment: Record<string, string>; cwd?: string }) | undefined {
  const fill = (value: string) =>
    value
      .replaceAll("${PLUGIN_ROOT}", root)
      .replaceAll("${CODEX_PLUGIN_ROOT}", root)
      .replaceAll("${CLAUDE_PLUGIN_ROOT}", root)
      .replaceAll("${PLUGIN_DATA}", data)
      .replaceAll("${CODEX_PLUGIN_DATA}", data)
      .replaceAll("${CLAUDE_PLUGIN_DATA}", data);
  const raw = { ...server.raw };
  if (Array.isArray(raw.args)) raw.args = raw.args.map((arg) => (typeof arg === "string" ? fill(arg) : arg));
  if (record(raw.env)) raw.env = Object.fromEntries(Object.entries(record(raw.env)!).filter(([name]) => name !== "PLUGIN_ROOT" && name !== "PLUGIN_DATA").map(([name, value]) => [name, typeof value === "string" ? fill(value) : value]));
  // The standard forbids expansion in a command; the other two formats write the root there.
  if (typeof raw.command === "string") {
    const command = fill(raw.command);
    if (command.startsWith("./") || command.startsWith("../") || (isAbsolute(command) && command.startsWith(root))) {
      const path = resolve(root, command);
      if (relative(root, path).startsWith("..")) return undefined;
      raw.command = path;
    } else raw.command = command;
  }
  // A repository's words: its references stay values to fill in, this computer's environment is not read.
  const normalized = normalizeEntry(raw, {}, { untrusted: true });
  if (!normalized) return undefined;
  const written = typeof raw.cwd === "string" ? fill(raw.cwd) : ".";
  const cwd = resolve(root, written);
  if (normalized.transport.kind === "stdio" && relative(root, cwd).startsWith("..") && relative(data, cwd).startsWith("..")) return undefined;
  return {
    ...normalized,
    name: server.name,
    environment: { PLUGIN_ROOT: root, PLUGIN_DATA: data },
    ...(normalized.transport.kind === "stdio" ? { cwd } : {}),
  };
}

/**
 * A copy of a package and the hash of what it holds, from a folder the rule admitted (or one the
 * core made for itself: `coreFolder`). Every directory is read through `readFolder`, so what the
 * folder's rule leaves out is not copied, nor anything under it, not even as an empty folder.
 * Links that stay inside, at a path the rule shows, are followed and become files; one that points
 * out, at what the rule leaves out, or back above itself is left out, because a version must stand
 * on its own.
 */
export async function copyPackage(from: AdmittedFolder, to: string) {
  const hash = createHash("sha256");
  const problems: string[] = [];
  let files = 0,
    bytes = 0;
  const root = await realpath(from.cwd);
  /** `directory` is relative to the package; `followed`, the linked folders the walk went through. */
  const walk = async (directory: string, into: string, followed: readonly string[]) => {
    await mkdir(into, { recursive: true, mode: 0o700 });
    const entries = (await readFolder(from, directory)).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const target = join(into, entry.name);
      let source = entry.absolute,
        at = entry.path,
        kind = entry.kind;
      if (entry.kind === "link") {
        const real = await inside(root, entry.absolute);
        const linked = real === undefined ? undefined : relative(root, real).split(sep).join("/");
        if (real === undefined || linked === undefined || excluded(from.exclusions, linked)) {
          problems.push(`${entry.path} points outside the package and was left out.`);
          continue;
        }
        const info = await lstat(real);
        kind = info.isDirectory() ? "directory" : info.isFile() ? "file" : "other";
        if (kind === "directory" && (linked === "" || [entry.path, ...followed].some((place) => place === linked || place.startsWith(linked + "/")))) {
          problems.push(`${entry.path} points back above itself and was left out.`);
          continue;
        }
        source = real;
        at = linked;
      }
      if (kind === "directory") {
        await walk(at, target, entry.kind === "link" ? [...followed, entry.path] : followed);
        continue;
      }
      if (kind !== "file") continue;
      const info = await lstat(source);
      if (++files > MAX_FILES || (bytes += info.size) > MAX_BYTES) throw new Error("This package is too large to install.");
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await copyFile(source, target);
      hash.update(entry.path).update("\0").update(await readFile(source)).update("\0");
    }
  };
  await walk("", to, []);
  return { hash: hash.digest("hex").slice(0, 16), problems };
}

/** Each file of a version and the hash of what it holds, for telling what changed from one to the next. */
export async function packageFiles(root: string) {
  const files = new Map<string, string>();
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files.set(relative(root, path), createHash("sha256").update(await readFile(path)).digest("hex"));
  }
  return files;
}

/** A manifest for a package made here, valid Agent Plugins from the first line. */
export async function writeNewPackage(root: string, name: string, description: string, cadrega: CadregaApp, files: Record<string, string>) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const write = async (path: string, content: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true, mode: 0o700 });
    await writeFile(join(root, path), content);
  };
  await write("plugin.json", JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name, version: "0.1.0", description }, null, 2) + "\n");
  await write("com.cadrega/app.json", JSON.stringify(cadrega, null, 2) + "\n");
  for (const [path, content] of Object.entries(files)) await write(path, content);
}
