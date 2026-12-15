import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";
import { archiveRecords } from "./archive-records";

/** Inspect a caught value without invoking its code, including proxy prototype traps. */
export function errorData(value: unknown, field: string): unknown {
  for (let i=0; i<12 && typeof value === "object" && value !== null && !isProxy(value); i++) {
    const d = Object.getOwnPropertyDescriptor(value,field);
    if (d) return d.value;
    value = Object.getPrototypeOf(value);
  }
}
export function errorIs(value: unknown, prototype: object) {
  for (let i=0; i<12 && typeof value === "object" && value !== null && !isProxy(value); i++) {
    if (value === prototype) return true;
    value = Object.getPrototypeOf(value);
  }
  return false;
}
export const undescribed = "impossibile descrivere il record";
/** The prefix of every statement D runs only after a failure, to name its row (read-only). */
export const DIAGNOSTIC = "/* cadrega:diagnostic */";
/** A physical address given lazily: located only when a failure needs it, never on success. */
export type Address = unknown;
export function resolveAddress(key: Address): unknown {
  if (typeof key !== "function") return key;
  try { return (key as () => unknown)(); } catch { return undefined; }
}
/** A stored value the SQLite worker can send but the core cannot receive: structured-clone
 * deserialization runs out of stack. Not a decode failure: JSON.parse reads it. */
export const unclonable = (column: string) =>
  `il valore della colonna ${column} è annidato troppo in profondità per passare dal worker dell’archivio`;
// Field names used by the conversation and turn startup projections. An extension is
// immaterial to a failure explanation and can be arbitrarily large.
const diagnosticFields = [
  "id cwd createdAt updatedAt provider title model providerInstanceId",
  "bot group members createdBy budget contacts base conversationId cutoff",
  "inbox from text hop at author replyTo itemId scores tasks needs state prompt",
  "orchestraAsks chat kind orchestraForked chats key orchestraPaused orchestra",
  "runId turnId startedAt queued order status read unstarted partial parent root depth priority",
  "minutes grant atOnce live held report resumed copyOf row pending resume score task notes",
  "forkOperationId forkOf forkRoot botDeletedAt orchestraOver effectiveModel sessionBindingId",
  "resumedQuestion selection effort fast native workspace bindingId approval phase",
  "sourceConversationId name label description",
]
  .join(" ")
  .split(" ");

/** A bounded projection for the failure explainer. Never enumerate an unknown object or call its code. */
export function diagnosticJSON(value: unknown): unknown {
  let nodes = 256,
    characters = 16_384;
  const seen = new Set<object>();
  const unavailable = (): never => {
    throw new RangeError(undescribed);
  };
  function copy(value: unknown, depth: number): unknown {
    if (--nodes < 0 || depth > 24) return unavailable();
    if (typeof value === "string" && (characters -= value.length) < 0)
      return unavailable();
    if (typeof value === "function" || typeof value === "symbol")
      return unavailable();
    if (value === null || typeof value !== "object") return value;
    if (isProxy(value) || seen.has(value)) return unavailable();
    seen.add(value);
    const member = (key: string) => {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!property) return undefined;
      if (!("value" in property)) return unavailable();
      return copy(property.value, depth + 1);
    };
    let result: unknown;
    if (Array.isArray(value)) {
      const length = value.length;
      if (length > nodes) return unavailable();
      result = Array.from({ length }, (_, i) => member(String(i)));
    } else {
      const record = Object.create(null);
      // A value with custom serialization is outside the stored JSON contract.
      const hook = Object.getOwnPropertyDescriptor(value, "toJSON");
      if (hook && (!("value" in hook) || typeof hook.value === "function"))
        return unavailable();
      for (const key of diagnosticFields) {
        const field = member(key);
        if (field !== undefined) record[key] = field;
      }
      result = record;
    }
    seen.delete(value);
    return result;
  }
  return copy(value, 0);
}

const idPattern = /^[A-Za-z0-9_.:@-]+$/;
const sizeLabel =
  /^(?:stringa di [0-9]{1,10} caratteri|elenco di [0-9]{1,10} elementi|blob di [0-9]{1,10} byte)$/;
