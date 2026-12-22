import { Router } from 'express';
import {
  createEnquiry,
  listEnquiries,
  exportEnquiries,
  getEnquiry,
  updateEnquiry,
  updateContact,
  addFollowUp,
  assignEnquiries,
} from '../controllers/enquiry.controller.js';
import { getCardImage } from '../controllers/lead.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { enquiryLimiter } from '../middleware/rateLimiters.js';

const router = Router();

// Public: visitor submission
router.post('/', enquiryLimiter, createEnquiry);

// Logged-in users (admin or staff)
router.get('/', requireAuth, listEnquiries);
router.get('/export', requireAuth, exportEnquiries);
// Admins assign leads to team members (before '/:id' so "assign" is not read as an id)
router.put('/assign', requireAuth, requireRole('admin'), assignEnquiries);
router.get('/:id', requireAuth, getEnquiry);
router.get('/:id/card', requireAuth, getCardImage);
router.put('/:id', requireAuth, updateEnquiry);
// Admins: any enquiry; staff: the ones they added or were assigned (enforced in the controller)
router.put('/:id/contact', requireAuth, updateContact);
router.post('/:id/follow-ups', requireAuth, addFollowUp);

export default router;
