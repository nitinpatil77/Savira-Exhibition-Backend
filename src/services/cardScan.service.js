import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import Anthropic from '@anthropic-ai/sdk';
import { createWorker } from 'tesseract.js';
import env from '../config/env.js';
import logger from '../utils/logger.js';
import { parseCardText } from '../utils/cardParser.js';
import { encodeForOcr, prepareGray } from '../utils/ocrImage.js';
import { CARD_IMAGE_REGEX } from '../utils/validators.js';

const require = createRequire(import.meta.url);

const TEMP_DIR = path.join(env.uploadDir, 'tmp'); // scanned, lead not saved yet
const CARDS_DIR = path.join(env.uploadDir, 'cards'); // attached to a saved lead
const TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const CARD_FIELDS = [
  'name',
  'designation',
  'companyName',
  'email',
  'contactNumber',
  'alternateNumber',
  'website',
  'address',
  'companyLocation',
];

/* ------------------------------- Image storage -------------------------------- */

/** Detects the image type from its first bytes; returns null for anything else. */
export function detectImageType(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { ext: 'jpg', mediaType: 'image/jpeg' };
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { ext: 'png', mediaType: 'image/png' };
  }
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return { ext: 'webp', mediaType: 'image/webp' };
  }
  return null;
}

/** Stores a scanned card photo until its lead is saved. Returns the image token (file name). */
export async function saveTempImage(buffer, ext) {
  await fs.mkdir(TEMP_DIR, { recursive: true });
  const token = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
  await fs.writeFile(path.join(TEMP_DIR, token), buffer);
  return token;
}

/** Moves a scanned photo next to the saved leads. Returns the token, or '' if it no longer exists. */
export async function attachImage(token) {
  if (!CARD_IMAGE_REGEX.test(token)) return '';
  await fs.mkdir(CARDS_DIR, { recursive: true });
  try {
    await fs.rename(path.join(TEMP_DIR, token), path.join(CARDS_DIR, token));
    return token;
  } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
}

/** Absolute path of a saved card photo (token is validated, so it cannot escape the folder). */
export function cardImagePath(token) {
  return CARD_IMAGE_REGEX.test(token) ? path.join(CARDS_DIR, token) : null;
}

/** Deletes photos that were scanned but never saved as a lead. */
export async function cleanupTempImages() {
  let names;
  try {
    names = await fs.readdir(TEMP_DIR);
  } catch {
    return;
  }
  const cutoff = Date.now() - TEMP_MAX_AGE_MS;
  let removed = 0;
  for (const name of names) {
    const file = path.join(TEMP_DIR, name);
    try {
      if ((await fs.stat(file)).mtimeMs < cutoff) {
        await fs.unlink(file);
        removed += 1;
      }
    } catch {
      /* already gone */
    }
  }
  if (removed) logger.info(`Removed ${removed} unsaved card photo(s) older than 24h`);
}

/* ------------------------------- AI (Claude) ---------------------------------- */

let anthropic = null;
const getAnthropic = () => {
  // Reads ANTHROPIC_API_KEY from the environment.
  if (!anthropic) anthropic = new Anthropic({ timeout: 45000, maxRetries: 1 });
  return anthropic;
};

const AI_PROMPT = `This photo shows a business (visiting) card collected at an industrial safety and automation exhibition in India.
Read the card and fill in the contact details of the person it belongs to.

- Copy names, designations, company names and addresses as printed, fixing only obvious capitalisation (e.g. ALL CAPS to Title Case for names).
- contactNumber: the person's mobile number if there is one, otherwise their main phone. alternateNumber: one other phone number (not fax). Keep the country code if printed; for 10-digit Indian mobiles without one, prefix +91.
- companyLocation: just the city (e.g. "Pune").
- address: the full postal address on one line.
- handwrittenNotes: anything handwritten on the card (often a product or requirement noted by our team, e.g. "Anti collision"), transcribed as written. Do not put handwriting into the other fields.
- Ignore certifications (e.g. ISO 9001:2015) and logo taglines.
- If a field is not on the card, return an empty string. Do not guess or invent values.
- If the photo is not a business card or is unreadable, return empty strings for every field.`;

// The AI can also read handwriting, which offline OCR cannot.
const AI_FIELDS = [...CARD_FIELDS, 'handwrittenNotes'];

const AI_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(AI_FIELDS.map((field) => [field, { type: 'string' }])),
  required: AI_FIELDS,
  additionalProperties: false,
};

