/**
 * Pierre's editor (`@pierre/diffs/edit`, 66 KB gzip) loads the first time
 * something becomes editable, not with the app. The provider is always in the
 * tree, so turning editing on never remounts the viewer below it (a remount
 * would lose its scroll position and highlighted rows).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { EditProvider, type EditorFactory } from "@pierre/diffs/react";

type EditModule = typeof import("@pierre/diffs/edit");
let loaded: EditModule | undefined;
let loading: Promise<EditModule> | undefined;
/** Loads the editor once; a failed load is forgotten so the next call retries. */
export function loadEditModule(): Promise<EditModule> {
  if (loaded) return Promise.resolve(loaded);
  loading ??= import("@pierre/diffs/edit").then(
    (module) => (loaded = module),
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

/**
 * Forgets the document Pierre keeps for an edit-state key after its editor
 * went (an active editor is left alone: it takes a new file in place). Only
 * once the editor code is loaded: before that nothing can be kept.
 */
export function clearEditState(key: string) {
  loaded?.EditStateManager.clear("file", key);
}

// The factory runs only for surfaces whose `edit` is on, which the surfaces
// turn on only once `ready` below is true.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- one factory serves every annotation type
const createEditor: EditorFactory<any, any> = (type, options, key) => {
  if (!loaded) throw new Error("Pierre editor not loaded");
  return new loaded.Editor(type, options, key);
};

export interface EditState {
  /** The editor code is loaded: `edit` may be turned on. */
  ready: boolean;
  /** The last load failed after its retries. */
  failed: boolean;
  retry(): void;
}
const EditContext = createContext<EditState>({
  ready: false,
  failed: false,
  retry: () => {},
});
export const useEditState = () => useContext(EditContext);

/** Automatic retries after a failed load (a chunk fetch during a rebuild, say). */
const RETRY_DELAYS = [400, 1500];

export function EditBoundary({
  active,
  children,
}: {
  /** Something below wants to edit: start loading. */
  active: boolean;
  children: ReactNode;
}) {
  const [ready, setReady] = useState(() => !!loaded);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!active || ready) return;
    let live = true,
      timer: ReturnType<typeof setTimeout> | undefined;
    const run = (tries: number) =>
      loadEditModule().then(
        () => live && setReady(true),
        () => {
          if (!live) return;
          const delay = RETRY_DELAYS[tries];
          if (delay === undefined) setFailed(true);
          else timer = setTimeout(() => void run(tries + 1), delay);
        },
      );
    setFailed(false);
    void run(0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, ready, attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const state = useMemo(() => ({ ready, failed, retry }), [ready, failed, retry]);
  return (
    <EditContext value={state}>
      <EditProvider createEditor={createEditor}>{children}</EditProvider>
    </EditContext>
  );
}
