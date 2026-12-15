import { t } from "../i18n";
import { askActivity, askFromApproval } from "../island/kinds/ask";
import { callActivity, type CallData } from "../island/kinds/call";
import { laterActivity } from "../island/kinds/later";
import { noticeActivity } from "../island/kinds/notice";
import { updateActivity } from "../island/kinds/update";
import type { IslandQueue } from "../island/queue";

/**
 * Scenes for pictures and checks only (docs/notch.md, «Pictures»): what the island shows in a
 * state the test core cannot reach by itself (a call needs a real voice), played into the
 * window's real queue. Asked only by `?notch-scene=<name>` (web window) or
 * `CADREGA_NOTCH_SCENE=<name>` (the shell, through the notch's context); otherwise inert.
 */
export const NOTCH_SCENES = ["notice", "ask", "call", "two", "later", "later-two"] as const;
export type NotchScene = (typeof NOTCH_SCENES)[number];

const speech = (t: number, seed: number) => {
  const syllable = 0.5 + 0.5 * Math.sin(t * 2 * Math.PI * (5.2 + seed) + seed * 3);
  const word = 0.55 + 0.45 * Math.sin(t * 2 * Math.PI * (1.3 + seed * 0.2) + seed);
  return Math.min(1, syllable * word * 0.95 + 0.04);
};

function ask(queue: IslandQueue) {
  queue.push(
    askActivity(
      askFromApproval(
        { id: "scene-ask", title: t("notch.scene.askTitle"), detail: "pnpm test --filter core", options: [{ id: "once", label: t("island.ask.allow"), allow: true, scope: "once" }] },
        { id: "scene-chat", title: t("notch.scene.askChat"), provider: "Claude" },
      ),
      { onOpen: () => {}, onAllow: () => {}, onDeny: () => {} },
    ),
  );
}

/** «Ricordamelo»: a saved chat's reminder come, with the person's note; and a second one without. */
function later(queue: IslandQueue, two: boolean) {
  const none = { onOpen: () => {}, onPutOff: () => {}, onDone: () => {} };
  const now = Date.now();
  if (two) queue.push(laterActivity({ conversationId: "scene-later-2", chat: t("notch.scene.laterChat2"), until: now - 3_600_000 }, none));
  queue.push(laterActivity({ conversationId: "scene-later", chat: t("notch.scene.laterChat1"), note: t("notch.scene.laterNote1"), until: now - 60_000 }, none));
}

/** Plays a scene; `name@ms` plays it that much later (an alert arriving over a menu or a dialog). Returns its cancel. */
export function playScene(queue: IslandQueue, scene: string | null | undefined): (() => void) | undefined {
  const [name, at] = (scene ?? "").split("@");
  const delay = Number(at);
  if (Number.isFinite(delay) && delay > 0) {
    const timer = setTimeout(() => play(queue, name), delay);
    return () => clearTimeout(timer);
  }
  play(queue, name);
  return undefined;
}

function play(queue: IslandQueue, name: string | undefined) {
  switch (name) {
    case "notice":
      queue.push(
        noticeActivity({
          topic: "limit-reached",
          provider: "Claude",
          title: t("notch.scene.limitTitle"),
          short: t("notch.scene.limitShort"),
          body: t("notch.scene.limitBody"),
          badge: "18:40",
          persistent: true,
          actions: [{ id: "providers", label: t("notch.providers"), tone: "primary" }],
        }),
      );
      return;
    case "ask":
      return ask(queue);
    case "call": {
      const data: CallData = {
        phase: "live",
        title: t("notch.scene.callTitle"),
        voice: "Cove",
        engine: "Codex",
        startedAt: Date.now() - 74_000,
        muted: false,
        speaker: true,
        talker: "voice",
        levels: () => ({ mic: 0, out: speech(performance.now() / 1000, 0.1) }),
      };
      queue.push(callActivity("call", data, { onOpen: () => {}, onEnd: () => {} }, { ...data, phase: "connecting" }));
      return;
    }
    case "two":
      ask(queue);
      queue.push(updateActivity({ phase: "available", providerId: "codex", provider: "Codex", installed: "0.169.1", latest: "0.170.0", via: "cli" }));
      return;
    case "later":
    case "later-two":
      return later(queue, name === "later-two");
  }
}
