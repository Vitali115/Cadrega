import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { planJobReportSchema, remoteRefSchema, type PlanJobReport, type RemoteRef, type ResultRef } from "../../contracts/src/delegation";
import type { PermissionMode } from "../../contracts/src/index";
import type { OrchestraScore, ScoreTask } from "../../contracts/src/orchestra";

export type MixedScore = Omit<OrchestraScore, "tasks"> & {
  tasks: (ScoreTask & {
    remote?: RemoteRef;
    computer?: string;
    project?: string;
    placement?: { pin: string; name: string; project?: string; permissionMode: PermissionMode };
    handoff?: "off" | "prefer" | "required";
    inputs?: ResultRef[];
  })[];
  halted?: boolean;
  notifiedVersion?: number;
};
export interface StoredPlan { parentId: string; version: number; score: MixedScore }
export interface PlanIntent {
  parentId: string;
  key: string;
  ref: RemoteRef;
  action: "reserve" | "dispatch" | "send" | "stop";
  /** Replay the exact reserved operation, including the original permission ceiling. */
  payload?: unknown;
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** Lives on the archive writer's SQLite connection. Never project these tasks to Conversation.scores. */
export class OrchestraPlanStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS orchestra_mixed_plans (
        parent_id TEXT NOT NULL, score_id TEXT NOT NULL, version INTEGER NOT NULL,
        body TEXT NOT NULL, PRIMARY KEY(parent_id, score_id)
      );
      CREATE TABLE IF NOT EXISTS orchestra_remote_reports (
        parent_id TEXT NOT NULL, delegation_id TEXT NOT NULL, generation INTEGER NOT NULL,
        seq INTEGER NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY(parent_id, delegation_id, generation, seq),
        UNIQUE(parent_id, delegation_id, seq)
      );
      CREATE TABLE IF NOT EXISTS orchestra_plan_intents (
        parent_id TEXT NOT NULL, task_key TEXT NOT NULL, delegation_id TEXT NOT NULL UNIQUE,
        action TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(parent_id, task_key)
      );
    `);
  }

  /** A savepoint also composes with the archive's outer message transaction. */
  private atomic<T>(write: () => T): T {
    this.db.exec("SAVEPOINT orchestra_plan_write");
    try {
      const result = write();
      this.db.exec("RELEASE orchestra_plan_write");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK TO orchestra_plan_write; RELEASE orchestra_plan_write");
      throw error;
    }
  }

  scores(parentId?: string): StoredPlan[] {
    const rows = parentId === undefined
      ? this.db.prepare("SELECT * FROM orchestra_mixed_plans ORDER BY rowid").all()
      : this.db.prepare("SELECT * FROM orchestra_mixed_plans WHERE parent_id=? ORDER BY rowid").all(parentId);
    return rows.map(row => ({ parentId: String(row.parent_id), version: Number(row.version), score: JSON.parse(String(row.body)) }));
  }

  /** expected=0 inserts. On promotion remove the local score in the same writer transaction. */
  save(parentId: string, score: MixedScore, expected: number, removeLocal?: () => void): number {
    return this.atomic(() => {
      for (const task of score.tasks) {
        if (task.remote) remoteRefSchema.parse(task.remote);
        if (task.chat && (task.remote || task.computer || task.placement)) throw new Error("ambiguous_execution");
      }
      const body = JSON.stringify(score);
      const result = expected === 0
        ? this.db.prepare("INSERT OR IGNORE INTO orchestra_mixed_plans VALUES (?,?,1,?)").run(parentId, score.id, body)
        : this.db.prepare("UPDATE orchestra_mixed_plans SET version=version+1,body=? WHERE parent_id=? AND score_id=? AND version=?")
          .run(body, parentId, score.id, expected);
      if (!result.changes) throw new Error("stale_plan");
      const removal: unknown = removeLocal?.();
      if (removal instanceof Promise) throw new Error("promotion requires a synchronous writer");
      return expected + 1;
    });
  }

  /** One durable operation per binding. A stop supersedes all work, including replay. */
  putIntent(intent: PlanIntent): void {
    remoteRefSchema.parse(intent.ref);
    this.atomic(() => {
      const { parentId, key, ref, action } = intent;
      const row = this.db.prepare("SELECT body FROM orchestra_plan_intents WHERE parent_id=? AND task_key=?").get(parentId, key);
      if (row) {
        const old: PlanIntent = JSON.parse(String(row.body));
        if (old.ref.pin !== ref.pin || old.ref.project !== ref.project || old.ref.delegationId !== ref.delegationId ||
          old.ref.generation !== ref.generation || old.ref.inputId !== ref.inputId) throw new Error("binding_conflict");
        if (action === old.action) {
          if (JSON.stringify(old.payload) !== JSON.stringify(intent.payload)) throw new Error("intent_conflict");
          return;
        }
        if (action !== "stop" && !(action === "dispatch" && old.action === "reserve")) throw new Error("pending_intent");
      }
      this.db.prepare(`INSERT INTO orchestra_plan_intents VALUES (?,?,?,?,?)
        ON CONFLICT(parent_id,task_key) DO UPDATE SET action=excluded.action,body=excluded.body`)
        .run(parentId, key, ref.delegationId, action, JSON.stringify(intent));
    });
  }

  intents(): PlanIntent[] {
    return this.db.prepare("SELECT body FROM orchestra_plan_intents ORDER BY action='stop' DESC,rowid").all()
      .map(row => JSON.parse(String(row.body)));
  }

  complete(intent: PlanIntent): boolean {
    return !!this.db.prepare("DELETE FROM orchestra_plan_intents WHERE parent_id=? AND task_key=? AND body=?")
      .run(intent.parentId, intent.key, JSON.stringify(intent)).changes;
  }

  /** Only the masked, byte-bounded representation from Delegations enters this table. */
  saveReport(parentId: string, delegationId: string, value: PlanJobReport): void {
    const report = planJobReportSchema.parse(value);
    const body = JSON.stringify(report);
    const result = this.db.prepare("INSERT OR IGNORE INTO orchestra_remote_reports VALUES (?,?,?,?,?,?)")
      .run(parentId, delegationId, report.generation, report.seq, digest(report.text), body);
    if (!result.changes) {
      const prior = this.db.prepare("SELECT body FROM orchestra_remote_reports WHERE parent_id=? AND delegation_id=? AND seq=?")
        .get(parentId, delegationId, report.seq);
      if (prior?.body !== body) throw new Error("report_conflict");
    }
  }

  result(parentId: string, ref: ResultRef): PlanJobReport | undefined {
    const row = this.db.prepare("SELECT digest,body FROM orchestra_remote_reports WHERE parent_id=? AND delegation_id=? AND generation=? AND seq=?")
      .get(parentId, ref.delegationId, ref.generation, ref.seq);
    if (!row || row.digest !== ref.digest) return;
    const r = planJobReportSchema.parse(JSON.parse(String(row.body)));
    return r.seq === ref.seq && r.generation === ref.generation && r.status === ref.status && r.turnId === ref.turnId &&
      r.settled && digest(r.text) === ref.digest ? r : undefined;
  }

  /** Caller proves no blocked edge, unread receipt or revive still refers to these bodies. */
  pruneReports(parentId: string, delegationId: string, through: number) {
    this.db.prepare("DELETE FROM orchestra_remote_reports WHERE parent_id=? AND delegation_id=? AND seq<=?")
      .run(parentId, delegationId, through);
  }

  deleteParent(parentId: string): void {
    this.atomic(() => {
      for (const table of ["orchestra_mixed_plans", "orchestra_remote_reports", "orchestra_plan_intents"])
        this.db.prepare(`DELETE FROM ${table} WHERE parent_id=?`).run(parentId);
    });
  }
}
