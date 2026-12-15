import { useCallback, useEffect, useRef, type RefObject } from "react";

/**
 * Runs `work` now and every so often, but only while one of these elements is on
 * screen and the window is showing. Off screen nothing is asked of the core.
 * `everyMs` may say `null`: nothing more until the page comes into view again or
 * the returned `wake` is called (nothing on a clock while there is nothing to follow).
 */
export function useWhileVisible(elements: RefObject<HTMLElement | null>[], work: () => Promise<unknown> | void, everyMs: () => number | null) {
  const latest = useRef({ work, everyMs });
  latest.current = { work, everyMs };
  const kick = useRef<() => void>(() => {});
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    let running = false;
    const seen = new Set<Element>();
    const showing = () => seen.size > 0 && document.visibilityState === "visible";
    const beat = async () => {
      clearTimeout(timer);
      timer = undefined;
      if (gone || running || !showing()) return;
      running = true;
      try {
        await latest.current.work();
      } catch {
        /* the next beat says more */
      }
      running = false;
      const ms = latest.current.everyMs();
      if (!gone && showing() && ms !== null) timer = setTimeout(() => void beat(), ms);
    };
    // A beat now, unless one is on its way: its end asks `everyMs` again.
    kick.current = () => {
      if (timer === undefined && !running) void beat();
    };
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) seen.add(entry.target);
        else seen.delete(entry.target);
      }
      if (showing() && timer === undefined) void beat();
    });
    for (const element of elements) if (element.current) observer.observe(element.current);
    const onVisibility = () => {
      if (showing() && timer === undefined) void beat();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      gone = true;
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  return useCallback(() => kick.current(), []);
}
