import { SideIcon } from "./sidebarIcons";

import { lineIcon } from "./icons";

const codex: Record<string, {viewBox:string; body:string; fill?:string}> = {
  local: lineIcon("laptop"),
  worktree: lineIcon("fork"),
  cloud: lineIcon("cloud"),
  branch: lineIcon("branch"),
};

export type ContextGlyphName =
  | "project"
  | "projectOpen"
  | "local"
  | "worktree"
  | "cloud"
  | "branch";

/**
 * Glyph boxes that give every mark about the same ink as the folder: 13 px wide on
 * the tray's 15 px chips, 15 in the menus' 20 px icon column.
 */
const sizes: Record<"chip" | "menu", Record<ContextGlyphName, number>> = {
  chip: {
    project: 16,
    projectOpen: 17,
    local: 16,
    worktree: 16,
    cloud: 15,
    branch: 17,
  },
  menu: {
    project: 18,
    projectOpen: 19,
    local: 18,
    worktree: 18,
    cloud: 16,
    branch: 19,
  },
};

export function ContextGlyph({
  name,
  place,
}: {
  name: ContextGlyphName;
  place: "chip" | "menu";
}) {
  const size = sizes[place][name];
  const glyph =
    name === "project" || name === "projectOpen" ? (
      <SideIcon
        name={name === "project" ? "folderClosed" : "folderOpen"}
        size={size}
      />
    ) : (
      <svg
        width={size}
        height={size}
        viewBox={codex[name]!.viewBox}
        fill={codex[name]!.fill ?? "none"}
        aria-hidden="true"
        dangerouslySetInnerHTML={{ __html: codex[name]!.body }}
      />
    );
  // In a menu the glyph sits centred in the 20 px icon column (cx.css .cx-item-icon).
  return (
    <span className={`ctx-glyph is-${place}`} aria-hidden="true">
      {glyph}
    </span>
  );
}
