import { type INestApplication } from '@nestjs/common';
import { API_PREFIX_PATH, HOME_META_NAME } from '@repo/shared/common';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { type NextFunction, type Request, type Response } from 'express';
import { SetupService } from '@/services/setup.service';

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const isInside = (root: string, target: string) => {
  const relation = relative(root, target);
  return !isAbsolute(relation) && !relation.startsWith(`..${sep}`) && relation !== '..';
};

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
  if (!isInside(root, candidate) || !existsSync(candidate)) return undefined;
  if (!lstatSync(candidate).isFile() || !Object.hasOwn(contentTypes, extname(candidate).toLowerCase()))
    return undefined;
  const real = realpathSync(candidate);
  return isInside(root, real) ? real : undefined;
};

const findPage = (root: string, pathname: string) => {
  const route = pathname.replace(/^\/+|\/+$/g, '');
  if (!route) return safePath(root, 'index.html');
  const literal = safePath(root, `${route}.html`) ?? safePath(root, `${route}/index.html`);
  if (literal) return literal;

  // Expo exports one HTML file per dynamic route, with the parameter name in brackets.
  const detail = /^\/(connections|group)\/([^/]+)$/.exec(pathname);
  if (!detail) return undefined;
  const id = decodeSafePath(detail[2]);
  if (!id || /[/.%]/.test(id)) return undefined;
  return safePath(root, detail[1] === 'connections' ? 'connections/[serverId].html' : 'group/[groupId].html');
};

function loadPage(file: string) {
  const html = readFileSync(file, 'utf8');
  // Expo emits an inline hydration script. Allow only the exact inline code in the trusted export.
  const hashes = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi), ([, script]) =>
    script ? ` 'sha256-${createHash('sha256').update(script).digest('base64')}'` : ''
  ).join('');
  const policy = `script-src 'self'${hashes}; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'`;
  return { html, policy };
}

export function serveWebApp(app: INestApplication, distPath: string, setup: SetupService) {
  const root = realpathSync(resolve(distPath));
  if (!statSync(root).isDirectory()) throw new Error(`WEB_DIST_PATH is not a directory: ${distPath}`);
  if (!existsSync(resolve(root, 'index.html'))) throw new Error(`WEB_DIST_PATH is missing index.html: ${distPath}`);
  const pages = new Map<string, ReturnType<typeof loadPage>>();

  app.use((request: Request, response: Response, next: NextFunction) => {
    let pathname: string;
    try {
      pathname = new URL(request.originalUrl, 'http://spacesilo.local').pathname;
    } catch {
      response.sendStatus(400);
      return;
    }
    if (pathname === API_PREFIX_PATH || pathname.startsWith(`${API_PREFIX_PATH}/`)) {
      next();
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      next();
      return;
    }

    const state = setup.currentState;
    const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    const accept = request.headers.accept;
    const isPage =
      extname(normalizedPath) === '' && (!accept || accept === '*/*' || accept.toLowerCase().includes('text/html'));
    if (isPage) {
      if (state === 'unconfigured' && normalizedPath !== '/setup') {
        response.redirect(302, '/setup');
        return;
      }
      if (state === 'configured' && normalizedPath === '/setup') {
        response.redirect(302, '/');
        return;
      }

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
    response.set({
      'Cache-Control': cacheControl,
      'Content-Type': contentTypes[extname(file).toLowerCase()],
    });
    response.sendFile(file);
  });
}