// What the formatter itself prints for a number or a value it does not show: kept when a reply
// is reconstructed, so a REAL key formatted `1e+300` stays `1e+300`.
const formattedWord = /^(?:-?(?:[0-9]{1,400}(?:\.[0-9]{1,400})?(?:e[+-][0-9]{1,3})?|Infinity)|NaN|oggetto|null|booleano|undefined|numero)$/;
export function keyComponent(value: unknown, fromReport = false): string {
  // A proxy is refused before any introspection, `instanceof` included.
  if (typeof value === "object" && value !== null && isProxy(value)) return "oggetto";
  if (
    fromReport &&
    typeof value === "string" &&
    value.length < 820 &&
    (sizeLabel.test(value) || formattedWord.test(value))
  )
    return value;
  if (typeof value === "string")
    return value.length <= 256 && idPattern.test(value)
      ? value
      : `stringa di ${value.length} caratteri`;
  // A physical REAL key is named by its exact double (JavaScript prints the shortest form that
  // reads back as the same value); negative zero keeps its sign.
  if (typeof value === "number") return Object.is(value, -0) ? "-0" : String(value);
  // A physical INTEGER key read as a BigInt names its row exactly.
  if (typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return "booleano";
  // A physical BLOB key is named by its size; its bytes are not printed.
  if (value instanceof Uint8Array) return `blob di ${value.length} byte`;
  if (value === null) return "null";
  if (typeof value === "object" && !isProxy(value) && Array.isArray(value))
    return `elenco di ${value.length} elementi`;
  return typeof value === "object" ? "oggetto" : typeof value;
}

function rowKey(table: string, key: unknown, fromReport: boolean): string {
  const count = Object.hasOwn(archiveRecords, table)
    ? archiveRecords[table as Table].keys.length
    : 1;
  if (
    fromReport &&
    count > 1 &&
    typeof key === "string" &&
    key.length <= 1024 &&
    key.startsWith("[")
  ) {
    try {
      key = JSON.parse(key);
    } catch {
      /* Format an invalid key as ordinary input. */
    }
  }
  if (
    count > 1 &&
    typeof key === "object" &&
    key !== null &&
    !isProxy(key) &&
    Array.isArray(key) &&
    key.length === count
  ) {
    const parts = Array.from({ length: count }, (_, i) => {
      const property = Object.getOwnPropertyDescriptor(key, i);
      const component: unknown =
        property && "value" in property ? property.value : undefined;
      return (typeof component === "number" && Number.isSafeInteger(component)) || typeof component === "bigint"
        ? String(component)
        : `"${keyComponent(component, fromReport)}"`;
    });
    return `[${parts.join(",")}]`;
  }
  return keyComponent(key, fromReport);
}

/** How a physical SQLite key is named in a notice, a log or a checker record. */
export const physicalLabel = (table: string, key: unknown) => rowKey(table, key, false);
/** A label a reply carries, accepted only in this formatter's own forms. */
export const reportedLabel = (table: string, label: string) => rowKey(table, label, true);

/**
 * A value's identity, computed after a failure only: by the core on the value it failed on, by the
 * storage on the value its read gives now at that position (`Database.locate`). Its content, every
 * type kept apart (negative zero, non-finite numbers, BigInts, strings never confused with numbers),
 * objects by key order. A value it cannot walk (too deep, an exotic object) has no identity.
 */
export function valueDigest(value: unknown): string | undefined {
  const hash = createHash("sha256");
  // A walk without recursion: a value nested past the stack still has its identity.
  const stack: ([0, unknown] | [1, string] | [2, string])[] = [[0, value]];
  while (stack.length) {
    const [kind, v] = stack.pop()!;
    if (kind === 1) { hash.update(v); continue; }
    if (kind === 2) { hash.update("s" + v.length + ":").update(v); continue; }
    if (v === null) hash.update("n;");
    else if (v === undefined) hash.update("u;");
    else if (typeof v === "boolean") hash.update(v ? "t;" : "f;");
    else if (typeof v === "number") hash.update("d" + (Object.is(v, -0) ? "-0" : String(v)) + ";");
    else if (typeof v === "bigint") hash.update("b" + String(v) + ";");
    else if (typeof v === "string") hash.update("s" + v.length + ":").update(v);
    else if (Array.isArray(v)) {
      hash.update("[" + v.length + ":");
      stack.push([1, "]"]);
      for (let i = v.length - 1; i >= 0; i--) stack.push([0, v[i]]);
    } else if (typeof v === "object" && !isProxy(v) && Object.getPrototypeOf(v) === Object.prototype) {
      const keys = Object.keys(v);
      hash.update("{" + keys.length + ":");
      stack.push([1, "}"]);
      for (let i = keys.length - 1; i >= 0; i--) stack.push([0, (v as Record<string, unknown>)[keys[i]!]], [2, keys[i]!]);
    } else return undefined;
  }
  return hash.digest("hex");
}

// The checker deduplicates before formatting. Raw keys never cross the worker as error properties.
const physicalKeys = new WeakMap<InvalidStorageRow,unknown>();
export const physicalKeyOf = (error: InvalidStorageRow) => physicalKeys.get(error);

export class InvalidStorageRow extends Error {
  readonly key: string;
  constructor(
    readonly table: string,
    key: unknown,
    readonly problem: string,
    fromReport = false,
  ) {
    key = resolveAddress(key);
    // A label restored from a reply was formatted by this formatter already: kept as it is.
    const name = rowKey(table, key, fromReport);
    super(`tabella ${table}, riga "${name}": ${problem.slice(0, 2048)}`);
    physicalKeys.set(this,key);
    this.key = name;
    this.problem = problem.slice(0, 2048);
  }
  /** Restore the worker's or the checker's own already formatted diagnosis. */
  static fromDetails({
    table,
    key,
    problem,
  }: {
    table: string;
    key: string;
    problem: string;
  }) {
    return new InvalidStorageRow(table, key, problem, true);
  }
  get details() {
    return { table: this.table, key: this.key, problem: this.problem };
  }
}

/** Every table a row diagnosis or an address may name: a reply naming another is not believed. */
export const TABLES = ["conversations", "pending_questions", "outbox", "event_ingress", "executions", "activations", "item_overrides", "session_bindings", "fork_operations", "workspace_diffs", "events", "turns", "items", "item_versions", "context_snapshots", "history_reads"] as const;
export const isTable = (name: unknown): name is Table => typeof name === "string" && (TABLES as readonly string[]).includes(name);
/**
 * The problems a row diagnosis may state, by code: the texts the decoders and the lint make, with
 * `{field}` for the column or field they name. A row diagnosis crosses the worker as its code and
 * its field and is rebuilt from this list on the receiving side; its text never crosses.
 */
export const PROBLEMS = [
  "impossibile descrivere il record",
  "JSON non valido nella colonna {field}",
  "campo {field} mancante o non valido",
  "il campo {field} non corrisponde alla chiave della riga",
  "la colonna {field} deve contenere un elenco",
  "la colonna {field} deve contenere un oggetto JSON",
  "il campo {field} è annidato troppo in profondità per questa operazione",
  "il campo {field} non può essere usato per questa operazione",
  "il valore della colonna {field} è annidato troppo in profondità per passare dal worker dell’archivio",
  "campo context.sessionBindingId o sessionGeneration mancante",
  "campo schemaVersion non supportato",
  "il record deve rispettare i vincoli della tabella di destinazione",
] as const;
/** A field a problem may name: a column or a dotted path of the schema, never longer than that. */
const FIELD = /^[A-Za-z_][A-Za-z0-9_.]{0,80}$/;
/** A problem's text from its code and field (the field checked; a field that is not one, "data"). */
export function problemText(code: unknown, field: unknown, more: readonly string[] = []): string {
  const all = [...PROBLEMS, ...more];
  const template = typeof code === "number" && Number.isInteger(code) && code >= 0 && code < all.length ? all[code]! : PROBLEMS[0];
  return template.replace("{field}", typeof field === "string" && FIELD.test(field) ? field : "data");
}
/** The code and field of a problem this package made (sender's side, its own texts only). */
export function problemCode(problem: string, more: readonly string[] = []): { code: number; field?: string } {
  const all = [...PROBLEMS, ...more];
  for (const [code, template] of all.entries()) {
    if (!template.includes("{field}")) { if (template === problem) return { code }; continue; }
    const [head, tail] = template.split("{field}") as [string, string];
    if (problem.startsWith(head) && problem.endsWith(tail)) {
      const field = problem.slice(head.length, problem.length - tail.length);
      if (FIELD.test(field)) return { code, field };
    }
  }
  return { code: 0 };
}
export type Table =
  | "conversations"
  | "pending_questions"
  | "outbox"
  | "event_ingress"
  | "executions"
  | "activations"
  | "item_overrides"
  | "session_bindings"
  | "fork_operations"
  | "workspace_diffs"
  | "events"
  | "turns"
  | "items"
  | "item_versions"
  | "context_snapshots"
  | "history_reads";

/** Parsing is the only acceptance decision made by the product decoder. */
export function decodeRow<T>(
  table: Table,
  key: unknown,
  raw: unknown,
  column = "data",
): T {
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    throw new InvalidStorageRow(
      table,
      resolveAddress(key),
      `JSON non valido nella colonna ${column}`,
    );
  }
}
