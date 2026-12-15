import { isAppTool, type Item } from "@cadrega/contracts";
import { icons, line, mcp, photo } from "./icons";

const book = line('<path d="M12 6.4Q8.7 3.7 2.85 3.85V18.2Q8.4 18.15 12 20.45 15.6 18.15 21.15 18.2V3.85Q15.3 3.7 12 6.4V20.35"/>');
export const UNKNOWN_TOOL_MARK = "▙▚";

export function CommandExecutedGlyph(props: { readonly size?: number }) {
  const size = props.size ?? 14;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-timeline-activity-glyph="terminal"
      dangerouslySetInnerHTML={{ __html: icons.terminal }}
    />
  );
}

export function FileReadGlyph(props: { readonly size?: number }) {
  const size = props.size ?? 14;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-timeline-activity-glyph="reading"
      dangerouslySetInnerHTML={{ __html: book }}
    />
  );
}

export function ImageViewGlyph(props: { readonly size?: number }) {
  const size = props.size ?? 14;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-timeline-activity-glyph="image"
      dangerouslySetInnerHTML={{ __html: photo }}
    />
  );
}

export function CadregaBrowserActivityGlyph(props: { readonly size?: number }) {
  const size = props.size ?? 14;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-timeline-tool-glyph="browser"
      dangerouslySetInnerHTML={{ __html: icons.cursor }}
    />
  );
}

/** The MCP mark, Cadrega 2's: also on the Wallet's cards. */
export const MCP_GLYPH_PATH = "M8.75 17.25C8.75 16.1454 7.85457 15.25 6.75 15.25C5.64543 15.25 4.75 16.1454 4.75 17.25C4.75 18.3546 5.64543 19.25 6.75 19.25C7.85457 19.25 8.75 18.3546 8.75 17.25ZM19.25 17.25C19.25 16.1454 18.3546 15.25 17.25 15.25C16.1454 15.25 15.25 16.1454 15.25 17.25C15.25 18.3546 16.1454 19.25 17.25 19.25C18.3546 19.25 19.25 18.3546 19.25 17.25ZM8.75 6.75C8.75 5.64543 7.85457 4.75 6.75 4.75C5.64543 4.75 4.75 5.64543 4.75 6.75C4.75 7.85457 5.64543 8.75 6.75 8.75C7.85457 8.75 8.75 7.85457 8.75 6.75ZM19.25 6.75C19.25 5.64543 18.3546 4.75 17.25 4.75C16.1454 4.75 15.25 5.64543 15.25 6.75C15.25 7.85457 16.1454 8.75 17.25 8.75C18.3546 8.75 19.25 7.85457 19.25 6.75ZM21.25 17.25C21.25 19.4591 19.4591 21.25 17.25 21.25C15.0409 21.25 13.25 19.4591 13.25 17.25C13.25 15.0409 15.0409 13.25 17.25 13.25C19.4591 13.25 21.25 15.0409 21.25 17.25ZM10.75 6.75C10.75 8.95914 8.95914 10.75 6.75 10.75C4.54086 10.75 2.75 8.95914 2.75 6.75C2.75 4.54086 4.54086 2.75 6.75 2.75C8.95914 2.75 10.75 4.54086 10.75 6.75ZM21.25 6.75C21.25 8.95914 19.4591 10.75 17.25 10.75C16.508 10.75 15.8134 10.5474 15.2178 10.1953L10.1953 15.2178C10.5474 15.8134 10.75 16.508 10.75 17.25C10.75 19.4591 8.95914 21.25 6.75 21.25C4.54086 21.25 2.75 19.4591 2.75 17.25C2.75 15.0409 4.54086 13.25 6.75 13.25C7.49157 13.25 8.18587 13.452 8.78125 13.8037L13.8037 8.78125C13.452 8.18587 13.25 7.49157 13.25 6.75C13.25 4.54086 15.0409 2.75 17.25 2.75C19.4591 2.75 21.25 4.54086 21.25 6.75Z";

export function CadregaMcpActivityGlyph(props: { readonly size?: number }) {
  const size = props.size ?? 14;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-timeline-tool-glyph="mcp"
      dangerouslySetInnerHTML={{ __html: mcp }}
    />
  );
}

/** Installed Cadrega App activity mark: 2x2 rounded app tiles, distinct from Connect/Wallet MCP. */
export const APP_GLYPH_PATH = "M5.5 3.5h4.25a2 2 0 0 1 2 2v4.25a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2Zm0 2v4.25h4.25V5.5H5.5Zm8.75-2h4.25a2 2 0 0 1 2 2v4.25a2 2 0 0 1-2 2h-4.25a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2Zm0 2v4.25h4.25V5.5h-4.25ZM5.5 12.25h4.25a2 2 0 0 1 2 2v4.25a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2v-4.25a2 2 0 0 1 2-2Zm0 2v4.25h4.25v-4.25H5.5Zm10.875-.5a1 1 0 0 1 1 1v1.875h1.875a1 1 0 1 1 0 2h-1.875v1.875a1 1 0 1 1-2 0v-1.875h-1.875a1 1 0 1 1 0-2h1.875V14.75a1 1 0 0 1 1-1Z";

export function CadregaAppActivityGlyph(props: { readonly size?: number }) {
  const size = props.size ?? 14;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      data-timeline-tool-glyph="app"
    >
      <path fillRule="evenodd" clipRule="evenodd" d={APP_GLYPH_PATH} />
    </svg>
  );
}

export function UnknownToolGlyph(props: { readonly size?: number }) {
  const size = props.size ?? 14;
  return (
    <span
      className="cadrega-unknown-tool-glyph"
      data-timeline-activity-glyph="unknown-tool"
      style={{ fontSize: `${size}px`, height: `${size}px` }}
      aria-hidden="true"
    >
      {UNKNOWN_TOOL_MARK}
    </span>
  );
}

export function FileEditGlyph(props: { readonly size?: number }) {
  const size = props.size ?? 14;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-timeline-activity-glyph="edit"
      dangerouslySetInnerHTML={{ __html: icons.edit }}
    />
  );
}

export function FileDeleteGlyph(props: { readonly size?: number }) {
  const size = props.size ?? 14;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-timeline-activity-glyph="delete"
      dangerouslySetInnerHTML={{ __html: icons.trash }}
    />
  );
}

export function EventIcon({ item }: { item: Item }) {
  const size = 15;
  switch (item.activity?.kind) {
    case "command":
      return <CommandExecutedGlyph size={size} />;
    case "file.read":
      return <FileReadGlyph size={size} />;
    case "file.change":
      return item.activity.files?.every((f) => f.operation === "delete") &&
        item.activity.files.length ? (
        <FileDeleteGlyph size={size} />
      ) : (
        <FileEditGlyph size={size} />
      );
    case "image":
      return <ImageViewGlyph size={size} />;
    case "mcp":
      return isAppTool(item.activity) ? (
        <CadregaAppActivityGlyph size={size} />
      ) : (
        <CadregaMcpActivityGlyph size={size} />
      );
    case "web":
    case "search":
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          aria-hidden="true"
          data-timeline-activity-glyph="search"
          dangerouslySetInnerHTML={{ __html: icons.search }}
        />
      );
    case "unknown":
    case "tool":
      return <UnknownToolGlyph size={size} />;
    default:
      return (
        <svg
          width={13}
          height={13}
          viewBox="0 0 24 24"
          aria-hidden="true"
          data-timeline-activity-glyph="square"
          dangerouslySetInnerHTML={{ __html: icons.square }}
        />
      );
  }
}
