import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

const SPEED_PX_PER_SECOND = 48;
const MIN_DURATION_MS = 900;
const MAX_DURATION_MS = 8000;
/** The trailing fade covers this much; the title stops where the fade begins. */
const FADE_PX = 24;

export function marqueeMetrics(contentPx: number, viewportPx: number) {
  const overflow = Math.max(
    0,
    Math.ceil(contentPx - Math.max(0, viewportPx - FADE_PX)),
  );
  if (overflow <= 1) return { overflow: 0, duration: 0 };
  return {
    overflow,
    duration: Math.max(
      MIN_DURATION_MS,
      Math.min(
        MAX_DURATION_MS,
        Math.round((overflow / SPEED_PX_PER_SECOND) * 1000),
      ),
    ),
  };
}

/** A one-line title that fades at the end and scrolls to its tail while its row is hovered. */
export function MarqueeText({
  text,
  className = "",
}: {
  text: string;
  className?: string;
}) {
  const viewport = useRef<HTMLSpanElement>(null),
    content = useRef<HTMLSpanElement>(null);
  const [metrics, setMetrics] = useState({ overflow: 0, duration: 0 });
  const measure = useCallback(() => {
    const v = viewport.current,
      c = content.current;
    if (!v || !c) return;
    const next = marqueeMetrics(c.scrollWidth, v.clientWidth);
    setMetrics((now) =>
      now.overflow === next.overflow && now.duration === next.duration
        ? now
        : next,
    );
  }, []);
  useLayoutEffect(() => {
    const v = viewport.current,
      c = content.current;
    if (!v || !c) return;
    measure();
    void document.fonts?.ready.then(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(v);
    observer.observe(c);
    return () => observer.disconnect();
  }, [measure, text]);
  return (
    <span
      ref={viewport}
      className={`sb-marquee ${className}`}
      data-overflow={metrics.overflow > 0 || undefined}
      onPointerEnter={measure}
      style={
        metrics.overflow > 0
          ? ({
              "--sb-title-travel": `-${metrics.overflow}px`,
              "--sb-title-duration": `${metrics.duration}ms`,
            } as CSSProperties)
          : undefined
      }
    >
      <span ref={content} className="sb-marquee-inner">
        {text}
      </span>
    </span>
  );
}
