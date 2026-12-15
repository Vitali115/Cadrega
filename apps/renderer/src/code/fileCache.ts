// The live diff needs the review cache before any code viewer or patch parser loads.
import type { FileContents } from "@pierre/diffs";

const BLOB_ID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
/** A full Git object id (SHA-1 or SHA-256). Abbreviated ids can collide. */
export const isBlobId = (id: string | undefined): id is string =>
  !!id && BLOB_ID.test(id);

/** FNV-1a, twice with different seeds: 64 bits of spread for cache keys. */
export function hashText(text: string): string {
  let a = 0x811c9dc5,
    b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36) + text.length.toString(36);
}

/** A file's cache key: its blob id when known, its content otherwise. */
export function fileCacheKey(name: string, contents: string, blobId?: string): string {
  return isBlobId(blobId) ? `b:${blobId}:${name}` : `c:${hashText(contents)}:${name}`;
}
/** File contents for `loadDiffFiles` and file items, with a content-addressed key. */
export function codeFile(name: string, contents: string, blobId?: string): FileContents {
  return { name, contents, cacheKey: fileCacheKey(name, contents, blobId) };
}

/** An LRU bounded by bytes, not entries: one huge patch must not keep 50 others out. */
export class ByteLru<K, V> {
  private entries = new Map<K, { value: V; bytes: number }>();
  private total = 0;
  constructor(readonly budget: number) {}
  get size() {
    return this.entries.size;
  }
  get bytes() {
    return this.total;
  }
  get(key: K): V | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.value;
  }
  set(key: K, value: V, bytes: number) {
    this.delete(key);
    // Larger than the whole budget: keeping it would evict everything else.
    if (bytes > this.budget) return;
    this.entries.set(key, { value, bytes });
    this.total += bytes;
    for (const [oldest, entry] of this.entries) {
      if (this.total <= this.budget) break;
      this.entries.delete(oldest);
      this.total -= entry.bytes;
    }
  }
  delete(key: K) {
    const hit = this.entries.get(key);
    if (!hit) return false;
    this.entries.delete(key);
    this.total -= hit.bytes;
    return true;
  }
  clear() {
    this.entries.clear();
    this.total = 0;
  }
}
