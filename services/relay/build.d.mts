export function metadata(from?: "fresh" | "v1" | "v2"): Record<string, unknown> & { bindings: Array<Record<string, string>>; keep_bindings: string[]; migrations?: { old_tag?: string; new_tag: string; new_sqlite_classes?: string[]; steps?: Array<{ new_sqlite_classes: string[] }> }; observability: unknown; logpush: boolean };
export function deploymentFiles(module: string): ReturnType<typeof built>;
export function buildModule(): string;
export function built(): Record<"worker.js" | "metadata.json" | "SHA256SUMS", string>;
export const QUIET: Record<string, string>;
