import { defineConfig } from "vitest/config";
import { resolve } from "node:path";
export default defineConfig({
  plugins: [
    {
      // Pierre's highlighting worker (a Vite `?worker` import) cannot load in
      // Node; renderer modules that reach it get an inert stand-in.
      name: "pierre-worker-stub",
      enforce: "pre",
      resolveId(id) {
        if (id === "@pierre/diffs/worker/worker.js?worker")
          return resolve("apps/renderer/src/code/worker-stub.ts");
      },
    },
  ],
  test: {
    include: [
      "packages/**/*.test.ts",
      "services/relay/src/**/*.test.ts",
      "apps/desktop/**/*.test.ts",
      "apps/renderer/src/providers.test.ts", "apps/renderer/src/agentShades.test.ts", "apps/renderer/src/AgentAvatar.tint.test.ts", "apps/renderer/src/UsageMenu.test.tsx",
      "apps/renderer/src/TerminalPanel.test.tsx",
      "apps/renderer/src/side-chat.test.ts",
      // The follow glide of a live turn rests once settled (followTail.ts).
      "apps/renderer/src/followTail.test.ts",
      // «Rigenera titolo»: the menu's item and its request (retitleState.ts, retitleRequest.ts).
      "apps/renderer/src/retitle.test.ts",
      // The Subagenti page of a chat of another Computer as one page for all its tabs: its lane, the lanes it keeps.
      "apps/renderer/src/agentsWindow.test.ts",
      "apps/renderer/src/orchestraChats.test.tsx",
      "apps/renderer/src/orchestraNotices.test.tsx",
      "apps/renderer/src/orchestraD.test.tsx",
      // Delivery 4: delegated jobs in Riepilogo and job origin header.
      "apps/renderer/src/delegations.test.tsx",
      // The turn plan's «Piano» in the Activity card (docs/piano-di-turno.md).
      "apps/renderer/src/planSection.test.tsx",
      // The Riepilogo «Raffinata» on the web (Wave 10): its words, layout, branch menu, sections.
      "apps/renderer/src/activity/**/*.test.{ts,tsx}",
      // Where the plan shows, the chat or the Riepilogo, and its card and marks (planPlacement.ts, PlanMark.tsx).
      "apps/renderer/src/planPlacement.test.tsx",
      // Antigravity's mark monochrome where marks read neutral, in its colours where providers are chosen.
      "apps/renderer/src/providerMark.test.tsx",
      // The composer's model button as the row narrows, its colour on hover, the context ring in its pill.
      "apps/renderer/src/modelFit.test.tsx",
      "apps/renderer/src/jobOriginHeader.test.tsx",
      "apps/renderer/src/chatReferences.test.tsx",
      "apps/renderer/src/models.test.ts",
      "apps/renderer/src/attach.test.ts",
      // Delivery 2: the new chat's place the shell tells, the chip and «Lavora in», the folder browser.
      "apps/renderer/src/launcherPlace.test.ts",
      // The polish pass before delivery 4: a held send's card and the store's card, their one place and look.
      "apps/renderer/src/attemptCard.test.tsx",
      "apps/renderer/src/FolderBrowser.test.ts",
      "apps/renderer/src/ContextBar.place.test.ts",
      "apps/renderer/src/composerBusy.test.ts",
      "apps/renderer/src/composerReadonlyKeys.test.ts",
      "apps/renderer/src/chatModel.test.ts",
      "apps/renderer/src/wallet/cards.test.ts",
      "apps/renderer/src/chromeTheme.test.ts",
      "apps/renderer/src/styles/store.test.ts",
      // The modules' stylesheets with the first page, in their order (styles/prelude.ts).
      "apps/renderer/src/styles/prelude.test.ts",
      "apps/renderer/src/canvas/**/*.test.ts",
      "apps/renderer/src/browserSites.test.ts",
      "apps/renderer/src/browserHeld.test.ts", "apps/renderer/src/newTabKept.test.ts", "apps/renderer/src/tabView.test.ts",
      // Sol's review of the surfaces' pages (2026-11-26), brought over.
      "apps/renderer/src/surface-pages.review.test.ts",
      "apps/renderer/src/visual/*.test.ts",
      "apps/renderer/src/runProgressGlyphModel.test.ts",
      "apps/renderer/src/sidebar*.test.ts",
      "apps/renderer/src/transcript*.test.ts",
      "apps/renderer/src/smoothText*.test.ts",
      "apps/renderer/src/pip/deck.test.ts",
      "apps/renderer/src/pill/**/*.test.ts",
      "apps/renderer/src/pill/**/*.test.tsx",
      "apps/renderer/src/moveset/**/*.test.ts",
      "apps/renderer/src/bots/**/*.test.ts",
      "apps/renderer/src/settings/**/*.test.ts",
      // Settings › App: the Store's catalog, permissions, CTA states and deep links (store/apps/).
      "apps/renderer/src/store/**/*.test.ts",
      // MCP Apps' host side: ui/message, host capabilities, the frame's one permission.
      "apps/renderer/src/appView.test.ts",
      "apps/renderer/src/widgets/**/*.test.tsx",
      // The gallery (docs/galleria.md): its arrangement, its motion and its markup.
      "apps/renderer/src/gallery/**/*.test.ts", "apps/renderer/src/gallery/**/*.test.tsx",
      // Dispositivo: the stream's protocol and session, the panel's store and forms.
      "apps/renderer/src/device/**/*.test.{ts,tsx}",
      "apps/renderer/src/voice/**/*.test.ts",
      "apps/renderer/src/spazio/**/*.test.ts",
      "apps/renderer/src/surfaces/**/*.test.ts",
      "apps/renderer/src/test/**/*.test.ts",
      "apps/renderer/src/island/**/*.test.{ts,tsx}",
      "apps/renderer/src/notch/**/*.test.{ts,tsx}",
    ],
    maxWorkers: 2,
    testTimeout: 15000,
  },
  resolve: {
    alias: {
      "@cadrega/contracts": resolve("packages/contracts/src/index.ts"),
      "@cadrega/i18n": resolve("packages/i18n/src/index.ts"),
      "@cadrega/client": resolve("packages/client/src/index.ts"),
    },
  },
});
