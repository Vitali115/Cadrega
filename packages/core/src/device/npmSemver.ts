// The part of npm's version ranges (node-semver's grammar) that Dispositivo's installer needs to
// pick a dependency's version from the registry, with node-semver's semantics: `^`, `~`, x-ranges
// and partial versions, comparators (`>=`, `<`, …), hyphen ranges and `||`. A prerelease satisfies
// a range only when a comparator of the same set names a prerelease of the same major.minor.patch
// (node-semver's default, without `includePrerelease`). A spec this grammar does not know (a git
// URL, a tarball, `file:`, `npm:` aliases) is refused by `parseRange`, never guessed.

export interface SemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (string | number)[];
}

type Op = ">" | ">=" | "<" | "<=" | "=";
interface Comparator {
  readonly op: Op;
  readonly version: SemVer;
}
/** Comparator sets joined by `||`; an empty set matches every release. */
export type Range = readonly (readonly Comparator[])[];

const NUM = "0|[1-9]\\d*";
const IDENT = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const PRERELEASE = `(?:-(${IDENT}(?:\\.${IDENT})*))`;
const BUILD = "(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)";
const FULL = new RegExp(`^v?(${NUM})\\.(${NUM})\\.(${NUM})${PRERELEASE}?${BUILD}?$`);
const XPART = `(${NUM}|[xX*])`;
const PARTIAL = new RegExp(`^v?=?${XPART}(?:\\.${XPART}(?:\\.${XPART}${PRERELEASE}?${BUILD}?)?)?$`);
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

function num(text: string): number {
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value > MAX_SAFE) throw new Error(`Version number too large: ${text}`);
  return value;
}

function prereleaseOf(text: string | undefined): (string | number)[] {
  if (!text) return [];
  return text.split(".").map((id) => (/^\d+$/.test(id) ? num(id) : id));
}

/** A full version (`1.2.3`, `1.2.3-beta.1+build`), or undefined. */
export function parseVersion(text: string): SemVer | undefined {
  const match = FULL.exec(text.trim());
  if (!match) return undefined;
  try {
    return { major: num(match[1]!), minor: num(match[2]!), patch: num(match[3]!), prerelease: prereleaseOf(match[4]) };
  } catch {
    return undefined;
  }
}

