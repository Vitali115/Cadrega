/**
 * A BPE tokenizer in one flat file, read as it is written: Bekko's (Gemma's), 256,000 tokens
 * and 580,604 merges. @huggingface/tokenizers builds it from its 34 MB tokenizer.json in
 * 470 ms and 320 MB at every start (1.2 s in the background); the Rust `tokenizers` crate is no
 * better (445 ms, 440 MB). Here the vocabulary and the merges are hash tables in typed arrays,
 * built once from the JSON and written beside it (`tokenizer.cadrega`, about 22 MB): opening
 * it is reading a file, and the tables are what was read.
 *
 * It gives the ids @huggingface/tokenizers gives, to the token, for the pipelines it accepts
 * (`unsupported` says why another is not): the vectors already in an index were made from
 * those ids. That library's Metaspace does not split at spaces (the Rust one does), so a
 * section is one word for BPE, as it was for them. docs/cronologia.md
 */

const MAGIC = 0x4b544443; // "CDTK"
const VERSION = 1;
const HEADER = 16;
const SOURCE = 64;
const SPACE = "▁";
const TWO_32 = 4294967296;

/* eslint-disable @typescript-eslint/no-explicit-any -- tokenizer.json's own shape */
type Json = any;

/** Why this tokenizer's pipeline is not one this file reproduces, or null if it is. */
export function unsupported(tokenizer: Json, config: Json = {}): string | null {
  const m = tokenizer?.model;
  if (m?.type !== "BPE") return `model ${m?.type}`;
  if (m.dropout != null || m.continuing_subword_prefix || m.end_of_word_suffix || m.continuing_subword_suffix) return "BPE options";
  if (m.ignore_merges) return "ignore_merges";
  if (!m.vocab || Array.isArray(m.vocab) || !Array.isArray(m.merges)) return "vocabulary";
  const n = tokenizer.normalizer;
  if (n != null && !(n.type === "Replace" && n.pattern?.String === " " && n.content === SPACE)) return `normalizer ${n.type}`;
  const p = tokenizer.pre_tokenizer;
  if (!(p?.type === "Metaspace" && (p.replacement ?? SPACE) === SPACE && (p.str_rep ?? SPACE) === SPACE && (p.prepend_scheme ?? "always") === "always")) return `pre_tokenizer ${p?.type}`;
  const post = tokenizer.post_processor;
  if (post != null && post.type !== "TemplateProcessing") return `post_processor ${post.type}`;
  if (post && post.single.filter((item: Json) => "Sequence" in item).length !== 1) return "template";
  if ((tokenizer.added_tokens ?? []).some((t: Json) => t.normalized ?? !t.special)) return "normalized added tokens";
  if ((tokenizer.added_tokens ?? []).some((t: Json) => t.single_word)) return "single_word added tokens";
  if (config.remove_space === true || config.do_lowercase_and_remove_accent) return "tokenizer_config";
  return null;
}

const nextPow2 = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(2, n)));

