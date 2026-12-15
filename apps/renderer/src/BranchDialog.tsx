import { t, useT } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./ui";
import { useFrontOnly } from "./composerSession";

/** Why a branch name cannot be used, in Codex's words where Codex has them. */
export function branchProblem(name: string): string | null {
  const value = name.trim();
  if (!value) return t("chat.branchDialog.enterABranchName");
  if (value.endsWith("/")) return t("chat.branchDialog.theBranchNameCannotEndWith");
  if (/\s/.test(value)) return t("chat.branchDialog.theBranchNameCannotContainSpaces");
  if (value.startsWith("-") || value.startsWith("/"))
    return t("chat.branchDialog.theBranchNameCannotStartWith", { value: value[0] });
  if (value.endsWith(".") || value.endsWith(".lock"))
    return t("chat.branchDialog.theBranchNameCannotEndWithWithValue", { endsWith: value.endsWith(".lock") ? ".lock" : "." });
  if (/\.\.|\/\/|@\{|[~^:?*[\\\x00-\x1f\x7f]/.test(value) || value === "@")
    return t("chat.branchDialog.theBranchNameContainsCharactersGitDoes");
  if (value.split("/").some((part) => part.startsWith(".")))
    return t("chat.branchDialog.noPartOfTheNameCanStart");
  return null;
}

/**
 * "Crea ramo ed esegui checkout", from the branch menu of a new chat (12.31.24
 * recording, 40 s): the name with the current branch's prefix already written, the
 * reason it cannot be used under the field, Chiudi and the button that creates it.
 */
export function BranchDialog({
  current,
  onClose,
  onCreate,
}: {
  current: string;
  onClose: () => void;
  onCreate: (name: string) => Promise<void>;
}) {
  const t = useT();
  const prefix = current.includes("/")
    ? current.slice(0, current.lastIndexOf("/") + 1)
    : "";
  const [name, setName] = useState(prefix),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // A composer footer's: closed once its chat is parked, the name half-typed with it
  // (composerSession.ts).
  const front = useFrontOnly(onClose);
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const problem = branchProblem(name),
    // An empty field, or only the prefix it opened with, is not an error yet;
    // the button says it by itself.
    shown = failure ?? (name.trim() && name !== prefix ? problem : null);
  const submit = async () => {
    if (problem || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await onCreate(name.trim());
    } catch (error) {
      setFailure(String(error).replace(/^Error: /, ""));
      setBusy(false);
    }
  };
  if (!front) return null;
  return createPortal(
    <div
      className="cx-backdrop fc-branch-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form
        className="fc-branch-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("chat.branchDialog.createAndCheckOutBranch")}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <h2>{t("chat.branchDialog.createAndCheckOutBranch")}</h2>
        <button
          type="button"
          className="fc-branch-close"
          aria-label={t("chat.shared.close")}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
        <label className="fc-branch-label" htmlFor="fc-branch-name">
          {t("chat.branchDialog.branchName")}
        </label>
        <input
          ref={input}
          id="fc-branch-name"
          type="text"
          spellCheck={false}
          autoComplete="off"
          value={name}
          aria-invalid={!!shown}
          onChange={(event) => {
            setName(event.target.value);
            setFailure(null);
          }}
        />
        <p className="fc-branch-error" role="alert">
          {shown}
        </p>
        <div className="fc-branch-actions">
          <button type="button" onClick={onClose}>
            {t("chat.shared.close")}
          </button>
          <button
            type="submit"
            className="is-primary"
            disabled={!!problem || busy}
          >
            {t("chat.branchDialog.createAndCheckOut")}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
