/**
 * The modules' stylesheets, loaded with the first page and before the app's own
 * (main.tsx imports this first, ahead of design.css, runtime.css, the light theme,
 * theme.css and shapes.css). Only stylesheets: no module's code comes with them.
 *
 * The renderer's modes and surfaces load on demand (main.tsx), and Vite gives each
 * on-demand chunk the stylesheets its own modules import, added to the page after
 * the first page's. That lost rules on pages that do not import the module that
 * carries them (the composer surface without floating-chat.css: no new chat's tray,
 * the floating row breaking in two; the Activity surface without workspace-panel.css:
 * a menu's surface around its card) and turned the cascade around everywhere else:
 * these stylesheets came before design.css and shapes.css, and must again.
 *
 * The order is Vite's own for the whole app imported at once, as main.tsx did until
 * 6da150134 (rollup's module order of the entry chunk). A stylesheet imported anywhere
 * in the renderer is either here or among the ones that were always on demand
 * (styles/prelude.test.ts names them). @numeric-text's own sheet (one rule for its
 * undefined element) stays with its component.
 */
import "../cx.css";
import "../usage.css";
import "../orchestra.css";
import "../activity-panel.css";
import "../bots/routines/routines.css";
import "../bots/panel.css";
import "../chat-mention.css";
import "../artifact-tile.css";
import "../steering-queue.css";
import "../permissions.css";
import "../voice/dictation.css";
import "../voice/call-pill.css";
import "../stash.css";
import "../pull-requests.css";
import "../imagine/imagine.css";
import "../workspace-diff.css";
import "../search-palette.css";
import "../agent-avatar.css";
import "../orchestra-d.css";
import "../agents-panel.css";
import "../plan-marks.css";
import "../transcript-view.css";
import "../work-log.css";
import "../visual/visual.css";
import "../questions.css";
import "../message-cards.css";
import "../widgets/widgets.css";
import "../workspace-tools.css";
import "../sidebar.css";
import "../app-view.css";
import "../workspace-panel.css";
import "../browser.css";
import "../gallery/gallery-detail.css";
import "../gallery/gallery.css";
import "../media/media.css";
import "../artifacts/artifacts.css";
import "../spazio/page.css";
import "../spazio/spazio.css";
import "../media/image-viewer.css";
import "../island/island.css";
import "../island/segno/segno.css";
import "../notch/notch.css";
import "../floating-chat.css";
import "../moveset/moveset.css";
import "../chrome.css";
import "../chat-overlay.css";
import "../pill/pill.css";
import "../pip/pip.css";
import "../surfaces/surfaces.css";
import "../surfaces/browser-viewer.css";
