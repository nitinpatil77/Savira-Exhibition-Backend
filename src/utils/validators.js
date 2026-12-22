import { PRODUCTS, DEMO_TIMELINES, OTHER_PRODUCT, PRIORITIES, STATUSES, USER_ROLES, FOLLOW_UP_TYPES } from './constants.js';

// Practical email check: something@domain.tld, no spaces.
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Phone: optional leading +, digits with spaces/dashes/brackets, 7–15 digits in total.
const PHONE_REGEX = /^\+?[\d\s\-()]{7,20}$/;
export const isValidPhone = (value) => PHONE_REGEX.test(value) && /^\d{7,15}$/.test(value.replace(/\D/g, ''));

const clean = (value) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '');

function requiredText(errors, field, value, label, { min = 1, max }) {
  if (!value) errors[field] = `${label} is required`;
  else if (value.length < min) errors[field] = `${label} must be at least ${min} characters`;
  else if (value.length > max) errors[field] = `${label} must be at most ${max} characters`;
}

/**
 * Validates and normalises a public enquiry submission.
 * Only known fields are copied, so unexpected keys (including Mongo operators) are dropped.
 * @returns {{ data?: object, errors?: Record<string, string> }}
 */
export function validateEnquiry(body = {}) {
  const errors = {};

  const name = clean(body.name);
  const email = clean(body.email).toLowerCase();
  const contactNumber = clean(body.contactNumber);
  const companyName = clean(body.companyName);
  const companyLocation = clean(body.companyLocation);
  const additionalMessage = typeof body.additionalMessage === 'string' ? body.additionalMessage.trim() : '';

  requiredText(errors, 'name', name, 'Name', { min: 2, max: 100 });
  if (!email) errors.email = 'Email is required';
  else if (email.length > 254 || !EMAIL_REGEX.test(email)) errors.email = 'Please enter a valid email address';
  if (!contactNumber) errors.contactNumber = 'Contact number is required';
  else if (!isValidPhone(contactNumber)) errors.contactNumber = 'Please enter a valid contact number';
  requiredText(errors, 'companyName', companyName, 'Company name', { max: 150 });
  requiredText(errors, 'companyLocation', companyLocation, 'Company location', { max: 150 });

  const products = Array.isArray(body.interestedProducts) ? body.interestedProducts : [];
  const interestedProducts = [...new Set(products.filter((p) => typeof p === 'string'))];
  if (!interestedProducts.length) errors.interestedProducts = 'Please select at least one product';
  else if (interestedProducts.some((p) => !PRODUCTS.includes(p))) errors.interestedProducts = 'Invalid product selected';

  let otherProduct = '';
  if (interestedProducts.includes(OTHER_PRODUCT)) {
    otherProduct = clean(body.otherProduct);
    if (!otherProduct) errors.otherProduct = 'Please specify the product';
    else if (otherProduct.length > 150) errors.otherProduct = 'Must be at most 150 characters';
  }

  let interestedInDemo = null;
  if (body.interestedInDemo === true || body.interestedInDemo === 'Yes') interestedInDemo = true;
  else if (body.interestedInDemo === false || body.interestedInDemo === 'No') interestedInDemo = false;
  else errors.interestedInDemo = 'Please select Yes or No';

  let demoTimeline = '';
  if (interestedInDemo) {
    demoTimeline = clean(body.demoTimeline);
    if (!DEMO_TIMELINES.includes(demoTimeline)) errors.demoTimeline = 'Please select an expected timeline';
  }

  if (additionalMessage.length > 2000) errors.additionalMessage = 'Message must be at most 2000 characters';

  // Client-generated idempotency key, used to catch double submissions.
  const submissionKey = clean(body.submissionKey);
  if (submissionKey && !/^[A-Za-z0-9-]{8,64}$/.test(submissionKey)) errors.submissionKey = 'Invalid submission key';

  if (Object.keys(errors).length) return { errors };

  return {
    data: {
      name,
      email,
      contactNumber,
      companyName,
      companyLocation,
      interestedProducts,
      otherProduct,
      interestedInDemo,
      demoTimeline,
      additionalMessage,
      ...(submissionKey && { submissionKey }),
    },
  };
}

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const isIsoDate = (value) => DATE_REGEX.test(value) && !Number.isNaN(new Date(`${value}T00:00:00`).getTime());

