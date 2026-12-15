import type { Table } from "./decode";

type Source = { keys: string[]; reads: string[]; writes: string[] };
const data = ["data"];

/** Physical columns read by the installed product. Each phase visits one SQLite row at a time. */
export const archiveRecords = {
  conversations: { keys: ["id"], reads: data, writes: data },
  pending_questions: { keys: ["id"], reads: data, writes: [] },
  outbox: { keys: ["id"], reads: data, writes: data },
  event_ingress: { keys: ["sequence"], reads: [], writes: data },
  events: { keys: ["seq"], reads: data, writes: data },
  history_reads: { keys: ["seq"], reads: data, writes: [] },
  context_snapshots: { keys: ["binding_id"], reads: data, writes: [] },
  fork_operations: { keys: ["id"], reads: data, writes: data },
  session_bindings: { keys: ["id"], reads: data, writes: data },
  executions: { keys: ["conversation_id", "id"], reads: data, writes: data },
  activations: { keys: ["id"], reads: data, writes: data },
  item_overrides: {
    keys: ["conversation_id", "item_id"],
    reads: ["detail", "native"],
    writes: ["detail", "native"],
  },
  workspace_diffs: { keys: ["run_id"], reads: data, writes: data },
  turns: { keys: ["id"], reads: data, writes: data },
  items: {
    keys: ["id"],
    reads: ["detail", "native", "attachments"],
    writes: ["detail", "native"],
  },
  item_versions: {
    keys: ["id", "seq_to"],
    reads: ["detail", "native", "attachments", "parts"],
    writes: [],
  },
} satisfies Record<Table, Source>;