/** FNV-1a over a string's UTF-16 units. */
function hashText(text: string, from = 0, to = text.length) {
  let h = 0x811c9dc5;
  for (let i = from; i < to; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
function hashPair(a: number, b: number) {
  let h = Math.imul(a, 0x9e3779b1) ^ Math.imul(b + 0x7f4a7c15, 0x85ebca77);
  h ^= h >>> 15;
  return Math.imul(h, 0x2c1b3c6d) >>> 0;
}

/**
 * The file for a tokenizer.json (and its tokenizer_config.json), with `source` (its SHA-256)
 * written in it so a different file is never read for it. Throws if `unsupported`.
 */
export function buildCompact(tokenizer: Json, config: Json, source: string): Uint8Array {
  const why = unsupported(tokenizer, config);
  if (why) throw new Error(`Not a tokenizer this format holds: ${why}`);
  const m = tokenizer.model;
  const vocab = new Map<string, number>(Object.entries(m.vocab as Record<string, number>));
  for (const t of tokenizer.added_tokens ?? []) vocab.set(t.content, t.id);
  let size = 0;
  for (const id of vocab.values()) size = Math.max(size, id + 1);
  const strings: string[] = new Array(size).fill("");
  for (const [text, id] of vocab) strings[id] = text;
  let units = 0;
  for (const s of strings) units += s.length;
  const merges = (m.merges as Json[]).map((x) => (Array.isArray(x) ? x : String(x).split(" ", 2)));
  const vocabSlots = nextPow2(size * 2),
    mergeSlots = nextPow2(merges.length * 1.8);
  const added = (tokenizer.added_tokens ?? []) as Json[];
  const template = (tokenizer.post_processor?.single ?? [{ Sequence: { id: "A" } }]) as Json[];
  const at = template.findIndex((item) => "Sequence" in item);
  const special = (item: Json) => {
    const id = vocab.get(item.SpecialToken.id);
    if (id === undefined) throw new Error(`Unknown special token ${item.SpecialToken.id}`);
    return id;
  };
  const pre = template.slice(0, at).map(special),
    post = template.slice(at + 1).map(special);
  const sections = [
    (size + 1) * 4, // offsets
    Math.ceil((units * 2) / 4) * 4, // chars
    vocabSlots * 4,
    mergeSlots * 16,
    256 * 4,
    added.length * 8,
    pre.length * 4,
    post.length * 4,
  ];
  const bytes = new Uint8Array(HEADER * 4 + SOURCE + sections.reduce((a, b) => a + b, 0));
  const header = new Int32Array(bytes.buffer, 0, HEADER);
  const unk = m.unk_token != null ? (vocab.get(m.unk_token) ?? -1) : -1;
  const flags = (m.byte_fallback ? 1 : 0) | (m.fuse_unk ? 2 : 0) | (tokenizer.normalizer ? 4 : 0);
  header.set([MAGIC, VERSION, size, units, vocabSlots, mergeSlots, added.length, unk, flags, pre.length, post.length]);
  new TextEncoder().encodeInto(source.padEnd(SOURCE).slice(0, SOURCE), bytes.subarray(HEADER * 4, HEADER * 4 + SOURCE));
  const t = views(bytes);
  let offset = 0;
  strings.forEach((s, id) => {
    t.offsets[id] = offset;
    for (let i = 0; i < s.length; i++) t.chars[offset + i] = s.charCodeAt(i);
    offset += s.length;
  });
  t.offsets[size] = offset;
  t.vocab.fill(-1);
  strings.forEach((s, id) => {
    if (vocab.get(s) !== id) return; // a second id for the same text: the map's wins
    let slot = hashText(s) & (vocabSlots - 1);
    while (t.vocab[slot] !== -1) slot = (slot + 1) & (vocabSlots - 1);
    t.vocab[slot] = id;
  });
  t.merges.fill(-1);
  merges.forEach(([a, b], rank) => {
    const left = vocab.get(a),
      right = vocab.get(b),
      merged = vocab.get(a + b);
    if (left === undefined || right === undefined || merged === undefined) throw new Error(`A merge outside the vocabulary: ${JSON.stringify([a, b])}`);
    let slot = hashPair(left, right) & (mergeSlots - 1);
    while (t.merges[slot * 4] !== -1) {
      // The same pair twice: the library's Map of ranks is built in order, so the last wins.
      if (t.merges[slot * 4] === left && t.merges[slot * 4 + 1] === right) break;
      slot = (slot + 1) & (mergeSlots - 1);
    }
    t.merges.set([left, right, rank, merged], slot * 4);
  });
  for (let byte = 0; byte < 256; byte++) t.bytes[byte] = vocab.get(`<0x${byte.toString(16).toUpperCase().padStart(2, "0")}>`) ?? -1;
  added.forEach((token, i) => t.added.set([token.id, (token.lstrip ? 1 : 0) | (token.rstrip ? 2 : 0)], i * 2));
  t.pre.set(pre);
  t.post.set(post);
  return bytes;
}

function views(bytes: Uint8Array) {
  const header = new Int32Array(bytes.buffer, bytes.byteOffset, HEADER);
  const [magic, version, size, units, vocabSlots, mergeSlots, added, , , pre, post] = header as unknown as number[];
  if (magic !== MAGIC || version !== VERSION) throw new Error("Not a tokenizer file of this version");
  let at = bytes.byteOffset + HEADER * 4 + SOURCE;
  const take = <T>(make: (offset: number) => T, length: number) => {
    const view = make(at);
    at += length;
    return view;
  };
  return {
    header,
    offsets: take((o) => new Int32Array(bytes.buffer, o, size! + 1), (size! + 1) * 4),
    chars: take((o) => new Uint16Array(bytes.buffer, o, units!), Math.ceil((units! * 2) / 4) * 4),
    vocab: take((o) => new Int32Array(bytes.buffer, o, vocabSlots!), vocabSlots! * 4),
    merges: take((o) => new Int32Array(bytes.buffer, o, mergeSlots! * 4), mergeSlots! * 16),
    bytes: take((o) => new Int32Array(bytes.buffer, o, 256), 256 * 4),
    added: take((o) => new Int32Array(bytes.buffer, o, added! * 2), added! * 8),
    pre: take((o) => new Int32Array(bytes.buffer, o, pre!), pre! * 4),
    post: take((o) => new Int32Array(bytes.buffer, o, post!), post! * 4),
  };
}

/** The SHA-256 a file was built from. */
export function compactSource(bytes: Uint8Array) {
  return new TextDecoder().decode(bytes.subarray(HEADER * 4, HEADER * 4 + SOURCE)).trim();
}

interface Trie {
  [char: string]: Trie | string | undefined;
}

/** A tokenizer from its file: `encode` gives the ids @huggingface/tokenizers' `encode(text).ids` gives. */
export function openCompact(file: Uint8Array) {
  // Typed arrays need their alignment: a file read into a pooled buffer may not have it.
  const bytes = file.byteOffset % 4 === 0 ? file : file.slice();
  const t = views(bytes);
  const [, , , , vocabSlots, mergeSlots, , unk, flags] = t.header as unknown as number[];
  const byteFallback = (flags! & 1) !== 0,
    fuseUnk = (flags! & 2) !== 0,
    replaceSpace = (flags! & 4) !== 0;
  const text = (id: number) => String.fromCharCode(...t.chars.subarray(t.offsets[id]!, t.offsets[id + 1]!));
  const lookup = (s: string, from = 0, to = s.length) => {
    const length = to - from;
    let slot = hashText(s, from, to) & (vocabSlots! - 1);
    for (;;) {
      const id = t.vocab[slot]!;
      if (id === -1) return -1;
      const start = t.offsets[id]!;
      if (t.offsets[id + 1]! - start === length) {
        let same = true;
        for (let i = 0; i < length && same; i++) same = t.chars[start + i] === s.charCodeAt(from + i);
        if (same) return id;
      }
      slot = (slot + 1) & (vocabSlots! - 1);
    }
  };
  /** The merge of a pair: its slot in the table, or -1. */
  const merge = (a: number, b: number) => {
    let slot = hashPair(a, b) & (mergeSlots! - 1);
    for (;;) {
      const at = slot * 4;
      if (t.merges[at] === -1) return -1;
      if (t.merges[at] === a && t.merges[at + 1] === b) return at;
      slot = (slot + 1) & (mergeSlots! - 1);
    }
  };
  // The added tokens split the text first, the longest at the leftmost place (DictionarySplitter).
  const added = new Map<string, { id: number; lstrip: boolean; rstrip: boolean }>();
  const trie: Trie = Object.create(null);
  for (let i = 0; i < t.added.length; i += 2) {
    const id = t.added[i]!,
      content = text(id);
    added.set(content, { id, lstrip: (t.added[i + 1]! & 1) !== 0, rstrip: (t.added[i + 1]! & 2) !== 0 });
    let node = trie;
    for (const char of content.split("")) node = (node[char] ??= Object.create(null)) as Trie;
    node.end = content;
  }
  const split = (s: string) => {
    const out: string[] = [];
    let start = 0,
      i = 0;
    while (i < s.length) {
      let node: Trie | undefined = trie,
        match: string | undefined,
        j = i;
      while (j < s.length && (node = node[s[j]!] as Trie | undefined)) {
        if (typeof node.end === "string") match = node.end;
        j++;
      }
      if (match) {
        if (i > start) out.push(s.slice(start, i));
        out.push(match);
        i += match.length;
        start = i;
      } else i++;
    }
    if (start < s.length) out.push(s.slice(start));
    return out;
  };
  const encoder = new TextEncoder();
  const charIds = new Map<string, number>();
  const cache = new Map<string, number[]>();
  // One word, merged as the library's queue merges it: the pair of the lowest rank first, the
  // leftmost of equals (its score is rank + position / length). A pair's rank is its own, so
  // an entry whose pair is no longer there finds another rank there and is passed over.
  let heap = new Float64Array(256),
    heapSize = 0;
  const push = (key: number) => {
    if (heapSize === heap.length) {
      const bigger = new Float64Array(heap.length * 2);
      bigger.set(heap);
      heap = bigger;
    }
    let i = heapSize++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent]! <= key) break;
      heap[i] = heap[parent]!;
      i = parent;
    }
    heap[i] = key;
  };
  const pop = () => {
    const top = heap[0]!,
      last = heap[--heapSize]!;
    let i = 0;
    for (;;) {
      const left = i * 2 + 1;
      if (left >= heapSize) break;
      const child = left + 1 < heapSize && heap[left + 1]! < heap[left]! ? left + 1 : left;
      if (heap[child]! >= last) break;
      heap[i] = heap[child]!;
      i = child;
    }
    heap[i] = last;
    return top;
  };
  const word = (s: string): number[] => {
    const cached = cache.get(s);
    if (cached) return cached;
    const chars = Array.from(s);
    const n = chars.length;
    const sym = new Int32Array(n),
      next = new Int32Array(n),
      prev = new Int32Array(n),
      alive = new Uint8Array(n).fill(1);
    for (let i = 0; i < n; i++) {
      let id = charIds.get(chars[i]!);
      if (id === undefined) charIds.set(chars[i]!, (id = lookup(chars[i]!)));
      sym[i] = id;
      next[i] = i + 1 < n ? i + 1 : -1;
      prev[i] = i - 1;
    }
    const offer = (i: number) => {
      const j = next[i]!;
      if (j < 0 || sym[i]! < 0 || sym[j]! < 0) return;
      const at = merge(sym[i]!, sym[j]!);
      if (at >= 0) push(t.merges[at + 2]! * TWO_32 + i);
    };
    heapSize = 0;
    for (let i = 0; i + 1 < n; i++) offer(i);
    while (heapSize > 0) {
      const key = pop();
      const rank = Math.floor(key / TWO_32),
        i = key - rank * TWO_32;
      const j = next[i]!;
      if (!alive[i] || j < 0 || sym[i]! < 0 || sym[j]! < 0) continue;
      const at = merge(sym[i]!, sym[j]!);
      if (at < 0 || t.merges[at + 2] !== rank) continue;
      sym[i] = t.merges[at + 3]!;
      alive[j] = 0;
      next[i] = next[j]!;
      if (next[j]! >= 0) prev[next[j]!] = i;
      if (prev[i]! >= 0) offer(prev[i]!);
      offer(i);
    }
    const out: number[] = [];
    for (let i = 0; i >= 0; i = next[i]!) {
      if (sym[i]! >= 0) out.push(sym[i]!);
      else if (byteFallback) {
        const ids = Array.from(encoder.encode(chars[i]!), (byte) => t.bytes[byte]!);
        if (ids.every((id) => id >= 0)) out.push(...ids);
        else if (unk! >= 0) out.push(unk!);
      } else if (unk! >= 0) out.push(unk!);
    }
    if (s.length < 256) {
      if (cache.size >= 10_000) cache.clear();
      cache.set(s, out);
    }
    return out;
  };
  // A model call's unknowns in a row are one (fuse_unk).
  const fused = (ids: number[]) => (fuseUnk && unk! >= 0 ? ids.filter((id, i) => id !== unk || ids[i - 1] !== unk) : ids);
  return {
    vocabSize: t.offsets.length - 1,
    encode(input: string): number[] {
      const sections = split(input);
      sections.forEach((section, i) => {
        const token = added.get(section);
        if (!token) return;
        if (token.lstrip && i > 0) sections[i - 1] = sections[i - 1]!.trimEnd();
        if (token.rstrip && i < sections.length - 1) sections[i + 1] = sections[i + 1]!.trimStart();
      });
      const ids: number[] = [...t.pre];
      for (let section of sections) {
        if (!section) continue;
        const token = added.get(section);
        if (token) {
          ids.push(token.id);
          continue;
        }
        if (replaceSpace) section = section.replaceAll(" ", SPACE);
        if (!section) continue;
        const after = added.get(section);
        if (after) {
          ids.push(after.id);
          continue;
        }
        if (!section.startsWith(SPACE)) section = SPACE + section;
        for (const id of fused(word(section))) ids.push(id);
      }
      for (const id of t.post) ids.push(id);
      return ids;
    },
  };
}
