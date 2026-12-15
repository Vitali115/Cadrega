/** UTF-16 offsets, bounded storage, no transcript persistence or React updates. */
export class OutputRing {
  private chunks: string[] = [];
  private size = 0;
  offset = 0;
  constructor(readonly capacity = 256 * 1024) {}
  append(data: string) {
    this.offset += data.length;
    this.chunks.push(data);
    this.size += data.length;
    while (this.size > this.capacity && this.chunks.length) {
      const first = this.chunks[0]!;
      const excess = this.size - this.capacity;
      if (first.length <= excess) {
        this.size -= first.length;
        this.chunks.shift();
      } else {
        let trim = excess;
        // Do not leave half a surrogate pair at the retained boundary.
        if (
          first.charCodeAt(trim) >= 0xdc00 &&
          first.charCodeAt(trim) <= 0xdfff
        )
          trim++;
        this.chunks[0] = first.slice(trim);
        this.size -= trim;
      }
    }
    if (this.chunks.length > 128) this.chunks = [this.chunks.join("")];
  }
  clear() {
    this.chunks = [];
    this.size = 0;
  }
  /** The last `limit` characters and the offset after them: a glance at the
   * terminal (the tab preview) that does not page from the start. */
  tail(limit: number) {
    const start = this.offset - this.size;
    let data = this.chunks.join("");
    if (data.length > limit) {
      data = data.slice(data.length - limit);
      const first = data.charCodeAt(0);
      if (first >= 0xdc00 && first <= 0xdfff) data = data.slice(1);
    }
    return {
      data,
      offset: this.offset,
      reset: true,
      dropped: this.offset - data.length - start,
    };
  }
  read(offset: number, limit = 32768) {
    if (offset === this.offset)
      return { data: "", offset, reset: false, dropped: 0 };
    const start = this.offset - this.size;
    const reset = offset < start || offset > this.offset;
    const from = reset ? start : offset;
    let data = this.chunks.join("").slice(from - start, from - start + limit);
    const end = data.charCodeAt(data.length - 1);
    if (end >= 0xd800 && end <= 0xdbff) data = data.slice(0, -1);
    return {
      data,
      offset: from + data.length,
      reset,
      dropped: Math.max(0, start - offset),
    };
  }
}
