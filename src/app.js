import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import env from './config/env.js';
import { isDbConnected } from './config/db.js';
import sanitize from './middleware/sanitize.js';
import { requireDb, notFound, errorHandler } from './middleware/errorHandler.js';
import authRoutes from './routes/auth.routes.js';
import enquiryRoutes from './routes/enquiry.routes.js';
import dashboardRoutes from './routes/dashboard.routes.js';
import leadRoutes from './routes/lead.routes.js';
import userRoutes from './routes/user.routes.js';
import logger from './utils/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDist = path.resolve(__dirname, '../../frontend/dist');

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', env.trustProxy); // Behind Nginx: use the real client IP for rate limiting
app.set('query parser', 'simple'); // Flat query strings only (no nested objects)

app.use(
  helmet(
    env.serveFrontend
      ? {
          // Local deployment over plain HTTP: don't force HTTPS for assets or later visits.
          contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
          strictTransportSecurity: false,
        }
      : {},
  ),
);
app.use(
  cors({
    origin(origin, callback) {
      // Same-origin requests and tools without an Origin header are allowed.
      callback(null, !origin || env.clientUrls.includes(origin));
    },
    credentials: true,
  }),
);
app.use(express.json({ limit: '20kb' }));
app.use(cookieParser());
app.use(sanitize);

app.get('/api/health', (_req, res) => {
  const db = isDbConnected();
  res.status(db ? 200 : 503).json({ status: db ? 'ok' : 'degraded', database: db ? 'connected' : 'disconnected' });
});

app.use('/api', requireDb);
app.use('/api/auth', authRoutes);
app.use('/api/enquiries', enquiryRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/leads', leadRoutes);
app.use('/api/users', userRoutes);

// Local deployment without Nginx: serve the built React app from the API.
if (env.serveFrontend) {
  const indexHtml = path.join(frontendDist, 'index.html');
  if (fs.existsSync(indexHtml)) logger.info(`Serving website from ${frontendDist}`);
  else logger.error(`SERVE_FRONTEND=true but ${indexHtml} was not found (build the frontend first)`);
  app.use(express.static(frontendDist, { index: false }));
  // Client-side routes (/admin, /admin/qr, ...) all load index.html.
  app.get(/^\/(?!api(\/|$)).*/, (_req, res) => {
    res.set('Cache-Control', 'no-cache').sendFile(path.join(frontendDist, 'index.html'));
  });
}

app.use(notFound);
app.use(errorHandler);

export default app;
