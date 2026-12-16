import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Client } from "@cadrega/client";
import type { ConversationGoal } from "@cadrega/contracts";
import {
  GoalBanner,
  goalDuration,
  goalPlaceholder,
  visibleGoal,
} from "../Goal";
import { RowEnd } from "../SidebarEnd";
import { activityEnds, projectsEnd } from "../sidebarView";
import { setLocale } from "../i18n";
import { dumpDom, headless } from "./headless-chromium";

const goal: ConversationGoal = {
  status: "paused",
  objective: "Ship",
  createdAt: 1,
  updatedAt: 1,
  timeUsedSeconds: 72,
};

it("shows only open goals beside Orchestra in both views, with a frozen paused duration", () => {
  expect(goalPlaceholder(["plan"])).toBeUndefined();
  expect(goalPlaceholder(["goal", "plan"])).toBeUndefined();
  expect(visibleGoal(undefined)).toBeUndefined();
  expect(visibleGoal(null)).toBeUndefined();
  expect(visibleGoal({ ...goal, status: "complete" })).toBeUndefined();
  for (const status of [
    "active",
    "paused",
    "blocked",
    "usageLimited",
    "budgetLimited",
  ] as const)
    expect(visibleGoal({ ...goal, status })).toBeDefined();
  const signs = {
    goal: true,
    pullRequest: false,
    computer: false,
    orchestra: true,
    tail: false,
  };
  expect(projectsEnd(signs, false)).toEqual(["goal", "orchestra"]);
  expect(activityEnds(signs, false).second).toEqual(["goal", "orchestra"]);
  const row = renderToStaticMarkup(
    createElement(RowEnd, { level: "solo", goal, actions: null }),
  );
  expect(row).toContain('data-sign="goal"');
  expect(row).toContain("1m 12s");
  expect([0, 9, 120, 3900].map(goalDuration)).toEqual([
    "0s",
    "9s",
    "2m",
    "1h 5m",
  ]);
  try {
    for (const [locale, label] of [
      ["it", "Obiettivo in pausa"],
      ["en", "Goal paused"],
    ] as const) {
      setLocale(locale);
      expect(goalPlaceholder(["goal"])).toBe(
        locale === "it"
          ? "Descrivi il tuo obiettivo e definisci risultati misurabili per ottenere il meglio"
          : "Describe your goal and define measurable outcomes for best results",
      );
      const html = renderToStaticMarkup(
        createElement(GoalBanner, {
          goal,
          client: {} as Client,
          conversationId: "a",
        }),
      );
      expect(html).toContain(label);
      expect(html).toContain("1m 12s");
    }
  } finally {
    setLocale("it");
  }
});

const fixture = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { GoalBanner } from "./apps/renderer/src/Goal";
import { EndGoal } from "./apps/renderer/src/SidebarEnd";
import { ModeButtons } from "./apps/renderer/src/ComposerCommands";
import "./apps/renderer/src/design.css";
import "./apps/renderer/src/runtime.css";
import "./apps/renderer/src/sidebar.css";
const calls = [];
const client = { request: async r => calls.push(r) };
const root = createRoot(document.querySelector("#root"));
const goal = { status:"active", objective:"Ship", createdAt:1, updatedAt:Date.now(), timeUsedSeconds:42 };
const draw = () => flushSync(() => root.render(<>
  <div className="leaf"><div className="chat-body"><div className="followup-wrap">
    <GoalBanner client={client} goal={goal} conversationId="c"/>
    <div className="composer-form"><div className="chat-composer is-followup is-compact">
      <button className="model-button">AI</button>
      <ModeButtons modes={["plan","goal"]} remove={() => {}} disabled={false}/>
      <button className="submit-button">+</button>
    </div></div>
  </div></div></div>
  <div className="side-chat"><div className="chat-body"><div className="followup-wrap"><div className="chat-composer is-followup is-compact"/></div></div></div>
  <EndGoal goal={goal}/>
</>));
const $ = s => document.querySelector(s);
const key = (key, metaKey=false) => flushSync(() => $("textarea").dispatchEvent(new KeyboardEvent("keydown",{key,metaKey,bubbles:true})));
const click = title => flushSync(() => $('[title="'+title+'"]').click());
const times = () => [$(".goal-duration").textContent,$(".fr-goal").textContent];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
(async () => {
  draw();
  const initial = times();
  const inset = cls => getComputedStyle($(cls+" .followup-wrap")).paddingBottom;
  const insets = [inset(".leaf"),inset(".side-chat")];
  const rect = cls => $(cls).getBoundingClientRect();
  const spaced = rect(".composer-modes").left - rect(".model-button").right >= 7 &&
    rect(".submit-button").left - rect(".composer-modes").right >= 7;
  const pills = [...document.querySelectorAll(".composer-modes button")].map(b=>b.getBoundingClientRect().height);
  await wait(1250);
  const ticked = times();
  click("Metti in pausa");
  await wait(10);
  goal.status="paused";
  draw();
  await wait(1100);
  const paused = times();
  click("Riprendi");
  await wait(10);
  click("Modifica obiettivo");
  key("Escape");
  click("Modifica obiettivo");
  const before = $("textarea").value;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call($("textarea"), "Ship today");
  flushSync(() => $("textarea").dispatchEvent(new Event("input",{bubbles:true})));
  key("Enter",true);
  await wait(10);
  click("Elimina");
  return { initial, ticked, paused, calls, before, pills, insets, spaced };
})().catch(e=>String(e.stack)).then(result=>$("#result").textContent=JSON.stringify(result));
`;

it.skipIf(!headless.binary)(
  "ticks in the banner and sidebar, pauses and dispatches controls from the rendered buttons",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "cadrega-goal-"));
    try {
      await build({
        stdin: { contents: fixture, resolveDir: process.cwd(), loader: "tsx" },
        outfile: join(dir, "page.js"),
        bundle: true,
        jsx: "automatic",
        platform: "browser",
        loader: { ".woff2": "empty", ".svg": "text", ".png": "empty" },
        define: { "process.env.NODE_ENV": '"production"' },
      });
      const css = await readFile(join(dir, "page.css"), "utf8");
      const html = join(dir, "page.html");
      await writeFile(
        html,
        `<!doctype html><meta charset="utf-8"><style>${css}</style><body><pre id="result"></pre><div id="root"></div><script src="page.js"></script>`,
      );
      const out = await dumpDom(html, { virtualTimeMs: 5000, limitMs: 30000 });
      const result = /<pre id="result">([^<]+)<\/pre>/.exec(out.stdout)?.[1];
      expect(result, out.stderr.slice(-500)).toBeTruthy();
      expect(JSON.parse(result!)).toEqual({
        initial: ["· 42s", "42s"],
        ticked: ["· 43s", "43s"],
        paused: ["· 42s", "42s"],
        before: "Ship",
        pills: [30, 30],
        spaced: true,
        insets: ["18px", "18px"],
        calls: [
          { method: "goal.set", conversationId: "c", status: "paused" },
          { method: "goal.set", conversationId: "c", status: "active" },
          { method: "goal.set", conversationId: "c", objective: "Ship today" },
          { method: "goal.clear", conversationId: "c" },
        ],
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  40000,
);
