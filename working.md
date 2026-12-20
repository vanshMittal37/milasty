# MILASTY Implementation Notes (`working.md`)

## Store Pause Mode (Admin-Controlled Order Availability)

### Purpose
Allows the store owner to temporarily pause new orders (prepaid & COD) from **Admin → Settings → Store Availability** while keeping browsing, cart management, customer accounts, order tracking, Razorpay webhooks, payment verification/recovery, reconciliation, Shiprath fulfillment, and WhatsApp notifications fully operational.

### Database (`backend/scripts/39_store_availability_settings.sql`)
- Singleton table `public.store_availability_settings` (`id = 1`, `orders_paused BOOLEAN DEFAULT false`, `pause_message TEXT CHECK (char_length <= 300)`, `updated_at TIMESTAMPTZ`, `updated_by TEXT`).
- RLS enabled; direct access revoked from `PUBLIC`, `anon`, and `authenticated`; `SELECT, INSERT, UPDATE` granted only to `service_role`.
- Safe to execute multiple times (`BEGIN ... COMMIT`, idempotent DDL, `ON CONFLICT (id) DO NOTHING`).

### Backend
- `backend/services/storeAvailabilityService.js`:
  - `sanitizePauseMessage`, `validateAvailabilityUpdate`, `getStoreAvailability`, `checkOrderAcceptance`, `updateStoreAvailability`.
  - Queries Supabase directly on every checkout/payment initiation (zero stale cache bypass).
  - Returns `409 STORE_ORDERS_PAUSED` when paused; fails closed (`503 STORE_AVAILABILITY_UNAVAILABLE`) on unexpected DB errors.
  - Defaults to accepting orders only if Migration 39 table does not exist yet (`PGRST205` / `42P01`).
- `backend/controllers/storeAvailabilityController.js` & `backend/routes/storeAvailabilityRoutes.js`:
  - `GET /api/store/availability` (public, returns only `ordersPaused` & `pauseMessage`, `Cache-Control: no-store`).
  - `GET /api/admin/store/availability` & `PATCH /api/admin/store/availability` (`protect`, `adminOnly`).
- Wired strictly on new-order entry points:
  - `POST /api/orders` (`orderController.js` `createOrder`)
  - `POST /api/payments/create-session` & `POST /api/payments/create` (`paymentController.js` `createPaymentSession`)
- **Never** blocks `verifyRazorpayPayment`, `handleRazorpayWebhook`, `getPaymentSessionStatus`, `reconcilePendingPaymentSessions`, `finalizeOrderFromPayment`, or existing order/shipping/refund flows.

### Frontend
- `frontend/src/context/StoreAvailabilityContext.jsx`: loads on startup, polls every 25s (single interval, deduplicated in-flight), refreshes on tab focus/visibility, exposes `applyServerAvailability`.
- `frontend/src/components/Navbar.jsx`: replaces the existing `.announcement-bar` marquee with plain-text `pauseMessage` while paused; automatically restores original `promos` when resumed (never deletes or modifies promos).
- `frontend/src/components/CartDrawer.jsx` & `frontend/src/pages/CartPage.jsx`: preserve cart items, display themed pause notice card, disable checkout CTA labeled `"Orders Temporarily Paused"`.
- `frontend/src/pages/CheckoutPage.jsx`: rechecks availability on mount and before creating a Razorpay session; blocks direct URL access with dedicated notice + `"Continue Shopping"` button; handles `409 STORE_ORDERS_PAUSED` and unconfirmed API errors safely.
- `frontend/src/pages/admin/AdminStoreAvailability.jsx` & `frontend/src/layouts/AdminLayout.jsx`: premium Settings → Store Availability page with ON/OFF toggle, confirmation dialog, 300-char plain-text message editor, live strip preview, status badge, and last-updated info.

---

## Admin Category Drag-and-Drop Reordering
- `backend/controllers/categoryController.js`:
  - `getCategories` now orders by `display_order` ASC (nulls last), then `created_at` ASC.
  - Added `reorderCategories` (`PUT /api/categories/admin/reorder`).
- `backend/routes/categoryRoutes.js`: mounted `PUT /api/categories/admin/reorder` (`protect`, `adminOnly`) before `/:id`.
- `frontend/src/pages/admin/AdminCategories.jsx`: added drag-and-drop handle (`GripVertical`), HTML5 drag/drop, touch dragging, `↑`/`↓` arrow buttons, optimistic reordering with rollback on error, and automatic `CategoryContext` refresh. No additional SQL migration required (`categories.display_order` already exists).
