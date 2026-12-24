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

function isValidSlideRect(r: ViewportRect): boolean {
  if (!Number.isFinite(r.left) || !Number.isFinite(r.top)) return false;
  if (r.width < 200 || r.height < 110) return false;
  const ratio = r.width / r.height;
  // Standard presentations range roughly from vertical (0.56) to ultrawide (2.5)
  if (ratio < 0.5 || ratio > 3.0) return false;
  if (r.left + r.width <= 0 || r.top + r.height <= 0) return false;
  if (r.left >= window.innerWidth || r.top >= window.innerHeight) return false;
  return true;
}

/**
 * Projects a local SVG rectangle through an element's getScreenCTM()
 * into top-window viewport pixel coordinates.
 */
function projectSvgRect(
  el: SVGGraphicsElement,
  x: number,
  y: number,
  width: number,
  height: number,
  offsetLeft: number,
  offsetTop: number,
): ViewportRect | null {
  if (width <= 0 || height <= 0) return null;
  const ctm = typeof el.getScreenCTM === 'function' ? el.getScreenCTM() : null;
  if (!ctm) return null;
  try {
    const p1 = new DOMPoint(x, y).matrixTransform(ctm);
    const p2 = new DOMPoint(x + width, y + height).matrixTransform(ctm);
    const rect: ViewportRect = {
      left: Math.min(p1.x, p2.x) + offsetLeft,
      top: Math.min(p1.y, p2.y) + offsetTop,
      width: Math.abs(p2.x - p1.x),
      height: Math.abs(p2.y - p1.y),
    };
    return isValidSlideRect(rect) ? rect : null;
  } catch {
    return null;
  }
}

function fitViewBoxRect(
  rect: ViewportRect,
  svgEl: SVGSVGElement | null,
  offsetLeft: number,
  offsetTop: number,
): ViewportRect {
  if (!svgEl) return rect;
  const vb = svgEl.viewBox?.baseVal;
  if (!vb || vb.width <= 0 || vb.height <= 0) return rect;

  // Prefer exact CTM projection of the SVG viewBox when available
  const projected = projectSvgRect(
    svgEl,
    vb.x,
    vb.y,
    vb.width,
    vb.height,
    offsetLeft,
    offsetTop,
  );
  if (projected) {
    // Only use projected if it matches or sits neatly inside the SVG bounding box (letterbox fit)
    const boxRatio = rect.width / rect.height;
    const vbRatio = vb.width / vb.height;
    if (Math.abs(boxRatio - vbRatio) >= 0.008) {
      const scale = Math.min(rect.width / vb.width, rect.height / vb.height);
      const fittedWidth = vb.width * scale;
      const fittedHeight = vb.height * scale;
      return {
        left: rect.left + (rect.width - fittedWidth) / 2,
        top: rect.top + (rect.height - fittedHeight) / 2,
        width: fittedWidth,
        height: fittedHeight,
      };
    }
    return projected;
  }

  const boxRatio = rect.width / rect.height;
  const vbRatio = vb.width / vb.height;
  if (Math.abs(boxRatio - vbRatio) < 0.008) {
    return rect;
  }

  const scale = Math.min(rect.width / vb.width, rect.height / vb.height);
  const fittedWidth = vb.width * scale;
  const fittedHeight = vb.height * scale;
  return {
    left: rect.left + (rect.width - fittedWidth) / 2,
    top: rect.top + (rect.height - fittedHeight) / 2,
    width: fittedWidth,
    height: fittedHeight,
  };
}

/**
 * Resolves the exact clipPath page boundary inside a Google Slides SVG
 * (ignores overflowing shapes and empty grey workspace margins around the slide).
 */