/* ------------------------------ Team-added leads ------------------------------ */

const optionalText = (errors, field, value, label, max) => {
  if (value.length > max) errors[field] = `${label} must be at most ${max} characters`;
};

// Card image token returned by the scan endpoint (random hex file name).
export const CARD_IMAGE_REGEX = /^[a-f0-9]{32}\.(jpg|png|webp)$/;

/**
 * Contact details of a lead, shared by new team leads and contact edits.
 * Only the name and one way to contact are required. Adds problems to `errors`.
 */
function contactFields(body, errors) {
  const name = clean(body.name);
  const email = clean(body.email).toLowerCase();
  const contactNumber = clean(body.contactNumber);
  const alternateNumber = clean(body.alternateNumber);
  const designation = clean(body.designation);
  const companyName = clean(body.companyName);
  const companyLocation = clean(body.companyLocation);
  const address = clean(body.address);
  const website = clean(body.website);

  requiredText(errors, 'name', name, 'Name', { min: 2, max: 100 });
  if (email && (email.length > 254 || !EMAIL_REGEX.test(email))) errors.email = 'Please enter a valid email address';
  if (contactNumber && !isValidPhone(contactNumber)) errors.contactNumber = 'Please enter a valid contact number';
  if (!email && !contactNumber && !errors.email) {
    errors.contactNumber = 'Enter at least an email or a contact number';
  }
  if (alternateNumber && !isValidPhone(alternateNumber)) errors.alternateNumber = 'Please enter a valid number';
  optionalText(errors, 'designation', designation, 'Designation', 100);
  optionalText(errors, 'companyName', companyName, 'Company name', 150);
  optionalText(errors, 'companyLocation', companyLocation, 'City / location', 150);
  optionalText(errors, 'address', address, 'Address', 400);
  optionalText(errors, 'website', website, 'Website', 200);

  return { name, email, contactNumber, alternateNumber, designation, companyName, companyLocation, address, website };
}

/** Edited contact details of an existing enquiry (all contact fields are sent). */
export function validateContactUpdate(body = {}) {
  const errors = {};
  const data = contactFields(body, errors);
  return Object.keys(errors).length ? { errors } : { data };
}

/**
 * Validates a lead added by a team member (business card scan or manual entry).
 * Only the name, one way to contact and a priority are required, because a visiting card
 * rarely has everything.
 */
export function validateLead(body = {}) {
  const errors = {};

  const contact = contactFields(body, errors);
  const additionalMessage = typeof body.additionalMessage === 'string' ? body.additionalMessage.trim() : '';
  if (additionalMessage.length > 2000) errors.additionalMessage = 'Notes must be at most 2000 characters';

  const priority = clean(body.priority);
  if (!PRIORITIES.includes(priority)) errors.priority = 'Please select a priority';

  const status = clean(body.status) || 'New';
  if (!STATUSES.includes(status)) errors.status = 'Invalid status';

  const products = Array.isArray(body.interestedProducts) ? body.interestedProducts : [];
  const interestedProducts = [...new Set(products.filter((p) => typeof p === 'string'))];
  if (interestedProducts.some((p) => !PRODUCTS.includes(p))) errors.interestedProducts = 'Invalid product selected';

  let otherProduct = '';
  if (interestedProducts.includes(OTHER_PRODUCT)) {
    otherProduct = clean(body.otherProduct);
    if (!otherProduct) errors.otherProduct = 'Please specify the product';
    else if (otherProduct.length > 150) errors.otherProduct = 'Must be at most 150 characters';
  }

  const interestedInDemo = body.interestedInDemo === true || body.interestedInDemo === 'Yes';
  let demoTimeline = '';
  if (interestedInDemo) {
    demoTimeline = clean(body.demoTimeline);
    if (demoTimeline && !DEMO_TIMELINES.includes(demoTimeline)) errors.demoTimeline = 'Invalid timeline';
  }

  const source = body.source === 'card_scan' ? 'card_scan' : 'manual';
  const cardImage = clean(body.cardImage);
  if (cardImage && !CARD_IMAGE_REGEX.test(cardImage)) errors.cardImage = 'Invalid card image';

  if (Object.keys(errors).length) return { errors };

  return {
    data: {
      ...contact,
      interestedProducts,
      otherProduct,
      interestedInDemo,
      demoTimeline,
      additionalMessage,
      priority,
      status,
      source: cardImage ? 'card_scan' : source,
      cardImage,
    },
  };
}

