import type { Dictation, DictationState } from "./dictation";
import type {
  CanvasArtifactDetail,
  CanvasArtifactSummary,
  CanvasConfig,
  CanvasPush,
  CanvasUi,
  CanvasPreviewState,
} from "@cadrega/contracts";

/** Where the editor reads and writes artifacts: the core's artifact folders. */
export interface CanvasBackend {
  list(): Promise<CanvasArtifactSummary[]>;
  get(id: string): Promise<CanvasArtifactDetail | null>;
  create(input: {
    title?: string;
    config?: unknown;
  }): Promise<CanvasArtifactDetail>;
  save(
    id: string,
    input: {
      config: unknown;
      ui?: CanvasUi;
      pinned?: boolean;
      baseRevision?: number;
    },
  ): Promise<{ revision: number }>;
  duplicate(id: string, title?: string): Promise<CanvasArtifactDetail>;
  delete(id: string): Promise<void>;
  assetURL(id: string, board: string): string;
  putAsset(id: string, board: string, data: Blob | string): Promise<void>;
  copyAsset(id: string, from: string, to: string): Promise<boolean>;
  subscribe(listener: (push: CanvasPush) => void): () => void;
  /** Boards' previews (absent where nothing renders them: the rectangles stay). */
  previews?(
    id: string,
    boards: string[],
    urgent: boolean,
  ): Promise<Record<string, CanvasPreviewState | null>>;
  previewURL?(id: string, file: string, board?: string): string;
}
export interface CanvasApi {
  ready(): Promise<void>;
  setTheme(theme: "light" | "dark"): void;
  setToolbar(mode: "fancy" | "simple"): void;
  showArtifact(id: string, page?: string): Promise<void>;
  getArtifactId(): string | null;
  getState(): {
    tool: string;
    theme: "light" | "dark";
    mode: "canvas" | "preview" | "grid";
    pageId: string | null;
    artifactId: string | null;
    selectedKeys: string[];
    camera: { x: number; y: number; z: number };
  };
  captureSnapshot(): Promise<
    import("../../../../packages/contracts/src/canvas-tools").CanvasMeasurement[]
  >;
  getConfig(): CanvasConfig;
  flush(): Promise<void>;
}
export function mountCanvas(
  host: HTMLElement,
  options: {
    backend: CanvasBackend;
    artifactId?: string;
    page?: string;
    theme?: "light" | "dark";
    toolbar?: "fancy" | "simple";
    /** The chat's dictation, when Codex is signed in: text lands in the selected note. */
    dictation?: {
      available(): boolean;
      create(handlers: {
        onText: (text: string) => void;
        onState: (state: DictationState) => void;
        onError: (message: string) => void;
      }): Dictation;
    };
    onTitle?: (title: string) => void;
    onArtifact?: (id: string, page: string) => void;
    onOpenArtifacts?: (kind: "widget" | "canvas") => void;
  },
): { api: CanvasApi; destroy(): void };
/** The two toolbars' markup and styles, for Settings' preview. */
export function toolbarPreview(theme?: "dark" | "light"): {
  css: string;
  fancy: string;
  simple: string;
};
