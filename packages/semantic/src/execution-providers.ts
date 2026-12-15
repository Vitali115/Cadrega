// Which ONNX Runtime execution providers the embedding models run on. By default the CPU alone, as
// always (engines.ts: "the GPU stays the chat's"); `CADREGA_SEMANTIC_EP` opts in to a GPU:
//   cpu   the CPU alone (the default, and what anything unknown means);
//   dml   DirectML, Windows' GPU layer (any DirectX 12 GPU: NVIDIA, AMD, Intel), bundled with
//         onnxruntime-node on Windows; elsewhere the CPU;
//   cuda  NVIDIA's CUDA (Windows or Linux, with CUDA and cuDNN installed); on macOS the CPU;
//   auto  DirectML on Windows, CUDA on Linux, the CPU on macOS.
// A GPU is always followed by the CPU (what the GPU does not run goes there), and a session the
// GPU cannot make is made again on the CPU alone (`openSession`): a machine without the GPU, the
// driver or the libraries indexes as it always did, never crashes.

export type SemanticEp = "auto" | "cpu" | "dml" | "cuda";
export const SEMANTIC_EP_VARIABLE = "CADREGA_SEMANTIC_EP";

/** The choice in the environment's words; anything else (or nothing) is the CPU. */
export function semanticEp(value: string | undefined): SemanticEp {
  const word = value?.trim().toLowerCase();
  if (word === "auto" || word === "dml" || word === "cuda" || word === "cpu") return word;
  if (word === "directml") return "dml";
  if (word === "gpu") return "auto";
  return "cpu";
}

/** The providers, in order, for a choice on a platform; always ending with the CPU. */
export function executionProviders(choice: SemanticEp, platform: NodeJS.Platform = process.platform, arch: string = process.arch): string[] {
  const gpu = (() => {
    if (choice === "dml") return platform === "win32" ? "dml" : undefined;
    if (choice === "cuda") return (platform === "win32" || platform === "linux") && arch === "x64" ? "cuda" : undefined;
    if (choice === "auto") return platform === "win32" ? "dml" : platform === "linux" && arch === "x64" ? "cuda" : undefined;
    return undefined;
  })();
  return gpu ? [gpu, "cpu"] : ["cpu"];
}

/** The providers `env` asks for on this platform. */
export function semanticProviders(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, arch: string = process.arch): string[] {
  return executionProviders(semanticEp(env[SEMANTIC_EP_VARIABLE]), platform, arch);
}

/**
 * A session made with `providers`; one the GPU cannot make (its provider missing or failing to
 * start) is made again with the CPU alone, and said through `say`. The CPU's own failure is the
 * caller's, as it always was.
 */
export async function openSession<S>(create: (providers: string[]) => Promise<S>, providers: string[], say?: (line: string) => void): Promise<{ session: S; providers: string[] }> {
  if (providers.length === 1 && providers[0] === "cpu") return { session: await create(["cpu"]), providers: ["cpu"] };
  try {
    return { session: await create(providers), providers };
  } catch (error) {
    say?.(`Cadrega: the embedding model could not start on ${providers[0]} (${String((error as Error)?.message ?? error).split("\n")[0]}); it runs on the CPU`);
    return { session: await create(["cpu"]), providers: ["cpu"] };
  }
}
