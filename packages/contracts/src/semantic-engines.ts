export interface SemanticFile {
  path: string;
  bytes: number;
  sha256: string;
}
export interface SemanticEngine {
  id: string;
  name: string;
  maker: string;
  licence: string;
  /** Built into the system, or a model downloaded once. */
  kind: "native" | "model";
  /** process.platform values it runs on. */
  platforms: readonly string[];
  recommended?: boolean;
  /** What it is, in a sentence. */
  pitch: string;
  dimensions: number;
  /**
   * Measured on a real history of 13,182 messages, mostly Italian mixed with
   * code (docs/cronologia.md): reworded questions found among 18, and answers
   * found from the question that asked them, in the first ten. Reworded
   * questions and times come through the app, indexing at the lowest priority.
   */
  measured: {
    found: number;
    answers: number;
    indexSeconds: number;
    /** Where each of BENCHMARK_QUESTIONS found its answer; 0 when it did not. */
    ranks: readonly number[];
    /** A search once the process holds the model. */
    searchMs: number;
    /** Megabytes, while it works and while it loads. */
    memory: { work: number; peak: number };
    /** Megabytes of index for those messages. */
    indexMegabytes: number;
  };
  advantages: readonly string[];
  risks: readonly string[];
  model?: {
    repo: string;
    revision: string;
    onnx: string;
    files: readonly SemanticFile[];
    pooling: "mean" | "cls";
    prefix?: { query: string; passage: string };
  };
}
const EVERY_DESKTOP = ["darwin", "win32", "linux"];
export const SEMANTIC_ENGINES: readonly SemanticEngine[] = [
  {
    id: "bekko-a8m",
    pitch: "The fastest to read your chats, and the one that finds the most real answers.",
    name: "Bekko a8m",
    maker: "hotchpotch",
    licence: "MIT",
    kind: "model",
    platforms: EVERY_DESKTOP,
    recommended: true,
    dimensions: 384,
    measured: { found: 14, answers: 67, indexSeconds: 192, searchMs: 122, memory: { work: 400, peak: 640 }, indexMegabytes: 35, ranks: [2, 0, 6, 0, 6, 1, 1, 4, 1, 1, 4, 0, 0, 8, 2, 1, 1, 1] },
    advantages: [
      "The most answers found on a real history, and by far the fastest to index.",
      "The same model on Mac and Windows.",
    ],
    risks: [
      "The work of one author, published in July 2026: less proven than the others.",
      "The largest download.",
    ],
    model: {
      repo: "hotchpotch/bekko-embedding-v1-a8m",
      revision: "c721113d59a1d91b447450324f51c4b3332c924a",
      onnx: "onnx/model.onnx",
      pooling: "mean",
      files: [
        { path: "onnx/model.onnx", bytes: 130099079, sha256: "96d8cc6199e96357b21b2fb12f6d7ffd2d4abc7b182fe94b5468fbd6dc819af7" },
        { path: "tokenizer.json", bytes: 34363442, sha256: "8bd47075711f75a143d1b78e01a41cc65c1c591b00d3cfeffc23db07adce1392" },
        { path: "tokenizer_config.json", bytes: 46634, sha256: "2ee40d1066ac855e1ea38ac422dbe1f3ddf84c9d415e79272adce569668f3de4" },
      ],
    },
  },
  {
    id: "granite-97m",
    pitch: "IBM's compact model: the smallest download, and made for Italian and code.",
    name: "Granite 97M",
    maker: "IBM",
    licence: "Apache 2.0",
    kind: "model",
    platforms: EVERY_DESKTOP,
    dimensions: 384,
    measured: { found: 11, answers: 58, indexSeconds: 519, searchMs: 142, memory: { work: 300, peak: 500 }, indexMegabytes: 39, ranks: [2, 0, 3, 0, 5, 1, 1, 1, 0, 1, 4, 0, 0, 2, 0, 1, 2, 0] },
    advantages: [
      "From a large maker, and it names Italian and code among what it was made for.",
      "The smallest download.",
    ],
    risks: [
      "On questions reworded by hand it found no more than search by words alone (12 of 18).",
      "Nearly three times slower to index than Bekko.",
      "This compact version is a community conversion of IBM's model.",
    ],
    model: {
      repo: "onnx-community/granite-embedding-97m-multilingual-r2-ONNX",
      revision: "536a9f241cb3f02a9c5995a1e708c784bd274859",
      onnx: "onnx/model_quantized.onnx",
      pooling: "cls",
      files: [
        { path: "onnx/model_quantized.onnx", bytes: 97858099, sha256: "704c1ebca5fbb7cd83ced41827658ac4c9990c64f7f2874d22b78044e5022e22" },
        { path: "tokenizer.json", bytes: 25301671, sha256: "51947676cae1f991fa51c6b9a24e14ee5460e5f0b9f692f13bb3159829d1592a" },
        { path: "tokenizer_config.json", bytes: 12860, sha256: "6ed69389e30a8ecabfce2f9ebcdf0c908b34056f24d994340f2f216521c057d5" },
      ],
    },
  },
  {
    id: "e5-small",
    pitch: "A long-proven model, as good as Bekko on questions asked in other words.",
    name: "Multilingual E5 small",
    maker: "Microsoft",
    licence: "MIT",
    kind: "model",
    platforms: EVERY_DESKTOP,
    dimensions: 384,
    measured: { found: 14, answers: 42, indexSeconds: 390, searchMs: 110, memory: { work: 400, peak: 580 }, indexMegabytes: 39, ranks: [2, 7, 5, 0, 7, 1, 1, 1, 1, 1, 2, 0, 0, 4, 6, 2, 1, 0] },
    advantages: [
      "As good as Bekko on questions reworded by hand.",
      "Long used and well known.",
    ],
    risks: [
      "Far fewer answers found from a question taken from a real chat: it depends how you ask.",
      "An older model than the others.",
    ],
    model: {
      repo: "Xenova/multilingual-e5-small",
      revision: "761b726dd34fb83930e26aab4e9ac3899aa1fa78",
      onnx: "onnx/model_quantized.onnx",
      pooling: "mean",
      prefix: { query: "query: ", passage: "passage: " },
      files: [
        { path: "onnx/model_quantized.onnx", bytes: 118308185, sha256: "f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193" },
        { path: "tokenizer.json", bytes: 17082730, sha256: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39" },
        { path: "tokenizer_config.json", bytes: 443, sha256: "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b" },
      ],
    },
  },
  {
    id: "apple",
    pitch: "Already in macOS: nothing to download and the least memory, with the weakest results.",
    name: "Apple, built into macOS",
    maker: "Apple",
    licence: "Part of macOS",
    kind: "native",
    platforms: ["darwin"],
    dimensions: 512,
    measured: { found: 9, answers: 11, indexSeconds: 660, searchMs: 843, memory: { work: 180, peak: 200 }, indexMegabytes: 66, ranks: [0, 0, 1, 0, 5, 3, 1, 2, 0, 1, 3, 0, 0, 1, 0, 1, 0, 0] },
    advantages: [
      "Nothing to download or keep: it is already part of macOS 14 and later.",
      "The least memory, and it stays on your Mac like the others.",
    ],
    risks: [
      "Far worse than the models on Italian mixed with code: with it, search finds less than by words alone (12 of 18).",
      "The slowest to index, and to answer: nearly a second a search.",
      "Mac only. Windows has no equivalent for every PC: there the same models are used.",
    ],
  },
];
export const semanticEngine = (id: string | null | undefined) =>
  SEMANTIC_ENGINES.find((engine) => engine.id === id);
export const semanticDownloadBytes = (engine: SemanticEngine) =>
  engine.model?.files.reduce((sum, file) => sum + file.bytes, 0) ?? 0;
