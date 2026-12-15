import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { PullRequest } from "@cadrega/contracts";
import { GitHubError } from "./github";
import { PullRequestService } from "./service";

/**
 * A month of use in seconds, on a clock of its own (docs/pull-requests.md,
 * «Lungo periodo»): chats appearing and working on new and shared branches,
 * their agents linking pull requests, the person looking at the summary panel
 * and removing some, GitHub rate limiting for three hours and gh missing for
 * one, random failures, and a restart every five days. Two people: a heavy one
 * who fills the 2000 branches Cadrega keeps, and a typical one.
 * CADREGA_SOAK_DAYS makes it longer.
 */

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

const MINUTE = 60_000,
  HOUR = 60 * MINUTE,
  DAY = 24 * HOUR;

/** Deterministic randomness: the same month every run. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (text: string) =>
  [...text].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

interface Profile {
  initialChats: number;
  /** A new chat every so many minutes. */
  chatEvery: number;
  /** The chats worked on are among the latest this many. */
  recent: number;
  /** Chances per minute. */
  turn: number;
  link: number;
  dismiss: number;
  /** The summary panel open on the chat in front, during working hours. */
  panel: boolean;
  /** Other looks per minute, at any hour. */
  look: number;
  /** Where a turn ends: a new branch each time (stress), or mostly the chat's own. */
  turnBranches: "random" | "own";
}

