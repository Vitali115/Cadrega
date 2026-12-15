import { icons } from "../icons";

type Props = { className?: string };

/** The native Riepilogo uses these same drawings in its 20 px glyph column. */
function activityGlyph(name: string, body: string, fallback = "activity-glyph") {
  return function Glyph({ className = fallback }: Props) {
    return (
      <svg
        className={className}
        data-glyph={name}
        viewBox="0 0 24 24"
        aria-hidden="true"
        focusable="false"
        dangerouslySetInnerHTML={{ __html: body }}
      />
    );
  };
}

export const DiffGlyph = activityGlyph("diff", icons.cxReview);
export const TerminalGlyph = activityGlyph("terminal", icons.terminal);
export const ForkChatGlyph = activityGlyph("forkChat", icons.forkChat);
export const ForkGlyph = activityGlyph("fork", icons.fork);
export const GlobeGlyph = activityGlyph("globe", icons.globe);
export const FolderGlyph = activityGlyph("folder", icons.folder);
export const GripGlyph = activityGlyph("grip", icons.grip);
export const InfoGlyph = activityGlyph("info", icons.info);
export const BranchGlyph = activityGlyph("branch", icons.branch);
export const CheckGlyph = activityGlyph("check", icons.check);
export const PlusGlyph = activityGlyph("plus", icons.plus);
export const SearchGlyph = activityGlyph("search", icons.search);
export const CustomizeGlyph = activityGlyph("customize", icons.customize);
export const ArrowUpRightGlyph = activityGlyph("arrowUpRight", icons.cxArrowUpRight);
export const ChevronGlyph = activityGlyph("chevron", icons.down, "activity-chev");
export const MoreGlyph = activityGlyph("more", icons.more, "");
