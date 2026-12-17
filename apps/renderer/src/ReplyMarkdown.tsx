import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { MediaRef } from "@cadrega/contracts";
import type { Components } from "react-markdown";
import MarkdownContent, { StreamingMarkdown } from "./MarkdownContent";
import { ReplyGallery, ReplyImage } from "./ReplyImage";
import { inlineReplyFile, ReplyLink, replyTarget } from "./ReplyLink";
import { replyCitations } from "./replyCitations";
import { useT } from "./i18n";
import { Icon } from "./ui";

function CodeBlock({ code, language = "", client, open }: {
  code: string;
  language?: string;
  client: Client;
  open?: boolean;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const plain = !language || /^(text|txt|plain|plaintext)$/i.test(language);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1400);
    } catch (error) {
      client.error.set(t("chat.reply.copyFailed", { error: String(error) }));
    }
  }
  return (
    <div className="reply-block" data-plain={plain || undefined}>
      <div className="reply-block-head">
        <span>{plain ? t("chat.reply.plainText") : language.slice(0, 48)}</span>
        {!open && code && (
          <button type="button" onClick={copy} data-copied={copied || undefined}>
            <Icon name={copied ? "check" : "copy"} />
            <span aria-live="polite">{copied ? t("chat.shared.copied") : t("chat.shared.copy")}</span>
          </button>
        )}
      </div>
      <pre><code>{code}</code></pre>
    </div>
  );
}

// Inside a link the entire label (including images and inline code) belongs
// to the same destination. It must not produce another link or button.
const InsideLink = createContext(false);
const transform = (url: string) => url.startsWith("#") || replyTarget(url) ? url : "";

type Reply = { client: Client; conversationId: string; media?: readonly MediaRef[] };
function replyComponents({ client, conversationId, media }: Reply): Components {
  return {
    a: ({ node, href = "", children, ...props }) => (
      <InsideLink.Provider value>
        {href.startsWith("#")
          ? <a {...props} href={href}>{children}</a>
          : <ReplyLink client={client} conversationId={conversationId} href={href}
              title={props.title ?? undefined}
              citation={typeof node?.properties.dataCitation === "string" ? node.properties.dataCitation : undefined}>{children}</ReplyLink>}
      </InsideLink.Provider>
    ),
    img: function Image({ src, alt }) {
      return <ReplyImage src={typeof src === "string" ? src : ""} alt={alt ?? ""} client={client}
        conversationId={conversationId} media={media} linked={useContext(InsideLink)} />;
    },
    code: function InlineCode({ children }) {
      const code = <code>{children}</code>;
      return !useContext(InsideLink) && typeof children === "string" && inlineReplyFile(children)
        ? <ReplyLink client={client} conversationId={conversationId} href={children}>{children}</ReplyLink>
        : code;
    },
    pre: ({ node, children }) => {
      const code = node?.children[0];
      if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
      const classes = code.properties.className;
      const language = Array.isArray(classes)
        ? classes.find((c) => typeof c === "string" && c.startsWith("language-"))
        : undefined;
      // mdast adds one newline when constructing the code element. Leave
      // indentation, trailing spaces and any intentional blank lines intact.
      const raw = code.children[0];
      const body = raw?.type === "text" ? raw.value.replace(/\n$/, "") : "";
      return <CodeBlock client={client} code={body} language={typeof language === "string" ? language.slice(9) : ""} />;
    },
    table: ({ node: _node, ...props }) => <div className="table-wrap"><table {...props} /></div>,
  };
}

const rehypePlugins = [replyCitations];

export default function ReplyMarkdown({ text, streaming, client, conversationId, media }: Reply & {
  text: string;
  streaming: boolean;
}) {
  const components = useMemo(() => replyComponents({ client, conversationId, media }), [client, conversationId, media]);
  const props = { text, components, urlTransform: transform, rehypePlugins };
  return streaming ? (
    <StreamingMarkdown
      {...props}
      openFence={(code, source, key) => (
        <CodeBlock key={key} client={client} code={code} language={/^[~\x60]+[ \t]*([^\s]*)/.exec(source)?.[1]} open />
      )}
    />
  ) : (
    <>
      <MarkdownContent {...props} />
      <ReplyGallery media={media} client={client} conversationId={conversationId} />
    </>
  );
}
