// Each entry names the product operation and durable shapes the round-trip suite exercises.
export const publications = {
  "Engine.flush": [
    "bot",
    "group",
    "inbox",
    "outbox",
    "question",
    "score",
    "report-completed",
    "report-failed",
    "report-held",
    "report-interrupted",
    "report-unstarted",
    "turn-completed",
    "turn-failed",
    "turn-interrupted",
    "turn-running",
    "fork-failed",
    "fork-native_ready",
    "fork-preparing",
    "fork-ready",
    "fork-workspace_ready",
  ],
  "Database.forkHistory": [
    "fork-history_ready",
    "fork-preparing",
    "report-completed",
    "report-failed",
    "report-interrupted",
    "turn-completed",
    "turn-running",
  ],
  "Database.recover": [
    "outbox",
    "turn-interrupted",
    "turn-running",
    "turn-unknown",
  ],
} as const;
export type Writer = keyof typeof publications;

export function writerCoverage(labels: string[]) {
  const required = new Set(
    Object.entries(publications).flatMap(([writer, kinds]) =>
      kinds.map((kind) => writer + "--" + kind),
    ),
  );
  const shapes = new Set<string>(Object.values(publications).flat());
  const product = new Set<string>(),
    seeded = new Set<string>();
  const unknown = [];
  for (const label of new Set(labels)) {
    const [source, kind, ...extra] = label.split("--");
    if (!extra.length && kind && required.delete(label)) product.add(kind);
    else if (!extra.length && source === "fixture" && kind && shapes.has(kind))
      seeded.add(kind);
    else unknown.push(label);
  }
  if (unknown.length)
    throw new Error(
      "Undeclared archive writers or shapes: " + unknown.join(", "),
    );
  if (required.size)
    throw new Error(
      "Missing product writer coverage: " + [...required].join(", "),
    );
  return { product, seeded };
}
