// From GPT-6.2 Sol's independent reading of the hygiene work (26 Nov 2026): review-tests/igiene-workspace.test.ts, ported
// as it was written, only its import paths moved beside the code it pins.
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { git as runGit } from "./git";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceService } from "./service";
import { Watchers, type FolderEvent } from "./watch";
import type { WorkspaceChangedPush } from "@cadrega/contracts";

const roots: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, {recursive: true, force: true});
});
async function workspace(git: boolean) {
  const root = await mkdtemp(join(tmpdir(), "igiene-review-workspace-"));
  roots.push(root);
  const data = join(root, ".cadrega");
  const bot = join(data, "bots", "bot-a");
  const chat = join(data, "projects", "chat-a");
  await mkdir(bot, {recursive: true});
  await mkdir(chat, {recursive: true});
  // Through the workspace package's own git (the person's, as the core runs it): no start of the test's.
  if (git) await runGit(root, ["init", "-q"]);
  const notices: WorkspaceChangedPush[] = [];
  const watched: ((event: FolderEvent) => void)[] = [];
  const acquire = vi.spyOn(Watchers.prototype, "acquire").mockImplementation(async (_folder, listener) => {
    watched.push(listener);
    return () => {};
  });
  const service = new WorkspaceService(undefined, push => notices.push(push), [data]);
  return {service, root, bot, chat, data, notices, watched, acquire};
}
const file = (path: string): FolderEvent => ({paths: [path], head: false, index: false, refs: false});
it.each(["bot", "chat", "data"] as const)("preserves edits when the window explicitly watches %s inside a containing Git repo", async cwd => {
  const s = await workspace(true);
  try {
    await s.service.watch(s[cwd]);
    expect(s.acquire.mock.calls[0]?.[0]).toBe(realpathSync(s.root));
    vi.useFakeTimers();
    const parent = cwd === "bot" ? ".cadrega/bots/bot-a" : cwd === "chat" ? ".cadrega/projects/chat-a" : ".cadrega";
    s.watched[0]!(file(parent + "/source.ts"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.notices).toEqual([{type: "workspace.changed", cwd: s[cwd], paths: ["source.ts"]}]);
  } finally {
    await s.service.close();
  }
});

it("preserves ordinary files when the data directory is a sibling or above a non-Git watch root", async () => {
  const s = await workspace(false);
  try {
    await s.service.watch(s.root);
    await s.service.watch(s.bot);
    expect(s.acquire.mock.calls[1]?.[0]).toBe(realpathSync(s.bot));
    vi.useFakeTimers();
    s.watched[0]!(file(".cadrega-other/report.md"));
    s.watched[1]!(file("source.ts"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.notices).toEqual([
      {type: "workspace.changed", cwd: s.root, paths: [".cadrega-other/report.md"]},
      {type: "workspace.changed", cwd: s.bot, paths: ["source.ts"]},
    ]);
  } finally {
    await s.service.close();
  }
});

