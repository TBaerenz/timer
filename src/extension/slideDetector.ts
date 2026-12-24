import type { ExtensionContextType } from '../shared/types';

export interface SlideInfo {
  id: string | null;
  index: number | null;
}

export interface PageContext {
  type: ExtensionContextType;
  key: string;
  slideId: string | null;
  slideIndex: number | null;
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

function normalizeSlideId(raw: string): string {
  const trimmed = decodeURIComponent(raw).trim();
  // Keep canonical "id.xxx" lowercase for consistent Editor <-> Present comparison
  return trimmed.toLowerCase();
}

function extractSlideIdFromUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const hash = parsed.hash || '';
    const hashMatch = hash.match(/slide=([^&]+)/i);
    if (hashMatch && hashMatch[1]) {
      return normalizeSlideId(hashMatch[1]);
    }
    const querySlide = parsed.searchParams.get('slide');
    if (querySlide) {
      return normalizeSlideId(querySlide);
    }
    return null;
  } catch {
    return null;
  }
}

function extractSlideIndexFromLabel(label?: string | null): number | null {
  if (!label) return null;
  // Matches e.g. "Slide 3 of 12", "Folie 3 von 12", "3 / 12", or standalone "3"
  const ofMatch = label.match(/(?:slide|folie)\s*(\d+)/i);
  if (ofMatch) {
    const n = Number.parseInt(ofMatch[1], 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const slashMatch = label.match(/^\s*(\d+)\s*(?:\/|von|of)/i);
  if (slashMatch) {
    const n = Number.parseInt(slashMatch[1], 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  const plainMatch = label.match(/^\s*(\d+)\s*$/);
  if (plainMatch) {
    const n = Number.parseInt(plainMatch[1], 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

function extractSlideInfoFromDom(doc: Document): SlideInfo {
  let id: string | null = null;
  let index: number | null = null;

  // 1) Editor filmstrip selection
  const allThumbs = Array.from(
    doc.querySelectorAll('.punch-filmstrip-thumbnail, [role="option"][id*="filmstrip"]'),
  );
  const selectedThumb = doc.querySelector(
    '.punch-filmstrip-thumbnail-selected, .punch-filmstrip-thumbnail[aria-selected="true"]',
  );
  if (selectedThumb) {
    const thumbIdx = allThumbs.indexOf(selectedThumb);
    if (thumbIdx >= 0) {
      index = thumbIdx + 1;
    }
    const rawId =
      selectedThumb.getAttribute('data-slide-id') ||
      selectedThumb.querySelector('[data-slide-id]')?.getAttribute('data-slide-id') ||
      selectedThumb.getAttribute('id') ||
      selectedThumb.querySelector('g[id^="slide-"], g[id^="page-"]')?.id;
    if (rawId) {
      id = normalizeSlideId(rawId);
    }
    if (index === null) {
      index = extractSlideIndexFromLabel(selectedThumb.getAttribute('aria-label'));
    }
  }

  // 2) Direct data-slide-id inside viewer container (Present / Slideshow mode)
  if (!id) {
    const viewerSlide = doc.querySelector(
      '.punch-viewer-content [data-slide-id], .punch-viewer-page-wrapper [data-slide-id], [data-slide-id]',
    );
    const dataId = viewerSlide?.getAttribute('data-slide-id');
    if (dataId) {
      id = normalizeSlideId(dataId);
    }
  }

  // 3) Present mode SVG page group
  if (!id) {
    const pageGroup = doc.querySelector(
      '.punch-viewer-svgpage-svgcontainer g[id^="slide-"], .punch-viewer-svgpage-svgcontainer g[id^="page-"], .punch-viewer-content svg g[id^="editor-"]',
    );
    if (pageGroup?.id) {
      id = normalizeSlideId(pageGroup.id);
    }
  }

  // 4) Slide number indicator in viewer bar (Present mode: "3", "Slide 3", "Folie 3 von 12")
  if (index === null) {
    const counterSelectors = [
      '.punch-viewer-nav-rounded-container .docs-material-menu-button-flat-default-caption',
      '.punch-viewer-nav-rounded-container [aria-label*="Slide"]',
      '.punch-viewer-nav-rounded-container [aria-label*="Folie"]',
      '.punch-viewer-nav-rounded-container [role="button"]',
      '.punch-viewer-nav-rounded-container [role="listbox"]',
      '.punch-present-nav [aria-label*="Slide"]',
      '.punch-present-nav [aria-label*="Folie"]',
    ];
    for (const sel of counterSelectors) {
      const el = doc.querySelector(sel);
      if (!el) continue;
      const fromAria = extractSlideIndexFromLabel(el.getAttribute('aria-label'));
      if (fromAria !== null) {
        index = fromAria;
        break;
      }
      const fromText = extractSlideIndexFromLabel(el.textContent);
      if (fromText !== null) {
        index = fromText;
        break;
      }
    }
  }

  // 5) Check aria-label on visible presentation canvas wrapper
  if (index === null) {
    const viewerEl = doc.querySelector('.punch-viewer-content, .punch-viewer-container');
    if (viewerEl) {
      const fromAria = extractSlideIndexFromLabel(viewerEl.getAttribute('aria-label'));
      if (fromAria !== null) {
        index = fromAria;
      }
    }
  }

  return { id, index };
}

export function detectCurrentSlide(): SlideInfo {
  if (!isGoogleSlidesUrl()) {
    return { id: null, index: null };
  }

  let urlSlideId = extractSlideIdFromUrl(window.location.href);
  let domInfo = extractSlideInfoFromDom(document);

  // Also inspect same-origin present iframe (Google Slides embeds Slideshow inside iframe sometimes)
  const presentIframe = document.querySelector<HTMLIFrameElement>('iframe.punch-present-iframe');
  if (presentIframe) {
    try {
      const iframeWin = presentIframe.contentWindow;
      const iframeDoc = presentIframe.contentDocument;
      if (!urlSlideId && iframeWin?.location?.href) {
        urlSlideId = extractSlideIdFromUrl(iframeWin.location.href);
      }
      if (iframeDoc) {
        const iframeInfo = extractSlideInfoFromDom(iframeDoc);
        if (!domInfo.id && iframeInfo.id) domInfo = { ...domInfo, id: iframeInfo.id };
        if (domInfo.index === null && iframeInfo.index !== null) {
          domInfo = { ...domInfo, index: iframeInfo.index };
        }
      }
    } catch {
      // Cross-origin iframe; ignore safely.
    }
  }

  const finalId =
    urlSlideId ||
    domInfo.id ||
    (domInfo.index !== null ? `num:${domInfo.index}` : 'slide-default');

  return {
    id: finalId,
    index: domInfo.index,
  };
}

export function getPageContext(): PageContext {
  const { type, key } = getContextKey();
  if (type !== 'slides') {
    return { type, key, slideId: null, slideIndex: null };
  }
  const slide = detectCurrentSlide();
  return {
    type,
    key,
    slideId: slide.id,
    slideIndex: slide.index,
  };
}

/**
 * Checks whether a slide-pinned timer matches the currently displayed slide.
 * Supports both canonical slideId and 1-based slideIndex fallback for seamless
 * Editor <-> Present mode transitions.
 */
export function doesTimerMatchSlide(
  pinSlideId: string | undefined,
  pinSlideIndex: number | undefined,
  currentSlideId: string | null,
  currentSlideIndex: number | null,
): boolean {
  if (!pinSlideId && pinSlideIndex === undefined) return true;
  if (pinSlideId && currentSlideId && normalizeSlideId(pinSlideId) === normalizeSlideId(currentSlideId)) {
    return true;
  }
  if (
    typeof pinSlideIndex === 'number' &&
    typeof currentSlideIndex === 'number' &&
    pinSlideIndex === currentSlideIndex
  ) {
    return true;
  }
  return false;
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
 * fullscreenchange (Present mode enter/exit), DOM mutations, and 200ms URL/DOM polling.
 */
export function subscribeSlideChange(onChange: (info: SlideInfo) => void): () => void {
  if (!isGoogleSlidesUrl()) {
    return () => {};
  }

  let last = detectCurrentSlide();
  let lastUrl = window.location.href;
  let mutationTimer: number | null = null;

  const check = () => {
    const currentUrl = window.location.href;
    const current = detectCurrentSlide();
    if (
      current.id !== last.id ||
      current.index !== last.index ||
      currentUrl !== lastUrl
    ) {
      lastUrl = currentUrl;
      if (current.id !== last.id || current.index !== last.index) {
        last = current;
        onChange(current);
      }
    }
  };

  window.addEventListener('hashchange', check);
  window.addEventListener('popstate', check);
  document.addEventListener('fullscreenchange', check);
  document.addEventListener('webkitfullscreenchange', check);

  const pollId = window.setInterval(check, 200);

  const observer = new MutationObserver(() => {
    if (mutationTimer !== null) return;
    mutationTimer = window.setTimeout(() => {
      mutationTimer = null;
      check();
    }, 80);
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
    document.removeEventListener('fullscreenchange', check);
    document.removeEventListener('webkitfullscreenchange', check);
    window.clearInterval(pollId);
    observer.disconnect();
    if (mutationTimer !== null) {
      window.clearTimeout(mutationTimer);
    }
  };
}