function resolveClippedPageRect(
  doc: Document,
  svg: SVGSVGElement,
  offsetLeft: number,
  offsetTop: number,
): ViewportRect | null {
  const candidates = Array.from(svg.querySelectorAll<SVGGraphicsElement>('g[clip-path]'));
  let best: ViewportRect | null = null;
  let bestArea = 0;

  for (const group of candidates) {
    const attr = group.getAttribute('clip-path') || '';
    const idMatch = attr.match(/url\(#([^)]+)\)/);
    if (!idMatch) continue;
    const clipEl =
      svg.getElementById?.(idMatch[1]) || doc.getElementById(idMatch[1]);
    if (!clipEl) continue;
    const clipRect = clipEl.querySelector('rect');
    if (!clipRect) continue;

    const x = Number.parseFloat(clipRect.getAttribute('x') || '0');
    const y = Number.parseFloat(clipRect.getAttribute('y') || '0');
    const w = Number.parseFloat(clipRect.getAttribute('width') || '0');
    const h = Number.parseFloat(clipRect.getAttribute('height') || '0');
    const projected = projectSvgRect(group, x, y, w, h, offsetLeft, offsetTop);
    if (!projected) continue;

    // Ignore tiny element clips (text boxes, icons); pick the dominant full-slide page clip
    const area = projected.width * projected.height;
    if (area > bestArea) {
      bestArea = area;
      best = projected;
    }
  }

  return best;
}

/**
 * Finds the exact white/colored background <rect> representing the full slide sheet
 * inside Google Slides' Editor SVG canvas.
 */
function resolveSvgPageRectByBackground(
  svg: SVGSVGElement,
  svgBounds: ViewportRect,
  offsetLeft: number,
  offsetTop: number,
): ViewportRect | null {
  const rects = Array.from(svg.querySelectorAll<SVGRectElement>('rect'));
  let best: ViewportRect | null = null;
  let bestArea = 0;

  for (const r of rects) {
    const w = r.width?.baseVal?.value ?? Number.parseFloat(r.getAttribute('width') || '0');
    const h = r.height?.baseVal?.value ?? Number.parseFloat(r.getAttribute('height') || '0');
    if (w <= 0 || h <= 0) continue;
    const x = r.x?.baseVal?.value ?? Number.parseFloat(r.getAttribute('x') || '0');
    const y = r.y?.baseVal?.value ?? Number.parseFloat(r.getAttribute('y') || '0');
    const projected = projectSvgRect(r, x, y, w, h, offsetLeft, offsetTop);
    if (!projected) continue;

    // Must cover a meaningful portion of the SVG canvas (excludes tiny shape rects)
    if (projected.width > svgBounds.width * 1.05 || projected.height > svgBounds.height * 1.05) {
      continue;
    }
    const area = projected.width * projected.height;
    if (area < svgBounds.width * svgBounds.height * 0.12) continue;

    if (area > bestArea) {
      bestArea = area;
      best = projected;
    }
  }

  return best;
}

function findSlideRectInDocument(
  doc: Document,
  offsetLeft = 0,
  offsetTop = 0,
): ViewportRect | null {
  // 1) Present / Slideshow mode exact slide SVG (exact 1:1 slide frame inside letterbox)
  const presentSelectors = [
    '.punch-viewer-svgpage-svgcontainer > svg',
    '.punch-viewer-svgpage-svgcontainer',
    '.punch-viewer-svgpage',
    '.punch-viewer-content > svg',
    '.punch-viewer-content',
  ];

  for (const selector of presentSelectors) {
    const el = doc.querySelector(selector);
    if (!el) continue;
    const raw = el.getBoundingClientRect();
    const baseRect: ViewportRect = {
      left: raw.left + offsetLeft,
      top: raw.top + offsetTop,
      width: raw.width,
      height: raw.height,
    };
    if (!isValidSlideRect(baseRect)) continue;

    const svg =
      el instanceof SVGSVGElement ? el : el.querySelector('svg');
    if (svg instanceof SVGSVGElement) {
      const svgRaw = svg.getBoundingClientRect();
      const svgRect: ViewportRect = {
        left: svgRaw.left + offsetLeft,
        top: svgRaw.top + offsetTop,
        width: svgRaw.width,
        height: svgRaw.height,
      };
      if (isValidSlideRect(svgRect)) {
        // Check clipPath first (exact slide sheet inside letterboxed viewer)
        const clipped = resolveClippedPageRect(doc, svg, offsetLeft, offsetTop);
        if (clipped) return clipped;
        return fitViewBoxRect(svgRect, svg, offsetLeft, offsetTop);
      }
    }

    return baseRect;
  }

  // 2) Editor mode exact slide SVG (excludes grey desk margin, filmstrip & toolbars)
  const editorSvgSelectors = [
    '#pages .punch-page-svg',
    '#pages > svg',
    '#canvas > svg',
    '#canvas svg',
  ];

  for (const selector of editorSvgSelectors) {
    const svg = doc.querySelector(selector);
    if (!(svg instanceof SVGSVGElement)) continue;
    const raw = svg.getBoundingClientRect();
    const svgRect: ViewportRect = {
      left: raw.left + offsetLeft,
      top: raw.top + offsetTop,
      width: raw.width,
      height: raw.height,
    };
    if (!isValidSlideRect(svgRect)) continue;

    // 2a) Exact clipPath page rectangle projected via CTM (most accurate in Google Slides Editor)
    const clipped = resolveClippedPageRect(doc, svg, offsetLeft, offsetTop);
    if (clipped) return clipped;

    // 2b) Largest page-sized background <rect> inside the slide SVG
    const bgRect = resolveSvgPageRectByBackground(svg, svgRect, offsetLeft, offsetTop);
    if (bgRect) return bgRect;

    // 2c) SVG viewBox fit fallback
    return fitViewBoxRect(svgRect, svg, offsetLeft, offsetTop);
  }

  return null;
}

/**
 * Returns the exact active Google Slides page rectangle (without grey editor margins
 * or black fullscreen letterbox bars), falling back to the full viewport if undetectable.
 */
export function getSlideViewportRect(): ViewportRect {
  // 1) Check same-origin Present mode iframe first if visible
  const iframe = document.querySelector<HTMLIFrameElement>('iframe.punch-present-iframe');
  if (iframe) {
    const iframeRect = iframe.getBoundingClientRect();
    if (iframeRect.width >= 200 && iframeRect.height >= 140) {
      try {
        if (iframe.contentDocument) {
          const inner = findSlideRectInDocument(
            iframe.contentDocument,
            iframeRect.left,
            iframeRect.top,
          );
          if (inner) return inner;
        }
      } catch {
        // Cross-origin iframe; fall back to iframe bounding rect below.
      }
      return {
        left: iframeRect.left,
        top: iframeRect.top,
        width: iframeRect.width,
        height: iframeRect.height,
      };
    }
  }

  // 2) Check main document (Editor mode or direct Present mode)
  const mainRect = findSlideRectInDocument(document);
  if (mainRect) return mainRect;

  // 3) Broader workspace fallback
  for (const selector of ['#canvas', '#canvas-container', '#workspace-container', '.punch-viewer-container']) {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    const candidate = { left: r.left, top: r.top, width: r.width, height: r.height };
    if (isValidSlideRect(candidate)) {
      return candidate;
    }
  }

  return {
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  };
}

export function rectsDiffer(a: ViewportRect | null, b: ViewportRect): boolean {
  if (!a) return true;
  return (
    Math.abs(a.left - b.left) > 0.75 ||
    Math.abs(a.top - b.top) > 0.75 ||
    Math.abs(a.width - b.width) > 0.75 ||
    Math.abs(a.height - b.height) > 0.75
  );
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