async function month(profile: Profile) {
  const days = Number(process.env.CADREGA_SOAK_DAYS ?? 30);
  const dataDir = await mkdtemp(join(tmpdir(), "cadrega-pr-soak-"));
  cleanup.push(() => rm(dataDir, { recursive: true, force: true }));
  const rand = random(20260928);
  const start = Date.UTC(2026, 8, 1);
  let now = start;
  // GitHub, stood in for: each branch's pull request is decided by its name;
  // some open ones merge three days after they are first read.
  const outages = [
    {
      from: start + 3 * DAY,
      to: start + 3 * DAY + 3 * HOUR,
      kind: "rate-limit" as const,
    },
    {
      from: start + 10 * DAY,
      to: start + 10 * DAY + HOUR,
      kind: "unavailable" as const,
    },
  ];
  const outage = () => outages.find((o) => now >= o.from && now < o.to);
  const calls: number[] = [];
  const firstRead = new Map<string, number>();
  /** The branch each folder is on, for a turn that ends where it worked. */
  const own = new Map<string, string>();
  // The quiet days at the end: what each key last answered, and when.
  let quiet = false;
  const last = new Map<string, { state: string; at: number }>();
  const violations: string[] = [];
  const fail = () => {
    calls.push(now);
    const o = outage();
    if (o) throw new GitHubError(o.kind, o.kind);
    if (rand() < 0.01) throw new GitHubError("failed", "transient");
  };
  const stateOf = (name: string): PullRequest["state"] | null => {
    const h = hash(name) % 100;
    if (h < 25) return null;
    if (h < 55) return "merged";
    if (h < 65) return "closed";
    if (h < 90) return "open";
    return now - (firstRead.get(name) ?? now) > 3 * DAY ? "merged" : "open";
  };
  const make = (name: string, n: number): PullRequest => ({
    url: `https://github.com/o/r/pull/${n}`,
    host: "github.com",
    repository: "o/r",
    number: n,
    title: name,
    state: stateOf(name)!,
    isDraft: false,
    headBranch: name,
    baseBranch: "main",
    additions: n,
    deletions: 1,
    changedFiles: 1,
    author: "o",
    createdAt: start,
    updatedAt: start + n,
    mergedAt: null,
    closedAt: null,
    syncedAt: now,
  });
  const options = {
    dataDir,
    now: () => now,
    startDelay: 1e9,
    exists: async () => true,
    lookup: async (worktree: string, branch: string) => {
      const key = `${worktree}\0${branch}`;
      const before = last.get(key);
      if (quiet && before) {
        // Only the sweep reads now: merged is final, open waits 5 minutes, none 30.
        if (before.state === "merged")
          violations.push(`${key} read again after merged`);
        else if (before.state === "open" && now - before.at < 5 * MINUTE)
          violations.push(`${key} open read after ${now - before.at} ms`);
        else if (before.state === "none" && now - before.at < 30 * MINUTE)
          violations.push(`${key} none read after ${now - before.at} ms`);
      }
      fail();
      if (!firstRead.has(branch)) firstRead.set(branch, now);
      const pr = stateOf(branch)
        ? make(branch, 1 + (hash(branch) % 90_000))
        : null;
      last.set(key, { state: pr?.state ?? "none", at: now });
      return pr;
    },
    view: async (url: string) => {
      fail();
      const n = Number(/\/pull\/(\d+)/.exec(url)![1]);
      if (n > 95_000)
        throw new GitHubError(
          "not-found",
          "Could not resolve to a PullRequest",
        );
      return make(`linked-${n}`, n);
    },
    details: async () => {
      calls.push(now);
      return {
        checks: "passing" as const,
        mergeable: "mergeable" as const,
        mergeState: "CLEAN",
      };
    },
    current: async (cwd: string) => ({
      worktree: cwd,
      branch:
        profile.turnBranches === "own" && rand() < 0.9
          ? (own.get(cwd) ?? "codex/cadrega-3")
          : `turn-${Math.floor(rand() * 400)}`,
    }),
  };
  let service = new PullRequestService(options);
  await service.start();
  cleanup.unshift(() => service.close());

  let chats: string[] = [];
  let next = 0;
  const newChat = () => {
    const id = `chat-${next++}`;
    chats.push(id);
    const worktree = rand() < 0.6 ? "/repo" : `/worktrees/${id}`;
    for (let i = 1 + Math.floor(rand() * 3); i > 0; i--) {
      const branch =
        rand() < 0.3
          ? "codex/cadrega-3"
          : `feature-${Math.floor(rand() * 3000)}`;
      service.observe(id, worktree, branch);
      if (worktree !== "/repo") own.set(worktree, branch);
    }
  };
  for (let i = 0; i < profile.initialChats; i++) newChat();
  const recent = () =>
    chats[
      chats.length -
        1 -
        Math.floor(rand() * Math.min(chats.length, profile.recent))
    ]!;
  const byUrl = (
    map: Record<
      string,
      { pullRequest: PullRequest; source: string; pending?: true }[]
    >,
  ) =>
    Object.fromEntries(
      Object.entries(map).map(([id, list]) => [
        id,
        list
          .map(
            (c) =>
              `${c.source}:${c.pullRequest.url}:${c.pullRequest.state}:${c.pending ?? ""}`,
          )
          .sort(),
      ]),
    );

  let restarts = 0,
    linksRefused = 0,
    linksPending = 0,
    front = recent();
  for (let minute = 0; minute < days * 24 * 60; minute++) {
    now = start + minute * MINUTE;
    if (minute % profile.chatEvery === 0) newChat();
    const hour = Math.floor(minute / 60) % 24;
    // The summary panel on the chat in front asks every minute, 9 to 18.
    if (profile.panel && hour >= 9 && hour < 18) {
      if (minute % 30 === 0) front = recent();
      service.refresh(front);
    }
    const roll = rand();
    if (roll < profile.turn) {
      const id = recent();
      await service.turnEnded(id, rand() < 0.6 ? "/repo" : `/worktrees/${id}`);
    } else if (roll < profile.turn + profile.link) {
      const n = 1 + Math.floor(rand() * 96_000);
      await service
        .link(recent(), `https://github.com/O/R/pull/${n}`, "agent", "/repo")
        .then((r) => r.pending && linksPending++)
        .catch(() => linksRefused++);
    } else if (roll < profile.turn + profile.link + profile.dismiss) {
      const id = recent(),
        list = service.listOf(id);
      if (list.length)
        service.dismiss(
          id,
          list[Math.floor(rand() * list.length)]!.pullRequest.url,
        );
    } else if (
      roll <
      profile.turn + profile.link + profile.dismiss + profile.look
    ) {
      service.refresh(recent());
    }
    service.sweepNow();
    await service.idle(false);

    if (minute > 0 && minute % (5 * 24 * 60) === 0) {
      // A restart: what the windows saw is what comes back.
      const before = byUrl(service.snapshot());
      await service.close();
      const deleted = chats.filter(() => rand() < 0.05);
      service = new PullRequestService(options);
      await service.start();
      expect(byUrl(service.snapshot())).toEqual(before);
      chats = chats.filter((id) => !deleted.includes(id));
      service.retain(chats);
      restarts++;
    }
  }
  const monthCalls = calls.length;
  const perHour = new Map<number, number>();
  for (const at of calls) {
    const hour = Math.floor((at - start) / HOUR);
    perHour.set(hour, (perHour.get(hour) ?? 0) + 1);
  }
  const during = outages.map(
    (o) => calls.filter((at) => at >= o.from && at < o.to).length,
  );

  // Three quiet days: only the sweep reads, by the rules of T3 Code's isDue.
  quiet = true;
  for (let minute = 0; minute < 3 * 24 * 60; minute++) {
    now += MINUTE;
    service.sweepNow();
    await service.idle(false);
  }
  const d = service.diagnostics();
  const agentLinks = Math.max(
    0,
    ...chats.map(
      (id) => service.listOf(id).filter((c) => c.source === "agent").length,
    ),
  );
  await service.close();
  // Hour zero is the simulation's own burst: the first chats appear in one minute.
  const hourly = [...perHour]
    .filter(([hour]) => hour > 0)
    .map(([, n]) => n)
    .sort((a, b) => a - b);
  const result = {
    days,
    chats: chats.length,
    entries: d.entries,
    links: d.links,
    dismissed: d.dismissed,
    calls: monthCalls,
    perHour: {
      mean: Math.round(monthCalls / (days * 24)),
      p50: hourly[Math.floor(hourly.length / 2)] ?? 0,
      p95: hourly[Math.floor(hourly.length * 0.95)] ?? 0,
      max: hourly.at(-1) ?? 0,
    },
    duringOutages: during,
    quietPerHour: Math.round((calls.length - monthCalls) / 72),
    restarts,
    linksRefused,
    linksPending,
    fileBytes: (await stat(join(dataDir, "pull-requests.json"))).size,
  };
  console.log(JSON.stringify(result));
  // Held whatever the scale: bounded state, nothing left running, merged final.
  expect(violations.slice(0, 5)).toEqual([]);
  expect(d.entries).toBeLessThanOrEqual(2000);
  expect(d.queued + d.running).toBe(0);
  expect(d.timers).toBeLessThanOrEqual(1);
  expect(agentLinks).toBeLessThanOrEqual(50);
  expect(result.fileBytes).toBeLessThan(4_000_000);
  expect(restarts).toBe(Math.floor((days * 24 * 60 - 1) / (5 * 24 * 60)));
  // Next to nothing while GitHub said it was rate limited or gh was missing:
  // one pause per 15 minutes, each started by at most the reads under way.
  outages.forEach((o, i) =>
    expect(during[i]).toBeLessThanOrEqual(
      ((o.to - o.from) / (15 * MINUTE)) * 2 + 2,
    ),
  );
  return result;
}

