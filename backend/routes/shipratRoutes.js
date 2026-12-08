import express from 'express';
import {
  getShiprathRates,
  checkShiprathConnection,
  adminTestRate,
  bookShipmentForOrder,
  getAdminOrderCourierRates,
  linkManualShipmentForOrder,
  trackShipment,
  trackOrderShipment,
  diagnoseCredentials,
  handleShipmentWebhook,
  sweepShippedOrders,
  createPickupForOrder,
  retryLabelGeneration,
  getShippingSlip,
  resetShipmentToProcessing,
} from '../controllers/shipratController.js';
import { protect, adminOnly, optionalProtect } from '../middleware/authMiddleware.js';
import { requestCancellation } from '../controllers/cancellationController.js';

const router = express.Router();

// ─── Public / Checkout Endpoints ─────────────────────────────────────────────

// Dynamic live rate calculation (used by Checkout & Cart)
router.post('/rates', optionalProtect, getShiprathRates);

// Public webhook endpoint for courier / Shiprath real-time status callbacks
router.post('/webhook', handleShipmentWebhook);

// Raw live track by AWB (returns unfiltered Shiprath data — admin only)
router.get('/track/:awb', protect, adminOnly, trackShipment);

// Track by order ID or order number
router.get('/order/:orderId/tracking', optionalProtect, trackOrderShipment);

// Order cancellation with MILASTY business rules (0-3h 100%, 3-6h 50%, >6h disabled)
router.post('/order/:id/cancel', protect, requestCancellation);

// ─── Admin Endpoints ─────────────────────────────────────────────────────────

// Connection status & warehouse settings check
router.get('/connection-status', protect, adminOnly, checkShiprathConnection);

// Admin-only rate calculation test (without creating shipment)
router.post('/test-rate', protect, adminOnly, adminTestRate);

// Manual shipment creation & courier rate lookup
router.post('/order/:id/courier-rates', protect, adminOnly, getAdminOrderCourierRates);
router.post('/order/:id/link-manual-shipment', protect, adminOnly, linkManualShipmentForOrder);
router.post('/book', protect, adminOnly, bookShipmentForOrder);

// ─── Post-Shipment Fulfillment: Pickup & Shipping Slip Endpoints ─────────────
// Manual courier pickup creation
router.post('/order/:id/pickup', protect, adminOnly, createPickupForOrder);

// Retry shipping label generation
router.post('/order/:id/retry-label', protect, adminOnly, retryLabelGeneration);

// Direct shipping slip download / view
router.get('/order/:id/shipping-label', protect, adminOnly, getShippingSlip);

// Reset Shipment Fulfillment to Processing (Admin only)
router.post('/order/:id/reset-shipment', protect, adminOnly, resetShipmentToProcessing);

// Admin manual trigger to sweep & sync all active shipped orders with carrier tracking
router.post('/sync-active', protect, adminOnly, async (req, res) => {
  try {
    await sweepShippedOrders();
    res.json({ success: true, message: 'Active shipped orders tracking sync completed.' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ─── Diagnostic (PUBLIC — NO AUTH) ───────────────────────────────────────────
// Safe: does NOT expose secrets, does NOT create shipments
// Used to diagnose Railway env var issues
// Admin only: the report includes the Shiprath customer ID and credential shape details
router.get('/diagnose-credentials', protect, adminOnly, diagnoseCredentials);

export default router;

