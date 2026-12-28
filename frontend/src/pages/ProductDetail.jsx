import React, { useState, useEffect, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { ShoppingBag, Star, Heart, ChevronRight, ChevronLeft, CheckCircle2, XCircle, ShieldCheck, Truck, AlertTriangle, Plus, Minus, Info, MapPin, Save, FileText, ExternalLink, X, Package } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useWishlist } from '../context/WishlistContext';
import { useDelivery } from '../context/DeliveryContext';
import { useAuth } from '../context/AuthContext';
import api from '../api/axios';
import { initialProducts } from '../data/seedData';
import ProductCard from '../components/ProductCard';
import PriceDisplay from '../components/PriceDisplay';
import AuthPromptModal from '../components/AuthPromptModal';
import AllIndiaDeliveryBadge from '../components/common/AllIndiaDeliveryBadge';
import ProductSeo from '../components/ProductSeo';

export default function ProductDetail() {
  const { slug, id } = useParams();
  const identifier = slug || id;

  const { addToCart, showToast } = useCart();
  const { toggleWishlist, isInWishlist } = useWishlist();
  const { deliveryInfo, checkPincode, clearDeliveryInfo } = useDelivery();
  const { user, isAuthenticated, addAddress } = useAuth();

  const [product, setProduct] = useState(null);
  const [selectedVariantIndex, setSelectedVariantIndex] = useState(0);
  const [quantity, setQuantity] = useState(1);
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [btnText, setBtnText] = useState('Add to Cart');
  const [relatedProducts, setRelatedProducts] = useState([]);
  const [activeTab, setActiveTab] = useState('nutrition');
  const [reviewsData, setReviewsData] = useState({ averageRating: 0, totalReviews: 0, ratingDistribution: {}, reviews: [] });
  const [selectedModalImage, setSelectedModalImage] = useState(null);
  const [isLightboxOpen, setIsLightboxOpen] = useState(false);
  const [customizationNote, setCustomizationNote] = useState('');
  const touchStartX = useRef(null);
  const touchEndX = useRef(null);

  const fetchProductReviews = async (targetId) => {
    try {
      const res = await api.get(`/reviews/product/${targetId}`);
      if (res.data && typeof res.data === 'object') {
        const reviewsArr = Array.isArray(res.data.reviews)
          ? res.data.reviews
          : (Array.isArray(res.data) ? res.data : []);

        const count = reviewsArr.length;
        const avg = count > 0
          ? (reviewsArr.reduce((sum, r) => sum + Number(r.rating || 5), 0) / count).toFixed(1)
          : 0;

        const dist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
        reviewsArr.forEach((r) => {
          const rnum = Math.round(Number(r.rating || 5));
          if (dist[rnum] !== undefined) dist[rnum] += 1;
        });

        setReviewsData({
          averageRating: Number(res.data.averageRating || avg),
          totalReviews: Number(res.data.totalReviews !== undefined ? res.data.totalReviews : count),
          ratingDistribution: res.data.ratingDistribution || dist,
          reviews: reviewsArr,
        });
      }
    } catch (e) {
      console.warn('Error fetching product reviews:', e.message);
    }
  };

  const [inputPincode, setInputPincode] = useState('');
  const [checkingPincode, setCheckingPincode] = useState(false);
  const [pincodeError, setPincodeError] = useState('');
  const [isChangingPin, setIsChangingPin] = useState(false);
  const [savingAddress, setSavingAddress] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);

  useEffect(() => {
    if (identifier) {
      fetchProduct();
    }
  }, [identifier]);

  // Keyboard navigation for Lightbox — MUST be declared before any early returns
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (!isLightboxOpen) return;
      if (e.key === 'Escape') setIsLightboxOpen(false);
      if (e.key === 'ArrowRight') setSelectedImageIndex((prev) => prev + 1);
      if (e.key === 'ArrowLeft') setSelectedImageIndex((prev) => (prev > 0 ? prev - 1 : 0));
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isLightboxOpen]);

  const totalReviewsCount = Number(
    (reviewsData && reviewsData.totalReviews !== undefined && reviewsData.totalReviews !== null)
      ? reviewsData.totalReviews
      : (Array.isArray(reviewsData?.reviews) ? reviewsData.reviews.length : (product?.reviewCount || 0))
  ) || 0;
  const hasReviews = totalReviewsCount > 0;

  useEffect(() => {
    if (activeTab === 'reviews' && !hasReviews) {
      setActiveTab('nutrition');
    }
  }, [activeTab, hasReviews]);

  const fetchProduct = async () => {
    setLoading(true);
    try {
      const res = await api.get(`/products/${identifier}`);
      if (res.data) {
        setProduct(res.data);
        setSelectedImageIndex(0);

        if (res.data.variants && res.data.variants.length > 0) {
          const isProdAvail = res.data.isAvailable !== false && res.data.is_available !== false && res.data.inStock !== false;
          const availIdx = res.data.variants.findIndex((v) =>
            v.effectiveAvailable !== undefined
              ? Boolean(v.effectiveAvailable)
              : (isProdAvail && v.isAvailable !== false && v.is_available !== false && v.in_stock !== false)
          );
          setSelectedVariantIndex(availIdx >= 0 ? availIdx : 0);
        }
        fetchRelated(res.data.category, res.data._id || res.data.slug);
        fetchProductReviews(res.data._id || res.data.id || res.data.slug);
      }
    } catch (err) {
      const found = initialProducts.find((p) => p.slug === identifier || p._id === identifier);
      if (found) {
        setProduct(found);
        setSelectedImageIndex(0);
        const allFiltered = initialProducts.filter((p) => p.slug !== identifier && p._id !== identifier);
        const sameCategory = allFiltered.filter(p => p.category === found.category);
        setRelatedProducts(sameCategory.length > 0 ? sameCategory : allFiltered);
        fetchProductReviews(found._id || found.id || found.slug || identifier);
      }
    } finally {
      setLoading(false);
    }
  };

  const fetchRelated = async (category, currentId) => {
    try {
      const res = await api.get('/products?limit=100');
      if (res.data && res.data.products && res.data.products.length > 0) {
        const allFiltered = res.data.products.filter((p) => p.slug !== currentId && p._id !== currentId);
        const sameCategory = allFiltered.filter(p => p.category === category);
        const otherCategory = allFiltered.filter(p => p.category !== category);
        setRelatedProducts(sameCategory.length > 0 ? [...sameCategory, ...otherCategory].slice(0, 4) : allFiltered.slice(0, 4));
      }
    } catch (e) {
      const allFiltered = initialProducts.filter((p) => p.slug !== currentId && p._id !== currentId);
      setRelatedProducts(allFiltered.slice(0, 4));
    }
  };

  const handleCheckPincode = async () => {
    const clean = inputPincode.trim();
    if (!clean || clean.length !== 6 || !/^\d{6}$/.test(clean)) {
      setPincodeError('Please enter a valid 6-digit Indian PIN code.');
      return;
    }
    setPincodeError('');
    setCheckingPincode(true);
    await checkPincode(clean, { isTemp: true, isSavedAddress: false });
    setCheckingPincode(false);
    setIsChangingPin(false);
  };

  const handleSaveTempPinToAddress = async () => {
    if (!isAuthenticated || !deliveryInfo.pincode) return;
    setSavingAddress(true);
    try {
      await addAddress({
        fullName: user?.name || 'Customer',
        phone: user?.phone || '',
        addressLine: 'Delivery Location',
        building: '',
        city: deliveryInfo.city || 'City',
        state: deliveryInfo.state || 'State',
        pincode: deliveryInfo.pincode,
        addressType: 'Home',
        isDefault: true,
      });
      if (showToast) showToast('Address & PIN saved to your account!');
    } catch (err) {
      if (showToast) showToast('Failed to save address.');
    } finally {
      setSavingAddress(false);
    }
  };

  if (loading) {
    return (
      <div style={{ minHeight: '65vh', display: 'flex', alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent' }}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem', color: '#32180D' }}>
          <div className="animate-spin" style={{ width: '40px', height: '40px', border: '3px solid #DCC8AE', borderTopColor: '#2F6B3A', borderRadius: '50%' }} />
          <span style={{ fontSize: '0.95rem', fontWeight: '600', letterSpacing: '0.05em' }}>Loading Product Details...</span>
        </div>
      </div>
    );
  }

  if (!product) {
    return (
      <div style={{ minHeight: '65vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', backgroundColor: 'transparent', color: '#32180D', textAlign: 'center', padding: '2rem' }}>
        <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: '2rem', marginBottom: '1rem' }}>Product Not Found</h2>
        <p style={{ color: '#654B38', marginBottom: '1.5rem' }}>The product you are looking for does not exist or has been removed.</p>
        <Link to="/shop" className="btn-primary" style={{ padding: '0.75rem 1.5rem', borderRadius: '999px', backgroundColor: '#2F6B3A', color: '#FFFFFF', textDecoration: 'none' }}>
          Back to Shop Catalog
        </Link>
      </div>
    );
  }

  const handleTouchStart = (e) => {
    touchEndX.current = null;
    touchStartX.current = e.targetTouches[0].clientX;
  };

  const handleTouchMove = (e) => {
    touchEndX.current = e.targetTouches[0].clientX;
  };

  const handleTouchEnd = () => {
    if (!touchStartX.current || !touchEndX.current) return;
    const distance = touchStartX.current - touchEndX.current;
    if (distance > 40 && images.length > 1) {
      setSelectedImageIndex((prev) => (prev + 1) % images.length);
    } else if (distance < -40 && images.length > 1) {
      setSelectedImageIndex((prev) => (prev - 1 + images.length) % images.length);
    }
  };


  // Extract all gallery images from product_images relation or legacy single fields
  const galleryImageUrls = [];
  if (Array.isArray(product?.images) && product.images.length > 0) {
    product.images.forEach((imgObj) => {
      const url = typeof imgObj === 'string' ? imgObj : (imgObj.image_url || imgObj.url || imgObj.image);
      if (url && typeof url === 'string' && url.trim() !== '') {
        galleryImageUrls.push(url.trim());
      }
    });
  }

  if (galleryImageUrls.length === 0 && product) {
    const fallbackList = [
      product.image,
      product.image_url,
      product.secondaryImage,
      product.secondary_image,
      product.primary_image
    ].filter((img) => Boolean(img) && typeof img === 'string' && img.trim() !== '');
    galleryImageUrls.push(...fallbackList);
  }

  if (galleryImageUrls.length === 0) {
    galleryImageUrls.push('https://images.unsplash.com/photo-1558961363-fa8fdf82db35?w=800');
  }

  const images = Array.from(new Set(galleryImageUrls));

  const hasVariants = product.variants && product.variants.length > 0;
  const selectedVariant = hasVariants ? (product.variants[selectedVariantIndex] || product.variants[0]) : null;

  // Availability resolution (product availability cascades to all variants without erasing saved variant state)
  const isProductAvailable =
    product.isAvailable !== false &&
    product.is_available !== false &&
    product.inStock !== false;
  const isVariantAvailable = (v) => {
    if (!v) return isProductAvailable;
    if (v.effectiveAvailable !== undefined) return Boolean(v.effectiveAvailable);
    return isProductAvailable && v.isAvailable !== false && v.is_available !== false && v.in_stock !== false;
  };
  const isCurrentlyAvailable = hasVariants
    ? (isProductAvailable && isVariantAvailable(selectedVariant))
    : isProductAvailable;

  const currentPrice = hasVariants ? Number(selectedVariant?.price || 0) : Number(product.price || 0);
  const currentOriginalPrice = hasVariants
    ? Number(selectedVariant?.originalPrice || selectedVariant?.price || 0)
    : Number(product.originalPrice || product.price || 0);

  const hasDiscount = currentOriginalPrice > currentPrice;
  const discountPercent = hasDiscount ? Math.round(((currentOriginalPrice - currentPrice) / currentOriginalPrice) * 100) : 0;

  const currentWeight = hasVariants
    ? (selectedVariant?.weight || '')
    : (product.netWeight || product.net_weight || product.nutritionFacts?.net_weight || product.nutritionFacts?.netWeight || product.weight || '');
  const currentPieces = product.pieces || product.nutritionFacts?.pieces || '';

  const discountBadgeText = (() => {
    const discType = selectedVariant?.discountType || product?.discountType || product?.discount_type;
    const discVal = Number(selectedVariant?.discountValue !== undefined && selectedVariant?.discountValue !== null ? selectedVariant.discountValue : (product?.discountValue !== undefined ? product.discountValue : product?.discount_value));

    if (discType === 'percentage' && discVal > 0) {
      return `${discVal}% OFF`;
    }
    if (discType === 'fixed' && discVal > 0) {
      return `₹${discVal} OFF`;
    }

    if (hasDiscount && currentOriginalPrice > 0) {
      const diff = currentOriginalPrice - currentPrice;
      const pct = Math.round((diff / currentOriginalPrice) * 100);
      if (pct > 0) return `${pct}% OFF`;
      return `₹${diff} OFF`;
    }

    return null;
  })();

  const wishlisted = isInWishlist(product._id || product.id || product.slug);

  const handleQuantityIncrease = () => {
    if (!isCurrentlyAvailable) return;
    setQuantity((prev) => prev + 1);
  };

  const handleQuantityDecrease = () => {
    if (quantity > 1) {
      setQuantity((prev) => prev - 1);
    }
  };
  // Requirement 8: Enforce Login Prompt for Logged-Out Users
  const handleAddToCart = async () => {
    if (!isAuthenticated) {
      setShowAuthModal(true);
      return;
    }

    if (!isCurrentlyAvailable) {
      if (showToast) showToast('This item is currently unavailable.');
      return;
    }

    setBtnText('Adding...');
    try {
      const added = await addToCart(product, selectedVariant, quantity, customizationNote);
      if (added === false) {
        setBtnText('Unavailable');
        setTimeout(() => setBtnText('Add to Cart'), 2000);
        return;
      }
      setBtnText('✓ Added to Cart');
      setTimeout(() => setBtnText('Add to Cart'), 2000);
    } catch (e) {
      setBtnText('Unable to Add');
      setTimeout(() => setBtnText('Add to Cart'), 2000);
    }
  };

  // Safe nutrition facts normalized list
  // Pricing / internal keys can live in the same JSON blob — never show them to customers
  const HIDDEN_NUTRITION_KEYS = new Set([
    'baseprice',
    'discounttype',
    'discountvalue',
    'variantstocks',
    'variantorder',
    'nutritionorder',
    'availability',
    'pieces',
    'stock',
    'stockquantity',
    'shippingweight',
    'netweight',
    'seo',
    'seometadata',
    '_seo',
  ]);
  const normalizeKey = (str) => String(str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  // null / undefined / '' / whitespace-only count as "not entered"; a genuinely stored 0 is kept
  const hasMeaningfulValue = (val) => val !== null && val !== undefined && String(val).trim() !== '';
  const toLabel = (key) => key.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').replace(/^./, (str) => str.toUpperCase());

  // Admins often type the unit into the value itself ("6.8g", "35mg", "495 kcal / 100g") while the
  // form also stores a default unit — only append the stored unit when the value is a bare number.
  const formatNutritionValue = (value, unit) => {
    const v = String(value).trim();
    const u = String(unit ?? '').trim();
    return u && /^-?\d+(\.\d+)?$/.test(v) ? `${v} ${u}` : v;
  };

  const getNormalizedNutritionList = () => {
    const raw = product.nutritionFacts || product.nutrition_facts;
    if (!raw) return [];

    let list = [];
    if (Array.isArray(raw)) {
      list = raw
        .filter((item) => typeof item === 'object' && item !== null)
        .map((item) => ({
          key: item.key || item.label,
          label: item.label || item.key,
          value: item.value,
          unit: item.unit ?? ''
        }));
    } else if (typeof raw === 'object') {
      const explicitOrder = Array.isArray(product.nutritionOrder)
        ? product.nutritionOrder
        : (Array.isArray(raw.nutrition_order) ? raw.nutrition_order : []);
      const orderIdx = new Map(explicitOrder.map((k, idx) => [String(k), idx]));

      const entries = Object.entries(raw);
      if (orderIdx.size > 0) {
        entries.sort(([a], [b]) => {
          const ia = orderIdx.has(a) ? orderIdx.get(a) : Number.MAX_SAFE_INTEGER;
          const ib = orderIdx.has(b) ? orderIdx.get(b) : Number.MAX_SAFE_INTEGER;
          return ia - ib;
        });
      }

      list = entries.map(([key, val]) => {
        if (typeof val === 'object' && val !== null) {
          return { key, label: val.label || toLabel(key), value: val.value, unit: val.unit ?? '' };
        }
        return { key, label: toLabel(key), value: val, unit: '' };
      });
    }

    return list
      .filter((item) => item.label && hasMeaningfulValue(item.value))
      .filter((item) => !HIDDEN_NUTRITION_KEYS.has(normalizeKey(item.key)) && !HIDDEN_NUTRITION_KEYS.has(normalizeKey(item.label)))
      .map(({ label, value, unit }) => ({ label, display: formatNutritionValue(value, unit) }));
  };

  const safeNutritionFacts = getNormalizedNutritionList();

  const getIngredientsList = () => {
    const raw = product.ingredients;
    if (!raw) return [];
    if (Array.isArray(raw)) {
      return raw.map((i) => String(i).trim()).filter((i) => i.length > 0);
    }
    if (typeof raw === 'string') {
      return raw.split(',').map((s) => s.trim()).filter((s) => s.length > 0);
    }
    return [];
  };

  const ingredientsList = getIngredientsList();
  const legacyLabReportUrl = product.labReportUrl || product.lab_report_url || product.lab_report || product.labReport;
  // Every lab report the admin added for this product (falls back to the legacy single-report field)
  const labReports = (Array.isArray(product.labReports) && product.labReports.length > 0
    ? product.labReports
    : (legacyLabReportUrl ? [{ title: '', url: legacyLabReportUrl }] : [])
  ).filter((r) => r && typeof r.url === 'string' && r.url.trim() !== '');
  const hasLabReports = labReports.length > 0;

  // Horizontally scrollable strip of report cards — only the strip scrolls, never the page
  const renderLabReportStrip = () => (
    <div
      className="lab-report-strip"
      role="list"
      aria-label={`${product.title} lab reports`}
      style={{
        display: 'flex',
        gap: '0.85rem',
        overflowX: 'auto',
        overflowY: 'hidden',
        scrollSnapType: 'x mandatory',
        WebkitOverflowScrolling: 'touch',
        overscrollBehaviorX: 'contain',
        maxWidth: '100%',
        minWidth: 0,
        paddingBottom: '0.35rem',
      }}
    >
      {labReports.map((report, idx) => (
        <div
          key={`${report.url}-${idx}`}
          role="listitem"
          style={{
            flex: '0 0 auto',
            width: 'min(280px, 78%)',
            scrollSnapAlign: 'start',
            backgroundColor: '#FCF8F1',
            border: '1px solid #DCC8AE',
            borderRadius: '14px',
            padding: '1rem 1.1rem',
            display: 'flex',
            flexDirection: 'column',
            gap: '0.75rem',
            boxSizing: 'border-box',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem' }}>
            <ShieldCheck size={20} color="#2F6B3A" style={{ flexShrink: 0, marginTop: '0.1rem' }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '0.72rem', fontWeight: '800', color: '#2F6B3A', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Verified Laboratory Analysis
              </div>
              <div style={{ fontSize: '0.92rem', fontWeight: '800', color: '#32180D', lineHeight: '1.35', overflowWrap: 'anywhere' }}>
                {report.title || `Lab Report ${idx + 1}`}
              </div>
            </div>
          </div>
          <a
            href={report.url}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              marginTop: 'auto',
              alignSelf: 'flex-start',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '0.4rem',
              backgroundColor: '#2F6B3A',
              color: '#FFFFFF',
              border: '1px solid #2F6B3A',
              padding: '0.45rem 0.95rem',
              borderRadius: '8px',
              fontSize: '0.82rem',
              fontWeight: '800',
              textDecoration: 'none'
            }}
          >
            <FileText size={15} /> View Lab Report <ExternalLink size={13} />
          </a>
        </div>
      ))}
    </div>
  );

  return (
    <div
      style={{
        backgroundColor: 'transparent',
        backgroundImage: 'linear-gradient(rgba(247, 240, 229, 0.25), rgba(247, 240, 229, 0.25)), url(/images/about_background_image.jpeg)',
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundAttachment: 'fixed',
        backgroundRepeat: 'no-repeat',
        color: '#2B170D',
        minHeight: '100vh',
        paddingTop: '1rem',
        paddingBottom: '5rem',
        width: '100%',
        boxSizing: 'border-box'
      }}
    >
      <ProductSeo product={product} />

      {/* Auth Prompt Modal for Logged-Out Guest Purchases */}
      <AuthPromptModal
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        title="Login Required to Purchase"
        message="Please log in or create an account to purchase MILASTY handcrafted products and proceed to checkout."
      />

      {/* Maximum Container Width */}
      <div style={{ maxWidth: '1240px', margin: '0 auto', padding: '0 1.25rem' }}>

        {/* Breadcrumbs Navigation */}
        <nav
          aria-label="Breadcrumb"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
            fontSize: '0.85rem',
            color: '#654B38',
            marginBottom: '2rem',
            flexWrap: 'wrap'
          }}
        >
          <Link to="/" style={{ color: '#654B38', textDecoration: 'none', transition: 'color 0.2s' }} onMouseOver={(e) => e.target.style.color = '#2F6B3A'} onMouseOut={(e) => e.target.style.color = '#654B38'}>
            Home
          </Link>
          <ChevronRight size={14} color="#806A57" />
          <Link to="/shop" style={{ color: '#654B38', textDecoration: 'none', transition: 'color 0.2s' }} onMouseOver={(e) => e.target.style.color = '#2F6B3A'} onMouseOut={(e) => e.target.style.color = '#654B38'}>
            Shop
          </Link>
          <ChevronRight size={14} color="#806A57" />
          <span style={{ color: '#2F6B3A', fontWeight: '700' }}>{product.title}</span>
        </nav>

        {/* 2-Column Product Detail Layout */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
            gap: '3rem',
            alignItems: 'start',
            marginBottom: '4rem'
          }}
        >

          {/* LEFT COLUMN: Product Image Gallery */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

            {/* Main Dominant Image Container */}
            <div
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onClick={() => setIsLightboxOpen(true)}
              style={{
                position: 'relative',
                width: '100%',
                paddingTop: '100%',
                borderRadius: '20px',
                overflow: 'hidden',
                backgroundColor: '#F4EBDD',
                border: '1px solid #DCC8AE',
                boxShadow: '0 8px 30px rgba(75, 45, 25, 0.08)',
                cursor: 'zoom-in',
                userSelect: 'none'
              }}
            >
              <img
                src={images[selectedImageIndex] || product.image}
                alt={product.title}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  transition: 'opacity 0.3s ease, transform 0.4s ease'
                }}
              />

              {/* Save Discount Badge */}
              {hasDiscount && (
                <div
                  style={{
                    position: 'absolute',
                    top: '16px',
                    left: '16px',
                    backgroundColor: '#2F6B3A',
                    color: '#FFFFFF',
                    border: '1px solid #2F6B3A',
                    padding: '0.35rem 0.85rem',
                    borderRadius: '999px',
                    fontSize: '0.75rem',
                    fontWeight: '800',
                    letterSpacing: '0.05em',
                    boxShadow: '0 4px 12px rgba(47, 107, 58, 0.25)',
                    zIndex: 2
                  }}
                >
                  SAVE {discountPercent}%
                </div>
              )}

              {/* Click to Zoom Overlay Indicator */}
              <div
                style={{
                  position: 'absolute',
                  bottom: '16px',
                  right: '16px',
                  backgroundColor: '#F4EBDD',
                  backdropFilter: 'blur(6px)',
                  color: '#2F6B3A',
                  border: '1px solid #DCC8AE',
                  padding: '0.3rem 0.75rem',
                  borderRadius: '999px',
                  fontSize: '0.72rem',
                  fontWeight: '700',
                  pointerEvents: 'none',
                  zIndex: 2
                }}
              >
                🔍 Tap to Expand
              </div>

              {/* Prev / Next Chevrons on Main Gallery when multiple images exist */}
              {images.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedImageIndex((prev) => (prev - 1 + images.length) % images.length);
                    }}
                    aria-label="Previous Image"
                    style={{
                      position: 'absolute',
                      top: '50%',
                      left: '12px',
                      transform: 'translateY(-50%)',
                      width: '36px',
                      height: '36px',
                      borderRadius: '50%',
                      backgroundColor: '#F4EBDD',
                      border: '1px solid #DCC8AE',
                      color: '#32180D',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      zIndex: 3,
                      transition: 'all 0.2s'
                    }}
                  >
                    <ChevronLeft size={20} />
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedImageIndex((prev) => (prev + 1) % images.length);
                    }}
                    aria-label="Next Image"
                    style={{
                      position: 'absolute',
                      top: '50%',
                      right: '12px',
                      transform: 'translateY(-50%)',
                      width: '36px',
                      height: '36px',
                      borderRadius: '50%',
                      backgroundColor: '#F4EBDD',
                      border: '1px solid #DCC8AE',
                      color: '#32180D',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      zIndex: 3,
                      transition: 'all 0.2s'
                    }}
                  >
                    <ChevronRight size={20} />
                  </button>
                </>
              )}

              {/* Mobile Dots Indicator */}
              {images.length > 1 && (
                <div
                  style={{
                    position: 'absolute',
                    bottom: '16px',
                    left: '50%',
                    transform: 'translateX(-50%)',
                    display: 'flex',
                    gap: '6px',
                    zIndex: 2
                  }}
                >
                  {images.map((_, idx) => (
                    <div
                      key={idx}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedImageIndex(idx);
                      }}
                      style={{
                        width: idx === selectedImageIndex ? '20px' : '8px',
                        height: '8px',
                        borderRadius: '999px',
                        backgroundColor: idx === selectedImageIndex ? '#2F6B3A' : '#DCC8AE',
                        transition: 'all 0.3s ease',
                        cursor: 'pointer'
                      }}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Thumbnails Row */}
            {images.length > 1 && (
              <div style={{ display: 'flex', gap: '0.85rem', overflowX: 'auto', paddingBottom: '0.5rem', scrollbarWidth: 'thin' }}>
                {images.map((img, idx) => {
                  const isActive = idx === selectedImageIndex;
                  return (
                    <button
                      key={idx}
                      onClick={() => setSelectedImageIndex(idx)}
                      style={{
                        width: '72px',
                        height: '72px',
                        borderRadius: '12px',
                        overflow: 'hidden',
                        padding: 0,
                        backgroundColor: '#F4EBDD',
                        border: isActive ? '2px solid #2F6B3A' : '1px solid #DCC8AE',
                        cursor: 'pointer',
                        transition: 'all 0.2s',
                        boxShadow: isActive ? '0 0 14px rgba(47, 107, 58, 0.25)' : 'none',
                        flexShrink: 0,
                        opacity: isActive ? 1 : 0.75
                      }}
                    >
                      <img src={img} alt={`Thumbnail ${idx + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* RIGHT COLUMN: Product Details & Purchase Actions */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>

            {/* Category / Badges Row */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span
                style={{
                  fontSize: '0.72rem',
                  fontWeight: '800',
                  textTransform: 'uppercase',
                  letterSpacing: '0.08em',
                  color: '#2F6B3A',
                  backgroundColor: '#E3EEDC',
                  padding: '0.25rem 0.75rem',
                  borderRadius: '999px',
                  border: '1px solid #DCC8AE'
                }}
              >
                {product.category || 'Milasty Bakes'}
              </span>

              {Array.isArray(product.badges) && product.badges.map((b, i) => (
                <span
                  key={i}
                  style={{
                    fontSize: '0.72rem',
                    fontWeight: '700',
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                    color: '#32180D',
                    backgroundColor: '#F1E5D4',
                    padding: '0.25rem 0.75rem',
                    borderRadius: '999px',
                    border: '1px solid #DCC8AE'
                  }}
                >
                  {b}
                </span>
              ))}
            </div>

            {/* Product Title */}
            <h1
              style={{
                fontFamily: 'var(--font-serif)',
                fontSize: 'clamp(1.85rem, 3.5vw, 2.5rem)',
                fontWeight: '850',
                color: '#32180D',
                margin: 0,
                lineHeight: '1.2'
              }}
            >
              {product.title}
            </h1>

            {product.subtitle && product.subtitle.trim() !== '' && (
              <p style={{ fontSize: '1rem', color: '#654B38', margin: 0, fontWeight: '500' }}>
                {product.subtitle}
              </p>
            )}

            {/* Rating / Review Info */}
            {hasReviews ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <div style={{ display: 'flex', color: '#2F6B3A' }}>
                  {[1, 2, 3, 4, 5].map((s) => (
                    <Star
                      key={s}
                      size={15}
                      fill={s <= Math.round(reviewsData.averageRating || product.rating || 0) ? '#2F6B3A' : 'none'}
                      color="#2F6B3A"
                    />
                  ))}
                </div>
                <span style={{ fontSize: '0.88rem', fontWeight: '750', color: '#32180D' }}>
                  {Number(reviewsData.averageRating || product.rating || 5).toFixed(1)}
                </span>
                <span style={{ fontSize: '0.82rem', color: '#806A57' }}>
                  ({totalReviewsCount} {totalReviewsCount === 1 ? 'Review' : 'Reviews'})
                </span>
              </div>
            ) : null /* no rating line until the product has at least one review */}

            {/* Description */}
            {product.description && (
              <p style={{ fontSize: '0.95rem', color: '#654B38', lineHeight: '1.6', margin: 0 }}>
                {product.description}
              </p>
            )}

            {/* Product Benefits Section */}
            {((Array.isArray(product.benefits) && product.benefits.length > 0) || (typeof product.benefits === 'string' && product.benefits.trim().length > 0)) && (
              <div style={{ marginTop: '0.4rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                <span style={{ fontSize: '0.74rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em', color: '#2F6B3A' }}>
                  Key Bake Benefits
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                  {(Array.isArray(product.benefits) ? product.benefits : product.benefits.split(',')).map((b, idx) => {
                    const cleanB = String(b).trim();
                    if (!cleanB) return null;
                    return (
                      <div
                        key={idx}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                          backgroundColor: '#E3EEDC',
                          border: '1px solid #DCC8AE',
                          padding: '0.3rem 0.75rem',
                          borderRadius: '999px',
                          fontSize: '0.8rem',
                          color: '#2F6B3A',
                          fontWeight: '700'
                        }}
                      >
                        <CheckCircle2 size={13} color="#2F6B3A" />
                        <span>{cleanB}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Price Section */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', marginTop: '0.5rem', marginBottom: '0.25rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '2rem', fontWeight: '900', color: '#32180D' }}>
                ₹{currentPrice}
              </span>
              {hasDiscount && (
                <span style={{ fontSize: '1.2rem', color: '#806A57', textDecoration: 'line-through', fontWeight: '600' }}>
                  ₹{currentOriginalPrice}
                </span>
              )}
              {discountBadgeText && (
                <span
                  style={{
                    backgroundColor: '#2F6B3A',
                    color: '#FFFFFF',
                    padding: '0.3rem 0.75rem',
                    borderRadius: '999px',
                    fontSize: '0.82rem',
                    fontWeight: '850',
                    letterSpacing: '0.04em',
                    boxShadow: '0 2px 8px rgba(47, 107, 58, 0.25)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.25rem'
                  }}
                >
                  🏷️ {discountBadgeText}
                </span>
              )}
            </div>

            {/* Prominent Net Weight Highlight Badge */}
            {currentWeight && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.45rem',
                  backgroundColor: '#E3EEDC',
                  border: '1px solid #C4D9BA',
                  padding: '0.35rem 0.85rem',
                  borderRadius: '999px',
                  fontSize: '0.82rem',
                  fontWeight: '800',
                  color: '#2F6B3A',
                  width: 'fit-content',
                  marginBottom: '0.4rem',
                  boxShadow: '0 2px 6px rgba(47, 107, 58, 0.08)',
                }}
              >
                <Package size={14} color="#2F6B3A" />
                <span>Net Weight: <strong>{currentWeight}</strong></span>
                {currentPieces && <span style={{ color: '#4A3B2E', fontWeight: '600' }}>• {currentPieces}</span>}
              </div>
            )}

            {/* Variant Pack Size Selector */}
            {hasVariants && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', marginTop: '0.5rem' }}>
                <label style={{ fontSize: '0.78rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em', color: '#2F6B3A' }}>
                  Select Pack Size
                </label>
                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                  {product.variants.map((v, index) => {
                    const isSelected = index === selectedVariantIndex;
                    const isVUnavailable = !isVariantAvailable(v);
                    const hasBothNames = v.name && v.weight && String(v.name).trim().toLowerCase() !== String(v.weight).trim().toLowerCase();

                    return (
                      <button
                        key={index}
                        type="button"
                        onClick={() => {
                          setSelectedVariantIndex(index);
                          setQuantity(1);
                        }}
                        style={{
                          padding: '0.65rem 1.15rem',
                          borderRadius: '12px',
                          border: isSelected ? '2px solid #2F6B3A' : '1px solid #DCC8AE',
                          backgroundColor: isSelected ? '#E3EEDC' : '#F4EBDD',
                          color: isSelected ? '#2F6B3A' : '#32180D',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: '0.15rem',
                          transition: 'all 0.2s',
                          boxShadow: isSelected ? '0 4px 14px rgba(47, 107, 58, 0.15)' : 'none',
                          opacity: isVUnavailable ? 0.6 : 1
                        }}
                      >
                        <span style={{ fontSize: '0.9rem', fontWeight: '800' }}>{v.name || v.weight || 'Pack'}</span>
                        {hasBothNames && (
                          <span style={{ fontSize: '0.72rem', color: isSelected ? '#2F6B3A' : '#654B38', fontWeight: '700' }}>
                            Net Wt: {v.weight}
                          </span>
                        )}
                        <span style={{ fontSize: '0.78rem', color: isSelected ? '#2F6B3A' : '#654B38', fontWeight: '700' }}>₹{v.price}</span>
                        {isVUnavailable && (
                          <span style={{ fontSize: '0.62rem', color: '#dc2626', fontWeight: '800', textTransform: 'uppercase' }}>Unavailable</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Availability notice when product or selected variant is paused */}
            {!isCurrentlyAvailable && (
              <div style={{ marginTop: '0.25rem' }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', backgroundColor: '#fee2e2', color: '#dc2626', border: '1px solid #fca5a5', padding: '0.45rem 0.85rem', borderRadius: '8px', fontSize: '0.82rem', fontWeight: '800' }}>
                  <AlertTriangle size={15} />
                  <span>{!isProductAvailable ? 'Temporarily Unavailable' : 'Selected Pack Temporarily Unavailable'}</span>
                </div>
              </div>
            )}

            {/* PERSONALIZE YOUR BAKE - Product Level Customization Card */}
            {Boolean(product?.allow_customization || product?.allowCustomization) && (
              <div
                style={{
                  backgroundColor: '#FBF6EE',
                  border: '1.5px solid rgba(47, 125, 50, 0.25)',
                  borderRadius: '16px',
                  padding: '1.25rem',
                  marginTop: '0.85rem',
                  marginBottom: '0.25rem',
                  boxShadow: '0 4px 16px rgba(47, 125, 50, 0.05)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                  <span style={{ fontSize: '0.85rem', fontWeight: '800', color: '#2F7D32', letterSpacing: '0.04em', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    <span>✦</span> PERSONALIZE YOUR BAKE
                  </span>
                  <span style={{ fontSize: '0.72rem', fontWeight: '700', color: '#725D50', backgroundColor: 'rgba(58,31,20,0.06)', padding: '0.15rem 0.55rem', borderRadius: '999px' }}>
                    Optional
                  </span>
                </div>

                <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '800', color: '#3A1F14', marginBottom: '0.2rem' }}>
                  Special Instructions
                </label>
                <p style={{ fontSize: '0.78rem', color: '#725D50', margin: '0 0 0.65rem 0', lineHeight: '1.45' }}>
                  Optional — tell us how you'd like this particular item prepared. Your instruction applies <strong>ONLY to this product</strong>.
                </p>

                <div style={{ position: 'relative' }}>
                  <textarea
                    value={customizationNote}
                    onChange={(e) => setCustomizationNote(e.target.value.slice(0, 300))}
                    placeholder={product.customization_placeholder || product.customizationPlaceholder || "Example: Please write Happy Birthday Aanya."}
                    rows={3}
                    maxLength={300}
                    style={{
                      width: '100%',
                      boxSizing: 'border-box',
                      padding: '0.75rem 0.85rem',
                      fontSize: '0.88rem',
                      borderRadius: '10px',
                      border: '1px solid rgba(58, 31, 20, 0.22)',
                      backgroundColor: '#F4EBDD',
                      color: '#3A1F14',
                      resize: 'vertical',
                      fontFamily: 'var(--font-sans)',
                      outline: 'none',
                    }}
                  />
                  <div style={{ textAlign: 'right', fontSize: '0.72rem', color: customizationNote.length >= 300 ? '#DC2626' : '#725D50', marginTop: '0.25rem', fontWeight: '700' }}>
                    {customizationNote.length}/300
                  </div>
                </div>
              </div>
            )}

            {/* Quantity Selector & Add to Cart Action Row */}
            <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', marginTop: '1rem', flexWrap: 'wrap' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  backgroundColor: '#F4EBDD',
                  border: '1px solid #DCC8AE',
                  borderRadius: '999px',
                  padding: '0.25rem 0.5rem'
                }}
              >
                <button
                  type="button"
                  onClick={handleQuantityDecrease}
                  disabled={quantity <= 1 || !isCurrentlyAvailable}
                  style={{
                    backgroundColor: 'transparent',
                    border: 'none',
                    color: quantity <= 1 || !isCurrentlyAvailable ? '#DCC8AE' : '#32180D',
                    width: '32px',
                    height: '32px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: quantity <= 1 || !isCurrentlyAvailable ? 'not-allowed' : 'pointer',
                  }}
                >
                  <Minus size={14} />
                </button>
                <span style={{ padding: '0 0.85rem', fontWeight: '800', fontSize: '0.95rem', minWidth: '32px', textAlign: 'center', color: '#32180D' }}>
                  {quantity}
                </span>
                <button
                  type="button"
                  onClick={handleQuantityIncrease}
                  disabled={!isCurrentlyAvailable}
                  style={{
                    backgroundColor: 'transparent',
                    border: 'none',
                    color: !isCurrentlyAvailable ? '#DCC8AE' : '#32180D',
                    width: '32px',
                    height: '32px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: !isCurrentlyAvailable ? 'not-allowed' : 'pointer',
                  }}
                >
                  <Plus size={14} />
                </button>
              </div>

              {/* Primary Add to Cart Button */}
              <button
                type="button"
                onClick={handleAddToCart}
                disabled={!isCurrentlyAvailable}
                style={{
                  flex: 1,
                  minWidth: '200px',
                  padding: '0.85rem 1.75rem',
                  borderRadius: '999px',
                  backgroundColor: !isCurrentlyAvailable ? '#E6D4BC' : '#2F6B3A',
                  color: !isCurrentlyAvailable ? '#806A57' : '#FFFFFF',
                  border: !isCurrentlyAvailable ? '1px solid #DCC8AE' : '1px solid #2F6B3A',
                  fontSize: '0.95rem',
                  fontWeight: '850',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '0.5rem',
                  cursor: !isCurrentlyAvailable ? 'not-allowed' : 'pointer',
                  transition: 'all 0.2s',
                  boxShadow: isCurrentlyAvailable ? '0 6px 20px rgba(47, 107, 58, 0.3)' : 'none'
                }}
              >
                <ShoppingBag size={18} color={isCurrentlyAvailable ? '#FFFFFF' : '#806A57'} />
                <span>{!isCurrentlyAvailable ? 'Currently Unavailable' : btnText}</span>
              </button>

              {/* Wishlist Heart Button */}
              <button
                type="button"
                onClick={() => toggleWishlist(product)}
                aria-label="Wishlist"
                style={{
                  width: '48px',
                  height: '48px',
                  borderRadius: '50%',
                  backgroundColor: '#F4EBDD',
                  border: '1px solid #DCC8AE',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  color: wishlisted ? '#2F6B3A' : '#32180D',
                  transition: 'all 0.2s'
                }}
              >
                <Heart size={20} fill={wishlisted ? '#2F6B3A' : 'none'} color={wishlisted ? '#2F6B3A' : '#32180D'} />
              </button>
            </div>

            {/* Dynamic Product Delivery Availability Badge */}
            <AllIndiaDeliveryBadge
              label={
                product?.deliveryOptionName ||
                product?.delivery_option_name ||
                product?.deliveryOption?.name ||
                'All India Delivery Available'
              }
              style={{ marginTop: '1.25rem' }}
            />

          </div>
        </div>

        {/* Accordions / Information Tabs Section */}
        <div style={{ borderTop: '1px solid #DCC8AE', paddingTop: '3rem', marginBottom: '4rem' }}>
          <div style={{ display: 'flex', gap: '1rem', borderBottom: '1px solid #DCC8AE', marginBottom: '1.5rem', overflowX: 'auto' }}>
            <button
              onClick={() => setActiveTab('nutrition')}
              style={{
                padding: '0.75rem 1.25rem',
                border: 'none',
                backgroundColor: 'transparent',
                color: activeTab === 'nutrition' ? '#2F6B3A' : '#654B38',
                borderBottom: activeTab === 'nutrition' ? '2px solid #2F6B3A' : '2px solid transparent',
                fontWeight: '800',
                fontSize: '0.95rem',
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              Nutritional Facts
            </button>
            <button
              onClick={() => setActiveTab('ingredients')}
              style={{
                padding: '0.75rem 1.25rem',
                border: 'none',
                backgroundColor: 'transparent',
                color: activeTab === 'ingredients' ? '#2F6B3A' : '#654B38',
                borderBottom: activeTab === 'ingredients' ? '2px solid #2F6B3A' : '2px solid transparent',
                fontWeight: '800',
                fontSize: '0.95rem',
                cursor: 'pointer',
                whiteSpace: 'nowrap'
              }}
            >
              Ingredients &amp; Craft
            </button>
            {hasLabReports && (
              <button
                onClick={() => setActiveTab('labreport')}
                style={{
                  padding: '0.75rem 1.25rem',
                  border: 'none',
                  backgroundColor: 'transparent',
                  color: activeTab === 'labreport' ? '#2F6B3A' : '#654B38',
                  borderBottom: activeTab === 'labreport' ? '2px solid #2F6B3A' : '2px solid transparent',
                  fontWeight: '800',
                  fontSize: '0.95rem',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap'
                }}
              >
                Verified Lab Report
              </button>
            )}
            {hasReviews && (
              <button
                onClick={() => setActiveTab('reviews')}
                style={{
                  padding: '0.75rem 1.25rem',
                  border: 'none',
                  backgroundColor: 'transparent',
                  color: activeTab === 'reviews' ? '#2F6B3A' : '#654B38',
                  borderBottom: activeTab === 'reviews' ? '2px solid #2F6B3A' : '2px solid transparent',
                  fontWeight: '800',
                  fontSize: '0.95rem',
                  cursor: 'pointer',
                  whiteSpace: 'nowrap'
                }}
              >
                Customer Reviews ({totalReviewsCount})
              </button>
            )}
          </div>

          {activeTab === 'nutrition' && (
            <div style={{ backgroundColor: '#F4EBDD', padding: '1.5rem', borderRadius: '16px', border: '1px solid #DCC8AE' }}>
              {safeNutritionFacts.length > 0 ? (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '1rem', marginBottom: hasLabReports ? '1.5rem' : 0 }}>
                    {safeNutritionFacts.map((item, idx) => (
                      <div key={idx} style={{ borderBottom: '1px solid #DCC8AE', paddingBottom: '0.5rem' }}>
                        <span style={{ fontSize: '0.78rem', color: '#2F6B3A', textTransform: 'uppercase', fontWeight: '700', display: 'block' }}>
                          {item.label}
                        </span>
                        <span style={{ fontSize: '1rem', fontWeight: '800', color: '#32180D' }}>
                          {item.display}
                        </span>
                      </div>
                    ))}
                  </div>

                  {hasLabReports && renderLabReportStrip()}
                </div>
              ) : (
                <div>
                  <p style={{ color: '#654B38', margin: 0, lineHeight: '1.6' }}>
                    Rich in fiber, vitamins, deshi ghee goodness, and essential minerals. No added artificial additives.
                  </p>
                  {hasLabReports && <div style={{ marginTop: '1rem' }}>{renderLabReportStrip()}</div>}
                </div>
              )}
            </div>
          )}

          {activeTab === 'ingredients' && (
            <div style={{ backgroundColor: '#F4EBDD', padding: '1.5rem', borderRadius: '16px', border: '1px solid #DCC8AE' }}>
              {ingredientsList.length > 0 ? (
                <div>
                  <h4 style={{ fontSize: '0.9rem', color: '#2F6B3A', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '0.85rem' }}>
                    Crafted With Natural Ingredients
                  </h4>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem' }}>
                    {ingredientsList.map((ing, idx) => (
                      <span
                        key={idx}
                        style={{
                          fontSize: '0.85rem',
                          fontWeight: '700',
                          color: '#32180D',
                          backgroundColor: '#FCF8F1',
                          border: '1px solid #DCC8AE',
                          padding: '0.4rem 0.85rem',
                          borderRadius: '999px'
                        }}
                      >
                        ✓ {ing}
                      </span>
                    ))}
                  </div>
                  <p style={{ color: '#654B38', fontSize: '0.85rem', margin: 0, lineHeight: '1.5' }}>
                    Handcrafted using 100% natural ingredients, organic millets, Desi Ghee, and unrefined organic jaggery. No maida , no refined palm oil, no artificial preservatives.
                  </p>
                </div>
              ) : (
                <p style={{ color: '#654B38', lineHeight: '1.6', margin: 0 }}>
                  Handcrafted using 100% natural ingredients, organic millets, Desi Ghee, and unrefined organic jaggery. No maida , no refined palm oil, no artificial preservatives.
                </p>
              )}
            </div>
          )}

          {activeTab === 'labreport' && hasLabReports && (
            <div style={{ backgroundColor: '#F4EBDD', padding: '2rem', borderRadius: '16px', border: '1px solid #DCC8AE', textAlign: 'center' }}>
              <ShieldCheck size={40} color="#2F6B3A" style={{ margin: '0 auto 1rem' }} />
              <h3 style={{ fontSize: '1.25rem', fontWeight: '800', color: '#32180D', margin: '0 0 0.5rem 0' }}>Official Quality &amp; Nutrition Lab Report</h3>
              <p style={{ color: '#654B38', fontSize: '0.9rem', maxWidth: '500px', margin: '0 auto 1.5rem auto' }}>
                Every batch of {product.title} is certified by NABL-accredited food safety testing laboratories. Click below to inspect the complete lab report document.
              </p>
              <div style={{ textAlign: 'left' }}>{renderLabReportStrip()}</div>
            </div>
          )}

          {activeTab === 'reviews' && hasReviews && (
            <div style={{ backgroundColor: '#F4EBDD', padding: '2rem', borderRadius: '20px', border: '1px solid #DCC8AE' }}>
              {/* Reviews Summary Header */}
              <div style={{ display: 'flex', gap: '2.5rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '2rem', paddingBottom: '1.5rem', borderBottom: '1px solid #DCC8AE' }}>
                <div style={{ textAlign: 'center', paddingRight: '2rem', borderRight: '1px solid #DCC8AE' }}>
                  <div style={{ fontSize: '3rem', fontWeight: '900', color: '#32180D', lineHeight: 1 }}>
                    {reviewsData.averageRating || '0.0'}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'center', margin: '0.4rem 0', color: '#2F6B3A' }}>
                    {[1, 2, 3, 4, 5].map((s) => (
                      <Star key={s} size={16} fill={s <= Math.round(reviewsData.averageRating || 0) ? '#2F6B3A' : 'none'} color="#2F6B3A" />
                    ))}
                  </div>
                  <span style={{ fontSize: '0.8rem', color: '#806A57', fontWeight: '600' }}>
                    Based on {reviewsData.totalReviews || 0} reviews
                  </span>
                </div>

                {/* Rating Distribution Breakdown */}
                <div style={{ flex: 1, minWidth: '220px', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                  {[5, 4, 3, 2, 1].map((num) => {
                    const count = reviewsData.ratingDistribution?.[num] || 0;
                    const pct = reviewsData.totalReviews > 0 ? (count / reviewsData.totalReviews) * 100 : 0;
                    return (
                      <div key={num} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', fontSize: '0.8rem', color: '#654B38' }}>
                        <span style={{ width: '24px', fontWeight: '700' }}>{num}★</span>
                        <div style={{ flex: 1, height: '6px', backgroundColor: '#F1E5D4', borderRadius: '999px', overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', backgroundColor: '#2F6B3A', borderRadius: '999px', transition: 'width 0.5s ease-out' }} />
                        </div>
                        <span style={{ width: '24px', textAlign: 'right', opacity: 0.7, fontWeight: '600' }}>{count}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Reviews List */}
              {Array.isArray(reviewsData.reviews) && reviewsData.reviews.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                  {reviewsData.reviews.map((rev) => (
                    <div key={rev.id} style={{ padding: '1.25rem', backgroundColor: '#FCF8F1', borderRadius: '14px', border: '1px solid #DCC8AE' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                          <strong style={{ fontSize: '0.95rem', color: '#32180D' }}>{rev.reviewerName}</strong>
                          {rev.isVerifiedPurchase && (
                            <span style={{ fontSize: '0.72rem', backgroundColor: '#E3EEDC', color: '#2F6B3A', border: '1px solid #DCC8AE', padding: '0.15rem 0.5rem', borderRadius: '999px', fontWeight: '800', display: 'inline-flex', alignItems: 'center', gap: '0.2rem' }}>
                              <CheckCircle2 size={11} /> Verified Purchase
                            </span>
                          )}
                        </div>
                        <span style={{ fontSize: '0.78rem', color: '#806A57' }}>
                          {new Date(rev.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                        </span>
                      </div>

                      <div style={{ display: 'flex', color: '#2F6B3A', marginBottom: '0.5rem' }}>
                        {[1, 2, 3, 4, 5].map((s) => (
                          <Star key={s} size={14} fill={s <= rev.rating ? '#2F6B3A' : 'none'} color="#2F6B3A" />
                        ))}
                      </div>

                      {rev.comment && (
                        <p style={{ fontSize: '0.9rem', color: '#654B38', lineHeight: '1.5', margin: '0 0 0.5rem 0' }}>
                          {rev.comment}
                        </p>
                      )}

                      {/* Photo Thumbnail */}
                      {rev.reviewImageUrl && (
                        <img
                          src={rev.reviewImageUrl}
                          alt="Customer review photo"
                          onClick={() => setSelectedModalImage(rev.reviewImageUrl)}
                          style={{ width: '70px', height: '70px', objectFit: 'cover', borderRadius: '8px', border: '1px solid #DCC8AE', cursor: 'pointer', marginTop: '0.5rem' }}
                        />
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ textAlign: 'center', padding: '3rem 1rem' }}>
                  <Star size={36} color="#2F6B3A" style={{ margin: '0 auto 0.75rem', opacity: 0.8 }} />
                  <h4 style={{ fontSize: '1.1rem', color: '#32180D', fontWeight: '800', margin: '0 0 0.35rem 0' }}>No reviews yet</h4>
                  <p style={{ fontSize: '0.88rem', color: '#654B38', margin: 0 }}>Be the first to share your experience with this artisan millet bake!</p>
                </div>
              )}
            </div>
          )}

          {/* Photo Lightbox Modal */}
          {selectedModalImage && (
            <div
              onClick={() => setSelectedModalImage(null)}
              style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)', zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '2rem' }}
            >
              <img src={selectedModalImage} alt="Review photo full" style={{ maxWidth: '90vw', maxHeight: '85vh', borderRadius: '16px', objectFit: 'contain' }} />
            </div>
          )}

          {/* Fullscreen Product Gallery Lightbox Modal */}
          {isLightboxOpen && (
            <div
              onClick={() => setIsLightboxOpen(false)}
              style={{
                position: 'fixed',
                inset: 0,
                backgroundColor: 'rgba(10, 5, 2, 0.95)',
                backdropFilter: 'blur(12px)',
                WebkitBackdropFilter: 'blur(12px)',
                zIndex: 999999,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '1.5rem',
                userSelect: 'none'
              }}
            >
              {/* Top Bar */}
              <div
                onClick={(e) => e.stopPropagation()}
                style={{ width: '100%', maxWidth: '1100px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#FFFDF9' }}
              >
                <div>
                  <div style={{ fontSize: '1.1rem', fontWeight: '800', fontFamily: 'var(--font-serif)' }}>{product.title}</div>
                  <div style={{ fontSize: '0.78rem', color: '#b9cd94', fontWeight: '700' }}>
                    Image {selectedImageIndex + 1} of {images.length}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setIsLightboxOpen(false)}
                  style={{
                    backgroundColor: 'rgba(255, 255, 255, 0.12)',
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    color: '#FFFDF9',
                    width: '40px',
                    height: '40px',
                    borderRadius: '50%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    transition: 'all 0.2s'
                  }}
                >
                  <X size={20} />
                </button>
              </div>

              {/* Center Image View with Chevrons */}
              <div
                onClick={(e) => e.stopPropagation()}
                style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', maxWidth: '1000px', margin: '1rem 0' }}
              >
                {images.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSelectedImageIndex((prev) => (prev - 1 + images.length) % images.length)}
                    style={{
                      position: 'absolute',
                      left: '10px',
                      backgroundColor: 'rgba(20, 10, 5, 0.8)',
                      border: '1px solid rgba(255, 255, 255, 0.2)',
                      color: '#FFFDF9',
                      width: '48px',
                      height: '48px',
                      borderRadius: '50%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      zIndex: 10
                    }}
                  >
                    <ChevronLeft size={26} />
                  </button>
                )}

                <img
                  src={images[selectedImageIndex] || product.image}
                  alt={`${product.title} view ${selectedImageIndex + 1}`}
                  style={{
                    maxHeight: '72vh',
                    maxWidth: '85vw',
                    objectFit: 'contain',
                    borderRadius: '16px',
                    boxShadow: '0 20px 50px rgba(0,0,0,0.6)',
                    border: '1px solid rgba(255, 255, 255, 0.1)'
                  }}
                />

                {images.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSelectedImageIndex((prev) => (prev + 1) % images.length)}
                    style={{
                      position: 'absolute',
                      right: '10px',
                      backgroundColor: 'rgba(20, 10, 5, 0.8)',
                      border: '1px solid rgba(255, 255, 255, 0.2)',
                      color: '#FFFDF9',
                      width: '48px',
                      height: '48px',
                      borderRadius: '50%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                      zIndex: 10
                    }}
                  >
                    <ChevronRight size={26} />
                  </button>
                )}
              </div>

              {/* Bottom Thumbnails Strip */}
              {images.length > 1 && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{ display: 'flex', gap: '0.75rem', overflowX: 'auto', padding: '0.5rem 1rem', maxWidth: '90vw' }}
                >
                  {images.map((img, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setSelectedImageIndex(idx)}
                      style={{
                        width: '60px',
                        height: '60px',
                        borderRadius: '10px',
                        overflow: 'hidden',
                        padding: 0,
                        backgroundColor: 'transparent',
                        border: idx === selectedImageIndex ? '2px solid #b9cd94' : '1px solid rgba(255, 255, 255, 0.2)',
                        cursor: 'pointer',
                        opacity: idx === selectedImageIndex ? 1 : 0.6,
                        flexShrink: 0
                      }}
                    >
                      <img src={img} alt={`Thumb ${idx + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Related Products Section */}
        {relatedProducts.length > 0 && (
          <div>
            <h3 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.6rem', fontWeight: '800', color: '#32180D', marginBottom: '1.5rem' }}>
              You May Also Like
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: '1.5rem' }}>
              {relatedProducts.map((p) => (
                <ProductCard key={p._id || p.slug} product={p} />
              ))}
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