it(
  "stays bounded and within GitHub's budget for a heavy month: 2000 branches",
  { timeout: 300_000 },
  async () => {
    const r = await month({
      initialChats: 150,
      chatEvery: 120,
      recent: 60,
      turn: 0.05,
      link: 0.01,
      dismiss: 0.005,
      panel: true,
      look: 0.02,
      turnBranches: "random",
    });
    expect(r.entries).toBeGreaterThan(1900);
    // The sweep never takes more than 240 an hour; turns, looks and links add
    // theirs. Measured on 2026-09-29: p50 262, max 630 (GitHub allows 5000).
    expect(r.perHour.p50).toBeLessThanOrEqual(350);
    expect(r.perHour.max).toBeLessThanOrEqual(800);
    expect(r.quietPerHour).toBeLessThanOrEqual(250);
    expect(r.linksRefused).toBeGreaterThan(0);
  },
);

it(
  "costs a typical month about a hundred reads an hour, 2% of GitHub's allowance",
  { timeout: 300_000 },
  async () => {
    const r = await month({
      initialChats: 10,
      chatEvery: 480,
      recent: 6,
      turn: 20 / 1440,
      link: 1 / 1440,
      dismiss: 0.2 / 1440,
      panel: true,
      look: 0,
      turnBranches: "own",
    });
    // Measured on 2026-09-29: mean 109, max 289, quiet 49; a quarter of the
    // pull requests here stay open for ever, more than real ones do.
    expect(r.perHour.mean).toBeLessThanOrEqual(150);
    expect(r.perHour.max).toBeLessThanOrEqual(400);
    expect(r.quietPerHour).toBeLessThanOrEqual(80);
  },
);
