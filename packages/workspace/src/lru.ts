/** A map that forgets its least recently used entries past a weight budget. */
export class Lru<K, V> {
  private entries = new Map<K, { value: V; weight: number }>();
  private total = 0;
  constructor(
    private budget: number,
    private weigh: (value: V) => number = () => 1,
  ) {}
  get(key: K): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }
  set(key: K, value: V) {
    const weight = this.weigh(value);
    this.delete(key);
    // Larger than the whole budget: not worth evicting everything for it.
    if (weight > this.budget) return;
    this.entries.set(key, { value, weight });
    this.total += weight;
    for (const [oldest, entry] of this.entries) {
      if (this.total <= this.budget) break;
      this.entries.delete(oldest);
      this.total -= entry.weight;
    }
  }
  delete(key: K) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.total -= entry.weight;
  }
  clear() {
    this.entries.clear();
    this.total = 0;
  }
  get size() {
    return this.entries.size;
  }
}