function compareIdentifiers(a: string | number, b: string | number): number {
  const an = typeof a === "number";
  const bn = typeof b === "number";
  if (an && bn) return a === b ? 0 : a < b ? -1 : 1;
  if (an) return -1;
  if (bn) return 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

export function compareVersions(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  const ap = a.prerelease;
  const bp = b.prerelease;
  if (!ap.length && !bp.length) return 0;
  if (!ap.length) return 1;
  if (!bp.length) return -1;
  for (let i = 0; ; i++) {
    const x = ap[i];
    const y = bp[i];
    if (x === undefined && y === undefined) return 0;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const c = compareIdentifiers(x, y);
    if (c) return c;
  }
}

const v = (major: number, minor: number, patch: number, prerelease: (string | number)[] = []): SemVer => ({ major, minor, patch, prerelease });
/** `x.y.z-0`: the lowest prerelease, so that `<2.0.0-0` keeps 2.0.0's prereleases out. */
const floor = (major: number, minor: number, patch: number): SemVer => v(major, minor, patch, [0]);

interface Partial {
  major?: number;
  minor?: number;
  patch?: number;
  prerelease: (string | number)[];
}

function parsePartial(text: string): Partial {
  const match = PARTIAL.exec(text);
  if (!match) throw new Error(`Unsupported version range: ${text}`);
  const part = (raw: string | undefined) => (raw === undefined || /^[xX*]$/.test(raw) ? undefined : num(raw));
  const major = part(match[1]);
  const minor = major === undefined ? undefined : part(match[2]);
  const patch = minor === undefined ? undefined : part(match[3]);
  return { major, minor, patch, prerelease: patch === undefined ? [] : prereleaseOf(match[4]) };
}

function low(p: Partial): SemVer {
  return v(p.major ?? 0, p.minor ?? 0, p.patch ?? 0, p.prerelease);
}

function caret(p: Partial): Comparator[] {
  if (p.major === undefined) return [];
  const from: Comparator = { op: ">=", version: low(p) };
  if (p.major > 0 || p.minor === undefined) return [from, { op: "<", version: floor(p.major + 1, 0, 0) }];
  if (p.minor > 0 || p.patch === undefined) return [from, { op: "<", version: floor(0, p.minor + 1, 0) }];
  return [from, { op: "<", version: floor(0, 0, p.patch + 1) }];
}

function tilde(p: Partial): Comparator[] {
  if (p.major === undefined) return [];
  const from: Comparator = { op: ">=", version: low(p) };
  if (p.minor === undefined) return [from, { op: "<", version: floor(p.major + 1, 0, 0) }];
  return [from, { op: "<", version: floor(p.major, p.minor + 1, 0) }];
}

/** An x-range or partial version with an operator, as node-semver desugars it. */
function primitive(op: Op, p: Partial): Comparator[] {
  if (p.major === undefined) return op === "<" || op === ">" ? [{ op: "<", version: floor(0, 0, 0) }] : [];
  if (p.minor !== undefined && p.patch !== undefined) return [{ op, version: low(p) }];
  // A partial version: `1` is 1.x.x, `1.2` is 1.2.x.
  const next = p.minor === undefined ? floor(p.major + 1, 0, 0) : floor(p.major, p.minor + 1, 0);
  switch (op) {
    case "=":
      return [{ op: ">=", version: low(p) }, { op: "<", version: next }];
    case ">=":
      return [{ op: ">=", version: low(p) }];
    case ">":
      return [{ op: ">=", version: v(next.major, next.minor, next.patch) }];
    case "<":
      return [{ op: "<", version: floor(p.major, p.minor ?? 0, 0) }];
    case "<=":
      return [{ op: "<", version: next }];
  }
}

function hyphen(fromText: string, toText: string): Comparator[] {
  const from = parsePartial(fromText);
  const to = parsePartial(toText);
  const out: Comparator[] = from.major === undefined ? [] : [{ op: ">=", version: low(from) }];
  if (to.major === undefined) return out;
  if (to.minor !== undefined && to.patch !== undefined) return [...out, { op: "<=", version: low(to) }];
  return [...out, ...primitive("<=", to)];
}

function parseSet(text: string): Comparator[] {
  const trimmed = text.trim();
  const range = /^(\S+)\s+-\s+(\S+)$/.exec(trimmed);
  if (range) return hyphen(range[1]!, range[2]!);
  // Operators may be separated from their version by spaces (`>= 1.2.3`).
  const tokens = trimmed.replace(/(>=|<=|>|<|=|~>|~|\^)\s+/g, "$1").split(/\s+/).filter(Boolean);
  const out: Comparator[] = [];
  for (const token of tokens) {
    const match = /^(~>|~|\^|>=|<=|>|<|=)?(.*)$/.exec(token)!;
    const op = match[1] ?? "";
    const rest = match[2]!;
    const partial = parsePartial(rest);
    if (op === "^") out.push(...caret(partial));
    else if (op === "~" || op === "~>") out.push(...tilde(partial));
    else out.push(...primitive((op || "=") as Op, partial));
  }
  return out;
}

/** A dependency's range, or an error for a spec that is not one (git, tarball, file:, npm: alias…). */
export function parseRange(spec: string): Range {
  const text = spec.trim();
  if (text === "" || text === "*" || text === "latest") return [[]];
  if (/[:/\\]/.test(text) || text.length > 256) throw new Error(`Unsupported dependency spec: ${spec}`);
  return text.split("||").map(parseSet);
}

function test(c: Comparator, version: SemVer): boolean {
  const cmp = compareVersions(version, c.version);
  switch (c.op) {
    case ">":
      return cmp > 0;
    case ">=":
      return cmp >= 0;
    case "<":
      return cmp < 0;
    case "<=":
      return cmp <= 0;
    case "=":
      return cmp === 0;
  }
}

function setAllows(set: readonly Comparator[], version: SemVer): boolean {
  if (!set.every((c) => test(c, version))) return false;
  if (!version.prerelease.length) return true;
  // A prerelease passes only a set that names a prerelease of the same tuple.
  return set.some(
    (c) =>
      c.version.prerelease.length > 0 &&
      c.version.major === version.major &&
      c.version.minor === version.minor &&
      c.version.patch === version.patch,
  );
}

export function satisfies(version: SemVer | string, range: Range | string): boolean {
  const parsed = typeof version === "string" ? parseVersion(version) : version;
  if (!parsed) return false;
  const sets = typeof range === "string" ? parseRange(range) : range;
  return sets.some((set) => setAllows(set, parsed));
}
