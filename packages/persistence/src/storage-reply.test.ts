import { expect, it, vi } from "vitest";
import { InvalidStorageRow } from "./decode";
import {
  fromStorageReply,
  InternalStorageError,
  storageReplyFailure,
} from "./errors";

it("retains unknown storage errors locally and supplies generic text for the paired window", () => {
  const log = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const raw = new SyntaxError("private archive bytes");
    const wire = structuredClone(storageReplyFailure(raw, "turns"));
    const error = fromStorageReply(wire);
    // Decision 2: an unknown error's text stays where it was raised; only fixed words travel,
    // with the operation and the failure's bounded code (P3 of the sixth reading).
    expect(log).toHaveBeenCalledWith("Errore interno dell’archivio (turns, SyntaxError)");
    expect(JSON.stringify(wire) + log.mock.calls.flat().join()).not.toContain(raw.message);
    expect(error).toBeInstanceOf(InternalStorageError);
    expect(error.message).toBe("Errore interno dell’archivio (turns, SyntaxError)");
    expect((error as InternalStorageError).reasonCode).toBe("cadrega.errore-interno-dell-archivio");
    // A SQLite failure by its result code; a reason of the list with its parameter, as it is.
    expect(fromStorageReply(structuredClone(storageReplyFailure(Object.assign(new Error("database or disk is full: /private/path"), { errcode: 13, code: "ERR_SQLITE_ERROR" }), "append"))).message)
      .toBe("Errore interno dell’archivio (append, SQLITE_FULL)");
    expect((error as InternalStorageError).remoteMessage).not.toContain(
      raw.message,
    );
  } finally {
    log.mockRestore();
  }
});

it("preserves the declared storage row and conflict kinds across serialization", () => {
  const row = new InvalidStorageRow(
    "items",
    "physical",
    "JSON non valido nella colonna native",
  );
  const decoded = fromStorageReply(structuredClone(storageReplyFailure(row)));
  expect(decoded).toBeInstanceOf(InvalidStorageRow);
  expect(decoded).toMatchObject(row.details);
  const conflict = Object.assign(new Error("Versione cambiata"), {
    code: "conflict",
    current: "version",
  });
  expect(
    fromStorageReply(structuredClone(storageReplyFailure(conflict))),
  ).toMatchObject({
    message: "Conflitto con lo stato salvato",
    code: "conflict",
    current: "version",
  });
});
