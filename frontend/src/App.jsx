import React, { useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, useLocation, Navigate, Outlet } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { WishlistProvider } from './context/WishlistContext';
import { CartProvider, useCart } from './context/CartContext';
import { ToastProvider } from './context/ToastContext';
import { CategoryProvider } from './context/CategoryContext';
import { DeliveryProvider } from './context/DeliveryContext';
import { StoreAvailabilityProvider } from './context/StoreAvailabilityContext';
import Navbar from './components/Navbar';
import Footer from './components/Footer';
import CartDrawer from './components/CartDrawer';

// Portfolio & Original Pages
import Home from './pages/Home';
import ProductDetail from './pages/ProductDetail';
import Nutrition from './pages/Nutrition';
import OurStory from './pages/OurStory';
import TestimonialsPage from './pages/TestimonialsPage';
import Contact from './pages/Contact';
import LegalPage from './pages/LegalPage';

// Customer E-commerce Pages
import Shop from './pages/Shop';
import CataloguePage from './pages/CataloguePage';
import ShopProductDetail from './pages/ShopProductDetail';
import CartPage from './pages/CartPage';
import WishlistPage from './pages/WishlistPage';
import CheckoutPage from './pages/CheckoutPage';
import OrderSuccessPage from './pages/OrderSuccessPage';
import LoginPage from './pages/LoginPage';
import RegisterPage from './pages/RegisterPage';
import ForgotPasswordPage from './pages/ForgotPasswordPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import LinkMobilePage from './pages/LinkMobilePage';
import AccountDashboard from './pages/AccountDashboard';
import OrderHistoryPage from './pages/OrderHistoryPage';
import CustomerOrderDetailPage from './pages/CustomerOrderDetailPage';
import OrderReviewPage from './pages/OrderReviewPage';
import CustomerInquiryList from './pages/CustomerInquiryList';
import CustomerInquiryDetail from './pages/CustomerInquiryDetail';

// Admin Panel Layout & Pages
import AdminLayout from './layouts/AdminLayout';
import AdminLoginPage from './pages/admin/AdminLoginPage';
import AdminDashboardMain from './pages/admin/AdminDashboardMain';
import AdminProductList from './pages/admin/AdminProductList';
import AdminProductForm from './pages/admin/AdminProductForm';
import AdminCategories from './pages/admin/AdminCategories';
import AdminDeliveryCharges from './pages/admin/AdminDeliveryCharges';
import AdminOrderList from './pages/admin/AdminOrderList';
import AdminCancellations from './pages/admin/AdminCancellations';
import AdminCustomerList from './pages/admin/AdminCustomerList';
import AdminCouponList from './pages/admin/AdminCouponList';
import AdminReviewList from './pages/admin/AdminReviewList';
import AdminInquiryList from './pages/admin/AdminInquiryList';
import AdminPrebookingList from './pages/admin/AdminPrebookingList';
import AdminQuizManagement from './pages/admin/AdminQuizManagement';
import AdminIngredients from './pages/admin/AdminIngredients';
import AdminProductDiscovery from './pages/admin/AdminProductDiscovery';
import AdminWhatsApp from './pages/admin/AdminWhatsApp';
import AdminStoreAvailability from './pages/admin/AdminStoreAvailability';

// Dedicated Customer Portal Layout
import CustomerLayout from './layouts/CustomerLayout';

import { CheckCircle2 } from 'lucide-react';
import EdgeSwipeHandler from './components/EdgeSwipeHandler';

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function ToastNotification() {
  const { toastMessage } = useCart();
  if (!toastMessage) return null;

  return (
    <div
      style={{
        position: 'fixed',
        bottom: '24px',
        left: '50%',
        transform: 'translateX(-50%)',
        backgroundColor: '#274C37',
        color: '#FDFBF7',
        padding: '0.75rem 1.5rem',
        borderRadius: '999px',
        boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
        zIndex: 300,
        display: 'flex',
        alignItems: 'center',
        gap: '0.5rem',
        fontSize: '0.9rem',
        fontWeight: '600',
      }}
      className="animate-slide-up"
    >
      <CheckCircle2 size={18} color="var(--accent-gold)" />
      <span>{toastMessage}</span>
    </div>
  );
}

const PAGE_BACKGROUNDS = {
  '/': '/images/about_background_image.jpeg',
  '/our-story': '/images/about_background_image.jpeg',
  '/about': '/images/about_background_image.jpeg',
  '/shop': '/images/about_background_image.jpeg',
  '/nutrition': '/images/nutrition_background_image.jpeg',
  '/contact': '/images/contact_background_image.jpeg',
  '/wishlist': '/images/wishlist_background_image.jpeg',
  '/checkout': '/images/about_background_image.jpeg',
  '/login': '/images/register_login_background_image.jpeg',
  '/register': '/images/register_login_background_image.jpeg',
  '/terms': '/images/about_background_image.jpeg',
  '/shipping': '/images/about_background_image.jpeg',
  '/refund': '/images/about_background_image.jpeg',
  '/privacy': '/images/about_background_image.jpeg',
};

