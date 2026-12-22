import mongoose from 'mongoose';
import Admin from '../models/Admin.js';
import Enquiry from '../models/Enquiry.js';
import AppError from '../utils/AppError.js';
import logger from '../utils/logger.js';
import {
  validateEnquiry,
  validateEnquiryUpdate,
  validateContactUpdate,
  validateFollowUp,
  isIsoDate,
} from '../utils/validators.js';
import { escapeRegex, formatDateTime, formatProducts } from '../utils/format.js';
import {
  PRODUCTS,
  STATUSES,
  PRIORITIES,
  LEAD_SOURCES,
  DUPLICATE_WINDOW_MS,
  CONVERTED_STATUS,
  CLOSED_STATUSES,
} from '../utils/constants.js';
import { nextEnquiryId } from '../services/enquiryId.service.js';
import { visibleTo } from '../utils/visibility.js';
import { sendVisitorThankYou, sendAdminNotification, sendAssignmentEmail } from '../services/email.service.js';

// How long the visitor waits for the thank-you email before we respond anyway.
const EMAIL_WAIT_MS = 8000;

const visitorResponse = (enquiry, extra = {}) => ({
  message: 'Thank you for your interest!',
  enquiryId: enquiry.enquiryId,
  ...extra,
});

/* ---------------------------------- Public ---------------------------------- */