async function readWithAi(buffer, mediaType) {
  const response = await getAnthropic().beta.messages.create({
    model: env.cardScan.model,
    max_tokens: 4000,
    // Simple extraction: low effort keeps each scan quick at the booth.
    output_config: { effort: 'low', format: { type: 'json_schema', schema: AI_SCHEMA } },
    // If a safety classifier declines the request, the API retries it on a recommended fallback model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: buffer.toString('base64') } },
          { type: 'text', text: AI_PROMPT },
        ],
      },
    ],
  });

  if (response.stop_reason === 'refusal') throw new Error('The AI model declined to read this image');
  if (response.stop_reason === 'max_tokens') throw new Error('The AI response was cut off');
  const text = response.content.find((block) => block.type === 'text')?.text;
  if (!text) throw new Error('The AI returned no result');
  return JSON.parse(text);
}

/* ------------------------------ Offline (OCR) --------------------------------- */

let workerPromise = null;

/** One Tesseract worker, created on first use and reused (it queues jobs itself). */
function getOcrWorker() {
  if (!workerPromise) {
    // English language data is bundled with the app (@tesseract.js-data/eng), so no internet is needed.
    const langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int');
    workerPromise = createWorker('eng', 1, { langPath, gzip: true, cacheMethod: 'none' })
      // Sparse-text mode: finds separate blocks of text (logo, name, address) anywhere on the card.
      .then(async (worker) => {
        await worker.setParameters({ tessedit_pageseg_mode: '11' });
        return worker;
      })
      .catch((err) => {
        workerPromise = null;
        throw err;
      });
  }
  return workerPromise;
}

/** How much useful text an OCR pass found: confident words, ignoring single-letter noise. */
function ocrScore(data) {
  const words = (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.flatMap((l) => l.words)));
  return words.filter((w) => w.confidence >= 70 && w.text.replace(/[^A-Za-z0-9@]/g, '').length >= 2).length;
}

// Cards are often photographed sideways or upside down; try the other orientations
// when the upright pass finds little readable text.
const MIN_GOOD_SCORE = 12;

async function readOffline(buffer, ext) {
  const worker = await getOcrWorker();
  const prepared = prepareGray(buffer, ext);
  if (!prepared) return parseCardText((await worker.recognize(buffer)).data.text);

  let best = null;
  for (const degrees of [0, 90, 270, 180]) {
    const { data } = await worker.recognize(encodeForOcr(prepared, degrees), {}, { text: true, blocks: true });
    const score = ocrScore(data);
    if (!best || score > best.score) best = { score, text: data.text, degrees };
    if (score >= MIN_GOOD_SCORE) break;
  }
  if (best.degrees) logger.info(`Card photo was rotated; read at ${best.degrees}°`);
  return parseCardText(best.text);
}

/* -------------------------------- Public API ---------------------------------- */

const useAi = () => env.cardScan.engine !== 'offline' && env.cardScan.hasApiKey;

export function cardScanMode() {
  if (useAi()) return env.cardScan.engine === 'ai' ? 'ai' : 'ai+offline';
  return 'offline';
}

/** Cleans up the extracted values so every expected field is a trimmed string. */
function tidy(fields) {
  return Object.fromEntries(
    AI_FIELDS.map((field) => {
      const value = typeof fields?.[field] === 'string' ? fields[field].replace(/\s+/g, ' ').trim() : '';
      return [field, field === 'email' || field === 'website' ? value.toLowerCase() : value];
    }),
  );
}

/**
 * Reads a business card photo.
 * @param {{ ext: string, mediaType: string }} type from detectImageType
 * @returns {Promise<{ fields: Record<string,string>, engine: 'ai'|'offline', warning?: string }>}
 */
export async function readCard(buffer, { ext, mediaType }) {
  if (useAi()) {
    try {
      return { fields: tidy(await readWithAi(buffer, mediaType)), engine: 'ai' };
    } catch (err) {
      logger.error(`AI card scan failed: ${err.message}`);
      if (env.cardScan.engine === 'ai') throw err;
      const result = { fields: tidy(await readOffline(buffer, ext)), engine: 'offline' };
      return { ...result, warning: 'AI reading was unavailable, so offline reading was used. Please check every field.' };
    }
  }
  return { fields: tidy(await readOffline(buffer, ext)), engine: 'offline' };
}

/** Starts the OCR engine in the background so the first scan is fast. */
export function warmUpCardScanner() {
  if (env.cardScan.engine === 'ai' && env.cardScan.hasApiKey) return;
  getOcrWorker()
    .then(() => logger.info('Offline card reader ready'))
    .catch((err) => logger.error(`Offline card reader failed to start: ${err.message}`));
}