function MainLayout() {
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      minHeight: '100vh',
      position: 'relative',
      backgroundColor: '#F5EBDD',
      backgroundImage: 'linear-gradient(rgba(247, 240, 229, 0.25), rgba(247, 240, 229, 0.25)), url(/images/about_background_image.jpeg)',
      backgroundSize: 'cover',
      backgroundPosition: 'center',
      backgroundAttachment: 'fixed',
      backgroundRepeat: 'no-repeat',
      color: '#2A170F',
    }}>
      <EdgeSwipeHandler />
      <Navbar />
      <main style={{ flexGrow: 1, position: 'relative', paddingTop: '135px' }}>
        <Outlet />
      </main>
      <Footer />
      <CartDrawer />
      <ToastNotification />
    </div>
  );
}

export default function App() {
  return (
    <Router>
      <ToastProvider>
        <AuthProvider>
          <WishlistProvider>
            <CartProvider>
              <CategoryProvider>
                <DeliveryProvider>
                  <StoreAvailabilityProvider>
                    <ScrollToTop />
                  <Routes>
                    {/* Admin Separate Portal */}
                    <Route path="/admin/login" element={<AdminLoginPage />} />
                    <Route path="/admin" element={<AdminLayout />}>
                      <Route path="dashboard" element={<AdminDashboardMain />} />
                      <Route path="products" element={<AdminProductList />} />
                      <Route path="products/add" element={<AdminProductForm />} />
                      <Route path="products/edit/:id" element={<AdminProductForm />} />
                      <Route path="categories" element={<AdminCategories />} />
                      <Route path="delivery-charges" element={<AdminDeliveryCharges />} />
                      <Route path="delivery-areas" element={<AdminDeliveryCharges />} />
                      <Route path="orders" element={<AdminOrderList />} />
                      <Route path="cancellations" element={<AdminCancellations />} />
                      <Route path="customers" element={<AdminCustomerList />} />
                      <Route path="inquiries" element={<AdminInquiryList />} />
                      <Route path="coupons" element={<AdminCouponList />} />
                      <Route path="reviews" element={<AdminReviewList />} />
                      <Route path="prebookings" element={<AdminPrebookingList />} />
                      <Route path="prebookings/add" element={<AdminProductForm />} />
                      <Route path="prebookings/edit/:id" element={<AdminProductForm />} />
                      <Route path="recommendation-quiz" element={<AdminQuizManagement />} />
                      <Route path="honest-ingredients" element={<AdminIngredients />} />
                      <Route path="product-discovery" element={<AdminProductDiscovery />} />
                      <Route path="whatsapp" element={<AdminWhatsApp />} />
                      <Route path="store-availability" element={<AdminStoreAvailability />} />
                    </Route>

                    {/* Customer Portal (Separate Shell, No Website Navbar) */}
                    <Route element={<CustomerLayout />}>
                      <Route path="/account" element={<AccountDashboard />} />
                      <Route path="/dashboard" element={<Navigate to="/account" replace />} />
                      <Route path="/account/orders" element={<OrderHistoryPage />} />
                      <Route path="/account/orders/:id" element={<CustomerOrderDetailPage />} />
                      <Route path="/account/orders/:orderId/review" element={<OrderReviewPage />} />
                      <Route path="/account/inquiries" element={<CustomerInquiryList />} />
                      <Route path="/account/inquiries/:id" element={<CustomerInquiryDetail />} />
                    </Route>

                    {/* Public Website & Store */}
                    <Route element={<MainLayout />}>
                      {/* Company Portfolio Pages */}
                      <Route path="/" element={<Home />} />
                      <Route path="/products" element={<Navigate to="/shop" replace />} />
                      <Route path="/product/:slug" element={<ProductDetail />} />
                      <Route path="/nutrition" element={<Nutrition />} />
                      <Route path="/our-story" element={<OurStory />} />
                      <Route path="/about" element={<Navigate to="/our-story" replace />} />
                      <Route path="/reviews" element={<TestimonialsPage />} />
                      <Route path="/testimonials" element={<TestimonialsPage />} />
                      <Route path="/contact" element={<Contact />} />
                      <Route path="/shipping" element={<LegalPage />} />
                      <Route path="/refund" element={<LegalPage />} />
                      <Route path="/privacy" element={<LegalPage />} />
                      <Route path="/terms" element={<LegalPage />} />

                      {/* Customer E-commerce System */}
                      <Route path="/catalogue" element={<Navigate to="/shop" replace />} />
                      <Route path="/shop" element={<Shop />} />
                      <Route path="/shop/product/:id" element={<ShopProductDetail />} />
                      <Route path="/cart" element={<CartPage />} />
                      <Route path="/wishlist" element={<WishlistPage />} />
                      <Route path="/checkout" element={<CheckoutPage />} />
                      <Route path="/order-success/:orderId" element={<OrderSuccessPage />} />
                      <Route path="/login" element={<LoginPage />} />
                      <Route path="/register" element={<RegisterPage />} />
                      <Route path="/link-mobile" element={<LinkMobilePage />} />
                      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                      <Route path="/reset-password" element={<ResetPasswordPage />} />
                    </Route>
                  </Routes>
                  </StoreAvailabilityProvider>
                </DeliveryProvider>
              </CategoryProvider>
            </CartProvider>
          </WishlistProvider>
        </AuthProvider>
      </ToastProvider>
    </Router>
  );
}

