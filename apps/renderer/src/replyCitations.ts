import type { AllowElement, ExtraProps } from "react-markdown";
import { t } from "./i18n";
import { replyTarget } from "./ReplyLink";

type Element = NonNullable<ExtraProps["node"]>;
type Parent = NonNullable<Parameters<AllowElement>[2]>;
type Child = Element["children"][number];

const sourceTitle = /^(?:source|fonte)(?:\s*:|$)/i;
const sourceHeading = /^(?:sources|fonti|references|riferimenti|bibliografia)\s*:?$/i;
const sourceCue = /(?:^|[\s(—–-])(?:fonte|fonti|sources?|references?|riferimenti)\s*:\s*$/i;
const words = (node: Child): string => node.type === "text" ? node.value
  : node.type === "element" ? node.children.map(words).join("") : "";

// Inspect parsed anchors, never the Markdown string. A label can contain emphasis
// or code. Neither a domain nor a preceding web search makes an anchor a source.
// The native equivalent is timeline/citations.rs.
function mark(parent: Parent, inSources = false, before = "") {
  let heading: Element | undefined;
  let series = false;
  for (const child of parent.children) {
    if (child.type === "text") {
      before = (before + child.value).slice(-64);
      if (child.value.trim()) heading = undefined;
      continue;
    }
    if (child.type !== "element") continue;
    const tag = child.tagName;
    if (tag === "a") {
      const { href, title } = child.properties;
      const label = words(child).trim();
      series = sourceCue.test(before) || (series && /^[\s,;·]+$/.test(before));
      if (label && typeof href === "string" && replyTarget(href)?.kind === "web" &&
          !child.children.some(c => c.type === "element" && c.tagName === "img") &&
          (inSources || sourceTitle.test(String(title ?? "").trim()) || series ||
            sourceTitle.test(label) || /^fonte\s+/i.test(label))) {
        child.properties.dataCitation = citationTip(href, typeof title === "string" ? title : undefined);
      } else {
        series = false;
      }
    } else {
      series = false;
      if (tag !== "code" && tag !== "pre") {
        mark(child, inSources || (!!heading && (tag === "ul" || tag === "ol")), /^(?:strong|em)$/.test(tag) ? before : "");
      }
    }
    heading = /^(?:p|h[1-6])$/.test(tag) && sourceHeading.test(words(child).trim()) ? child : undefined;
    before = /^(?:strong|em)$/.test(tag) ? (before + words(child)).slice(-64) : "";
  }
  if (parent.type === "element") group(parent);
}

// Keep the actual whitespace and anchors. Each source is still selectable and
// focusable. Break a long series into small groups that can wrap independently.
function group(parent: Element) {
  const children = parent.children;
  const short = (node?: Child) => node?.type === "element" && node.properties.dataCitation &&
    [...words(node)].length <= 8;
  for (let i = 0; i < children.length; i++) {
    if (!short(children[i])) continue;
    let end = i;
    while (end - i < 4) {
      const gap = children[end + 1];
      if (gap?.type !== "text" || !/^\s+$/.test(gap.value) || !short(children[end + 2])) break;
      end += 2;
    }
    if (end > i) {
      children.splice(i, end - i + 1, {
        type: "element", tagName: "span", properties: { className: ["reply-sources"], role: "group", ariaLabel: t("chat.reply.sources") },
        children: children.slice(i, end + 1),
      });
    }
    // Let the sentence's last word accompany the sources when there is room.
    // The original space remains a space in a selection.
    const previous = children[i - 1];
    if (previous?.type !== "text") continue;
    const tail = /(?:^|\s)(\S{1,20}[.!?…][ \t]+)$/u.exec(previous.value)?.[1];
    if (tail) {
      previous.value = previous.value.slice(0, -tail.length);
      children[i] = {
        type: "element", tagName: "span", properties: { className: ["reply-with-source"] },
        children: [{ type: "text", value: tail }, children[i]!],
      };
    }
  }
}

export const replyCitations = () => (tree: Parent) => mark(tree);

/** Present the URL's actual host first, independently of the model's label. */
function citationTip(url: string, title?: string) {
  const host = new URL(url).host;
  const detail = title?.trim().replace(sourceTitle, "").trim();
  return detail ? host + " · " + detail : host;
}
