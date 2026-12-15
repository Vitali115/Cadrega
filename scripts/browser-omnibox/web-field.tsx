/**
 * The web build's address field (apps/renderer/src/BrowserAddress.tsx) on a seeded, synthetic
 * history, with the app's own stylesheets, the Fumé style and its chrome themes: what
 * harness.ts pictures for the web build, dark and light. Nothing here is a person's data.
 */
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { CADREGA_THEMES, CERTIFIED_STYLES, styleSheet, type StyleDoc } from "@cadrega/contracts";
import { AddressField } from "../../apps/renderer/src/BrowserAddress";
import { applyChromeThemes } from "../../apps/renderer/src/chromeTheme";
import type { BrowserFailure, BrowserVisit } from "../../packages/contracts/src/browser";
import theme from "../../apps/renderer/src/theme.css";
import design from "../../apps/renderer/src/design.css";
import browser from "../../apps/renderer/src/browser.css";

const NOW = Date.now(),
  DAY = 86_400_000;
const icon = (letter: string, colour: string) =>
  "data:image/svg+xml;base64," +
  btoa(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="${colour}"/><text x="8" y="12" font-family="Helvetica" font-size="11" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>`);
const visits: BrowserVisit[] = [
  { url: "https://www.facebook.com/", title: "Facebook", visitedAt: NOW - 1 * DAY, visits: 30, typed: 6, favicon: icon("f", "#1877f2") },
  { url: "https://www.facebook.com/messages/", title: "Messenger", visitedAt: NOW - 2 * DAY, visits: 4, favicon: icon("f", "#1877f2") },
  { url: "https://www.fastweb.it/", title: "Fastweb", visitedAt: NOW - 3 * DAY, visits: 2, favicon: icon("F", "#e4b400") },
  { url: "https://shop.example/face-cream", title: "The face shop: crema viso", visitedAt: NOW - 10 * DAY, visits: 1 },
  { url: "https://www.google.com/search?q=face+recognition", title: "face recognition", visitedAt: NOW - DAY, visits: 3, typed: 3 },
  { url: "https://www.google.com/search?q=fattura+elettronica", title: "fattura elettronica", visitedAt: NOW - 30 * DAY, visits: 1, typed: 1 },
  { url: "https://agent.example/facts", title: "Facts an agent read", visitedAt: NOW, visits: 0 },
];
const failure = (words: "page" | "row"): BrowserFailure => ({
  kind: "not-found",
  name: "ERR_NAME_NOT_RESOLVED",
  title: "Sito non trovato",
  line: "Nessun sito risponde all'indirizzo facebok.com. Controlla di averlo scritto bene, o cercalo.",
  url: "https://facebok.com/",
  typed: "facebok.com",
  retry: true,
  search: true,
  words,
});

const params = new URLSearchParams(location.search);
const light = params.get("mode") === "light";
for (const css of [theme, design, browser, styleSheet(CERTIFIED_STYLES.find((s) => s.id === "fume") as StyleDoc)]) {
  const el = document.createElement("style");
  el.textContent = css;
  document.head.append(el);
}
document.body.classList.toggle("synara-light", light);
applyChromeThemes(CADREGA_THEMES);

function Field({ failed }: { failed?: "page" | "row" }) {
  const [tabs] = useState([{ id: "other", url: "https://www.fastweb.it/", title: "Fastweb" }]);
  return (
    <div className="browser-view" style={{ position: "static", padding: "18px 24px", width: 760 }}>
      <div className="browser-navigation" style={{ display: "flex", alignItems: "center", gap: 14 }}>
        <AddressField
          url={failed ? "https://facebok.com/" : "https://news.example/"}
          visits={visits}
          tabs={tabs}
          selfId="self"
          failure={failed ? failure(failed) : undefined}
          autoFocus={false}
          busy={false}
          onFocus={() => {}}
          onNavigate={() => {}}
          onSwitch={() => {}}
          onForget={() => {}}
          onForgetSearch={() => {}}
          onOpenList={() => {}}
          onRetry={() => {}}
        />
      </div>
    </div>
  );
}

document.body.style.margin = "0";
document.body.style.background = light ? "#f6f6f6" : "#141414";
createRoot(document.getElementById("root")!).render(
  <div style={{ display: "flex", flexDirection: "column", gap: 330 }}>
    <div id="live">
      <Field />
    </div>
    <div id="failed-page">
      <Field failed="page" />
    </div>
    <div id="failed-row" style={{ marginTop: -300 }}>
      <Field failed="row" />
    </div>
  </div>,
);
