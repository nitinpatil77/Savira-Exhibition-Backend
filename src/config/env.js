import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });

// All dates ("today", date filters, CSV/email timestamps) use the exhibition timezone.
process.env.TZ = process.env.APP_TIMEZONE || 'Asia/Kolkata';

const isProduction = process.env.NODE_ENV === 'production';

const missing = ['MONGODB_URI', 'JWT_SECRET'].filter((key) => !process.env[key]);
if (missing.length) {
  console.error(`[FATAL] Missing required environment variables: ${missing.join(', ')}`);
  process.exit(1);
}
if (isProduction && process.env.JWT_SECRET.length < 32) {
  console.error('[FATAL] JWT_SECRET must be at least 32 characters in production');
  process.exit(1);
}

const env = {
  isProduction,
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  cookieSecure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : isProduction,
  clientUrls: (process.env.CLIENT_URL || 'http://localhost:5173')
    .split(',')
    .map((url) => url.trim().replace(/\/$/, ''))
    .filter(Boolean),
  trustProxy: process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : 1,
  // Local/standalone deployment (no Nginx): the API also serves frontend/dist over plain HTTP.
  serveFrontend: process.env.SERVE_FRONTEND === 'true',
  // Business card photos (relative paths are relative to the backend folder)
  uploadDir: path.resolve(__dirname, '../..', process.env.UPLOAD_DIR || 'uploads'),
  cardScan: {
    // auto: AI when ANTHROPIC_API_KEY is set (offline OCR if the AI call fails), ai: AI only, offline: OCR only
    engine: ['auto', 'ai', 'offline'].includes(process.env.CARD_SCAN_ENGINE) ? process.env.CARD_SCAN_ENGINE : 'auto',
    hasApiKey: Boolean(process.env.ANTHROPIC_API_KEY),
    model: process.env.CARD_SCAN_MODEL || 'claude-opus-5-5',
  },
  smtp: {
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    user: process.env.SMTP_USER,
    password: process.env.SMTP_PASSWORD,
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
  },
  adminNotificationEmail: process.env.ADMIN_NOTIFICATION_EMAIL || '',
  // CC'd on every visitor thank-you email (comma separated)
  thankYouCc: (process.env.THANK_YOU_CC_EMAILS || '')
    .split(',')
    .map((email) => email.trim())
    .filter(Boolean),
};

export default env;
