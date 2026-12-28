import express from 'express';
import { getDeliveryOptions, createDeliveryOptionHandler } from '../controllers/deliveryOptionController.js';
import { protect, adminOnly } from '../middleware/authMiddleware.js';

const router = express.Router();

router.get('/', getDeliveryOptions);
router.post('/', protect, adminOnly, createDeliveryOptionHandler);

export default router;
