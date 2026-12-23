import { resolvePackagePath } from '@backstage/backend-plugin-api';
import express from 'express';
import Router from 'express-promise-router';

/** Serves the files of GitLab's Web IDE, which runs in an iframe. */
export function createAssetsRouter(options: {
  appUrl: string;
}): express.Router {
  const appOrigin = new URL(options.appUrl).origin;
  const router = Router();
  router.use(
    '/assets',
    (_req, res, next) => {
      // Backstage forbids framing. Here the app, and the IDE itself, need it.
      res.removeHeader('X-Frame-Options');
      res.setHeader(
        'Content-Security-Policy',
        `frame-ancestors 'self' ${appOrigin}; base-uri 'self'; object-src 'none'`,
      );
      next();
    },
    express.static(resolvePackagePath('@gitlab/web-ide', 'dist', 'public'), {
      index: false,
      maxAge: '1h',
    }),
  );
  return router;
}
