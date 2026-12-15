import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * The edges of a sideways scroller with more past them: "start", "end", both or
 * nothing, for a mask that fades where it continues.
 */
export function useScrollFade(ref: RefObject<HTMLElement | null>, content: unknown) {
  const [edges, setEdges] = useState("");
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const more = el.scrollWidth - el.clientWidth;
      setEdges(
        more <= 1
          ? ""
          : `${el.scrollLeft > 1 ? "start " : ""}${el.scrollLeft < more - 1 ? "end" : ""}`.trim(),
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [ref, content]);
  return edges;
}
