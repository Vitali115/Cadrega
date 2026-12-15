import { useEffect, useMemo } from "react";
import type { Client } from "@cadrega/client";
import { useCell } from "../ui";
import { voiceSettings } from "./settings";
import { currentVoice, resolveLook, type OrbLook } from "./looks";

/**
 * The look of the voice a voice chat speaks with, as Settings › Voce says: the
 * engine's chosen voice, in its own look (looks.ts `resolveLook`).
 * The stage above the composer and the pill draw their orb with it.
 */
export function useVoiceLook(client: Client): OrbLook {
  const settings = useCell(voiceSettings(client).state);
  useEffect(() => void voiceSettings(client).load(), [client]);
  const { engine, voice } = currentVoice(settings);
  const { type, palette } = resolveLook(settings, engine, voice);
  return useMemo(() => ({ type, palette }), [type, palette]);
}
