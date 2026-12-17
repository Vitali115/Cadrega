import { useT } from "./i18n";
import { useState } from "react";
import type { Client } from "@cadrega/client";
import type { MediaRef } from "@cadrega/contracts";
import { inOtherWindow } from "./inWindow";
import { openImage } from "./media/viewer";
import { ReplyLink } from "./ReplyLink";

// react-markdown encodes characters such as spaces and non-ASCII letters in destinations.
function decoded(src: string) {
  try {
    return decodeURI(src);
  } catch {
    return src;
  }
}

type Reply = {
  client: Client;
  conversationId: string;
  media?: readonly MediaRef[];
};

function pictures(media?: readonly MediaRef[]) {
  return media?.filter((m) =>
    (m.src || m.action === "generated" || m.action === "created") && /^image\/(png|jpeg|gif|webp)$/.test(m.type)
  ) ?? [];
}

/** Some providers return a picture directly, with no Markdown placeholder. */
export function ReplyGallery({ media, ...props }: Reply) {
  const images = pictures(media);
  const seen = new Set(images.filter((m) => m.src).map((m) => m.id));
  return images.map((file) => {
    if (seen.has(file.id)) return null;
    seen.add(file.id);
    return <ReplyPicture {...props} key={file.id} file={file} images={images} src="" alt={file.name} />;
  });
}

type Inline = { src: string; alt: string; linked?: boolean };

/** Only an attachment explicitly bound to this answer can supply pixels. Paths and remote
 * URLs stay links when the original is unavailable. Drawing a reply never contacts a site. */
export function ReplyImage({ media, ...props }: Reply & Inline) {
  const images = pictures(media);
  const file = images.find((m) => m.src === props.src)
    ?? images.find((m) => m.src && decoded(m.src) === decoded(props.src));
  return <ReplyPicture {...props} images={images} file={file} />;
}

function ReplyPicture({ src, alt, client, conversationId, linked, images, file }: Reply & Inline & {
  file?: MediaRef;
  images: MediaRef[];
}) {
  const t = useT();
  const [failed, setFailed] = useState<string>();
  const url = file && file.id !== failed && client.transport.attachmentURL?.(file.id);
  const label = alt.trim() || file?.name || t("chat.reply.picture");
  if (!file || !url) {
    return linked || !src ? <span>{label}</span> : (
      <ReplyLink href={src} client={client} conversationId={conversationId}>{label}</ReplyLink>
    );
  }
  const image = (
    <img
      className="reply-image"
      src={url}
      alt={label}
      data-media-id={file.id}
      width={file.width}
      height={file.height}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(file.id)}
    />
  );
  if (linked || inOtherWindow()) return image;
  return (
    <button
      type="button"
      className="reply-image-open"
      aria-label={`Ingrandisci ${label}`}
      onClick={(event) => {
        const gallery = [...new Map(images.map((m) => [m.id, m])).values()];
        openImage({
          conversationId,
          images: gallery,
          index: gallery.findIndex((m) => m.id === file.id),
          from: event.currentTarget.querySelector("img"),
        });
      }}
    >
      {image}
    </button>
  );
}
