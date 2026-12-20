import {
  DEFAULT_PAUSE_MESSAGE,
  MAX_PAUSE_MESSAGE_LENGTH,
  getStoreAvailability,
  updateStoreAvailability,
  validateAvailabilityUpdate,
} from '../services/storeAvailabilityService.js';

/**
 * GET /api/store/availability (Public)
 * Returns only customer-facing fields — never admin metadata or internal identifiers.
 */
export const getPublicStoreAvailability = async (req, res) => {
  try {
    const state = await getStoreAvailability();
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.json({
      success: true,
      ordersPaused: Boolean(state.ordersPaused),
      pauseMessage: state.pauseMessage,
    });
  } catch (error) {
    console.error('[STORE AVAILABILITY] Public fetch error:', error.message);
    return res.status(503).json({
      success: false,
      code: 'STORE_AVAILABILITY_UNAVAILABLE',
      message: 'Unable to confirm store availability right now.',
    });
  }
};

/**
 * GET /api/admin/store/availability (Admin only)
 */
export const getAdminStoreAvailability = async (req, res) => {
  try {
    const state = await getStoreAvailability();
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.json({
      success: true,
      ordersPaused: Boolean(state.ordersPaused),
      pauseMessage: state.pauseMessage,
      updatedAt: state.updatedAt,
      updatedBy: state.updatedBy,
      defaultMessage: DEFAULT_PAUSE_MESSAGE,
      maxMessageLength: MAX_PAUSE_MESSAGE_LENGTH,
      migrationPending: Boolean(state.migrationPending),
    });
  } catch (error) {
    console.error('[STORE AVAILABILITY] Admin fetch error:', error.message);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to load store availability settings.',
    });
  }
};

/**
 * PATCH /api/admin/store/availability (Admin only)
 */
export const updateAdminStoreAvailability = async (req, res) => {
  try {
    const validation = validateAvailabilityUpdate(req.body || {});
    if (!validation.valid) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_AVAILABILITY_SETTINGS',
        message: validation.message,
      });
    }

    const adminIdentifier = req.user?.email || req.user?.name || req.user?.id || req.user?._id || 'admin';
    const updated = await updateStoreAvailability({
      ordersPaused: validation.ordersPaused,
      pauseMessage: validation.pauseMessage,
      updatedBy: adminIdentifier,
    });

    console.log(`[STORE AVAILABILITY] Updated by ${adminIdentifier}: ordersPaused=${updated.ordersPaused}`);

    return res.json({
      success: true,
      message: updated.ordersPaused
        ? 'Store paused. New orders and checkout are now restricted.'
        : 'Store resumed. Customers can place new orders again.',
      ...updated,
    });
  } catch (error) {
    console.error('[STORE AVAILABILITY] Admin update error:', error.message);
    return res.status(error.status || 500).json({
      success: false,
      code: error.code || 'STORE_AVAILABILITY_UPDATE_FAILED',
      message: error.message || 'Failed to update store availability settings.',
    });
  }
};
