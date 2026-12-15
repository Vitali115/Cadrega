/** A value with subscribers: the unit every timeline row and panel observes. */
export class Cell<T> {
  private listeners = new Set<() => void>();
  constructor(private value: T) {}
  get = () => this.value;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  set(value: T) {
    if (Object.is(this.value, value)) return;
    this.value = value;
    for (const fn of this.listeners) fn();
  }
}
