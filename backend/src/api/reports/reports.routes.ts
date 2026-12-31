import { Router } from 'express';
import { isAuthenticated } from '../../middleware/auth.middleware.js';
import { reportRateLimit } from '../../middleware/reportRateLimit.middleware.js';
import { createReport } from './reports.controller.js';

const router = Router();

/**
 * @route POST /api/v1/reports
 * @summary Report a photo, user or gallery
 * @access Private
 */
router.post('/', isAuthenticated, reportRateLimit, createReport);

export default router;
