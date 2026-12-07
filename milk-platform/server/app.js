import express from 'express';
import path from 'node:path';
import { config } from './config.js';
import { HttpError } from './lib/http.js';
import { authenticate } from './lib/auth.js';
import authRoutes from './routes/auth.js';
import masterRoutes from './routes/master.js';
import sampleRoutes from './routes/samples.js';
import b469Routes from './routes/b469.js';
import labRoutes from './routes/labs.js';
import studyRoutes from './routes/studies.js';
import scheduleRoutes from './routes/schedules.js';
import analyticsRoutes from './routes/analytics.js';
import reportRoutes from './routes/reports.js';
import adminRoutes from './routes/admin.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (config.TRUST_PROXY) app.set('trust proxy', 1);

  // security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(self), bluetooth=(self)');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    if (config.COOKIE_SECURE) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });

  app.use(express.json({ limit: '5mb' }));

  // CSRF defence for cookie sessions: state-changing API calls must carry a custom header
  // (browsers cannot add it cross-site without CORS, which is not enabled) or a Bearer token.
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    if (req.headers['x-requested-with'] === 'mdp' || (req.headers.authorization || '').startsWith('Bearer ')) return next();
    next(new HttpError(403, 'Missing request header'));
  });

  app.get('/api/health', (req, res) => res.json({ ok: true, environment: config.APP_ENV, time: new Date().toISOString() }));
  app.use('/api/auth', authRoutes);
  app.use('/api', authenticate);
  app.use('/api', masterRoutes);
  app.use('/api', sampleRoutes);
  app.use('/api/b469', b469Routes);
  app.use('/api/lab', labRoutes);
  app.use('/api/studies', studyRoutes);
  app.use('/api/schedules', scheduleRoutes);
  app.use('/api', analyticsRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api', adminRoutes);
  app.use('/api', (req, res, next) => next(new HttpError(404, 'Not found')));

  // static front-end (no build step)
  const pub = path.join(config.ROOT, 'public');
  app.use('/vendor/chart.umd.js', (req, res) => res.sendFile(path.join(config.ROOT, 'node_modules/chart.js/dist/chart.umd.js')));
  app.use(express.static(pub, {
    setHeaders(res, file) {
      if (file.endsWith('sw.js') || file.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  app.get('/{*splat}', (req, res) => res.sendFile(path.join(pub, 'index.html')));

  // errors
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    if (err?.type === 'entity.parse.failed') err = new HttpError(400, 'Malformed JSON');
    if (err?.code === 'LIMIT_FILE_SIZE') err = new HttpError(413, `File too large (max ${config.MAX_UPLOAD_MB} MB)`);
    if (err?.code === 'ERR_SQLITE_ERROR' || err?.errcode) {
      const msg = String(err.message);
      if (msg.includes('immutable') || msg.includes('cannot be deleted') || msg.includes('append-only')) err = new HttpError(409, msg.replace(/^.*?:\s*/, ''));
      else if (msg.includes('UNIQUE')) err = new HttpError(409, 'A record with this identifier already exists');
      else if (msg.includes('CHECK') || msg.includes('FOREIGN KEY') || msg.includes('NOT NULL')) err = new HttpError(422, 'The record breaks a data rule: ' + msg.replace(/^.*?:\s*/, ''));
    }
    if (!(err instanceof HttpError)) {
      console.error(err);
      return res.status(500).json({ error: 'Unexpected server error' });
    }
    res.status(err.status).json({ error: err.message, details: err.details });
  });
  return app;
}
