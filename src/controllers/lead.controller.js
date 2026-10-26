import fs from 'node:fs';
import mongoose from 'mongoose';
import Enquiry from '../models/Enquiry.js';
import AppError from '../utils/AppError.js';
import logger from '../utils/logger.js';
import { validateLead } from '../utils/validators.js';
import { escapeRegex } from '../utils/format.js';
import { nextEnquiryId } from '../services/enquiryId.service.js';
import { visibleTo } from '../utils/visibility.js';
import { sendVisitorThankYou } from '../services/email.service.js';
import {
  attachImage,
  cardImagePath,
  cardScanMode,
  detectImageType,
  readCard,
  saveTempImage,
} from '../services/cardScan.service.js';

/** GET /api/leads/scan-mode: tells the app which card reader is active. */
export function getScanMode(_req, res) {
  res.json({ mode: cardScanMode() });
}

/**
 * POST /api/leads/scan (raw image body): reads a business card photo.
 * The photo is kept temporarily and attached to the lead when it is saved.
 */
export async function scanCard(req, res) {
  const buffer = Buffer.isBuffer(req.body) ? req.body : null;
  const type = detectImageType(buffer);
  if (!type) throw new AppError(400, 'Please upload a JPEG, PNG or WebP photo of the card');

  const started = Date.now();
  const [imageToken, result] = await Promise.all([saveTempImage(buffer, type.ext), readCard(buffer, type)]);
  logger.info(
    `Card scanned by ${req.admin.email} (${result.engine}, ${Math.round(buffer.length / 1024)} KB, ${Date.now() - started} ms)`,
  );
  res.json({ imageToken, ...result });
}

/** Existing enquiry with the same email or phone number (last 10 digits), if any. */
function findDuplicate({ email, contactNumber }) {
  const or = [];
  if (email) or.push({ email });
  const digits = contactNumber.replace(/\D/g, '').slice(-10);
  if (digits.length === 10) {
    // Matches the 10 digits with any separators in between, e.g. "+91 98765-43210".
    const pattern = digits.split('').map(escapeRegex).join('\\D*');
    or.push({ contactNumber: new RegExp(`${pattern}$`) });
  }
  return or.length ? Enquiry.findOne({ $or: or }).select('enquiryId name companyName createdBy assignedTo') : null;
}

/** POST /api/leads: saves a lead added by a team member. */
export async function createLead(req, res) {
  const { data, errors } = validateLead(req.body);
  if (errors) throw new AppError(400, 'Please correct the highlighted fields.', errors);

  if (req.body?.confirmDuplicate !== true) {
    const duplicate = await findDuplicate(data);
    if (duplicate) {
      // Staff only get the details of a lead they can see; otherwise just the reference number.
      const canSee =
        req.admin.role === 'admin' || [duplicate.createdBy, duplicate.assignedTo].some((id) => id && id.equals(req.admin._id));
      return res.status(409).json({
        message: canSee
          ? `This contact may already exist as ${duplicate.enquiryId} (${duplicate.name}${duplicate.companyName ? `, ${duplicate.companyName}` : ''}).`
          : `This contact may already exist as ${duplicate.enquiryId}, handled by another team member. Check with your admin before saving.`,
        duplicate: { enquiryId: duplicate.enquiryId, ...(canSee && { id: duplicate._id, name: duplicate.name }) },
      });
    }
  }

  const cardImage = data.cardImage ? await attachImage(data.cardImage) : '';
  const sendThankYou = req.body?.sendThankYou === true && Boolean(data.email);

  const lead = await Enquiry.create({
    ...data,
    cardImage,
    enquiryId: await nextEnquiryId(),
    createdBy: req.admin._id,
    createdByName: req.admin.name,
    emailStatus: sendThankYou ? 'pending' : 'skipped',
  });
  logger.info(
    `New lead ${lead.enquiryId} (${lead.source}, ${lead.priority}) by ${req.admin.email}: ${lead.name}${
      lead.companyName ? `, ${lead.companyName}` : ''
    }`,
  );

  if (sendThankYou) {
    sendVisitorThankYou(lead).then((emailStatus) =>
      Enquiry.updateOne({ _id: lead._id }, { emailStatus }).catch((err) =>
        logger.error(`Could not record email status for ${lead.enquiryId}: ${err.message}`),
      ),
    );
  }

  res.status(201).json({ enquiry: lead });
}

/** GET /api/enquiries/:id/card: the business card photo of a lead. */
export async function getCardImage(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError(404, 'Enquiry not found');
  const enquiry = await Enquiry.findOne({ _id: req.params.id, ...visibleTo(req.admin) }).select('cardImage');
  const file = enquiry?.cardImage ? cardImagePath(enquiry.cardImage) : null;
  if (!file || !fs.existsSync(file)) throw new AppError(404, 'No card photo for this enquiry');

  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(file);
}