/** Validates an update from the details view: status and/or priority. */
export function validateEnquiryUpdate(body = {}) {
  const errors = {};
  const data = {};
  if (body.status !== undefined) {
    if (STATUSES.includes(body.status)) data.status = body.status;
    else errors.status = `Status must be one of: ${STATUSES.join(', ')}`;
  }
  if (body.priority !== undefined) {
    if (body.priority === '' || PRIORITIES.includes(body.priority)) data.priority = body.priority;
    else errors.priority = `Priority must be one of: ${PRIORITIES.join(', ')}`;
  }
  if (body.nextFollowUpAt !== undefined) {
    const date = parseFollowUpDate(body.nextFollowUpAt);
    if (date === undefined) errors.nextFollowUpAt = 'Invalid date';
    else data.nextFollowUpAt = date;
  }
  if (!Object.keys(errors).length && !Object.keys(data).length) errors.status = 'Nothing to update';
  return Object.keys(errors).length ? { errors } : { data };
}

/** '' or null -> null (no follow-up planned), 'YYYY-MM-DD' -> that day; anything else -> undefined (invalid). */
function parseFollowUpDate(value) {
  if (value === '' || value === null) return null;
  return typeof value === 'string' && isIsoDate(value) ? new Date(`${value}T00:00:00`) : undefined;
}

/** A follow-up logged by a team member, optionally moving the lead to a new status. */
export function validateFollowUp(body = {}) {
  const errors = {};
  const type = clean(body.type);
  if (!FOLLOW_UP_TYPES.includes(type)) errors.type = 'Please choose how you followed up';
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (text.length < 2) errors.text = 'Please describe the follow-up';
  else if (text.length > 2000) errors.text = 'Must be at most 2000 characters';

  let nextFollowUpAt;
  if (body.nextFollowUpAt !== undefined) {
    nextFollowUpAt = parseFollowUpDate(body.nextFollowUpAt);
    if (nextFollowUpAt === undefined) errors.nextFollowUpAt = 'Invalid date';
  }
  const status = clean(body.status);
  if (status && !STATUSES.includes(status)) errors.status = 'Invalid status';

  if (Object.keys(errors).length) return { errors };
  return { data: { type, text, ...(nextFollowUpAt !== undefined && { nextFollowUpAt }), ...(status && { status }) } };
}

/* ----------------------------------- Users ------------------------------------ */

/**
 * Validates a user create (all fields) or update (only the fields sent).
 * The password is optional on update and means "reset the password".
 */
export function validateUser(body = {}, { isNew }) {
  const errors = {};
  const data = {};

  if (isNew || body.name !== undefined) {
    const name = clean(body.name);
    requiredText(errors, 'name', name, 'Name', { min: 2, max: 100 });
    data.name = name;
  }
  if (isNew || body.email !== undefined) {
    const email = clean(body.email).toLowerCase();
    if (!email) errors.email = 'Email is required';
    else if (email.length > 254 || !EMAIL_REGEX.test(email)) errors.email = 'Please enter a valid email address';
    data.email = email;
  }
  if (isNew || body.role !== undefined) {
    if (USER_ROLES.includes(body.role)) data.role = body.role;
    else errors.role = 'Please select a role';
  }
  if (body.active !== undefined) {
    if (typeof body.active === 'boolean') data.active = body.active;
    else errors.active = 'Invalid value';
  }
  if (isNew || (body.password !== undefined && body.password !== '')) {
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8) errors.password = 'Password must be at least 8 characters';
    else if (password.length > 128) errors.password = 'Password must be at most 128 characters';
    data.password = password;
  }

  return Object.keys(errors).length ? { errors } : { data };
}
