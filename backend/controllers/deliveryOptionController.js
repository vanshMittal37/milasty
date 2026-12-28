import { listDeliveryOptions, createDeliveryOption } from '../services/deliveryOptionService.js';

/**
 * GET /api/delivery-options
 */
export const getDeliveryOptions = async (req, res) => {
  try {
    const { options, migrationPending } = await listDeliveryOptions();
    return res.json({
      success: true,
      options,
      migrationPending,
    });
  } catch (error) {
    console.error('[DELIVERY OPTIONS] Fetch error:', error.message);
    return res.status(500).json({
      success: false,
      message: error.message || 'Error fetching delivery options',
    });
  }
};

/**
 * POST /api/delivery-options (Admin only)
 */
export const createDeliveryOptionHandler = async (req, res) => {
  try {
    const created = await createDeliveryOption(req.body?.name);
    return res.status(201).json({
      success: true,
      option: created,
      message: 'Delivery option created successfully.',
    });
  } catch (error) {
    console.error('[DELIVERY OPTIONS] Create error:', error.message);
    return res.status(error.status || 500).json({
      success: false,
      code: error.code || 'DELIVERY_OPTION_ERROR',
      message: error.message || 'Error creating delivery option',
    });
  }
};
