import { Router } from 'express';
import { registerUser, loginUser, refreshToken, logoutUser, forgotPassword, resetPassword } from './auth.controller.js';
import { authRateLimit } from '../../middleware/authRateLimit.middleware.js';

const router = Router();

router.post('/register', authRateLimit('register'), registerUser);
router.post('/login', authRateLimit('login'), loginUser);
router.post('/refresh', authRateLimit('refresh'), refreshToken);
router.post('/logout', logoutUser);
router.post('/forgot-password', authRateLimit('forgot'), forgotPassword);
router.post('/reset-password', authRateLimit('reset'), resetPassword);

export default router;
