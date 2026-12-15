import { useEffect } from "react";
import type { Client } from "@cadrega/client";
import { visualStyleSheet } from "@cadrega/contracts";
import { appearanceStore } from "../appearance";
import { visualGate } from "./visualGate";

/**
 * The person's palette and font into the pages shown in the chat, as Settings ›
 * Appearance changes them: the same sheet the core puts in every page
 * (visualStyleSheet), taken by live pages at once (docs/visivi.md).
 */
export function useVisualTheme(client: Client) {
  useEffect(() => {
    const appearance = appearanceStore(client).state;
    const apply = () => visualGate.setTheme(visualStyleSheet(appearance.get()));
    apply();
    return appearance.subscribe(apply);
  }, [client]);
}
