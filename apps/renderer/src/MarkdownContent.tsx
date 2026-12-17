import { useT } from "./i18n";
import { localFileLink } from "../../../packages/client/src/local-file-link";
import { memo, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type Components, type Options, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { streamingBlocks } from "../../../packages/client/src/streaming-markdown";
import { inOtherWindow, otherComputer } from "./inWindow";
type MarkdownProps = {
  text: string;
  /** Element overrides for one surface (File preview or an assistant reply). */
  components?: Components;
  rehypePlugins?: Options["rehypePlugins"];
  urlTransform?: UrlTransform;
};
export default function MarkdownContent({ text, components, rehypePlugins, urlTransform }: MarkdownProps) {
  const t = useT();
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={rehypePlugins}
      urlTransform={urlTransform ?? ((url) =>
        localFileLink(url) || /^cadrega-evidence:[a-f0-9]{64}\/[0-9]+-[a-f0-9-]{36}\.png$/.test(url)
          ? url
          : defaultUrlTransform(url)
      )}
      components={{
        a: ({ href, children, node: _node, ...props }) =>
          // bot-remoto (REVISION 3): on a page of another Computer a path is that Computer's, and
          // this Mac's file opener would refuse it (or open another file): the link's words stay,
          // not a link, as a control that does nothing is not shown on those pages.
          href && inOtherWindow() && localFileLink(href) ? (
            <span className="md-local-elsewhere" title={t("chat.markdownContent.opensOn", { otherComputer: otherComputer() })} data-local-link-elsewhere="">
              {children}
            </span>
          ) : (
          <a
            {...props}
            href={href}
            onClick={(event) => {
              const local = href && localFileLink(href);
              if (local) {
                event.preventDefault();
                const target = event.currentTarget;
                if (window.cadregaDesktop?.files?.openLocal) {
                  void window.cadregaDesktop.files.openLocal(local.cwd, local.path).catch(error => { target.title = String(error); });
                } else {
                  window.dispatchEvent(new CustomEvent("cadrega:open-local-file", { detail: local }));
                }
                return;
              }
              if (href?.startsWith("cadrega-evidence:")) {
                event.preventDefault();
                const target = event.currentTarget;
                if (!window.cadregaDesktop?.browser) {
                  target.title =
                    t("chat.markdownContent.openThisEvidenceInTheCadregaDesktop");
                  return;
                }
                void window.cadregaDesktop.browser
                  .openEvidence(href)
                  .catch((error) => {
                    target.title = String(error);
                  });
              }
            }}
          >
            {children}
          </a>
          ),
        ...components,
      }}
    >
      {text}
    </Markdown>
  );
}
const Block = memo(MarkdownContent);
/**
 * Markdown while it is still being written. Settled blocks are parsed once;
 * only the block at the writing edge is parsed again as it grows.
 */
export function StreamingMarkdown({ text, openFence, ...props }: MarkdownProps & {
  openFence?: (code: string, source: string, key: number) => ReactNode;
}) {
  const blocks = streamingBlocks(text);
  return (
    <>
      {blocks.map((block, i) =>
        block.openFence !== undefined && i === blocks.length - 1 ? (
          // A fence still being written is its text so far, whatever its length.
          openFence?.(block.openFence, block.text, i) ?? <pre key={i}><code>{block.openFence}</code></pre>
        ) : (
          <Block key={i} text={block.text} {...props} />
        ),
      )}
    </>
  );
}
