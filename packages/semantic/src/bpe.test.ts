import { Tokenizer } from "@huggingface/tokenizers";
import { describe, expect, it } from "vitest";
import { buildCompact, compactSource, openCompact, unsupported } from "./bpe";

/**
 * A tokenizer shaped as Bekko's (Gemma's): Replace and Metaspace, BPE with byte fallback and
 * fused unknowns, added tokens that split the text first (one strips the spaces before it),
 * <bos> and <eos> around. Small enough to read, with merges that compete.
 */
function gemmaLike() {
  const vocab: Record<string, number> = {};
  const add = (token: string) => (vocab[token] ??= Object.keys(vocab).length);
  for (const special of ["<pad>", "<eos>", "<bos>", "<unk>", "<mask>"]) add(special);
  // Every byte but the tab's: a tab that is not in the vocabulary falls back to <unk>.
  for (let byte = 0; byte < 256; byte++) if (byte !== 9) add(`<0x${byte.toString(16).toUpperCase().padStart(2, "0")}>`);
  for (const char of "▁abcdeinorst'\n.,-<>è中😀") add(char);
  const merges: [string, string][] = [];
  const merge = (a: string, b: string) => {
    merges.push([a, b]);
    add(a + b);
  };
  merge("▁", "a");
  merge("a", "b");
  merge("▁a", "b");
  merge("b", "c");
  merge("▁", "▁");
  merge("▁▁", "▁▁");
  merge("e", "r");
  merge("s", "t");
  merge("st", "er");
  merge("▁", "st");
  merge("a", "a");
  merge("aa", "aa");
  merge("n", "o");
  merge("no", "n");
  merge("r", "i");
  merge("ri", "s");
  merge("▁", "c");
  merge("▁c", "o");
  merge("o", "n");
  merge("è", "▁");
  merge("\n", "\n");
  merge("a", "b"); // a pair twice: the last rank is the one that counts
  const added = [
    { id: vocab["<pad>"], content: "<pad>", special: true },
    { id: vocab["<eos>"], content: "<eos>", special: true },
    { id: vocab["<bos>"], content: "<bos>", special: true },
    { id: vocab["<unk>"], content: "<unk>", special: true },
    { id: vocab["<mask>"], content: "<mask>", special: true, lstrip: true },
    { id: add("<start_of_turn>"), content: "<start_of_turn>", special: false },
    { id: add("<unused0>"), content: "<unused0>", special: false },
    { id: add("\n\n"), content: "\n\n", special: false },
    { id: add("\n\n\n"), content: "\n\n\n", special: false },
  ].map((t) => ({ single_word: false, lstrip: false, rstrip: false, normalized: false, ...t }));
  return {
    json: {
      version: "1.0",
      added_tokens: added,
      normalizer: { type: "Replace", pattern: { String: " " }, content: "▁" },
      pre_tokenizer: { type: "Metaspace", replacement: "▁", prepend_scheme: "always", split: true },
      post_processor: {
        type: "TemplateProcessing",
        single: [{ SpecialToken: { id: "<bos>", type_id: 0 } }, { Sequence: { id: "A", type_id: 0 } }, { SpecialToken: { id: "<eos>", type_id: 0 } }],
        pair: [],
        special_tokens: {},
      },
      decoder: null,
      model: { type: "BPE", dropout: null, unk_token: "<unk>", continuing_subword_prefix: null, end_of_word_suffix: null, fuse_unk: true, byte_fallback: true, ignore_merges: false, vocab, merges },
    },
    config: { add_bos_token: true },
  };
}

describe("the compact tokenizer", () => {
  const { json, config } = gemmaLike();
  const library = new Tokenizer(json, config);
  const compact = openCompact(buildCompact(json, config, "sha-of-the-json"));

  it("gives the library's ids, to the token", () => {
    const pieces = [" ", "  ", "▁", "a", "b", "c", "ab", "abc", "aaaa", "ster", "st", "noris", "con", "è", "è ", "中", "😀", "\ud83d", "\ude00", "\t", "\t\t", "z", "Q", "́", "\n", "\n\n", "\n\n\n\n\n", "<mask>", " <mask>", "<start_of_turn>", "<unused0>", "<eos>", "<0x41>", "<", ">", ".", "-", "'"];
    let seed = 11;
    const random = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed % n);
    const texts = ["", " ", "abc", " abc", "abc ", "a  b", "\t", "z\tz", "<mask>", "x <mask> y", "  <mask>", "\n\n\n", "ab\n\nab", "ster".repeat(50), " ".repeat(40)];
    for (let k = 0; k < 4000; k++) texts.push(Array.from({ length: random(24) }, () => pieces[random(pieces.length)]).join(""));
    for (const text of texts) expect(compact.encode(text), JSON.stringify(text)).toEqual(library.encode(text).ids);
  });

  it("is what it was built from, and refuses another version", () => {
    const bytes = buildCompact(json, config, "sha-of-the-json");
    expect(compactSource(bytes)).toBe("sha-of-the-json");
    // A file read into a buffer at an odd place is still read.
    const shifted = new Uint8Array(bytes.length + 1);
    shifted.set(bytes, 1);
    expect(openCompact(shifted.subarray(1)).encode("abc")).toEqual(library.encode("abc").ids);
    const wrong = bytes.slice();
    wrong[4] = 99;
    expect(() => openCompact(wrong)).toThrow(/version/);
  });

  it("says which pipelines it does not hold, so the library reads them", () => {
    expect(unsupported(json, config)).toBeNull();
    expect(unsupported({ ...json, model: { ...json.model, type: "Unigram" } })).toMatch(/Unigram/);
    expect(unsupported({ ...json, pre_tokenizer: { type: "ByteLevel" } })).toMatch(/ByteLevel/);
    expect(unsupported({ ...json, normalizer: { type: "NFKC" } })).toMatch(/NFKC/);
    expect(unsupported({ ...json, added_tokens: [{ ...json.added_tokens[0], normalized: true }] })).toMatch(/normalized/);
    expect(unsupported(json, { remove_space: true })).toMatch(/tokenizer_config/);
    const outside = { ...json, model: { ...json.model, merges: [...json.model.merges, ["z", "z"]] } };
    expect(() => buildCompact(outside, config, "x")).toThrow(/outside the vocabulary/);
  });
});
