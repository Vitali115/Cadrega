import type { ReactNode } from "react";
import type { Provider } from "@cadrega/contracts";

export const PROVIDER_NAMES: Record<Provider, string> = { claude: "Claude", codex: "Codex", grok: "Grok", meta: "Muse Code", antigravity: "Antigravity", opencode: "OpenCode", mistral: "Mistral Vibe", demo: "Demo" };

/** A square with what it stands for: neutral, or in a service's colour. */
export function Tile({ size = 44, color, children }: { size?: number; color?: string; children: ReactNode }) {
  return (
    <span className={`sx-icon${color ? "" : " is-plain"}`} style={{ width: size, height: size, ...(color ? { background: `linear-gradient(160deg, color-mix(in srgb, ${color} 86%, #fff), ${color} 60%, color-mix(in srgb, ${color} 84%, #000))` } : {}) }}>
      <span style={{ display: "grid", fontSize: size * 0.44, fontWeight: 560 }}>{children}</span>
    </span>
  );
}
