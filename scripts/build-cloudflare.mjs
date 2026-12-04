import { copyFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

function publishPublicPages() {
  const paths = JSON.parse(readFileSync(new URL('../src/lib/public-paths.json', import.meta.url), 'utf8'));
  const { routes } = JSON.parse(readFileSync('.next/prerender-manifest.json', 'utf8'));
  const rendered = '.next/server/app';
  const assets = '.open-next/assets';

  for (const route of paths) {
    const source = route === '/' ? '/' : '/[guide]';
    if (routes[route]?.srcRoute !== source || routes[route].initialRevalidateSeconds !== false) {
      throw new Error(`Public page must be prerendered without revalidation: ${route}`);
    }
    const file = route === '/' ? 'index.html' : `${route.slice(1)}.html`;
    copyFileSync(join(rendered, file), join(assets, file));
  }
  for (const file of ['robots.txt', 'sitemap.xml']) {
    copyFileSync(join(rendered, `${file}.body`), join(assets, file));
  }
  if (routes['/qr-entry']?.initialRevalidateSeconds !== false) {
    throw new Error('The QR entry page must be prerendered without revalidation.');
  }
  copyFileSync(join(rendered, 'qr-entry.html'), join(assets, 'qr-entry.html'));
  console.log(`Published ${paths.length} public pages as Cloudflare static HTML.`);
}

// Workers cannot publish these legacy Windows artifacts. Leave the original
// files in the repository and let Cloudflare redirect these specific URLs.
const legacyAssets = ['updates', 'ScanItPrintIt-Agent-Portable.exe', 'ScanItPrintIt-Agent-Setup.exe'];
const saved = mkdtempSync(resolve('.cloudflare-build-'));
const moved = [];
try {
  for (const asset of legacyAssets) {
    const original = join('public', asset);
    if (!existsSync(original)) continue;
    renameSync(original, join(saved, asset));
    moved.push(asset);
  }
  const cli = resolve('node_modules/@opennextjs/cloudflare/dist/cli/index.js');
  const result = spawnSync(process.execPath, [cli, 'build', ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, PRINT_BUILD_TARGET: 'cloudflare' },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (process.exitCode === 0) publishPublicPages();
} finally {
  for (const asset of moved) renameSync(join(saved, asset), join('public', asset));
  rmdirSync(saved);
}
