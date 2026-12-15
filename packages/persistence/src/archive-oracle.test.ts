import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { Database } from "./database";
import { Engine } from "../../core/src/engine";
// @ts-expect-error The recorder runs the same scenario on the installed checkout.
import * as startup from "../../../scripts/archive-oracle/startup.mjs";
// @ts-expect-error The oracle recorder and the candidate execute the same generator.
import {makeInput,startTrial,countFamilies} from "../../../scripts/archive-oracle/generated.mjs";
import { InvalidStorageRow } from "./decode";
// @ts-expect-error The recorder imports the same native JavaScript fixtures on the installed checkout.
import * as trials from "../../../scripts/archive-oracle/trials.mjs";
// @ts-expect-error Shared JavaScript fixture is also executed on the installed checkout.
import * as physical from "../../../scripts/archive-oracle/identity.mjs";
const { startupTrial, startupFamilies } = startup;
const { cases, digest, families, runCase } = trials;
const { identities, identityTrial, journalAlias } = physical;

type Snapshot = Record<string, string[]>;
const oracle = JSON.parse(
  gunzipSync(
    readFileSync(new URL("./archive-oracle.json.gz", import.meta.url)),
  ).toString(),
) as {
  generated: Array<{status:string;after:string;phase:string;recovered?:string;physicalReference?:unknown}>;
  rebuildOwner: {
    before: unknown[];
    after: { id: string; data: string }[];
    failure: unknown;
  };
  journalAlias: { addresses: string[]; after: unknown[] };
  identities: Record<
    string,
    { before: string[]; after: string[]; visible: unknown }
  >;
  pendingIdentity: { pending: string[]; independent: boolean };
  startup: Record<
    string,
    {
      status: string;
      before: unknown;
      after: unknown;
      notices: string[];
      cursors: Array<string | null>;
      affected: unknown;
    }
  >;
  rows: Record<string, unknown>;
  cases: Record<
    string,
    Record<
      string,
      ["completed" | "threw", Snapshot, [string, string] | null, string?]
    >
  >;
};
it("includes all currently generated cases", () => {
  expect(Object.keys(oracle.cases).sort()).toEqual([...families].sort());
  for (const [key, row] of Object.entries(oracle.rows))
    expect(digest(row)).toBe(key);
});

for (const family of families as string[])
  it(
    "matches the installed outcome and durable records for " + family,
    () => {
      const expected = oracle.cases[family]!;
      const issues: string[] = [];
      const now = Date.now;
      const visited = [];
      try {
        Date.now = () => 1000;
        for (const [name, raw] of cases(family)) {
          visited.push(name);
          const [status, rows, knownHarmfulIdentity, result] = expected[name]!;
          const actual = runCase(Database, family, raw);
          if (!trials.sameResult(actual.identity ?? null, knownHarmfulIdentity))
            issues.push(name + " changed its physical-identity classification");
          const output = Object.fromEntries(
            Object.entries(actual.rows).map(([table, values]) => [
              table,
              (values as unknown[]).map(digest),
            ]),
          );
          if (result) {
            // The value the installed read returned, unchanged: D adds no display defaults.
            const approved = oracle.rows[result];
            if (!trials.sameResult(actual.result, approved))
              issues.push(name + " changed the value returned by the read");
          }
          if (
            actual.status !== status ||
            JSON.stringify(output) !== JSON.stringify(rows)
          )
            issues.push(
              name +
                " outcome " +
                actual.status +
                " expected " +
                status +
                " differing tables " +
                Object.keys({ ...output, ...rows })
                  .filter(
                    (k) =>
                      JSON.stringify(output[k]) !== JSON.stringify(rows[k]),
                  )
                  .join(",") +
                " " +
                (actual.reason?.message ?? ""),
            );
          else if (
            status === "threw" &&
            !(actual.reason instanceof InvalidStorageRow)
          )
            issues.push(name + " unclassified " + actual.reason);
        }
      } finally {
        Date.now = now;
      }
      expect(visited.sort()).toEqual(Object.keys(expected).sort());
      expect(issues).toEqual([]);
    },
    30_000,
  );

// These are known harmful registrations or writes under a copied key. The
// offline checker diagnoses them. The running product still follows the oracle.
it.each(identities as string[])(
  "records the installed physical identity hazard for %s",
  (family) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    try {
      expect(identityTrial(Database, family)).toEqual(
        oracle.identities[family],
      );
    } finally {
      clock.mockRestore();
    }
  },
);
it("matches installed pending writes and maintenance for conflicting addresses", () => {
  expect(identityTrial(Database, "conversations.id", true)).toEqual(
    oracle.pendingIdentity,
  );
  expect(journalAlias(Database)).toEqual(oracle.journalAlias);
  expect(physical.rebuildOwner(Database)).toEqual(oracle.rebuildOwner);
});

it.each(startupFamilies as string[])(
  "compares startup to the installed build for %s",
  async (family) => {
    const base = oracle.startup[family]!;
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const now = await startupTrial(Database, Engine, family);
      if (family === "parent identity") {
        expect(now).toEqual(base);
      } else if (family === "inventory cursor") {
        expect(base.status).toBe("did not terminate");
        expect(base.cursors).toEqual([null, "child", "child"]);
        expect(now.cursors).toEqual([null, "parent"]);
        expect(now.status).toBe("completed");
        // The cursor advances. The installed treatment of the two visible
        // conversations stays identical to its terminating, sentinel-backed case.
        expect(now.affected).toEqual(
          oracle.startup["parent identity"]!.affected,
        );
        expect(now.tracked).toBe(false);
        expect(now.live).toBe(false);
      } else if (base.status === "threw") {
        const { diagnosis, ...result } = now;
        expect(diagnosis).toMatchObject({
          table: "turns",
          key: "old-turn",
          problem: expect.stringContaining("selection"),
        });
        expect(result).toEqual(base);
        expect(now.after).toEqual(now.before);
      } else {
        // A rejected promise was already optional. This includes the precise
        // inbox races: compare actual committed writes and timeline ownership.
        expect(now).toEqual(base);
        if (family === "starter lookup rejected")
          expect(now.linkedToNewest).toBe(true);
      }
    } finally {
      clock.mockRestore();
      log.mockRestore();
    }
  },
);


it("replays the committed generated start outcomes, including physical pagination",async()=>{
  expect(oracle.generated).toHaveLength(countFamilies);
  const quiet=vi.spyOn(console,"warn").mockImplementation(()=>{});
  try {
    for(const [i,base] of oracle.generated.entries()){
      const input=makeInput(Database,0xcad3+i*17,i);
      try {
        const {diagnosis,...now}=await startTrial(Database,Engine,input);
        expect(now.after,`durable state, case ${i}`).toBe(base.after);
        expect(now).toMatchObject(base.physicalReference ?? base);
        if(input.bad) expect(diagnosis).toMatchObject({table:input.bad[0],key:input.bad[1]});
      } finally {input.clean();}
    }
  } finally {quiet.mockRestore();}
});
