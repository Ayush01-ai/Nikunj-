import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createRouteMatcher, NOT_FOUND_ASSET_PATH, unknownRouteResponse } from '../cloudflare/route-guard.mjs';

// Shape and regexes as emitted by `next build` into .next/routes-manifest.json.
const manifest = {
  staticRoutes: [
    { page: '/', regex: '^/(?:/)?$' },
    { page: '/_not-found', regex: '^/_not\\-found(?:/)?$' },
    { page: '/about', regex: '^/about(?:/)?$' },
    { page: '/api/payment/cashfree/webhook', regex: '^/api/payment/cashfree/webhook(?:/)?$' },
    { page: '/robots.txt', regex: '^/robots\\.txt(?:/)?$' },
  ],
  dynamicRoutes: [
    { page: '/products/[slug]', regex: '^/products/([^/]+?)(?:/)?$' },
    { page: '/collections/[collection]/[type]', regex: '^/collections/([^/]+?)/([^/]+?)(?:/)?$' },
    { page: '/sign-in/[[...sign-in]]', regex: '^/sign\\-in(?:/(.+?))?(?:/)?$' },
  ],
  redirects: [
    { source: '/:path+/', regex: '^(?:/((?:[^/]+?)(?:/(?:[^/]+?))*))/$', internal: true },
    {
      source: '/:path*',
      has: [{ type: 'header', key: 'x-forwarded-proto', value: 'http' }],
      regex: '^(?!/_next)(?:/((?:[^/]+?)(?:/(?:[^/]+?))*))?(?:/)?$',
    },
    { source: '/products/old-slug', regex: '^(?!/_next)/products/old-slug(?:/)?$' },
    { source: '/old-page', regex: '^(?!/_next)/old-page(?:/)?$' },
  ],
  rewrites: { beforeFiles: [], afterFiles: [{ source: '/blog/:p', regex: '^/blog(?:/([^/]+?))(?:/)?$' }], fallback: [] },
};

const isKnown = createRouteMatcher(manifest);

describe('createRouteMatcher', () => {
  it('lets every real storefront URL through to Next.js', () => {
    const real = [
      '/', '/about', '/about/', '/About', '/products/woolen-poshak-for-laddu-gopal', '/products/%E0%A4%B0%E0%A4%BE%E0%A4%A7%E0%A4%BE',
      '/collections/deity-shringar/haar', '/sign-in', '/sign-in/factor-one', '/api/payment/cashfree/webhook', '/robots.txt',
      '/old-page', '/products/old-slug', '/blog/x', '/about.rsc', '/products/x.prefetch.rsc', '/about.segments/_tree.segment.rsc',
      '/_next/static/chunks/main.js', '/_next/image', '/cdn-cgi/challenge-platform/x',
    ];
    expect(real.filter((p) => !isKnown(p))).toEqual([]);
  });

  it('rejects every probe from the production 500 bursts', () => {
    const probes = [
      '/config/secrets.json', '/api/debug', '/api/v1/secrets', '/api/config', '/assets/config.json', '/env.js', '/keys.json',
      '/index_dev.php/_profiler/open', '/debug/vars', '/helm/values.yaml', '/GoogleService-Info.plist', '/wp-admin/',
      '/_not-found', '/products', '/collections/only-one-segment/too/many', '/about/extra',
    ];
    expect(probes.filter((p) => isKnown(p))).toEqual([]);
  });

  it('treats every path as known when the manifest is unusable', () => {
    expect(createRouteMatcher(undefined)('/anything')).toBe(true);
    expect(createRouteMatcher({})('/anything')).toBe(true);
  });

  it('matches every app route of the current build', () => {
    const file = path.resolve(__dirname, '..', '.next', 'routes-manifest.json');
    if (!fs.existsSync(file)) return;
    const built = JSON.parse(fs.readFileSync(file, 'utf8'));
    const matcher = createRouteMatcher(built);
    const sample = (page: string) => page.replace(/\[\[?(?:\.\.\.)?[^\]]+\]?\]/g, 'sample');
    const pages = [...built.staticRoutes, ...built.dynamicRoutes]
      .map((r: { page: string }) => r.page)
      .filter((p: string) => !['/_not-found', '/_global-error'].includes(p));
    expect(pages.map(sample).filter((p: string) => !matcher(p))).toEqual([]);
  });
});

describe('unknownRouteResponse', () => {
  const page = (method = 'GET') => new Request('https://nikunjsakhi.in/nope', { method, headers: { accept: 'text/html' } });
  const assets = (res: Response | Error) => ({
    fetch: async (req: Request) => {
      expect(new URL(req.url).pathname).toBe(NOT_FOUND_ASSET_PATH);
      if (res instanceof Error) throw res;
      return res;
    },
  });

  it('serves the prerendered not-found page with a 404 status to browsers', async () => {
    const res = await unknownRouteResponse(
      page(),
      assets(new Response('<h1>not found</h1>', { headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'", etag: 'x' } })),
    );
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('<h1>not found</h1>');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'self'");
    expect(res.headers.get('etag')).toBeNull();
    expect(res.headers.get('cache-control')).toContain('no-store');
  });

  it('falls back to a plain 404 when the page is unavailable or not requested', async () => {
    for (const [req, store] of [
      [page(), assets(new Response('missing', { status: 404 }))],
      [page(), assets(new Error('boom'))],
      [page(), undefined],
      [new Request('https://nikunjsakhi.in/api/nope', { method: 'POST' }), assets(new Response('<h1/>'))],
    ] as const) {
      const res = await unknownRouteResponse(req, store);
      expect(res.status).toBe(404);
      expect(await res.text()).toBe('Not Found');
    }
  });
});
