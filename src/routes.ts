import type { MouseEvent } from 'react';

type View = 'student' | 'booth' | 'admin';

// This module lives in src/ during development and assets/ in the Pages build.
// Resolve from its URL so assets and links keep the repository's base path.
const moduleUrl = new URL(import.meta.url);
const siteRoot = new URL('../', moduleUrl);
const pages: Record<View, URL> = {
  student: new URL('lookup/', siteRoot),
  booth: new URL('booth/', siteRoot),
  admin: new URL('admin/', siteRoot),
};

export const siteUrl = (path: string) => new URL(path, siteRoot).href;
export const pageUrl = (view: View) => pages[view].href;

export function currentRoute(): View {
  const path = window.location.pathname.replace(/\/index\.html$/, '/').replace(/\/?$/, '/');
  if (path === pages.booth.pathname) return 'booth';
  if (path === pages.admin.pathname) return 'admin';
  return 'student';
}

// Keep normal links copyable and openable in a separate tab. Ordinary clicks
// retain the existing client-side navigation and clean up the previous view.
export function navigate(event: MouseEvent<HTMLAnchorElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  window.history.pushState(null, '', event.currentTarget.href);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
