/**
 * The call, alone in its page (`/?surface=call`, Voce & Chiamate 3.5): a clear page over
 * the whole window, under the window's island and over the chats and panels, that holds the
 * window's call — its microphone, its socket or WebRTC, its camera — and draws its floating
 * pill with what opens under it (FloatingCallPill.tsx, the same component the app's own
 * window mounts).
 *
 * The shell gives it the pointer only where the pill and its open pieces are: their boxes
 * go to it whenever they move or change (`call.takes`; none while nothing shows). It hears
 * from the shell a call to start (`context.call.start`, as the native composer asks), and
 * says back how the call stands (`call.state`), failures included: nothing fails here without
 * a word. At a call's end the pill leaves first (its short fade), then the page says it
 * takes nothing and that no call is on: the shell never cuts the pill off mid-way.
 */
import { useCallback, useEffect, useRef } from "react";
import { FloatingCallPill } from "../voice/FloatingCallPill";
import { useCall } from "../voice/callParts";
import { PILL_EXIT_MS, callError, type Rect } from "../voice/callFormat";
import { shell } from "./bridge";
import { CALL_ASK_EXPIRED, callAsk, callAskOptions, callShellKey, callShellState, callTakes, waitsForExit } from "./callShell";
import { selectChat, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import "./surfaces.css";

export function CallSurface() {
  const client = useSurfaceClient(),
    context = useSurfaceContext();
  useSurfaceLook(client, true, context.call?.theme ?? context.theme);
  const [state, store] = useCall(client);
  useEffect(() => {
    document.body.classList.add("surface-call");
  }, []);

  // A call the shell asks for: started once, and what fails is on the pill and told to the shell.
  // The ask stays in the context until it is answered (`active: true`, or `failed` with why):
  // each `n` is started once and always answered, an expired one too.
  const ask = context.call?.start;
  const said = useRef("");
  useEffect(() => {
    if (!ask) return;
    const refuse = (error: string) => {
      void shell.request({ action: "call.state", active: false, phase: "failed", error }).catch(() => {});
      // How the call really stands (one already on, perhaps) is said again after the refusal.
      said.current = "";
      const now = callShellState(store.state.get());
      if (now.active) {
        said.current = callShellKey(now);
        void shell.request(now).catch(() => {});
      }
    };
    const what = callAsk(ask, Date.now());
    if (what === "expired") return refuse(CALL_ASK_EXPIRED);
    if (what !== "start") return;
    void store.start(callAskOptions(ask)).catch((error) => {
      // The pill already shows it and the state below says it; a refusal before the store took the ask is said here.
      if (store.state.get().phase !== "failed") refuse(callError(error).message);
    });
  }, [ask?.n, store]);

  // How the call stands, whenever it changes. Its end is said once the pill has left (after
  // `call.takes: []`): until then the shell keeps the page as it is.
  const word = callShellState(state),
    key = callShellKey(word);
  const active = useRef(false);
  useEffect(() => {
    if (said.current === key) return;
    const say = () => {
      said.current = key;
      active.current = word.active;
      void shell.request(word).catch(() => {});
    };
    if (!waitsForExit(active.current, word) || matchMedia("(prefers-reduced-motion: reduce)").matches) return say();
    const timer = setTimeout(say, PILL_EXIT_MS + 40);
    return () => clearTimeout(timer);
  }, [key]);

  const onRects = useCallback((rects: Rect[]) => void shell.request(callTakes(rects)).catch(() => {}), []);
  return (
    <div id="shell" className="surface surface-call">
      <FloatingCallPill client={client} onRects={onRects} onChat={selectChat} />
    </div>
  );
}
