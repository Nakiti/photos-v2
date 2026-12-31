import { Router } from 'express';
import { isAuthenticated } from '../../middleware/auth.middleware.js';
import { joinCodeRateLimit } from '../../middleware/joinCodeRateLimit.middleware.js';
import { joinByInvite, previewInvite } from './join.controller.js';

const router = Router();

// The limiter counts per user, so it must come after authentication.

// POST /api/v1/join/preview
router.post('/preview', isAuthenticated, joinCodeRateLimit, previewInvite);

// POST /api/v1/join
router.post('/', isAuthenticated, joinCodeRateLimit, joinByInvite);

export default router;
