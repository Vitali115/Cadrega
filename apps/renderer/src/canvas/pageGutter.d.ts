/** The page gutter (pageGutter.js): ticks on a layer's left edge, a card on hover. */
export class PageGutter {
  constructor(
    layer: HTMLElement,
    options: {
      pages(): { id: string; name: string }[];
      current(): number;
      onSelect(index: number): void;
      map?(index: number): { items: unknown[]; boards: number; notes: number };
      onShow?(index: number): void;
      /** The card is the name alone. */
      plain?: boolean;
      /** A tick's length at rest, 0..1 of the canvas's. */
      size?(index: number): number;
      label?: string;
      /** A tick's length at rest and under the pointer, in px (a canvas's: 14 and 24). */
      rest?: number;
      peak?: number;
    },
  );
  sync(): void;
  layout(): void;
  refresh(): void;
  destroy(): void;
}
