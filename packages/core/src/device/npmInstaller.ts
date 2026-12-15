// Dispositivo's own package installer: a pinned npm package and the packages it needs at run time,
// unpacked into `<target>/node_modules/` by Cadrega's own Node, without npm, pnpm or a shell.
//
// 0. Lock: every package the tree may hold is pinned in the repository (deviceToolLock.json, made by
//    scripts/device-tools-lock.mjs): its exact version, its sha512, and its own word on what it
//    needs and where it runs (dependencies, optional and peer ones, bundled ones, os/cpu/libc), read
//    from its verified tarball's package.json when the lock was made. Resolution picks only locked
//    versions and follows only the locked edges (never the registry's metadata, which a mirror
//    could empty), the registry must still publish the locked digest, and each tarball is verified
//    against it: a new release of a dependency (a compromised one included) is never installed
//    until the lock is made again on purpose. Without a lock (the lock's own generator), versions
//    are picked as npm picks them, and the lock's generator reads every edge from the tarballs,
//    where each package runs included (an optional dependency the metadata places on another
//    platform is fetched and verified before it is left out).
// 1. Resolve: from the registry's abbreviated metadata (npmRegistry.ts), the root at its exact
//    version, then breadth-first every `dependencies` entry, every `optionalDependencies` entry
//    whose `os`/`cpu`/`libc` fit this Mac (the others skipped, as npm does), and every peer that is
//    not optional. Bundled dependencies come inside their package's tarball. A version is picked as
//    npm picks it (npm-pick-manifest): the `latest` tag if it satisfies, else the highest version
//    that does, preferring ones not deprecated.
// 2. Place, the way Node's resolution reads it: a dependency already visible from its dependent
//    (in its own node_modules or an ancestor's) with a version that fits is shared; else it goes to
//    the top `node_modules` when nothing of that name is visible there, or nests inside its
//    dependent's own `node_modules`. Nothing already placed is ever shadowed: the top cannot shadow
//    anyone, and a dependent's own folder is filled before anything below it is resolved.
// 3. Fetch every tarball, verify its published integrity (SRI, strongest digest), read its own
//    package.json and refuse it unless its name, version and edges are the ones the tree was
//    resolved with (so no dependency it declares can be missing), then unpack it safely
//    (npmTarball.ts) into its place. Lifecycle scripts (preinstall/install/postinstall) are NEVER
//    run, no `.bin` link is made, no lockfile is written: the caller runs the entry file with
//    Cadrega's own Node. A receipt (`.cadrega-install.json`) records what was placed.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseRange, parseVersion, compareVersions, satisfies, type Range, type SemVer } from "./npmSemver";
import { RegistryClient, RegistryError, expectedDigest, type Packument, type RegistryManifest } from "./npmRegistry";
import { DEFAULT_TAR_LIMITS, gunzipTarball, packageJsonOf, readTar, writeTarEntries, type TarLimits } from "./npmTarball";

export const INSTALL_RECEIPT = ".cadrega-install.json";
const MAX_PACKAGES = 2_000;
const DOWNLOAD_CONCURRENCY = 4;
/** Rounds of the lock's generator before it gives up (each learns the edges of new tarballs). */
const MAX_LOCK_ROUNDS = 10;

/** An npm package name, the only shape that may become a folder name. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;

export function validPackageName(name: string): boolean {
  return name.length <= 214 && PACKAGE_NAME.test(name) && !name.split("/").some((part) => part === "." || part === ".." || part === "node_modules");
}

export class NpmInstallError extends Error {
  constructor(
    readonly code: "resolve" | "platform" | "unsupported" | "too-many" | "locked" | "manifest",
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "NpmInstallError";
  }
}

export interface TargetPlatform {
  readonly os: NodeJS.Platform;
  readonly cpu: string;
  /** `glibc` or `musl` on Linux; undefined elsewhere. */
  readonly libc?: "glibc" | "musl";
}

export function currentPlatform(): TargetPlatform {
  let libc: TargetPlatform["libc"];
  if (process.platform === "linux") {
    const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
    libc = header?.glibcVersionRuntime ? "glibc" : "musl";
  }
  return { os: process.platform, cpu: process.arch, libc };
}

/** npm-install-checks' reading of `os`/`cpu`: a `!name` excludes, a plain name is required. */
function listAllows(list: readonly string[] | undefined, value: string): boolean {
  if (!list || !Array.isArray(list) || list.length === 0) return true;
  const negated = list.filter((item) => typeof item === "string" && item.startsWith("!")).map((item) => item.slice(1));
  if (negated.includes(value)) return false;
  const wanted = list.filter((item) => typeof item === "string" && !item.startsWith("!"));
  return wanted.length === 0 || wanted.includes(value) || wanted.includes("any");
}

