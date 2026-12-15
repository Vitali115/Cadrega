// The disk's answers about pairs of paths, in a process of its own (scripts/archive-check-runner.ts):
// a stored path on a share that does not answer can stall a file-system call, and only a process
// can be stopped while it waits. Reads JSON pairs on stdin, writes one identity per pair on stdout.
import { readFileSync } from "node:fs";
import { sameEntry } from "./path-identity";

const pairs = JSON.parse(readFileSync(0, "utf8")) as [string, string][];
process.stdout.write(JSON.stringify(pairs.map(([a, b]) => (typeof a === "string" && typeof b === "string" ? sameEntry(a, b) : "unanswered"))));
