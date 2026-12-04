import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isScannerPath, scannerNotFoundResponse } from '../cloudflare/scanner-paths.mjs';

const root = path.resolve(__dirname, '..');

/** URL paths for every page/route under src/app, with dynamic segments filled by sample values. */
function appRoutePaths(dir = path.join(root, 'src', 'app'), segments: string[] = []): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const name = entry.name;
      if (name.startsWith('_')) continue;
      const seg = /^\(.*\)$/.test(name) ? null : name.replace(/^\[\[?(?:\.\.\.)?(.+?)\]?\]$/, 'sample-$1');
      out.push(...appRoutePaths(path.join(dir, name), seg ? [...segments, seg] : segments));
    } else if (/^(page|route)\.(t|j)sx?$/.test(entry.name)) {
      out.push(`/${segments.join('/')}`);
    } else if (/^(sitemap|robots)\.(t|j)sx?$/.test(entry.name)) {
      out.push(`/${entry.name.startsWith('sitemap') ? 'sitemap.xml' : 'robots.txt'}`);
    }
  }
  return out;
}

function publicFilePaths(dir = path.join(root, 'public'), prefix = ''): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? publicFilePaths(path.join(dir, entry.name), `${prefix}/${entry.name}`)
      : [`${prefix}/${entry.name}`],
  );
}

describe('isScannerPath', () => {
  it('blocks every probe from the production 500 burst', () => {
    const probes = [
      '/.tmb', '/.well-known', '/admin', '/cgi-bin', '/file', '/files', '/images', '/uploads',
      '/wp-content', '/wp-content/IXR', '/wp-content/languages', '/wp-content/plugins',
      '/wp-content/themes', '/wp-content/upgrade', '/wp-content/uploads', '/wp-includes/IXR',
      '/wp-includes/PHPMailer', '/wp-includes/blocks', '/wp-includes/images', '/wp-includes/js',
      '/wp-includes/js/codemirror', '/wp-includes/js/plupload', '/wp-includes/pomo', '/wp-includes/widgets',
    ];
    expect(probes.filter((p) => !isScannerPath(p))).toEqual([]);
  });

  it('blocks other common probes', () => {
    for (const p of ['/xmlrpc.php', '/.env', '/.git/config', '/api/.env', '/backup.sql', '/WP-LOGIN.PHP', '/%2e%65nv', '/%E0%A4%A']) {
      expect(isScannerPath(p), p).toBe(true);
    }
  });

  it('never blocks a real storefront URL', () => {
    const real = [
      '/', '/products/woolen-poshak-for-laddu-gopal', '/collections/spiritual-and-pooja-essentials/naam-jaap-mala',
      '/_next/static/chunks/main.js', '/api/payment/cashfree/webhook', '/api/admin/orders',
      '/studio/structure', '/sign-in/factor-one', '/favicon.ico',
      ...appRoutePaths(),
      ...publicFilePaths(),
    ];
    expect(real.filter((p) => isScannerPath(p))).toEqual([]);
  });
});

describe('scannerNotFoundResponse', () => {
  it('is a plain 404', async () => {
    const res = scannerNotFoundResponse();
    expect(res.status).toBe(404);
    expect(await res.text()).toBe('Not Found');
  });
});
