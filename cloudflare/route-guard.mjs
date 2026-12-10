/**
 * Answers URLs that match no route of the app before they reach Next.js.
 *
 * Every unknown URL makes Next render the not-found page, and Next shares one pending render between
 * concurrent requests in the isolate. Bot bursts (credential/config file probes such as
 * `/config/secrets.json` or `/api/debug`) trigger many of these at once; when one render is killed
 * by the Worker CPU limit, every later 404 in that isolate awaits a promise that can never settle
 * and fails with a 500. Answering unknown URLs here avoids that and costs almost no CPU.
 *
 * Known routes come from Next's own `.next/routes-manifest.json` (pages, route handlers, redirects
 * and rewrites of the current build), so a new page or redirect is recognised automatically.
 */

/** Next-internal pages that are never a real URL; requesting them directly is treated as unknown. */
const INTERNAL_PAGES = new Set(['/_not-found', '/_global-error', '/_error', '/404', '/500']);

/** Prefixes Next or Cloudflare serve themselves (build assets, image optimizer, edge features). */
const PASS_THROUGH_PREFIXES = ['/_next/', '/__nextjs', '/cdn-cgi/'];

/** Static asset (copied by scripts/static-html-assets.mjs) holding the prerendered not-found page. */
export const NOT_FOUND_ASSET_PATH = '/_not-found.html';

function rewriteSources(rewrites) {
  if (Array.isArray(rewrites)) return rewrites;
  if (!rewrites) return [];
  return [...(rewrites.beforeFiles || []), ...(rewrites.afterFiles || []), ...(rewrites.fallback || [])];
}

/** Candidate forms of `pathname` to match: raw and decoded, without trailing slash or RSC suffixes. */
function candidates(pathname) {
  const forms = new Set([pathname]);
  try {
    forms.add(decodeURIComponent(pathname));
  } catch {
    // Malformed escapes: only the raw form is matched.
  }
  const out = new Set();
  for (const form of forms) {
    let p = form.replace(/\.segments\/.*$/, '').replace(/(?:\.prefetch)?\.rsc$/, '');
    if (p.length > 1) p = p.replace(/\/+$/, '') || '/';
    out.add(p);
  }
  return [...out];
}

/**
 * Returns `(pathname) => boolean`, true when Next.js has a page, route handler, redirect or rewrite
 * for `pathname`. With no usable manifest every path counts as known (requests reach Next as before).
 */
export function createRouteMatcher(manifest) {
  if (!manifest || (!manifest.staticRoutes && !manifest.dynamicRoutes)) return () => true;

  const patterns = [];
  for (const route of [...(manifest.staticRoutes || []), ...(manifest.dynamicRoutes || [])]) {
    if (!INTERNAL_PAGES.has(route.page) && route.regex) patterns.push(route.regex);
  }
  // Redirects that only apply with extra conditions (e.g. the http -> https redirect matching every
  // path) are skipped; otherwise unknown paths would count as known.
  for (const redirect of manifest.redirects || []) {
    if (!redirect.has && !redirect.missing && redirect.regex) patterns.push(redirect.regex);
  }
  for (const rewrite of rewriteSources(manifest.rewrites)) {
    if (rewrite.regex) patterns.push(rewrite.regex);
  }
  const regexes = patterns.map((source) => new RegExp(source, 'i'));

  return (pathname) => {
    if (pathname === '/' || PASS_THROUGH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
    return candidates(pathname).some((p) => p === '/' || regexes.some((re) => re.test(p)));
  };
}

const NOT_FOUND_HEADERS = {
  'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex',
};

/** 404 for an unknown URL: the prerendered not-found page for page requests, plain text otherwise. */
export async function unknownRouteResponse(request, assets) {
  const wantsPage =
    (request.method === 'GET' || request.method === 'HEAD') &&
    (request.headers.get('accept') || '').includes('text/html');
  if (wantsPage && assets) {
    try {
      const asset = await assets.fetch(new Request(new URL(NOT_FOUND_ASSET_PATH, request.url), { method: 'GET' }));
      if (asset.ok) {
        const headers = new Headers(asset.headers);
        for (const [key, value] of Object.entries(NOT_FOUND_HEADERS)) headers.set(key, value);
        headers.delete('etag');
        headers.delete('last-modified');
        return new Response(request.method === 'HEAD' ? null : asset.body, { status: 404, headers });
      }
    } catch {
      // Fall through to the plain response.
    }
  }
  return new Response(request.method === 'HEAD' ? null : 'Not Found', {
    status: 404,
    headers: { 'content-type': 'text/plain; charset=utf-8', ...NOT_FOUND_HEADERS },
  });
}
