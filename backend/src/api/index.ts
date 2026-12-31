import { Router } from 'express';
import authRoutes from './auth/auth.routes.js';
import userRoutes from './users/user.routes.js';
import galleriesRoutes from './galleries/galleries.routes.js';
import groupsRoutes from './groups/groups.routes.js';
import joinRoutes from './join/join.routes.js';
import notificationsRoutes from './notifications/notifications.routes.js';
import reportsRoutes from './reports/reports.routes.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/users', userRoutes);
router.use('/galleries', galleriesRoutes);
router.use('/communities', groupsRoutes);
router.use('/join', joinRoutes);
router.use('/notifications', notificationsRoutes);
router.use('/reports', reportsRoutes);

export default router;
