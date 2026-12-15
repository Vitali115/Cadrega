/**
 * What a person reads when an import goes wrong (docs/import.md, «Quando qualcosa va storto»):
 * always the import's own sentence, saying what it means for them, never a library's message.
 * The technical message is kept beside it (`detail`), for a log or a tooltip.
 */

import { t } from "@cadrega/i18n";

/** An error in the import's own words: thrown where the import itself refuses or stops. */
export class ImportProblem extends Error {
  constructor(
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = "ImportProblem";
  }
}

const technical = (error: unknown) => {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code && !error.message.includes(code) ? `${code}: ${error.message}` : error.message;
  }
  return String(error);
};

/**
 * Any error, as the person reads it: the import's sentence, and the technical message beside it.
 * `fallback` says what an error nobody foresaw means where it happened.
 */
export function explain(error: unknown, fallback = t("core.import.unexpected")): { reason: string; detail?: string } {
  if (error instanceof ImportProblem) return { reason: error.message, ...(error.detail ? { detail: error.detail } : {}) };
  const detail = technical(error);
  const code = String((error as NodeJS.ErrnoException)?.code ?? "");
  const said = (reason: string) => ({ reason, detail });
  // A compressed rollout Codex did not finish writing, or one that broke on the disk.
  if (/zstd|frame descriptor|frame header|corrupt|checksum|unexpected end|incomplete|Z_DATA_ERROR|Z_BUF_ERROR|ERR_ZSTD|ERR_ZLIB/i.test(`${code} ${detail}`))
    return said(t("core.import.corrupt"));
  if (code === "ENOENT") return said(t("core.import.missingFile"));
  if (code === "EACCES" || code === "EPERM") return said(t("core.import.permission"));
  if (code === "ENOSPC" || /SQLITE_FULL|database or disk is full/i.test(detail)) return said(t("core.import.diskFull"));
  if (code === "EMFILE" || code === "ENFILE") return said(t("core.import.tooManyFiles"));
  if (/SQLITE_BUSY|database is locked/i.test(detail)) return said(t("core.import.databaseBusy"));
  if (/Event identity reused/i.test(detail)) return said(t("core.import.identityReused"));
  return said(fallback);
}
