// src/api/users/user.routes.ts
import { Router } from 'express';
import { isAuthenticated } from '../../middleware/auth.middleware.js';
import { authRateLimit } from '../../middleware/authRateLimit.middleware.js';
import { addDeviceToken, deleteMyAccount, removeDeviceToken, getMyProfile, requestAvatarUpload, updateMyProfile, searchUsers } from './users.controller.js';
import { blockUser, getMyBlocks, unblockUser } from './blocks/blocks.controller.js';

const router = Router();

/**
 * @route GET /api/v1/users/search
 * @summary Search for users by name or handle
 * @query search - Search term (matches name or handle, case-insensitive)
 * @query limit - Maximum number of results (default: 20, max: 100)
 * @query offset - Pagination offset (default: 0)
 * @access Private
 */
router.get('/search', isAuthenticated, searchUsers);

/**
 * @route GET /api/v1/users/me
 * @summary Get the current authenticated user's profile
 * @access Private
 */
router.get('/me', isAuthenticated, getMyProfile);

/**
 * @route PUT /api/v1/users/me
 * @summary Update the current authenticated user's profile
 * @access Private
 */
router.put('/me', isAuthenticated, updateMyProfile);

/**
 * @route DELETE /api/v1/users/me
 * @summary Permanently delete the current authenticated user's account
 * @body password - The user's current password
 * @access Private
 */
router.delete('/me', isAuthenticated, authRateLimit('delete-account'), deleteMyAccount);

/**
 * @route POST /api/v1/users/me/devices
 * @summary Register a device token for push notifications
 * @access Private
 */
router.post('/me/devices', isAuthenticated, addDeviceToken);

/**
 * @route DELETE /api/v1/users/me/devices
 * @summary Unregister a device token (logout or pause notifications)
 * @access Private
 */
router.delete('/me/devices', isAuthenticated, removeDeviceToken);

/**
 * @route POST /api/v1/users/me/avatar/presign
 * @summary Request presigned url
 * @access Private
 */
router.post('/me/avatar/presign', isAuthenticated, requestAvatarUpload)

/**
 * @route GET /api/v1/users/me/blocks
 * @summary List the users the current user has blocked
 * @access Private
 */
router.get('/me/blocks', isAuthenticated, getMyBlocks);

/**
 * @route POST /api/v1/users/:userId/block
 * @summary Block a user
 * @access Private
 */
router.post('/:userId/block', isAuthenticated, blockUser);

/**
 * @route DELETE /api/v1/users/:userId/block
 * @summary Unblock a user
 * @access Private
 */
router.delete('/:userId/block', isAuthenticated, unblockUser);

export default router;



