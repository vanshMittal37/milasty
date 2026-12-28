import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';

import productRoutes from './routes/productRoutes.js';
import orderRoutes from './routes/orderRoutes.js';
import reviewRoutes from './routes/reviewRoutes.js';
import authRoutes from './routes/authRoutes.js';
import categoryRoutes from './routes/categoryRoutes.js';
import homeCmsRoutes from './routes/homeCmsRoutes.js';
import wishlistRoutes from './routes/wishlistRoutes.js';
import cartRoutes from './routes/cartRoutes.js';
import couponRoutes from './routes/couponRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import { handleRazorpayWebhook } from './controllers/paymentController.js';
import userRoutes from './routes/userRoutes.js';
import uploadRoutes from './routes/uploadRoutes.js';
import deliveryAreaRoutes from './routes/deliveryAreaRoutes.js';
import deliveryChargeRoutes from './routes/deliveryChargeRoutes.js';
import inquiryRoutes from './routes/inquiryRoutes.js';
import prebookingRoutes from './routes/prebookingRoutes.js';
import quizRoutes from './routes/quizRoutes.js';
import snackFinderRoutes from './routes/snackFinderRoutes.js';
import ingredientRoutes from './routes/ingredientRoutes.js';
import productDiscoveryRoutes from './routes/productDiscoveryRoutes.js';
import shipratRoutes from './routes/shipratRoutes.js';
import cancellationRoutes from './routes/cancellationRoutes.js';
import adminWhatsAppRoutes from './routes/adminWhatsAppRoutes.js';
import { publicStoreRouter, adminStoreRouter } from './routes/storeAvailabilityRoutes.js';
import deliveryOptionRoutes from './routes/deliveryOptionRoutes.js';
import { supabase } from './config/supabase.js';
import { sweepConfirmedOrders } from './controllers/orderController.js';
import { sweepShippedOrders } from './controllers/shipratController.js';
import { reconcilePendingPaymentSessions } from './services/paymentReconciliationService.js';
import { initializeWhatsApp } from './services/whatsappService.js';
import { recoverPendingJobs } from './services/notificationQueue.js';

dotenv.config();

// ─── Startup: Ensure users.cart column exists ─────────────────────────────
async function ensureCartColumn() {
  try {
    // Try selecting cart from one row to verify column exists
    const { data, error } = await supabase
      .from('users')
      .select('id, cart')
      .limit(1);

    if (error) {
      const msg = error.message || '';
      if (msg.includes('cart') || msg.includes('column') || msg.includes('does not exist')) {
        console.error('[STARTUP] ❌ users.cart column is MISSING in Supabase!');
        console.error('[STARTUP] Please run this SQL in Supabase SQL Editor:');
        console.error('  ALTER TABLE public.users ADD COLUMN IF NOT EXISTS cart JSONB DEFAULT \'[]\';');
      } else {
        console.error('[STARTUP] Supabase users table check error:', msg);
      }
    } else {
      const sampleCart = data?.[0]?.cart;
      console.log(`[STARTUP] ✅ users.cart column exists. Sample value type: ${typeof sampleCart} (value: ${JSON.stringify(sampleCart)})`);
    }
  } catch (e) {
    console.error('[STARTUP] Exception checking cart column:', e.message);
  }
}

const app = express();
const PORT = process.env.PORT || 5000;

// Standard CORS Package Integration
app.use(cors({
  origin: true, // Echo request origin (allows https://milasty.vercel.app, localhost, etc.)
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin'],
}));

// Fallback Explicit CORS Headers for all requests & preflights
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With, Accept, Origin');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  next();
});

// Raw body parser for Razorpay webhooks (must come BEFORE express.json)
// Razorpay signature verification requires the raw unparsed request body
app.use(['/api/payments/webhook', '/webhook/razorpay'], express.raw({ type: 'application/json' }));

// Increased Body Parser Limit for high-resolution base64 photo uploads
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/home-cms', homeCmsRoutes);
app.use('/api/wishlist', wishlistRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/coupons', couponRoutes);
app.use('/api/payments', paymentRoutes);
app.post('/webhook/razorpay', handleRazorpayWebhook);
app.use('/api/admin/cancellations', cancellationRoutes); // before /api/admin so userRoutes can't shadow it
app.use('/api/admin/whatsapp', adminWhatsAppRoutes); // WhatsApp singleton management
app.use('/api/admin/store', adminStoreRouter); // Store availability / pause mode (before /api/admin)
app.use('/api/store', publicStoreRouter); // Public store availability endpoint
app.use('/api/admin', userRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/delivery-charges', deliveryChargeRoutes);
app.use('/api/delivery-areas', deliveryChargeRoutes);
app.use('/api/delivery-options', deliveryOptionRoutes);
app.use('/api/inquiries', inquiryRoutes);
app.use('/api/prebookings', prebookingRoutes);
app.use('/api/quiz', quizRoutes);
app.use('/api/snack-finder', snackFinderRoutes);
app.use('/api/product-discovery', productDiscoveryRoutes);
app.use('/api/ingredients', ingredientRoutes);
app.use('/api/shipping', shipratRoutes);
app.use('/api/shiprat', shipratRoutes);
app.use('/api', reviewRoutes);

// Health Check Endpoint
app.get('/api/health', (req, res) => {
  res.json({
    success: true,
    message: 'MILASTY API is running',
    environment: process.env.NODE_ENV || 'development',
    timestamp: new Date().toISOString(),
  });
});

// Centralized Error Handling Middleware (Preserves CORS headers on errors)
app.use((err, req, res, next) => {
  console.error('API Error:', err);
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Credentials', 'true');

  if (err.type === 'entity.too.large') {
    return res.status(413).json({
      success: false,
      message: 'Uploaded image file size is too large. Please upload an image under 20MB.',
    });
  }

  res.status(err.status || err.statusCode || 500).json({
    success: false,
    message: err.message || 'Internal Server Error',
  });
});

// Start Server
app.listen(PORT, async () => {
  console.log(`🚀 MILASTY API Server running on port ${PORT}`);
  // Check cart column on startup
  await ensureCartColumn();
  // Sweep confirmed orders older than 3 hours on startup
  await sweepConfirmedOrders();
  // Sweep active shipped orders to automatically track and advance to out_for_delivery / delivered
  await sweepShippedOrders();
  // Auto-reconciliation remains disabled until ENABLE_PAYMENT_RECONCILIATION=true is set after live payment verification
  if (process.env.ENABLE_PAYMENT_RECONCILIATION === 'true') {
    await reconcilePendingPaymentSessions();
    setInterval(() => reconcilePendingPaymentSessions(), 3 * 60 * 1000);
  } else {
    console.log('[STARTUP] ⏸️ Payment auto-reconciliation paused (set ENABLE_PAYMENT_RECONCILIATION=true after live verification).');
  }
  // Initialize WhatsApp Baileys singleton service & recover pending jobs
  try {
    await initializeWhatsApp();
    await recoverPendingJobs();
  } catch (waErr) {
    console.warn('[STARTUP] WhatsApp initialization notice:', waErr.message);
  }
  // Schedule order & shipment sweeps every 5 minutes
  setInterval(sweepConfirmedOrders, 5 * 60 * 1000);
  setInterval(sweepShippedOrders, 5 * 60 * 1000);
});
