import type { SurfaceContext, SurfaceQuery } from "@cadrega/contracts";

type Choice = NonNullable<SurfaceContext["fieldChoice"]>;

/** Called on a choice and when React commits the footer of a new front. Once this chat has
 * rendered, give exactly one answer with the field the person can use in this rendering. */
export function chooseMainField(doc: Document, page: SurfaceQuery, answer: (choice: Choice, focused: boolean) => void) {
  let answered = 0;
  return (choice: Choice | null | undefined, rendered: string | null) => {
    if (!choice || choice.seq <= answered || choice.chat !== rendered) return;
    if (page.surface !== "composer" && !(page.surface === "chat" && page.conversation === rendered)) return;
    answered = choice.seq;
    const field = Array.from(doc.querySelectorAll<HTMLTextAreaElement>("textarea[data-field-chat]")).find(f => {
      if (f.dataset.fieldChat !== rendered || f.disabled || f.readOnly || !f.getClientRects().length || f.closest('[inert], [aria-hidden="true"]')) return false;
      if (page.surface === "chat") return true;
      const box = f.closest<HTMLElement>("[data-composer-chat]");
      return !doc.body.dataset.composerHidden && box?.dataset.composerChat === rendered && box.dataset.slot !== "none";
    });
    if (field && doc.activeElement === doc.body) field.focus({ preventScroll: true });
    answer(choice, !!field && doc.activeElement === field);
  };
}