export function platformAllows(manifest: Pick<RegistryManifest, "os" | "cpu" | "libc">, platform: TargetPlatform): boolean {
  if (!listAllows(manifest.os, platform.os) || !listAllows(manifest.cpu, platform.cpu)) return false;
  if (manifest.libc && Array.isArray(manifest.libc) && manifest.libc.length) {
    // A libc constraint only fits Linux, as npm reads it.
    if (platform.os !== "linux" || !platform.libc) return false;
    return listAllows(manifest.libc, platform.libc);
  }
  return true;
}

/** The version npm would pick for `spec` (npm-pick-manifest, without engines). */
export function pickVersion(packument: Packument, spec: string): RegistryManifest | undefined {
  const tags = packument["dist-tags"] ?? {};
  const trimmed = spec.trim();
  if (trimmed && Object.prototype.hasOwnProperty.call(tags, trimmed) && trimmed !== "latest") {
    return packument.versions[tags[trimmed]!];
  }
  const range: Range = parseRange(trimmed);
  const latest = tags.latest ? packument.versions[tags.latest] : undefined;
  if (latest && satisfies(latest.version, range) && !latest.deprecated) return latest;
  let best: { manifest: RegistryManifest; version: SemVer; deprecated: boolean } | undefined;
  for (const [text, manifest] of Object.entries(packument.versions)) {
    const version = parseVersion(text);
    if (!version || !satisfies(version, range)) continue;
    const deprecated = Boolean(manifest.deprecated);
    if (
      !best ||
      (best.deprecated && !deprecated) ||
      (best.deprecated === deprecated && compareVersions(version, best.version) > 0)
    ) {
      best = { manifest, version, deprecated };
    }
  }
  if (best) return best.manifest;
  return latest && satisfies(latest.version, range) ? latest : undefined;
}

/** One package placed in the tree. */
export interface PlacedPackage {
  readonly name: string;
  readonly version: string;
  /** Names from the top: `["a", "b"]` is `node_modules/a/node_modules/b`. */
  readonly path: readonly string[];
  readonly manifest: RegistryManifest;
  /** Whether its manifest declares lifecycle scripts (never run here). */
  readonly hasInstallScript: boolean;
}

export function placedFolder(target: string, path: readonly string[]): string {
  return join(target, ...path.flatMap((name) => ["node_modules", ...name.split("/")]));
}

interface Wanted {
  readonly name: string;
  readonly spec: string;
  readonly optional: boolean;
}

function bundled(manifest: RegistryManifest): Set<string> | "all" {
  const list = manifest.bundleDependencies ?? manifest.bundledDependencies;
  if (list === true) return "all";
  return new Set(Array.isArray(list) ? list : []);
}

/** What a placed package needs from the registry. */
function wants(manifest: RegistryManifest): Wanted[] {
  const inside = bundled(manifest);
  if (inside === "all") return [];
  const out = new Map<string, Wanted>();
  for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) out.set(name, { name, spec, optional: false });
  // npm: an optional dependency listed in both wins as optional.
  for (const [name, spec] of Object.entries(manifest.optionalDependencies ?? {})) out.set(name, { name, spec, optional: true });
  for (const [name, spec] of Object.entries(manifest.peerDependencies ?? {})) {
    if (out.has(name) || manifest.peerDependenciesMeta?.[name]?.optional) continue;
    out.set(name, { name, spec, optional: false });
  }
  return [...out.values()].filter((want) => !inside.has(want.name));
}

/** What a package needs and where it runs, as its own package.json says (normalized: `edgesOf`). */
export interface PackageEdges {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly peerDependenciesMeta?: Readonly<Record<string, { optional: true }>>;
  readonly bundleDependencies?: true | readonly string[];
  readonly os?: readonly string[];
  readonly cpu?: readonly string[];
  readonly libc?: readonly string[];
}

/** One package of a lock: its digest (strongest, SRI) and its edges, from its verified tarball. */
export interface LockedPackage extends PackageEdges {
  readonly integrity: string;
}

/** The packages a tool's tree may hold: `name@version` → its locked digest and edges. */
export type InstallLock = Readonly<Record<string, LockedPackage>>;

