/**
 * Vulnerability scanners probe thousands of WordPress/PHP/dotfile URLs in bursts. Letting those reach
 * Next.js renders the not-found page for each one, and Next shares that pending render between
 * concurrent requests in the isolate. When one of those renders is killed ("Worker exceeded CPU time
 * limit"), every later 404 in that isolate awaits a promise that can never settle and fails with a
 * 500 until Cloudflare recycles the isolate. Answering these paths here keeps them away from Next.
 *
 * Only paths that can never be a real page belong here; tests/scanner-paths.test.ts fails the build
 * if any route under src/app or file under public/ would be matched.
 */

const BLOCKED_FIRST_SEGMENTS = new Set([
  'admin',
  'administrator',
  'cgi-bin',
  'file',
  'files',
  'images',
  'phpmyadmin',
  'pma',
  'uploads',
  'vendor',
  'wordpress',
  'wp',
]);

const BLOCKED_EXTENSIONS =
  /\.(?:php\d?|phtml|asp|aspx|ashx|jsp|jspx|cgi|pl|env|ini|cfg|conf|sql|sqlite|db|bak|backup|old|orig|save|swp|log|git|svn|htaccess|htpasswd|ds_store|tar|tgz|gz|zip|rar|7z)$/i;

/** True when `pathname` is an automated vulnerability probe that should get a plain 404. */
export function isScannerPath(pathname) {
  let path;
  try {
    path = decodeURIComponent(pathname).toLowerCase();
  } catch {
    return true;
  }
  const segments = path.split('/').filter(Boolean);
  if (segments.length === 0) return false;
  if (segments.some((s) => s.startsWith('.'))) return true;
  if (segments.some((s) => s.startsWith('wp-'))) return true;
  if (BLOCKED_FIRST_SEGMENTS.has(segments[0])) return true;
  return BLOCKED_EXTENSIONS.test(segments[segments.length - 1]);
}

export function scannerNotFoundResponse() {
  return new Response('Not Found', {
    status: 404,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=86400',
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex',
    },
  });
}
