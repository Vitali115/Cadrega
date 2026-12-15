import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { ImagineOutput } from "@cadrega/contracts";

/** The grids' copy of an image: a JPEG of at most 768 px made by the core
 * (`/attachments/<id>/thumb`), so a 2K edit is not decoded whole into a tile. */
export function thumbURL(client: Client, id: string) {
  return client.transport.attachmentURL?.(id)?.replace("?", "/thumb?") ?? "";
}
export function fullURL(client: Client, id: string) {
  return client.transport.attachmentURL?.(id) ?? "";
}

/** A video in a grid exists only near the screen: each one is a media player. */
export function LazyVideo({ src, className }: { src: string; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => setNear(!!entry?.isIntersecting), { rootMargin: "600px 0px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <span ref={box} className={`ig-lazy-video ${className ?? ""}`}>
      {near && (
        <video
          src={src}
          muted
          loop
          playsInline
          preload="metadata"
          onPointerEnter={(e) => void e.currentTarget.play().catch(() => {})}
          onPointerLeave={(e) => e.currentTarget.pause()}
        />
      )}
    </span>
  );
}

/** An output in a grid (thumbnail) or on the stage (the file itself). */
export function Media({ client, output, controls, className, full = false }: { client: Client; output: ImagineOutput; controls?: boolean; className?: string; full?: boolean }) {
  if (output.type.startsWith("video/"))
    return controls ? (
      <video className={className} src={fullURL(client, output.id)} controls autoPlay loop playsInline />
    ) : (
      <LazyVideo className={className} src={fullURL(client, output.id)} />
    );
  return (
    <img
      className={className}
      src={full ? fullURL(client, output.id) : thumbURL(client, output.id)}
      alt=""
      draggable={false}
      decoding="async"
      loading={full ? undefined : "lazy"}
      data-media-id={output.id}
    />
  );
}