const EDGE_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta", "bundleDependencies", "bundledDependencies", "os", "cpu", "libc"] as const;

function plainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function specs(value: unknown): Record<string, string> | undefined {
  if (!plainObject(value)) return undefined;
  const entries = Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string");
  return entries.length ? Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : undefined;
}

function words(value: unknown): string[] | undefined {
  // npm-install-checks reads a lone string as a list of one.
  const list = typeof value === "string" ? [value] : Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  return list.length ? [...new Set(list)].sort() : undefined;
}

/**
 * The edges of a package's manifest (its package.json, the lock's entry, or the registry's
 * metadata), normalized: only well-formed fields, sorted, empty ones left out.
 */
export function edgesOf(source: Readonly<Record<string, unknown>> | RegistryManifest): PackageEdges {
  const raw = source as Record<string, unknown>;
  const edges: Record<string, unknown> = {};
  for (const field of ["dependencies", "optionalDependencies", "peerDependencies"] as const) {
    const value = specs(raw[field]);
    if (value) edges[field] = value;
  }
  if (plainObject(raw.peerDependenciesMeta)) {
    const optional = Object.entries(raw.peerDependenciesMeta)
      .filter(([, meta]) => plainObject(meta) && meta.optional === true)
      .map(([name]) => name)
      .sort();
    if (optional.length) edges.peerDependenciesMeta = Object.fromEntries(optional.map((name) => [name, { optional: true }]));
  }
  const bundle = raw.bundleDependencies ?? raw.bundledDependencies;
  if (bundle === true) edges.bundleDependencies = true;
  else if (words(bundle) && Array.isArray(bundle)) edges.bundleDependencies = words(bundle);
  for (const field of ["os", "cpu", "libc"] as const) {
    const value = words(raw[field]);
    if (value) edges[field] = value;
  }
  return edges as PackageEdges;
}

/**
 * What decides the tree from one package: what it wants from the registry (`wants`: npm folds an
 * optional dependency into `dependencies` on publish, which changes nothing here), what it bundles,
 * where it runs. Two manifests with the same signature place the same packages.
 */
