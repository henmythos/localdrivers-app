import React from 'react';

/**
 * Generates an inline SVG avatar data URI with the person's initials.
 * Guaranteed to work offline and inside Capacitor Android WebView without broken images.
 */
export function buildInitialsAvatar(name?: string | null): string {
  const clean = (name || 'Driver').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  const initials =
    parts.length >= 2
      ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
      : clean.slice(0, 2).toUpperCase() || 'LD';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#1e293b"/><stop offset="100%" stop-color="#4338ca"/></linearGradient></defs><rect width="160" height="160" rx="28" fill="url(#g)"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="system-ui, -apple-system, sans-serif" font-size="56" font-weight="800" letter-spacing="2">${initials}</text></svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

/**
 * Resolves a driver photo URL, returning an inline initials SVG avatar if missing or blank.
 */
export function resolveDriverPhoto(photo?: string | null, name?: string | null): string {
  const trimmed = (photo || '').trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') {
    return buildInitialsAvatar(name);
  }
  return trimmed;
}

/**
 * Safe image onError handler that swaps broken external/R2 image URLs to an initials SVG avatar.
 */
export function handleDriverPhotoError(
  e: React.SyntheticEvent<HTMLImageElement>,
  name?: string | null
): void {
  const img = e.currentTarget;
  if (img.dataset.fallbackApplied === '1') return;
  img.dataset.fallbackApplied = '1';
  img.src = buildInitialsAvatar(name);
}
