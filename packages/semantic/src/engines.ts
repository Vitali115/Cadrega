import { createRequire } from "node:module";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SemanticEngine } from "@cadrega/contracts";
import { buildCompact, compactSource, openCompact, unsupported } from "./bpe";
import { openSession, semanticProviders } from "./execution-providers";

/** A message past this many tokens is read by its start: most are far shorter. */
const MAX_TOKENS = 256;
export interface Embedder {
  embed(texts: string[], kind: "query" | "passage"): Promise<Float32Array[]>;
  close(): Promise<void>;
}
const normalized = (vector: Float32Array) => {
  let sum = 0;
  for (const value of vector) sum += value * value;
  const size = Math.sqrt(sum) || 1;
  for (let i = 0; i < vector.length; i++) vector[i]! /= size;
  return vector;
};
/**
 * A downloaded model, run with ONNX Runtime on the CPU in this process alone.
 * Two threads, no memory arena: slower than it could be, and small enough to go
 * unnoticed. The GPU stays the chat's: the window's frames are drawn there,
 * unless the person opts in (CADREGA_SEMANTIC_EP, execution-providers.ts: DirectML
 * or CUDA, the CPU behind them, and the CPU alone if the GPU cannot start).
 */
export async function openModel(engine: SemanticEngine, dir: string): Promise<Embedder> {
  const model = engine.model!;
  const ort = await import("onnxruntime-node").catch((error: Error) => {
    if (process.platform === "win32") throw new Error(`Could not load the model runtime. It needs the Visual C++ 2019 runtime or newer from Microsoft. ${error.message}`);
    throw error;
  });
  const tokenizer = await openTokenizer(dir, model);
  const { session } = await openSession(
    (providers) =>
      ort.InferenceSession.create(join(dir, model.onnx), {
        executionProviders: providers,
        intraOpNumThreads: 2,
        interOpNumThreads: 1,
        enableCpuMemArena: false,
        // DirectML needs both of these as they are: no memory pattern, one node at a time.
        enableMemPattern: false,
        executionMode: "sequential",
      }),
    semanticProviders(),
    (line) => console.warn(line),
  );
  const wantsTypes = session.inputNames.includes("token_type_ids");
  return {
    async embed(texts, kind) {
      const prefix = model.prefix?.[kind] ?? "";
      const encoded = texts.map((text) => tokenizer.encode(prefix + text).slice(0, MAX_TOKENS));
      const length = Math.max(...encoded.map((ids) => ids.length));
      const shape = [texts.length, length];
      const ids = new BigInt64Array(texts.length * length),
        mask = new BigInt64Array(texts.length * length);
      encoded.forEach((tokens, row) =>
        tokens.forEach((token, column) => {
          ids[row * length + column] = BigInt(token);
          mask[row * length + column] = 1n;
        }),
      );
      const output = await session.run({
        input_ids: new ort.Tensor("int64", ids, shape),
        attention_mask: new ort.Tensor("int64", mask, shape),
        ...(wantsTypes ? { token_type_ids: new ort.Tensor("int64", new BigInt64Array(ids.length), shape) } : {}),
      });
      const hidden = output[session.outputNames[0]!]!;
      const data = hidden.data as Float32Array;
      const size = hidden.dims[2]!;
      return encoded.map((tokens, row) => {
        const vector = new Float32Array(size);
        if (model.pooling === "cls") vector.set(data.subarray(row * length * size, (row * length + 1) * size));
        else {
          for (let column = 0; column < tokens.length; column++) {
            const at = (row * length + column) * size;
            for (let i = 0; i < size; i++) vector[i]! += data[at + i]!;
          }
          for (let i = 0; i < size; i++) vector[i]! /= tokens.length || 1;
        }
        return normalized(vector);
      });
    },
    async close() {
      await session.release();
    },
  };
}
/**
 * A model's tokenizer: its flat file (bpe.ts) when its pipeline is one that file holds, built
 * from tokenizer.json the first time and kept beside it, its SHA-256 written in it; else the
 * library's, built from the JSON at every start.
 */
async function openTokenizer(dir: string, model: NonNullable<SemanticEngine["model"]>): Promise<{ encode(text: string): number[] }> {
  const file = join(dir, "tokenizer.cadrega");
  const source = model.files.find((f) => f.path === "tokenizer.json")?.sha256 ?? "";
  const kept = await readFile(file).catch(() => null);
  if (kept && source && compactSource(kept) === source) return openCompact(kept);
  const read = async (name: string) => JSON.parse(await readFile(join(dir, name), "utf8"));
  const [json, config] = [await read("tokenizer.json"), await read("tokenizer_config.json")];
  if (source && !unsupported(json, config)) {
    const bytes = buildCompact(json, config, source);
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, bytes);
    await rename(temporary, file);
    return openCompact(bytes);
  }
  const { Tokenizer } = await import("@huggingface/tokenizers");
  const tokenizer = new Tokenizer(json, config);
  return { encode: (text) => tokenizer.encode(text).ids };
}
interface NaturalLanguageAddon {
  available(): boolean;
  /** Fetches the system's assets when they are not on this Mac yet. */
  prepare(): void;
  embed(text: string): Float32Array;
}
/** Apple's contextual embeddings, through the addon in apps/desktop/native/nlembed.mm. */
export async function openNative(addonPath: string): Promise<Embedder> {
  const addon = createRequire(import.meta.url)(addonPath) as NaturalLanguageAddon;
  if (!addon.available()) throw new Error("Apple's embeddings need macOS 14 or later");
  addon.prepare();
  return {
    async embed(texts) {
      const vectors: Float32Array[] = [];
      for (const text of texts) {
        vectors.push(normalized(addon.embed(text)));
        // The call holds this thread: messages for a search are read between texts.
        await new Promise((resolve) => setImmediate(resolve));
      }
      return vectors;
    },
    async close() {},
  };
}
