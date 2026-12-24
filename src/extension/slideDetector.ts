import type { ExtensionContextType } from '../shared/types';

export interface PageContext {
  type: ExtensionContextType;
  key: string;
  slideId: string | null;
}

export function isGoogleSlidesUrl(rawUrl: string = window.location.href): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.hostname === 'docs.google.com' &&
      parsed.pathname.startsWith('/presentation/')
    );
  } catch {
    return false;
  }
}

export function getContextKey(rawUrl: string = window.location.href): {
  type: ExtensionContextType;
  key: string;
} {
  try {
    const parsed = new URL(rawUrl);
    if (isGoogleSlidesUrl(rawUrl)) {
      const deckMatch = parsed.pathname.match(/\/presentation\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/);
      const deckId = deckMatch ? deckMatch[1] : parsed.pathname;
      return {
        type: 'slides',
        key: `slides:${deckId}`,
      };
    }
    return {
      type: 'page',
      key: `page:${parsed.origin}${parsed.pathname}`,
    };
  } catch {
    return {
      type: 'page',
      key: `page:${window.location.origin}${window.location.pathname}`,
    };
  }
}

function extractSlideIdFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const hash = parsed.hash || '';
    const hashMatch = hash.match(/slide=([^&]+)/i);
    if (hashMatch && hashMatch[1]) {
      return decodeURIComponent(hashMatch[1]);
    }
    const querySlide = parsed.searchParams.get('slide');
    if (querySlide) {
      return querySlide;
    }
    return null;
  } catch {
    return null;
  }
}

function extractSlideIdFromDom(): string | null {
  // 1) Active filmstrip thumbnail (Editor mode)
  const selectedThumb = document.querySelector(
    '.punch-filmstrip-thumbnail-selected, .punch-filmstrip-thumbnail[aria-selected="true"]',
  );
  if (selectedThumb) {
    const dataId =
      selectedThumb.getAttribute('data-slide-id') ||
      selectedThumb.getAttribute('id') ||
      selectedThumb.querySelector('[data-slide-id]')?.getAttribute('data-slide-id');
    if (dataId) return dataId;
    const thumbSvg = selectedThumb.querySelector('g[id]');
    if (thumbSvg?.id) return thumbSvg.id;
    const aria = selectedThumb.getAttribute('aria-label');
    if (aria) return `aria:${aria.trim().toLowerCase()}`;
  }

  // 2) Direct data-slide-id inside viewer container
  const viewerSlide = document.querySelector(
    '.punch-viewer-content [data-slide-id], .punch-viewer-page-wrapper [data-slide-id]',
  );
  if (viewerSlide) {
    const id = viewerSlide.getAttribute('data-slide-id');
    if (id) return id;
  }

  // 3) Present mode SVG page group inside same-origin document or iframe
  const tryDoc = (doc: Document): string | null => {
    const pageGroup = doc.querySelector(
      '.punch-viewer-svgpage-svgcontainer g[id^="slide-"], .punch-viewer-svgpage-svgcontainer g[id^="page-"], .punch-viewer-content svg g[id^="editor-"]',
    );
    if (pageGroup?.id) return pageGroup.id;

    // Slide counter button in viewer bar (e.g. "Slide 3 of 12" or "3")
    const counter = doc.querySelector(
      '.punch-viewer-nav-rounded-container [aria-label*="Slide"], .punch-viewer-nav-rounded-container [aria-label*="Folie"], .punch-viewer-nav-rounded-container .docs-material-menu-button-flat-default-caption',
    );
    const label = counter?.getAttribute('aria-label') || counter?.textContent;
    if (label) {
      const numMatch = label.match(/(\d+)/);
      if (numMatch) {
        return `num:${numMatch[1]}`;
      }
    }
    return null;
  };

  const mainResult = tryDoc(document);
  if (mainResult) return mainResult;

  const iframe = document.querySelector<HTMLIFrameElement>('iframe.punch-present-iframe');
  if (iframe) {
    try {
      if (iframe.contentDocument) {
        const iframeResult = tryDoc(iframe.contentDocument);
        if (iframeResult) return iframeResult;
      }
    } catch {
      // Cross-origin iframe; ignore safely.
    }
  }

  return null;
}

export function detectCurrentSlideId(): string | null {
  if (!isGoogleSlidesUrl()) return null;
  return extractSlideIdFromUrl(window.location.href) || extractSlideIdFromDom() || 'slide-default';
}

export function getPageContext(): PageContext {
  const { type, key } = getContextKey();
  return {
    type,
    key,
    slideId: type === 'slides' ? detectCurrentSlideId() : null,
  };
}

export interface ViewportRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Returns the active slide canvas bounding box when detectable, or full viewport as fallback.
 */
export function getSlideViewportRect(): ViewportRect {
  const candidates = [
    '.punch-viewer-svgpage-svgcontainer',
    '.punch-viewer-content',
    'iframe.punch-present-iframe',
    '#canvas-container',
    '#workspace-container',
  ];

  for (const selector of candidates) {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width >= 240 && rect.height >= 160) {
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
    }
  }

  return {
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

/**
 * Subscribes robustly to Google Slides navigation across hashchange, popstate,
 * DOM mutations (filmstrip/viewer updates), and 200ms URL/DOM polling (handles replaceState).
 */
export function subscribeSlideChange(onChange: (slideId: string | null) => void): () => void {
  if (!isGoogleSlidesUrl()) {
    return () => {};
  }

  let lastSlideId = detectCurrentSlideId();
  let lastUrl = window.location.href;
  let mutationTimer: number | null = null;

  const check = () => {
    const currentUrl = window.location.href;
    const currentSlideId = detectCurrentSlideId();
    if (currentSlideId !== lastSlideId || currentUrl !== lastUrl) {
      lastUrl = currentUrl;
      if (currentSlideId !== lastSlideId) {
        lastSlideId = currentSlideId;
        onChange(currentSlideId);
      }
    }
  };

  window.addEventListener('hashchange', check);
  window.addEventListener('popstate', check);

  const pollId = window.setInterval(check, 200);

  const observer = new MutationObserver(() => {
    if (mutationTimer !== null) return;
    mutationTimer = window.setTimeout(() => {
      mutationTimer = null;
      check();
    }, 100);
  });

  if (document.body) {
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-selected', 'class', 'data-slide-id', 'aria-label'],
    });
  }

  return () => {
    window.removeEventListener('hashchange', check);
    window.removeEventListener('popstate', check);
    window.clearInterval(pollId);
    observer.disconnect();
    if (mutationTimer !== null) {
      window.clearTimeout(mutationTimer);
    }
  };
}
