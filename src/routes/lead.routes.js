import express, { Router } from 'express';
import { createLead, getScanMode, scanCard } from '../controllers/lead.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { scanLimiter } from '../middleware/rateLimiters.js';

const router = Router();

// Any logged-in user (admin or staff)
router.use(requireAuth);
router.get('/scan-mode', getScanMode);
// The app resizes photos before upload (~200-500 KB); 8 MB allows an original photo too.
router.post('/scan', scanLimiter, express.raw({ type: ['image/*', 'application/octet-stream'], limit: '8mb' }), scanCard);
router.post('/', createLead);

export default router;
