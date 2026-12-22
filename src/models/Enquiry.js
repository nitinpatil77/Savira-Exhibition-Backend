import mongoose from 'mongoose';
import {
  PRODUCTS,
  DEMO_TIMELINES,
  STATUSES,
  EMAIL_STATUSES,
  PRIORITIES,
  LEAD_SOURCES,
  FOLLOW_UP_TYPES,
} from '../utils/constants.js';

// One entry in a lead's history: a follow-up logged by a team member, or an automatic
// record of a status / priority / assignment / contact details change.
const activitySchema = new mongoose.Schema({
  kind: { type: String, enum: ['follow_up', 'status', 'priority', 'assignment', 'contact'], required: true },
  type: { type: String, enum: ['', ...FOLLOW_UP_TYPES], default: '' }, // follow-ups only
  text: { type: String, trim: true, maxlength: 2000, default: '' },
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
  byName: { type: String, default: '' },
  at: { type: Date, default: Date.now },
});

// One record per visitor/lead: submitted by the visitor (QR form) or added by the team
// (business card scan / manual entry). Required fields per source are enforced in validators.js.
const enquirySchema = new mongoose.Schema(
  {
    enquiryId: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, trim: true, lowercase: true, maxlength: 254, default: '' },
    contactNumber: { type: String, trim: true, maxlength: 20, default: '' },
    alternateNumber: { type: String, trim: true, maxlength: 20, default: '' },
    designation: { type: String, trim: true, maxlength: 100, default: '' },
    companyName: { type: String, trim: true, maxlength: 150, default: '' },
    companyLocation: { type: String, trim: true, maxlength: 150, default: '' },
    address: { type: String, trim: true, maxlength: 400, default: '' },
    website: { type: String, trim: true, maxlength: 200, default: '' },
    interestedProducts: { type: [{ type: String, enum: PRODUCTS }], default: [] },
    otherProduct: { type: String, trim: true, maxlength: 150, default: '' },
    interestedInDemo: { type: Boolean, default: false },
    demoTimeline: { type: String, enum: ['', ...DEMO_TIMELINES], default: '' },
    additionalMessage: { type: String, trim: true, maxlength: 2000, default: '' },
    status: { type: String, enum: STATUSES, default: 'New' },
    // '' = not prioritised yet (visitor-form enquiries start here)
    priority: { type: String, enum: ['', ...PRIORITIES], default: '' },
    source: { type: String, enum: Object.keys(LEAD_SOURCES), default: 'visitor' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
    createdByName: { type: String, trim: true, default: '' },
    // Team member responsible for following up and converting this lead
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    assignedToName: { type: String, trim: true, default: '' },
    assignedAt: { type: Date, default: null },
    // Follow-up tracking
    nextFollowUpAt: { type: Date, default: null },
    lastFollowUpAt: { type: Date, default: null },
    followUpCount: { type: Number, default: 0 },
    convertedAt: { type: Date, default: null },
    activities: { type: [activitySchema], default: [] },
    // File name of the business card photo inside the card image folder
    cardImage: { type: String, default: '' },
    emailStatus: { type: String, enum: EMAIL_STATUSES, default: 'pending' },
    submissionKey: { type: String },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.submissionKey;
        delete ret.__v;
        // Expose only whether a card photo exists; it is served by an authenticated endpoint.
        ret.hasCardImage = Boolean(ret.cardImage);
        delete ret.cardImage;
        return ret;
      },
    },
  },
);

enquirySchema.index({ createdAt: -1 });
enquirySchema.index({ status: 1, createdAt: -1 });
enquirySchema.index({ priority: 1, createdAt: -1 });
enquirySchema.index({ source: 1, createdAt: -1 });
enquirySchema.index({ createdBy: 1, createdAt: -1 });
enquirySchema.index({ assignedTo: 1, createdAt: -1 });
enquirySchema.index({ nextFollowUpAt: 1 });
enquirySchema.index({ interestedInDemo: 1, createdAt: -1 });
enquirySchema.index({ interestedProducts: 1, createdAt: -1 });
enquirySchema.index({ email: 1, createdAt: -1 });
enquirySchema.index({ companyName: 1 });
enquirySchema.index({ name: 1 });
enquirySchema.index({ contactNumber: 1 });
enquirySchema.index(
  { submissionKey: 1 },
  { unique: true, partialFilterExpression: { submissionKey: { $type: 'string' } } },
);

export default mongoose.model('Enquiry', enquirySchema);