export async function createEnquiry(req, res) {
  const { data, errors } = validateEnquiry(req.body);
  if (errors) throw new AppError(400, 'Please correct the highlighted fields.', errors);

  // Duplicate protection: same form submitted twice (retry / double tap) ...
  if (data.submissionKey) {
    const existing = await Enquiry.findOne({ submissionKey: data.submissionKey });
    if (existing) return res.status(200).json(visitorResponse(existing, { duplicate: true }));
  }
  // ... or the same visitor submitting again within a short window.
  const recent = await Enquiry.findOne({
    email: data.email,
    createdAt: { $gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
  }).sort({ createdAt: -1 });
  if (recent) {
    logger.warn(`Duplicate submission ignored for ${data.email} (existing ${recent.enquiryId})`);
    return res.status(200).json(visitorResponse(recent, { duplicate: true }));
  }

  let enquiry;
  try {
    enquiry = await Enquiry.create({ ...data, source: 'visitor', enquiryId: await nextEnquiryId() });
  } catch (err) {
    // Two identical requests raced past the check above.
    if (err.code === 11000 && err.keyPattern?.submissionKey) {
      const existing = await Enquiry.findOne({ submissionKey: data.submissionKey });
      if (existing) return res.status(200).json(visitorResponse(existing, { duplicate: true }));
    }
    throw err;
  }
  logger.info(`New enquiry ${enquiry.enquiryId}: ${enquiry.name} <${enquiry.email}>, ${enquiry.companyName}`);

  // The enquiry is safely stored. Email failures are logged and recorded, never rolled back.
  const emailDone = sendVisitorThankYou(enquiry).then(async (emailStatus) => {
    try {
      await Enquiry.updateOne({ _id: enquiry._id }, { emailStatus });
    } catch (err) {
      logger.error(`Could not record email status for ${enquiry.enquiryId}: ${err.message}`);
    }
    return emailStatus;
  });
  sendAdminNotification(enquiry);

  const emailStatus = await Promise.race([
    emailDone,
    new Promise((resolve) => setTimeout(() => resolve('pending'), EMAIL_WAIT_MS)),
  ]);

  res.status(201).json(visitorResponse(enquiry, { emailSent: emailStatus === 'sent' }));
}

/* ---------------------------------- Admin ----------------------------------- */

const queryString = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * Builds a MongoDB filter from search/filter query params, limited to the enquiries
 * the logged-in `user` may see (staff: added by them or assigned to them).
 */
export function buildFilter(query, user) {
  const filter = {};
  const and = [];
  const visible = visibleTo(user);
  if (Object.keys(visible).length) and.push(visible);

  const search = queryString(query.search).slice(0, 100);
  if (search) {
    const regex = new RegExp(escapeRegex(search), 'i');
    and.push({
      $or: [
        { name: regex },
        { companyName: regex },
        { email: regex },
        { contactNumber: regex },
        { enquiryId: regex },
        { designation: regex },
        { companyLocation: regex },
      ],
    });
  }

  const priority = queryString(query.priority);
  if (PRIORITIES.includes(priority)) filter.priority = priority;
  // Records created before priorities existed have no priority field at all.
  else if (priority === 'none') and.push({ $or: [{ priority: '' }, { priority: { $exists: false } }] });

  const source = queryString(query.source);
  if (source === 'visitor') and.push({ $or: [{ source: 'visitor' }, { source: { $exists: false } }] });
  else if (source === 'team') filter.source = { $in: ['card_scan', 'manual'] };
  else if (Object.hasOwn(LEAD_SOURCES, source)) filter.source = source;

  const addedBy = queryString(query.addedBy);
  if (addedBy === 'me' && user) filter.createdBy = user._id;
  else if (mongoose.isValidObjectId(addedBy)) filter.createdBy = new mongoose.Types.ObjectId(addedBy);

  // Assignment: me | none (unassigned) | a user id
  const assignedTo = queryString(query.assignedTo);
  if (assignedTo === 'me' && user) filter.assignedTo = user._id;
  else if (assignedTo === 'none') and.push({ $or: [{ assignedTo: null }, { assignedTo: { $exists: false } }] });
  else if (mongoose.isValidObjectId(assignedTo)) filter.assignedTo = new mongoose.Types.ObjectId(assignedTo);

  // Follow-ups (open leads only): due = planned for today or earlier, overdue = before today,
  // upcoming = after today, none = no follow-up planned
  const followUp = queryString(query.followUp);
  if (['due', 'overdue', 'upcoming', 'none'].includes(followUp)) {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const endOfToday = new Date(startOfToday.getTime() + 24 * 60 * 60 * 1000 - 1);
    and.push({ status: { $nin: CLOSED_STATUSES } });
    if (followUp === 'due') filter.nextFollowUpAt = { $ne: null, $lte: endOfToday };
    else if (followUp === 'overdue') filter.nextFollowUpAt = { $ne: null, $lt: startOfToday };
    else if (followUp === 'upcoming') filter.nextFollowUpAt = { $gt: endOfToday };
    else and.push({ $or: [{ nextFollowUpAt: null }, { nextFollowUpAt: { $exists: false } }] });
  }

  if (and.length) filter.$and = and;

  const product = queryString(query.product);
  if (PRODUCTS.includes(product)) filter.interestedProducts = product;

  const status = queryString(query.status);
  if (STATUSES.includes(status)) filter.status = status;

  const demo = queryString(query.demo).toLowerCase();
  if (demo === 'yes') filter.interestedInDemo = true;
  else if (demo === 'no') filter.interestedInDemo = false;

  const from = queryString(query.from);
  const to = queryString(query.to);
  if (isIsoDate(from) || isIsoDate(to)) {
    filter.createdAt = {};
    if (isIsoDate(from)) filter.createdAt.$gte = new Date(`${from}T00:00:00`);
    if (isIsoDate(to)) filter.createdAt.$lte = new Date(`${to}T23:59:59.999`);
  }

  return filter;
}

export async function listEnquiries(req, res) {
  const filter = buildFilter(req.query, req.admin);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

  const [items, total] = await Promise.all([
    Enquiry.find(filter)
      .select('-activities')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    Enquiry.countDocuments(filter),
  ]);

  res.json({ items, total, page, pages: Math.max(Math.ceil(total / limit), 1), limit });
}

/** The enquiry, if it exists and the user may see it (404 otherwise, so staff cannot probe other leads). */
function findByIdOr404(id, user) {
  if (!mongoose.isValidObjectId(id)) throw new AppError(404, 'Enquiry not found');
  return Enquiry.findOne({ _id: id, ...visibleTo(user) }).then((enquiry) => {
    if (!enquiry) throw new AppError(404, 'Enquiry not found');
    return enquiry;
  });
}

export async function getEnquiry(req, res) {
  res.json({ enquiry: await findByIdOr404(req.params.id, req.admin) });
}

const activity = (kind, user, fields = {}) => ({ kind, by: user._id, byName: user.name, at: new Date(), ...fields });

const sameDay = (a, b) => (a ? new Date(a).getTime() : null) === (b ? new Date(b).getTime() : null);

/**
 * Builds the MongoDB update for status / priority / next follow-up changes, recording each
 * status and priority change in the lead's history. Returns null when nothing changes.
 */
function changeUpdate(enquiry, data, user) {
  const set = {};
  const history = [];
  if (data.status !== undefined && data.status !== enquiry.status) {
    set.status = data.status;
    history.push(activity('status', user, { text: `Status: ${enquiry.status} → ${data.status}` }));
    // Conversion date: set when a lead becomes Converted, cleared if it is moved back.
    if (data.status === CONVERTED_STATUS) set.convertedAt = new Date();
    else if (enquiry.status === CONVERTED_STATUS) set.convertedAt = null;
    // Nothing to follow up once a lead is won or closed.
    if (CLOSED_STATUSES.includes(data.status)) set.nextFollowUpAt = null;
  }
  if (data.priority !== undefined && data.priority !== (enquiry.priority || '')) {
    set.priority = data.priority;
    history.push(activity('priority', user, { text: `Priority: ${enquiry.priority || 'Not set'} → ${data.priority || 'Not set'}` }));
  }
  if (data.nextFollowUpAt !== undefined && !sameDay(data.nextFollowUpAt, enquiry.nextFollowUpAt) && set.nextFollowUpAt === undefined) {
    set.nextFollowUpAt = data.nextFollowUpAt;
  }
  if (!Object.keys(set).length) return null;
  return { $set: set, ...(history.length && { $push: { activities: { $each: history } } }) };
}

/** PUT /api/enquiries/:id  { status?, priority?, nextFollowUpAt? } */
export async function updateEnquiry(req, res) {
  const { data, errors } = validateEnquiryUpdate(req.body);
  if (errors) throw new AppError(400, 'Invalid update', errors);

  let enquiry = await findByIdOr404(req.params.id, req.admin);
  const update = changeUpdate(enquiry, data, req.admin);
  if (update) {
    // Update only these fields, so older records stay editable even if the product list has changed since.
    enquiry = await Enquiry.findByIdAndUpdate(enquiry._id, update, { returnDocument: 'after', runValidators: true });
    logger.info(`Update ${enquiry.enquiryId}: ${Object.keys(update.$set).join(', ')} by ${req.admin.email}`);
  }
  res.json({ enquiry });
}

const CONTACT_LABELS = {
  name: 'Name',
  designation: 'Designation',
  email: 'Email',
  contactNumber: 'Contact number',
  alternateNumber: 'Alternate number',
  companyName: 'Company',
  companyLocation: 'Location',
  website: 'Website',
  address: 'Address',
};

/**
 * PUT /api/enquiries/:id/contact  { name, email, contactNumber, ... }
 * Corrects the contact details. Admins can edit any enquiry, staff the ones they can see
 * (added by them or assigned to them). Old and new values are kept in the lead's history.
 */
export async function updateContact(req, res) {
  const { data, errors } = validateContactUpdate(req.body);
  if (errors) throw new AppError(400, 'Please correct the highlighted fields.', errors);

  let enquiry = await findByIdOr404(req.params.id, req.admin);
  const set = Object.fromEntries(Object.entries(data).filter(([field, value]) => value !== (enquiry[field] || '')));
  const fields = Object.keys(set);
  if (fields.length) {
    const changes = fields.map((f) => `${CONTACT_LABELS[f]}: ${enquiry[f] || '(empty)'} → ${set[f] || '(empty)'}`);
    const text = `Contact details edited. ${changes.join('; ')}`.slice(0, 2000);
    enquiry = await Enquiry.findByIdAndUpdate(
      enquiry._id,
      { $set: set, $push: { activities: activity('contact', req.admin, { text }) } },
      { returnDocument: 'after', runValidators: true },
    );
    logger.info(`Contact details of ${enquiry.enquiryId} edited (${fields.join(', ')}) by ${req.admin.email}`);
  }
  res.json({ enquiry });
}

/** POST /api/enquiries/:id/follow-ups  { type, text, nextFollowUpAt?, status? } */
export async function addFollowUp(req, res) {
  const { data, errors } = validateFollowUp(req.body);
  if (errors) throw new AppError(400, 'Please correct the highlighted fields.', errors);

  const enquiry = await findByIdOr404(req.params.id, req.admin);
  const now = new Date();
  const update = changeUpdate(enquiry, { status: data.status, nextFollowUpAt: data.nextFollowUpAt }, req.admin) || {};
  update.$set = { ...update.$set, lastFollowUpAt: now };
  update.$inc = { followUpCount: 1 };
  const entry = activity('follow_up', req.admin, { type: data.type, text: data.text, at: now });
  // The follow-up goes first in the history, then any status change it caused.
  update.$push = { activities: { $each: [entry, ...(update.$push?.activities.$each || [])] } };

  const updated = await Enquiry.findByIdAndUpdate(enquiry._id, update, { returnDocument: 'after', runValidators: true });
  logger.info(`Follow-up on ${updated.enquiryId} (${data.type}) by ${req.admin.email}${data.status ? `, status ${data.status}` : ''}`);
  res.status(201).json({ enquiry: updated });
}

/**
 * PUT /api/enquiries/assign (admins)  { ids: [...], assignedTo: userId | '' }
 * Assigns leads to a team member ('' = unassign) and emails them the list.
 */
export async function assignEnquiries(req, res) {
  const ids = Array.isArray(req.body?.ids) ? [...new Set(req.body.ids.filter((id) => mongoose.isValidObjectId(id)))] : [];
  if (!ids.length) throw new AppError(400, 'Select at least one enquiry');
  if (ids.length > 500) throw new AppError(400, 'Assign at most 500 enquiries at a time');

  const target = req.body?.assignedTo || '';
  let user = null;
  if (target) {
    user = mongoose.isValidObjectId(target) ? await Admin.findById(target) : null;
    if (!user || !user.active) throw new AppError(400, 'Please choose an active team member');
  }

  const filter = { _id: { $in: ids }, assignedTo: user ? { $ne: user._id } : { $ne: null } };
  const leads = await Enquiry.find(filter).select('enquiryId name companyName priority').lean();
  if (leads.length) {
    await Enquiry.updateMany(filter, {
      $set: { assignedTo: user?._id || null, assignedToName: user?.name || '', assignedAt: user ? new Date() : null },
      $push: { activities: activity('assignment', req.admin, { text: user ? `Assigned to ${user.name}` : 'Unassigned' }) },
    });
    logger.info(`${leads.length} enquiries ${user ? `assigned to ${user.email}` : 'unassigned'} by ${req.admin.email}`);
    if (user && !user._id.equals(req.admin._id)) sendAssignmentEmail(user, leads, req.admin);
  }
  res.json({ updated: leads.length });
}

const CSV_COLUMNS = [
  ['Enquiry ID', (e) => e.enquiryId],
  ['Date', (e) => formatDateTime(e.createdAt)],
  ['Priority', (e) => e.priority],
  ['Name', (e) => e.name],
  ['Designation', (e) => e.designation],
  ['Email', (e) => e.email],
  ['Contact Number', (e) => e.contactNumber],
  ['Alternate Number', (e) => e.alternateNumber],
  ['Company Name', (e) => e.companyName],
  ['Company Location', (e) => e.companyLocation],
  ['Address', (e) => e.address],
  ['Website', (e) => e.website],
  ['Interested Products', (e) => formatProducts(e)],
  ['Demo/Trial', (e) => (e.interestedInDemo ? 'Yes' : 'No')],
  ['Expected Timeline', (e) => e.demoTimeline],
  ['Additional Requirements', (e) => e.additionalMessage],
  ['Status', (e) => e.status],
  ['Source', (e) => LEAD_SOURCES[e.source || 'visitor']],
  ['Added By', (e) => e.createdByName],
  ['Assigned To', (e) => e.assignedToName],
  ['Follow-ups', (e) => e.followUpCount || 0],
  ['Last Follow-up', (e) => (e.lastFollowUpAt ? formatDateTime(e.lastFollowUpAt) : '')],
  ['Latest Follow-up Note', (e) => [...(e.activities || [])].reverse().find((a) => a.kind === 'follow_up')?.text || ''],
  ['Next Follow-up', (e) => (e.nextFollowUpAt ? formatDateTime(e.nextFollowUpAt).slice(0, 10) : '')],
  ['Converted On', (e) => (e.convertedAt ? formatDateTime(e.convertedAt) : '')],
];

function csvCell(value) {
  let text = String(value ?? '');
  // Prevent spreadsheet formula injection.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function exportEnquiries(req, res) {
  const enquiries = await Enquiry.find(buildFilter(req.query, req.admin)).sort({ createdAt: -1 }).lean();

  const lines = [
    CSV_COLUMNS.map(([header]) => csvCell(header)).join(','),
    ...enquiries.map((e) => CSV_COLUMNS.map(([, get]) => csvCell(get(e))).join(',')),
  ];

  const date = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="savira-enquiries-${date}.csv"`);
  // BOM so Excel opens UTF-8 correctly.
  res.send(`﻿${lines.join('\r\n')}\r\n`);
  logger.info(`CSV export: ${enquiries.length} enquiries by ${req.admin.email}`);
}
