import { WIDGET_SIZE } from '../shared/time';

export interface ScrollOffsets {
  x: number;
  y: number;
}

const HOST_ID = 'minitimer-extension-root';

function isScrollableOverflow(value: string): boolean {
  return value === 'auto' || value === 'scroll' || value === 'overlay';
}

function canActuallyScroll(el: Element): boolean {
  const style = window.getComputedStyle(el);
  const canScrollY =
    isScrollableOverflow(style.overflowY) && el.scrollHeight > el.clientHeight + 2;
  const canScrollX =
    isScrollableOverflow(style.overflowX) && el.scrollWidth > el.clientWidth + 2;
  return canScrollY || canScrollX;
}

/**
 * Finds the nearest scrollable container behind the timer's center point.
 * Returns null when the page scrolls via the root document/window.
 */
export function findScrollContainerAt(
  viewportX: number,
  viewportY: number,
): Element | null {
  const cx = Math.min(Math.max(1, viewportX + WIDGET_SIZE / 2), window.innerWidth - 1);
  const cy = Math.min(Math.max(1, viewportY + WIDGET_SIZE / 2), window.innerHeight - 1);

  const stack =
    typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(cx, cy)
      : [];

  for (const hit of stack) {
    if (hit.id === HOST_ID || hit.closest(`#${HOST_ID}`)) {
      continue;
    }

    let current: Element | null = hit;
    while (current) {
      if (
        current === document.documentElement ||
        current === document.body
      ) {
        break;
      }
      if (canActuallyScroll(current)) {
        return current;
      }
      current = current.parentElement;
    }
  }

  return null;
}

/**
 * Reads exact scroll offsets for either an inner scroll container or the document root
 * (handles window.scrollY, documentElement.scrollTop, and quirky body-scroll sites).
 */
export function getScrollOffsets(container: Element | null): ScrollOffsets {
  if (container && container.isConnected) {
    return {
      x: container.scrollLeft,
      y: container.scrollTop,
    };
  }
  const docEl = document.scrollingElement || document.documentElement;
  return {
    x: window.scrollX || docEl?.scrollLeft || document.body?.scrollLeft || 0,
    y: window.scrollY || docEl?.scrollTop || document.body?.scrollTop || 0,
  };
}
