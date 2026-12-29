import { type INestApplication } from '@nestjs/common';
import { API_PREFIX_PATH, HOME_META_NAME } from '@repo/shared/common';
import { hash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { type NextFunction, type Request, type Response } from 'express';
import { SetupService } from '@/services/setup.service';
import { isWithin } from './shelf-path';

const webExtension = /^\.(?:css|gif|html|ico|jpe?g|js|json|png|svg|ttf|txt|webp|woff2?)$/i;

const decodeSafePath = (pathname: string) => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (/[\0\\:]/.test(decoded) || decoded.split('/').some((part) => part.startsWith('.'))) {
    return undefined;
  }
  return decoded;
};

const safePath = (root: string, pathname: string) => {
  const decoded = decodeSafePath(pathname);
  if (!decoded) return undefined;
  const candidate = resolve(root, decoded.replace(/^\/+/, ''));
  if (!isWithin(root, candidate) || !existsSync(candidate)) return undefined;
  if (!lstatSync(candidate).isFile() || !webExtension.test(extname(candidate))) return undefined;
  const real = realpathSync(candidate);
  return isWithin(root, real) ? real : undefined;
};

const findPage = (root: string, pathname: string) => {
  const route = pathname.replace(/^\/+|\/+$/g, '');
  if (!route) return safePath(root, 'index.html');
  const literal = safePath(root, `${route}.html`) ?? safePath(root, `${route}/index.html`);
  if (literal) return literal;

  // Expo exports one HTML file per dynamic route, with the parameter name in brackets.
  const detail = /^\/(connections|shelf)\/([^/]+)$/.exec(pathname);
  if (!detail) return undefined;
  const id = decodeSafePath(detail[2]);
  if (!id || /[/.%]/.test(id)) return undefined;
  return safePath(root, detail[1] === 'connections' ? 'connections/[serverId].html' : 'shelf/[shelfId].html');
};

function loadPage(file: string) {
  const html = readFileSync(file, 'utf8');
  // Expo emits an inline hydration script. Allow only the exact inline code in the trusted export.
  const hashes = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), ([, script]) =>
    script ? ` 'sha256-${hash('sha256', script, 'base64')}'` : ''
  ).join('');
  // The Markdown renderer compiles WebAssembly. Keep JavaScript eval disabled.
  const policy = `script-src 'self' 'wasm-unsafe-eval'${hashes}; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`;
  return { html, policy };
}

export function serveWebApp(app: INestApplication, distPath: string, setup: SetupService) {
  const root = realpathSync(resolve(distPath));
  if (!statSync(root).isDirectory()) throw new Error(`WEB_DIST_PATH is not a directory: ${distPath}`);
  if (!existsSync(resolve(root, 'index.html'))) throw new Error(`WEB_DIST_PATH is missing index.html: ${distPath}`);
  const pages = new Map<string, ReturnType<typeof loadPage>>();

  app.use((request: Request, response: Response, next: NextFunction) => {
    const url = URL.parse(request.originalUrl, 'http://stowfinch.local');
    if (!url) return response.sendStatus(400);
    const { pathname } = url;
    if (pathname === API_PREFIX_PATH || pathname.startsWith(`${API_PREFIX_PATH}/`)) return next();
    if (request.method !== 'GET' && request.method !== 'HEAD') return next();

    const state = setup.currentState;
    const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    const accept = request.headers.accept;
    const isPage =
      extname(normalizedPath) === '' && (!accept || accept === '*/*' || accept.toLowerCase().includes('text/html'));
    if (isPage) {
      if (state === 'unconfigured' && normalizedPath !== '/setup') return response.redirect(302, '/setup');
      if (state === 'configured' && normalizedPath === '/setup') return response.redirect(302, '/');

      const page = findPage(root, normalizedPath);
      const htmlPath = page ?? safePath(root, '/+not-found.html');
      if (htmlPath) {
        const marker = `<meta name="${HOME_META_NAME}" content="${state}">`;
        const template = pages.get(htmlPath) ?? loadPage(htmlPath);
        pages.set(htmlPath, template);
        response.status(page ? 200 : 404).set({
          'Cache-Control': 'no-cache',
          'Content-Security-Policy': template.policy,
          'Content-Type': 'text/html; charset=utf-8',
        });
        if (request.method === 'HEAD') response.end();
        else response.send(template.html.replace('</head>', `${marker}</head>`));
        return;
      }
    }

    const file = safePath(root, pathname);
    if (!file || extname(file).toLowerCase() === '.html') {
      if (isPage) response.sendStatus(404);
      else next();
      return;
    }
    const cacheControl = pathname.startsWith('/_expo/static/')
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=3600';
    response.set('Cache-Control', cacheControl);
    if (extname(file).toLowerCase() === '.ico') response.type('image/x-icon');
    response.sendFile(file);
  });
}
