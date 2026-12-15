import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schema = readFileSync(new URL("./legacy-schema.sql", import.meta.url), "utf8");

/** Empty legacy schema used by the synthetic archive generators. */
export class LegacyArchive {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(schema);
  }

  close() {
    this.db.close();
  }
}
