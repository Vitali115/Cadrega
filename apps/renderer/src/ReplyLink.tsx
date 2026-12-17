import type { ReactNode } from "react";
import type { Client } from "@cadrega/client";
import { localFileLink } from "../../../packages/client/src/local-file-link";
import { inOtherWindow, otherComputer } from "./inWindow";
import { useT } from "./i18n";
import { spazioStore } from "./spazio/store";
import { workspaceStore } from "./workspaceState";
import { Icon } from "./ui";

type Destination =
  | { kind: "file"; path: string; cwd?: string }
  | { kind: "web"; url: string }
  | { kind: "page"; id: string }
  | { kind: "evidence" };

const unsafe = /[\x00-\x1f\x7f-\x9f\\]/;
const evidence = /^cadrega-evidence:[a-f0-9]{64}\/[0-9]+-[a-f0-9-]{36}\.png$/;

/** Same destinations as the native chat (timeline/links.rs). A relative path
 * belongs to the source conversation, even when the answer is in a side tab. */
export function replyTarget(href: string): Destination | undefined {
  if (!href || href.length > 8192 || unsafe.test(href)) return;
  if (evidence.test(href)) return { kind: "evidence" };
  const page = /^spazio:page\/([a-zA-Z0-9_-]{1,128})(?:#.*)?$/.exec(href);
  if (page) return { kind: "page", id: page[1]! };
  if (/^https?:\/\//i.test(href)) {
    try {
      const url = new URL(href);
      if (url.hostname && !url.username && !url.password) return { kind: "web", url: url.href };
    } catch { /* malformed URL */ }
    return;
  }

  const path = href.split(/[?#]/, 1)[0]!;
  if (path.startsWith("/") || path.startsWith("file:/")) {
    const file = localFileLink(path);
    if (!file || file.cwd.startsWith("//") || unsafe.test(file.cwd + file.path)) return;
    return { kind: "file", ...file };
  }
  // A line number is valid on a filename. Do not mistake a URL scheme
  // followed by a number for one (e.g. javascript:1).
  if (/^[a-z][a-z\d+-]*:/i.test(path) && !/^(?:Makefile|Dockerfile):/.test(path)) return;
  try {
    const relative = decodeURIComponent(path.replace(/:\d+(?::\d+)?$/, ""));
    if (!relative || unsafe.test(relative) || relative.includes(":") || relative.startsWith("/") ||
        relative.endsWith("/") || relative === "." || relative.split("/").includes("..")) return;
    return { kind: "file", path: relative };
  } catch {
    return;
  }
}

/** Backticks also mark commands and expressions. Only recognize an explicit
 * path or one of a few unmistakable repository filenames. */
export function inlineReplyFile(text: string) {
  if (text.length > 1024 || !/^[\p{L}\p{N}._/@:#-]+$/u.test(text)) return false;
  const path = text.split(/[#:]/, 1)[0]!;
  const name = path.split("/").at(-1)!;
  return (["README.md", "Cargo.toml", "package.json", "Dockerfile", "Makefile", "tsconfig.json"].includes(name) ||
    (path.includes("/") && /\.[a-z0-9]{1,10}$/i.test(name))) && replyTarget(text)?.kind === "file";
}

export function ReplyLink({ href, children, client, conversationId, citation, title }: {
  href: string;
  citation?: string;
  title?: string;
  children: ReactNode;
  client: Client;
  conversationId: string;
}) {
  const t = useT();
  const target = replyTarget(href);
  if (!target) return <>{children}</>;
  if (inOtherWindow() && target.kind !== "web")
    return <span className="md-local-elsewhere" title={t("chat.markdownContent.opensOn", { otherComputer: otherComputer() })} data-local-link-elsewhere="">{children}</span>;

  const suffix = target.kind === "file" && typeof children === "string"
    ? /(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/.exec(children)?.[0] : undefined;
  const label = suffix && typeof children === "string"
    ? <>{children.slice(0, -suffix.length)}<span className="reply-line">{suffix}</span></> : children;
  const web = target.kind === "web";
  const tail = web && !citation && typeof label === "string" ? /\S{1,20}$/.exec(label) : null;
  const address = web ? target.url : target.kind === "file" && !target.cwd && href.includes(":") ? "./" + href : href;
  return (
    <a
      className={citation ? "reply-link reply-citation" : "reply-link"}
      data-destination={target.kind}
      data-tip={citation ?? (web ? target.url : href)}
      data-tip-place="above"
      data-tip-style="reply"
      data-tip-heading={web ? new URL(target.url).host : target.kind === "page" ? t("chat.reply.page") : t("chat.reply.file")}
      data-tip-detail={citation ? citation.split(" · ").slice(1).join(" · ") : title || (web || target.kind === "page" ? undefined : href)}
      aria-description={citation ? t("chat.reply.source", { title: citation }) : undefined}
      href={address}
      target={web ? "_blank" : undefined}
      rel={web ? "noopener noreferrer" : undefined}
      onAuxClick={(event) => { if (!web) event.preventDefault(); }}
      onClick={(event) => {
        const desktop = window.cadregaDesktop;
        const fail = (error: unknown) => client.error.set(String(error));
        if (target.kind === "web") {
          // Outside a desktop chat, let only a checked web URL open in a separate tab.
          if (inOtherWindow() || !desktop?.browser) return;
          event.preventDefault();
          void desktop.browser.action({ conversationId, cwd: "" }, { action: "open", newTab: true, url: target.url }).catch(fail);
          return;
        }
        event.preventDefault();
        if (target.kind === "page") {
          const title = spazioStore(client).title(target.id) || event.currentTarget.textContent?.trim() || t("spazio.untitled");
          workspaceStore(client).showSpazioPage(target.id, title, conversationId);
        } else if (target.kind === "evidence") {
          if (desktop?.browser) void desktop.browser.openEvidence(href).catch(fail);
          else fail(t("chat.reply.openEvidence"));
        } else {
          const cwd = target.cwd ?? client.conversations.get().find((chat) => chat.id === conversationId)?.cwd;
          if (!cwd) return fail(t("chat.reply.missingFolder"));
          if (desktop?.files?.openLocal) void desktop.files.openLocal(cwd, target.path).catch(fail);
          else window.dispatchEvent(new CustomEvent("cadrega:open-local-file", { detail: { cwd, path: target.path } }));
        }
      }}
    >
      {citation ? <><Icon name="citationQuote" /><span className="reply-source-label">{label}</span></>
        : tail && typeof label === "string"
          ? <>{label.slice(0, tail.index)}<span className="reply-navigation-tail">{tail[0]}<Icon name="cxArrowUpRight" /></span></>
        : web ? <>{label}<Icon name="cxArrowUpRight" /></>
        : <><Icon name={target.kind === "page" ? "codexPage" : "file"} /><span>{label}</span></>}
    </a>
  );
}
