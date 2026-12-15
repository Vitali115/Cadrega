import { useLayoutEffect, useRef, useState } from "react";

/** A pooled field can come back without mounting. Only reload when it starts
 * showing this chat; an equal draft leaves the controlled textarea alone. */
export function useShownDraft<T>(key: string, shown: boolean, load: () => T) {
  const [draft, setDraft] = useState(load);
  const showing = useRef(shown ? key : undefined);
  useLayoutEffect(() => {
    if (shown && showing.current !== key) {
      const next = load();
      if (JSON.stringify(next) !== JSON.stringify(draft)) setDraft(next);
    }
    showing.current = shown ? key : undefined;
  }, [key, shown]);
  return [draft, setDraft] as const;
}
