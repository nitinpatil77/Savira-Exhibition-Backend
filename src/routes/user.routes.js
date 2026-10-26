import { Router } from 'express';
import { createUser, listTeam, listUsers, updateUser } from '../controllers/user.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = Router();

// Any logged-in user: active team members, for "assigned to" filters and pickers
router.get('/team', requireAuth, listTeam);

// Admins only
router.use(requireAuth, requireRole('admin'));
router.get('/', listUsers);
router.post('/', createUser);
router.put('/:id', updateUser);

export default router;