function edgeSignature(edges: PackageEdges): string {
  const manifest = { name: "", version: "", dist: { tarball: "" }, ...edges } as RegistryManifest;
  const bundle = bundled(manifest);
  return JSON.stringify({
    wants: wants(manifest)
      .map((want) => [want.name, want.spec, want.optional] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    bundled: bundle === "all" ? "all" : [...bundle].sort(),
    os: edges.os ?? [],
    cpu: edges.cpu ?? [],
    libc: edges.libc ?? [],
  });
}

/** The manifest with its edges replaced by `edges` (the lock's or a verified tarball's). */
function withEdges(manifest: RegistryManifest, edges: PackageEdges): RegistryManifest {
  const rest: Record<string, unknown> = { ...manifest };
  for (const field of EDGE_FIELDS) delete rest[field];
  return { ...(rest as unknown as RegistryManifest), ...edges };
}

export interface ResolveOptions {
  readonly client: RegistryClient;
  readonly name: string;
  readonly version: string;
  readonly platform?: TargetPlatform;
  readonly signal?: AbortSignal;
  /** Only these versions, with these digests and these edges (see the header). */
  readonly lock?: InstallLock;
  /** Without a lock: edges already read from verified tarballs, by `name@version` (the lock's generator). */
  readonly trusted?: ReadonlyMap<string, PackageEdges>;
  /**
   * Without a lock (the lock's generator): receives the optional dependencies skipped as made for
   * another platform on the registry's word alone, by `name@version`, so their tarballs are read
   * before that word is believed. Without it they are skipped as npm skips them.
   */
  readonly unverified?: Map<string, RegistryManifest>;
}

function lockedVersions(lock: InstallLock, name: string): string[] {
  const prefix = `${name}@`;
  return Object.keys(lock)
    .filter((key) => key.startsWith(prefix) && parseVersion(key.slice(prefix.length)))
    .map((key) => key.slice(prefix.length));
}

/**
 * The manifest as the lock pins it: the lock's digest (once the registry is seen to publish that
 * same digest) and the lock's edges, never the registry's.
 */
function withLocked(manifest: RegistryManifest, lock: InstallLock): RegistryManifest {
  const locked = lock[`${manifest.name}@${manifest.version}`];
  if (!locked) throw new NpmInstallError("locked", `${manifest.name}@${manifest.version} is not in the lock`);
  if (!plainObject(locked) || typeof locked.integrity !== "string") {
    throw new NpmInstallError("locked", `The lock's entry for ${manifest.name}@${manifest.version} is malformed: run scripts/device-tools-lock.mjs again`);
  }
  const pinned = expectedDigest({ tarball: manifest.dist.tarball, integrity: locked.integrity });
  const published = expectedDigest(manifest.dist);
  const agrees = published.algorithm === pinned.algorithm && published.alternatives.some((digest) => digest.equals(pinned.digest));
  if (!agrees) {
    throw new RegistryError("integrity", `The registry publishes ${published.text} for ${manifest.name}@${manifest.version}, the lock pins ${pinned.text}`);
  }
  return { ...withEdges(manifest, edgesOf(locked as unknown as Record<string, unknown>)), dist: { ...manifest.dist, integrity: pinned.text } };
}

/** The tree of packages to unpack for `name@version`, placed. */
export async function resolveTree(options: ResolveOptions): Promise<PlacedPackage[]> {
  const platform = options.platform ?? currentPlatform();
  const { client, signal } = options;
  if (!validPackageName(options.name)) throw new NpmInstallError("unsupported", `Invalid package name: ${options.name}`);
  if (!parseVersion(options.version)) throw new NpmInstallError("unsupported", `The root must be an exact version: ${options.name}@${options.version}`);

  // node_modules folders by the path of the package that owns them ("" is the top one).
  const folders = new Map<string, Map<string, PlacedPackage>>([["", new Map()]]);
  const placed: PlacedPackage[] = [];
  const queue: PlacedPackage[] = [];
  const key = (path: readonly string[]) => path.join("\0");

  const fetchPackument = async (name: string): Promise<Packument> => {
    try {
      return await client.packument(name, signal);
    } catch (error) {
      throw new NpmInstallError("resolve", `Could not read ${name} from the registry: ${(error as Error).message}`, { cause: error });
    }
  };

  const place = (path: readonly string[], manifest: RegistryManifest): PlacedPackage => {
    if (placed.length >= MAX_PACKAGES) throw new NpmInstallError("too-many", `More than ${MAX_PACKAGES} packages to install`);
    const node: PlacedPackage = { name: manifest.name, version: manifest.version, path, manifest, hasInstallScript: Boolean(manifest.hasInstallScript) };
    const folderKey = key(path.slice(0, -1));
    let folder = folders.get(folderKey);
    if (!folder) folders.set(folderKey, (folder = new Map()));
    folder.set(manifest.name, node);
    placed.push(node);
    queue.push(node);
    return node;
  };

  // The edges the tree follows: the lock's, else those read from a verified tarball, else the
  // registry's metadata (checked against each tarball's own package.json before it is unpacked).
  const settle = (manifest: RegistryManifest): RegistryManifest => {
    if (options.lock) return withLocked(manifest, options.lock);
    const trusted = options.trusted?.get(`${manifest.name}@${manifest.version}`);
    return trusted ? withEdges(manifest, trusted) : manifest;
  };

  const rootPackument = await fetchPackument(options.name);
  const rootManifest = rootPackument.versions[options.version];
  if (!rootManifest) throw new NpmInstallError("resolve", `${options.name}@${options.version} is not on the registry`);
  const root = settle(checked(rootManifest, options.name, options.version));
  if (!platformAllows(root, platform)) throw new NpmInstallError("platform", `${options.name}@${options.version} does not support ${platform.os}/${platform.cpu}`);
  place([options.name], root);

  while (queue.length) {
    signal?.throwIfAborted();
    const node = queue.shift()!;
    for (const want of wants(node.manifest)) {
      if (!validPackageName(want.name)) throw new NpmInstallError("unsupported", `${node.name}@${node.version} depends on an invalid package name: ${JSON.stringify(want.name)}`);
      let range: Range;
      try {
        range = parseRange(want.spec);
      } catch {
        range = []; // a dist-tag: resolved below by pickVersion, never shared by range
      }
      // What Node would find from inside `node`: its own node_modules, then each ancestor's.
      let conflict = false;
      let shared = false;
      for (let depth = node.path.length; depth >= 0; depth--) {
        const existing = folders.get(key(node.path.slice(0, depth)))?.get(want.name);
        if (!existing) continue;
        if (range.length && satisfies(existing.version, range)) shared = true;
        else conflict = true;
        break;
      }
      if (shared) continue;

      const pinned = options.lock ? lockedVersions(options.lock, want.name) : undefined;
      if (pinned && pinned.length === 0) {
        // The lock holds every package of the tree on this kind of Mac (both darwin arm64 and x64):
        // an optional one it lacks is made for another platform.
        if (want.optional) continue;
        throw new NpmInstallError("locked", `${want.name}@${want.spec} (needed by ${node.name}@${node.version}) is not in the lock`);
      }
      const fetched = await fetchPackument(want.name);
      const packument: Packument = pinned
        ? {
            name: fetched.name,
            "dist-tags": Object.fromEntries(Object.entries(fetched["dist-tags"] ?? {}).filter(([, version]) => pinned.includes(version))),
            versions: Object.fromEntries(pinned.filter((version) => fetched.versions[version]).map((version) => [version, fetched.versions[version]!])),
          }
        : fetched;
      let manifest: RegistryManifest | undefined;
      try {
        manifest = pickVersion(packument, want.spec);
      } catch (error) {
        throw new NpmInstallError("unsupported", `${node.name}@${node.version} depends on ${want.name}@${want.spec}, a spec this installer does not support`, { cause: error });
      }
      if (!manifest && pinned) throw new NpmInstallError("locked", `No locked version of ${want.name} (${pinned.join(", ")}) satisfies ${want.spec} (needed by ${node.name}@${node.version})`);
      if (!manifest) throw new NpmInstallError("resolve", `No version of ${want.name} satisfies ${want.spec} (needed by ${node.name}@${node.version})`);
      manifest = settle(checked(manifest, want.name, manifest.version));
      if (!platformAllows(manifest, platform)) {
        if (want.optional) {
          // npm skips an optional dependency made for another platform. The lock's generator first
          // reads where it runs from its verified tarball, never from the registry's metadata alone.
          const id = `${manifest.name}@${manifest.version}`;
          if (!options.lock && options.unverified && !options.trusted?.has(id)) options.unverified.set(id, manifest);
          continue;
        }
        throw new NpmInstallError("platform", `${want.name}@${manifest.version} (needed by ${node.name}) does not support ${platform.os}/${platform.cpu}`);
      }
      if (conflict && folders.get(key(node.path))?.has(want.name)) {
        throw new NpmInstallError("resolve", `${node.name}@${node.version} needs two versions of ${want.name}`);
      }
      // Not visible at all: the top folder. Visible but unfit: the dependent's own folder.
      place(conflict ? [...node.path, want.name] : [want.name], manifest);
    }
  }
  return placed;
}

function checked(manifest: RegistryManifest, name: string, version: string): RegistryManifest {
  if (!manifest || manifest.name !== name || manifest.version !== version || !manifest.dist || typeof manifest.dist.tarball !== "string") {
    throw new NpmInstallError("resolve", `The registry's metadata for ${name}@${version} is malformed`);
  }
  return manifest;
}

/** The digests a lock may pin: never SHA-1 alone. */
const LOCKABLE = new Set(["sha512", "sha384", "sha256"]);

/**
 * A verified tarball's own package.json, checked to be the package it was fetched as, read for its
 * edges: an absent, malformed or other package refuses the tarball.
 */
function ownEdges(pkg: { name: string; version: string }, own: Readonly<Record<string, unknown>>): PackageEdges {
  if (own.name !== pkg.name || own.version !== pkg.version) {
    throw new NpmInstallError("manifest", `The tarball of ${pkg.name}@${pkg.version} holds the package.json of ${JSON.stringify(own.name)}@${JSON.stringify(own.version)}`);
  }
  return edgesOf(own);
}

/**
 * The lock of `name@version`: the union of its trees on each platform given (resolved without a
 * lock, as npm would pick today), every package with its strongest published digest and the edges
 * of its own package.json, read from its tarball once verified. The trees are resolved again with
 * those edges until no tarball teaches anything new: a registry's metadata that leaves out a
 * dependency, or places an optional one on another platform, never leaves it out of the lock.
 */
export async function resolveLock(options: Omit<ResolveOptions, "lock" | "platform" | "trusted"> & { platforms: readonly TargetPlatform[]; limits?: TarLimits }): Promise<Record<string, LockedPackage>> {
  const trusted = new Map<string, PackageEdges>();
  const integrities = new Map<string, string>();
  const limits = options.limits ?? DEFAULT_TAR_LIMITS;
  for (let round = 0; round < MAX_LOCK_ROUNDS; round++) {
    const union = new Map<string, PlacedPackage>();
    // Optional dependencies the metadata alone placed on another platform: read like the others.
    const unverified = new Map<string, RegistryManifest>();
    for (const platform of options.platforms) {
      for (const pkg of await resolveTree({ ...options, platform, trusted, unverified })) union.set(`${pkg.name}@${pkg.version}`, pkg);
    }
    let learned = false;
    const toRead: [string, RegistryManifest][] = [...[...union].map(([key, pkg]): [string, RegistryManifest] => [key, pkg.manifest]), ...unverified];
    for (const [key, manifest] of toRead) {
      if (trusted.has(key)) continue;
      const digest = expectedDigest(manifest.dist);
      if (!LOCKABLE.has(digest.algorithm)) throw new NpmInstallError("locked", `${manifest.name}@${manifest.version} publishes only ${digest.algorithm}: not lockable`);
      const { data, integrity } = await options.client.tarball(manifest, options.signal);
      trusted.set(key, ownEdges(manifest, packageJsonOf(readTar(await gunzipTarball(data, limits), limits))));
      integrities.set(key, integrity);
      learned = true;
    }
    if (!learned) {
      return Object.fromEntries(
        [...union.keys()]
          .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
          .map((key) => [key, { integrity: integrities.get(key)!, ...trusted.get(key)! }]),
      );
    }
  }
  throw new NpmInstallError("resolve", `The tree of ${options.name}@${options.version} did not settle in ${MAX_LOCK_ROUNDS} rounds`);
}

export interface InstallOptions extends ResolveOptions {
  /** Folder that receives `node_modules/` (an empty staging folder of the caller's). */
  readonly target: string;
  readonly limits?: TarLimits;
  readonly log?: (level: "info" | "warn", message: string) => void;
}

export interface InstallReceipt {
  readonly name: string;
  readonly version: string;
  readonly registry: string;
  readonly packages: readonly { name: string; version: string; path: string; integrity: string; installScriptSkipped?: true }[];
}

/** Resolves, downloads, verifies and unpacks `name@version` into `target/node_modules`. */
export async function installPackage(options: InstallOptions): Promise<InstallReceipt> {
  const tree = await resolveTree(options);
  const limits = options.limits ?? DEFAULT_TAR_LIMITS;
  const results: InstallReceipt["packages"][number][] = new Array(tree.length);
  // The first failure stops the others, and nothing returns before every worker has: no file is
  // written into the staging folder after the caller has removed it.
  const stop = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
  let next = 0;
  const worker = async () => {
    while (next < tree.length) {
      signal.throwIfAborted();
      const index = next++;
      const pkg = tree[index]!;
      const { data, integrity } = await options.client.tarball(pkg.manifest, signal);
      signal.throwIfAborted();
      const entries = readTar(await gunzipTarball(data, limits), limits);
      // The package's own word, from its verified bytes: the edges the tree was resolved with (the
      // lock's, or the metadata's without a lock) must be its own, or nothing of it is written.
      const own = ownEdges(pkg, packageJsonOf(entries));
      if (edgeSignature(own) !== edgeSignature(edgesOf(pkg.manifest))) {
        throw new NpmInstallError(
          "manifest",
          `${pkg.name}@${pkg.version} declares other dependencies or platforms in its package.json than ${options.lock ? "the lock pins" : "the registry's metadata says"}`,
        );
      }
      signal.throwIfAborted();
      await writeTarEntries(entries, placedFolder(options.target, pkg.path), signal);
      if (pkg.hasInstallScript) options.log?.("warn", `${pkg.name}@${pkg.version} declares install scripts: not run (Cadrega never runs package scripts)`);
      results[index] = {
        name: pkg.name,
        version: pkg.version,
        path: pkg.path.map((name) => `node_modules/${name}`).join("/"),
        integrity,
        ...(pkg.hasInstallScript ? { installScriptSkipped: true as const } : {}),
      };
    }
  };
  let failure: unknown;
  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, tree.length) }, () =>
      worker().catch((error: unknown) => {
        failure ??= error;
        stop.abort(error);
        throw error;
      }),
    ),
  );
  if (failure !== undefined || settled.some((outcome) => outcome.status === "rejected")) {
    throw failure ?? (settled.find((outcome) => outcome.status === "rejected") as PromiseRejectedResult).reason;
  }
  const receipt: InstallReceipt = { name: options.name, version: options.version, registry: options.client.registry.href, packages: results };
  await writeFile(join(options.target, INSTALL_RECEIPT), `${JSON.stringify(receipt, null, 2)}\n`, { encoding: "utf8", mode: 0o644 });
  return receipt;
}
