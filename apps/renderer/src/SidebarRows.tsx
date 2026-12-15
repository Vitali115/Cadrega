import {
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";

/** Past this many items a list mounts only its viewport. */
export const VIRTUAL_AFTER = 40;

/** What a list of the sidebar lays out: an item (a chat, or a fork family as one), its key,
 * the height it takes with the 1px between items, and whether it holds the open chat. */
export interface SidebarRowsProps<T> {
  items: readonly T[];
  keyOf: (item: T) => string;
  /** Height with the gap after it, as laid out at rest; a moving deck is measured as it goes. */
  sizeOf: (item: T) => number;
  holdsSelected: (item: T) => boolean;
  scrollElement: RefObject<HTMLDivElement | null>;
  renderItem: (item: T) => ReactNode;
}

/** The usual five-row previews cost no virtualizer. Explicitly revealing a long
 * group still mounts only its viewport and the item holding the open chat. */
export function SidebarRows<T>(props: SidebarRowsProps<T>) {
  return props.items.length > VIRTUAL_AFTER ? <VirtualRows {...props} /> : props.items.map(props.renderItem);
}

function VirtualRows<T>({ items, keyOf, sizeOf, holdsSelected, scrollElement, renderItem }: SidebarRowsProps<T>) {
  const root = useRef<HTMLDivElement>(null);
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const el = root.current,
      scroll = scrollElement.current;
    if (!el || !scroll) return;
    const measure = () =>
      setMargin(
        el.getBoundingClientRect().top -
          scroll.getBoundingClientRect().top +
          scroll.scrollTop,
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroll);
    if (scroll.firstElementChild) observer.observe(scroll.firstElementChild);
    return () => observer.disconnect();
  }, [scrollElement]);
  const selectedIndex = items.findIndex(holdsSelected);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollElement.current,
    getItemKey: (index) => keyOf(items[index]!),
    estimateSize: (index) => sizeOf(items[index]!),
    scrollMargin: margin,
    overscan: 5,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      if (selectedIndex >= 0 && !indexes.includes(selectedIndex))
        indexes.push(selectedIndex);
      return indexes.sort((a, b) => a - b);
    },
  });
  return (
    <div
      ref={root}
      className="sb-virtual-list"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map((row) => (
        <div
          key={row.key}
          data-index={row.index}
          ref={virtualizer.measureElement}
          className="sb-virtual-row"
          style={{ transform: `translateY(${row.start - margin}px)` }}
        >
          {renderItem(items[row.index]!)}
        </div>
      ))}
    </div>
  );
}
