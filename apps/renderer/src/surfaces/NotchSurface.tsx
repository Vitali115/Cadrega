import { useT } from "../i18n";
/**
 * The notch, alone in its page (`/?surface=notch`, docs/notch.md): the window's island of
 * notices, one page for the window, placed by the shell at the top centre over everything
 * (notch.rs). It reads what needs the person's eye from the core itself (notch/derive.ts) —
 * the same feed as the web window's — and the shell says only the chat in front and whether
 * the window is out of sight. Its outline goes to the shell as it moves and lands, and the
 * shell gives it the pointer there alone. It never takes the keyboard: its buttons are out
 * of Tab, a press leaves the focus where it was, and the shell never makes it the owner.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { Conversation } from "@cadrega/contracts";
import { voiceSession } from "../voice/session";
import { voiceSettings } from "../voice/settings";
import { freshVoiceAsk, startAskedVoice, type VoiceStartAsk } from "../notch/voiceAsk";
import type { IslandShape } from "../island";
import { NotchIsland } from "../notch/NotchIsland";
import { notchActions } from "../notch/actions";
import { shell } from "./bridge";
import { providersAt } from "../settings/sections";
import { selectChat, useSurfaceClient, useSurfaceContext, useSurfaceLook } from "./hooks";
import "./surfaces.css";

export function NotchSurface() {
  const t = useT();
  const client = useSurfaceClient(),
    context = useSurfaceContext();
  useSurfaceLook(client, true, context.theme);
  const voiceStart = (context.notch as { voiceStart?: VoiceStartAsk } | undefined)?.voiceStart;
  useEffect(() => {
    if (!voiceStart || !freshVoiceAsk(voiceStart, Date.now())) return;
    void startAskedVoice(voiceStart, {
      start: (options) => voiceSession(client).start(options),
      create: async (cwd, selection) => {
        // A voice in front of the agent works with whatever the composer has chosen.
        const store = voiceSettings(client);
        await store.load();
        return client.request<Conversation>({
          method: "conversation.create",
          cwd,
          provider: store.state.get().realtime.engine === "codex" ? "codex" : (selection?.provider ?? "codex"),
          providerInstanceId: selection?.providerInstanceId,
          title: t("chat.notchSurface.voiceChat"),
        });
      },
      select: selectChat,
    }).then((failed) => {
      if (!failed) return;
      // Never without a word: on the page (the island's notice) and to the shell, which
      // shows it where the person pressed (Voce & Chiamate 3.5, `call.state`).
      client.error.set(failed);
      void shell.request({ action: "call.state", active: false, phase: "failed", error: failed }).catch(() => {});
    });
  }, [voiceStart?.n, client]);
  useEffect(() => {
    document.body.classList.add("surface-notch");
  }, []);
  const actions = useMemo(
    () =>
      notchActions(client, {
        open: selectChat,
        // At the account's card when the notice is about one (sections.ts `providersAt`).
        openProviders: (account) => void shell.request({ action: "settings.open", section: account ? providersAt(account) : "providers" }).catch(() => {}),
      }),
    [client],
  );
  const revision = useRef(Date.now() * 1000);
  const acknowledged = useRef(0);
  acknowledged.current = context.notch?.outlineRevision ?? 0;
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { revision.current++; clearTimeout(retry.current); }, []);
  const onShape = useCallback((shape: IslandShape | null) => {
    const current = ++revision.current;
    clearTimeout(retry.current);
    const send = () => {
      if (revision.current !== current || acknowledged.current === current) return;
      void shell.request({ action: "notch", revision: current, shape: shape ? [shape.x, shape.y, shape.width, shape.height] : null }).catch(() => {});
      retry.current = setTimeout(send, 250);
    };
    send();
  }, []);
  return (
    <div id="shell" className="surface surface-notch">
      <NotchIsland client={client} front={context.notch?.front ?? ""} away={context.notch?.away ?? false} actions={actions} onShape={onShape} scene={context.notch?.scene} quiet={context.notch?.quiet ?? false} elsewhere={context.notch?.elsewhere} />
    </div>
  );
}
