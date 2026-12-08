import express from 'express';
import {
  createOrder,
  getMyOrders,
  getOrderById,
  cancelOrder,
  getAllOrders,
  updateOrderStatus,
  getAdminAnalytics,
} from '../controllers/orderController.js';
import {
  bookShipmentForOrder,
  getShipmentPreview,
  getAdminOrderCourierRates,
  linkManualShipmentForOrder,
  createPickupForOrder,
  retryLabelGeneration,
  getShippingSlip,
  resetShipmentToProcessing,
} from '../controllers/shipratController.js';
import { getCancellationQuote } from '../controllers/cancellationController.js';
import { protect, adminOnly, optionalProtect } from '../middleware/authMiddleware.js';

const router = express.Router();

// Public & Customer Routes
router.post('/', optionalProtect, createOrder);
router.get('/my-orders', protect, getMyOrders);
router.get('/detail/:identifier', protect, getOrderById);
router.get('/:id/cancellation-quote', protect, getCancellationQuote);
router.put('/:id/cancel', protect, cancelOrder);

// Admin Protected Routes
router.get('/admin/analytics', protect, adminOnly, getAdminAnalytics);
router.get('/admin/all', protect, adminOnly, getAllOrders);
router.put('/admin/:id/status', protect, adminOnly, updateOrderStatus);
// Admin: Create Shipment (shipments are never created automatically at checkout)
router.get('/admin/:id/shipment-preview', protect, adminOnly, getShipmentPreview);
router.post('/admin/:id/courier-rates', protect, adminOnly, getAdminOrderCourierRates);
router.post('/admin/:id/link-manual-shipment', protect, adminOnly, linkManualShipmentForOrder);
router.post('/admin/:id/book-shipment', protect, adminOnly, bookShipmentForOrder);
router.post('/admin/:id/retry-shipment', protect, adminOnly, bookShipmentForOrder);
// Admin: Pickup & Shipping Slip
router.post('/admin/:id/create-pickup', protect, adminOnly, createPickupForOrder);
router.post('/admin/:id/retry-label', protect, adminOnly, retryLabelGeneration);
router.get('/admin/:id/shipping-label', protect, adminOnly, getShippingSlip);
router.post('/admin/:id/reset-shipment', protect, adminOnly, resetShipmentToProcessing);

export default router;

