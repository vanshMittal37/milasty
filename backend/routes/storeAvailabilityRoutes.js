import express from 'express';
import {
  getPublicStoreAvailability,
  getAdminStoreAvailability,
  updateAdminStoreAvailability,
} from '../controllers/storeAvailabilityController.js';
import { protect, adminOnly } from '../middleware/authMiddleware.js';

export const publicStoreRouter = express.Router();
publicStoreRouter.get('/availability', getPublicStoreAvailability);

export const adminStoreRouter = express.Router();
adminStoreRouter.get('/availability', protect, adminOnly, getAdminStoreAvailability);
adminStoreRouter.patch('/availability', protect, adminOnly, updateAdminStoreAvailability);
