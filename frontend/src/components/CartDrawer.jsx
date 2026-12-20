import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, Plus, Minus, Trash2, ShoppingBag, ArrowRight, CheckCircle2, XCircle, Lock, MapPin, Tag, Percent, Gift, Check, Calendar, PauseCircle } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import { useDelivery } from '../context/DeliveryContext';
import { useStoreAvailability } from '../context/StoreAvailabilityContext';
import api from '../api/axios';
import CustomizeItemModal from './CustomizeItemModal';
import AllIndiaDeliveryBadge from './common/AllIndiaDeliveryBadge';
import FreeDeliveryProgress from './common/FreeDeliveryProgress';
import VariantEditButton from './VariantEditButton';
import { formatPrice, roundPrice } from '../utils/currency';

export default function CartDrawer() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { ordersPaused, pauseMessage } = useStoreAvailability();
  const {
    cartItems,
    isCartOpen,
    setIsCartOpen,
    setMobileNavOpen,
    updateQuantity,
    removeFromCart,
    updateCartItemCustomization,
    removeCartItemCustomization,
    subtotal,
    showToast,
    appliedCoupon,
    couponDiscountAmount,
    applyCoupon,
    removeCoupon,
    grandTotal,
    isFreeDelivery,
    isCartItemAvailable,
    hasUnavailableItems,
    unavailableCartItems,
  } = useCart();

  const [editingCustomizationItem, setEditingCustomizationItem] = useState(null);

  const {
    deliveryInfo,
    calculateDeliveryFee,
    checkPincode,
  } = useDelivery();

  const [pincodeInput, setPincodeInput] = useState('');
  const [pinError, setPinError] = useState('');
  const [isEditingPin, setIsEditingPin] = useState(false);
  const touchStartRef = useRef(null);

  // Coupon State — MUST be before any useEffect (Rules of Hooks)
  const [couponInputCode, setCouponInputCode] = useState('');
  const [couponLoading, setCouponLoading] = useState(false);
  const [couponError, setCouponError] = useState('');
  const [availableCoupons, setAvailableCoupons] = useState([]);

  // Synchronize pincode input when deliveryInfo changes
  useEffect(() => {
    if (deliveryInfo && deliveryInfo.pincode) {
      setPincodeInput(deliveryInfo.pincode);
    }
  }, [deliveryInfo]);

  useEffect(() => {
    if (isCartOpen) {
      const fetchActiveCoupons = async () => {
        try {
          const res = await api.get('/coupons/active');
          if (res.data?.success && res.data?.coupons) {
            setAvailableCoupons(res.data.coupons);
          }
        } catch (e) { }
      };
      fetchActiveCoupons();
    }
  }, [isCartOpen]);

  const handleApplyCouponSubmit = async (e, codeOverride) => {
    if (e) e.preventDefault();
    const targetCode = (codeOverride || couponInputCode).trim().toUpperCase();
    if (!targetCode) {
      setCouponError('Please enter a coupon code.');
      return;
    }

    setCouponLoading(true);
    setCouponError('');
    try {
      const res = await applyCoupon(targetCode);
      if (res && res.success) {
        setCouponInputCode('');
        setCouponError('');
      } else if (res && res.message) {
        setCouponError(res.message);
      }
    } catch (err) {
      setCouponError('Error applying coupon. Please try again.');
    } finally {
      setCouponLoading(false);
    }
  };

  // Close drawer on Escape key press
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setIsCartOpen(false);
      }
    };
    if (isCartOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isCartOpen, setIsCartOpen]);

  // Touch gesture handler for swiping right to close on mobile
  const handleTouchStart = (e) => {
    const touch = e.touches[0];
    if (touch) {
      touchStartRef.current = { x: touch.clientX, y: touch.clientY };
    }
  };

  const handleTouchMove = (e) => {
    if (!touchStartRef.current) return;
    const touch = e.touches[0];
    if (!touch) return;
    const diffX = touch.clientX - touchStartRef.current.x;
    const diffY = Math.abs(touch.clientY - touchStartRef.current.y);
    if (diffX > 10 && diffX > diffY) {
      if (e.cancelable) e.preventDefault();
    }
  };

  const handleTouchEnd = (e) => {
    if (!touchStartRef.current) return;
    const touch = e.changedTouches[0];
    if (touch) {
      const diffX = touch.clientX - touchStartRef.current.x;
      const diffY = Math.abs(touch.clientY - touchStartRef.current.y);
      if (diffX > 45 && diffX > diffY) {
        setIsCartOpen(false);
      }
    }
    touchStartRef.current = null;
  };

  if (!isCartOpen) return null;

  const totalItemCount = cartItems.reduce((acc, item) => acc + item.quantity, 0);

  const eligibleSubtotal = Math.max(0, roundPrice(subtotal - couponDiscountAmount));
  const deliveryCalc = calculateDeliveryFee(eligibleSubtotal);
  const deliveryCharge = roundPrice(deliveryCalc.fee);
  const totalAmount = roundPrice(eligibleSubtotal + deliveryCharge);

  const handleCheckPinSubmit = async (e) => {
    if (e) e.preventDefault();
    setPinError('');
    const cleanPin = pincodeInput.trim();
    if (!cleanPin || !/^\d{6}$/.test(cleanPin)) {
      setPinError('Enter a valid 6-digit Indian PIN code.');
      return;
    }
    const res = await checkPincode(cleanPin);
    if (res) {
      setIsEditingPin(false);
      if (!res.available && !res.isDeliverable) {
        setPinError("We currently don't deliver to this PIN code.");
      }
    }
  };

  const handleRemoveItem = (itemKey, title) => {
    if (!itemKey) return;
    removeFromCart(itemKey);
    if (showToast) {
      showToast(`${title || 'Item'} removed from cart.`);
    }
  };

  // ── MILASTY PREMIUM CART DRAWER ──────────────────────────────────────────────
  return (
    <div
      style={{
        position: 'fixed',
        top: 0, left: 0, right: 0, bottom: 0,
        backgroundColor: 'rgba(20, 10, 5, 0.65)',
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
        zIndex: 99990,
      }}
      onClick={() => setIsCartOpen(false)}
    >
      <div
        className="cart-drawer-panel"
        style={{
          position: 'fixed',
          top: 0, right: 0, bottom: 0,
          width: 'min(500px, 100vw)',
          background: '#F5EBDD',
          backgroundImage: 'linear-gradient(180deg, #FBF6ED 0%, #F5EBDD 50%, #EFE1CF 100%)',
          boxShadow: '-20px 0 60px rgba(42, 23, 15, 0.22)',
          display: 'flex',
          flexDirection: 'column',
          zIndex: 99991,
          boxSizing: 'border-box',
          borderLeft: '1px solid rgba(120, 75, 40, 0.15)',
        }}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {/* ── PREMIUM HEADER ── */}
        <div
          className="cart-drawer-header"
          style={{
            padding: '1.75rem 1.5rem 1.25rem',
            borderBottom: '1px solid rgba(120, 75, 40, 0.14)',
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            background: 'rgba(251, 246, 237, 0.85)',
            flexShrink: 0,
          }}
        >
          <div>
            <h2
              className="cart-drawer-title"
              style={{
                fontSize: '2.2rem', fontFamily: 'var(--font-serif, Georgia, serif)',
                color: '#2A170F', fontWeight: '800', margin: 0, lineHeight: '1', letterSpacing: '-0.01em',
              }}
            >
              Your Cart
            </h2>
            <div className="cart-drawer-count" style={{ fontSize: '0.85rem', color: '#2F6B3A', fontWeight: '700', marginTop: '0.4rem' }}>
              {totalItemCount} {totalItemCount === 1 ? 'item' : 'items'}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '1.25rem' }}>
            <div className="cart-drawer-tagline" style={{ fontFamily: 'var(--font-serif)', fontStyle: 'italic', color: '#634B3B', fontSize: '0.95rem' }}>
              Good Food Stays ♡
            </div>
            <button
              className="cart-drawer-close"
              onClick={() => setIsCartOpen(false)}
              aria-label="Close Cart"
              style={{
                background: 'rgba(120, 75, 40, 0.08)', border: '1px solid rgba(120, 75, 40, 0.18)',
                color: '#2A170F', width: '40px', height: '40px', cursor: 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                borderRadius: '50%', transition: 'all 0.2s ease', flexShrink: 0,
              }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* ── SCROLLABLE CONTENT ── */}
        <div
          className="cart-drawer-body"
          style={{
            flexGrow: 1, minHeight: 0, overflowY: 'auto',
            padding: '1.1rem 1.25rem',
            display: 'flex', flexDirection: 'column', gap: '0.85rem',
          }}
        >
          {cartItems.length === 0 ? (
            /* ── EMPTY STATE ── */
            <div style={{
              textAlign: 'center', padding: '4rem 1rem',
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1.25rem', margin: 'auto 0',
            }}>
              <div style={{
                width: '80px', height: '80px', borderRadius: '50%',
                background: 'rgba(47, 107, 58, 0.08)', border: '1px solid rgba(47, 107, 58, 0.2)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <ShoppingBag size={34} color="#2F6B3A" />
              </div>
              <div>
                <h3 style={{ fontSize: '1.25rem', fontFamily: 'var(--font-serif, Georgia, serif)', color: '#2A170F', fontWeight: '800', margin: '0 0 0.4rem' }}>
                  Your Cart is Empty
                </h3>
                <p style={{ fontSize: '0.86rem', color: '#634B3B', margin: 0, lineHeight: '1.5' }}>
                  Discover our handcrafted millet bakes.
                </p>
              </div>
              <button
                onClick={() => { setIsCartOpen(false); navigate('/shop'); }}
                style={{
                  padding: '0.85rem 1.85rem',
                  background: '#2F6B3A',
                  color: '#FFFFFF', display: 'inline-flex', alignItems: 'center', gap: '0.5rem',
                  border: 'none', borderRadius: '999px',
                  cursor: 'pointer', fontWeight: '800', fontSize: '0.85rem',
                  letterSpacing: '0.06em', textTransform: 'uppercase',
                  boxShadow: '0 4px 16px rgba(47, 107, 58, 0.25)', transition: 'all 0.2s ease',
                }}
              >
                <span>Explore the Collection</span>
                <ArrowRight size={15} />
              </button>
            </div>
          ) : (
            <>
              {/* ── CART ITEMS ── */}
              {hasUnavailableItems && (
                <div style={{
                  padding: '0.75rem 0.9rem',
                  borderRadius: '12px',
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FECACA',
                  color: '#991B1B',
                  fontSize: '0.78rem',
                  fontWeight: '700',
                  lineHeight: 1.4,
                }}>
                  {unavailableCartItems.length === 1
                    ? '1 item in your cart is currently unavailable. Please remove it to proceed with checkout.'
                    : `${unavailableCartItems.length} items in your cart are currently unavailable. Please remove them to proceed with checkout.`}
                </div>
              )}
              <div className="cart-drawer-items" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                {cartItems.map((item, idx) => {
                  const itemKey = item.cartItemId || item.key || item._id || item.id || `cart_item_${idx}`;
                  const unitPrice = roundPrice(item.unitPrice !== undefined ? item.unitPrice : (item.price || 0));
                  const lineTotal = roundPrice(item.totalPrice ?? (unitPrice * Number(item.quantity || 1)));
                  const displayVariant =
                    item.variantName && item.variantName !== 'default' && item.variantName !== 'Standard Pack'
                      ? item.variantName
                      : (item.variantName === 'Standard Pack' ? 'Standard Pack' : null);
                  const itemAvailable = isCartItemAvailable(item);
                  return (
                    <div
                      key={itemKey}
                      className="cart-drawer-item"
                      style={{
                        display: 'flex', gap: '0.9rem', padding: '1rem',
                        borderRadius: '18px',
                        background: itemAvailable ? '#FFFFFF' : '#FFF8F8',
                        border: itemAvailable ? '1px solid rgba(120, 75, 40, 0.14)' : '1px solid rgba(220, 38, 38, 0.35)',
                        boxShadow: '0 4px 16px rgba(42, 23, 15, 0.05)',
                        alignItems: 'flex-start',
                        opacity: itemAvailable ? 1 : 0.85,
                      }}
                    >
                      {/* Item Image */}
                      <img
                        className="cart-drawer-item-img"
                        src={item.image}
                        alt={item.title}
                        style={{
                          width: '76px', height: '76px', objectFit: 'cover',
                          borderRadius: '12px', border: '1px solid rgba(120, 75, 40, 0.15)', flexShrink: 0,
                        }}
                      />
                      {/* Item Info */}
                      <div style={{ flexGrow: 1, minWidth: 0 }}>
                        <h4
                          className="cart-drawer-item-title"
                          style={{
                            fontSize: '0.92rem', fontWeight: '800',
                            fontFamily: 'var(--font-serif, Georgia, serif)',
                            color: '#2A170F', margin: '0 0 0.18rem', lineHeight: '1.3',
                            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                          }}
                        >{item.title}</h4>
                        {!itemAvailable && (
                          <div style={{ display: 'inline-block', fontSize: '0.68rem', fontWeight: '800', backgroundColor: '#FEE2E2', color: '#991B1B', border: '1px solid #FCA5A5', padding: '0.12rem 0.45rem', borderRadius: '6px', marginBottom: '0.28rem' }}>
                            Temporarily Unavailable
                          </div>
                        )}
                        {(item.is_preorder || item.isPreorder) && (
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.65rem', backgroundColor: 'rgba(47, 107, 58, 0.1)', color: '#2F6B3A', border: '1px solid rgba(47, 107, 58, 0.25)', padding: '0.12rem 0.4rem', borderRadius: '4px', fontWeight: '700', marginBottom: '0.28rem' }}>
                            <Calendar size={9} color="#2F6B3A" />
                            <span>Pre-order {item.expected_ship_date || item.expectedShipDate || item.launchDate ? `• Ships: ${item.expected_ship_date || item.expectedShipDate || item.launchDate}` : ''}</span>
                          </div>
                        )}
                        {displayVariant && (
                          <div className="cart-drawer-variant-row" style={{ fontSize: '0.75rem', color: '#634B3B', marginBottom: '0.3rem', fontWeight: '500', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                            <span>{displayVariant}</span>
                            <VariantEditButton item={item} />
                          </div>
                        )}
                        <div className="cart-drawer-unit-price" style={{ fontSize: '0.9rem', color: '#2A170F', fontWeight: '800', marginBottom: '0.5rem' }}>₹{formatPrice(unitPrice)}</div>
                        {/* Controls Row */}
                        <div className="cart-drawer-controls-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <div className="cart-drawer-qty-box" style={{
                            display: 'inline-flex', alignItems: 'center',
                            border: '1px solid rgba(120, 75, 40, 0.2)', borderRadius: '8px',
                            backgroundColor: '#FBF6ED', overflow: 'hidden',
                          }}>
                            <button className="cart-drawer-qty-btn" onClick={() => updateQuantity(itemKey, item.quantity - 1)} aria-label="Decrease Quantity"
                              style={{ padding: '0.3rem 0.55rem', background: 'none', border: 'none', color: '#2A170F', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <Minus size={12} />
                            </button>
                            <span style={{ padding: '0 0.45rem', fontSize: '0.86rem', fontWeight: '800', color: '#2A170F', minWidth: '18px', textAlign: 'center' }}>
                              {item.quantity}
                            </span>
                            <button className="cart-drawer-qty-btn" onClick={() => updateQuantity(itemKey, item.quantity + 1)} disabled={!itemAvailable} aria-label="Increase Quantity"
                              style={{ padding: '0.3rem 0.55rem', background: 'none', border: 'none', color: !itemAvailable ? 'rgba(120, 75, 40, 0.3)' : '#2A170F', cursor: !itemAvailable ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <Plus size={12} />
                            </button>
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                            <div className="cart-drawer-line-price" style={{ fontWeight: '800', color: '#2A170F', fontSize: '1.02rem' }}>₹{formatPrice(lineTotal)}</div>
                            <button className="cart-drawer-remove-btn" onClick={() => handleRemoveItem(itemKey, item.title)} aria-label="Remove Item" title="Remove item"
                              style={{ background: 'rgba(239, 83, 80, 0.08)', border: '1px solid rgba(239, 83, 80, 0.2)', color: '#d32f2f', padding: '0.28rem', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '7px', transition: 'all 0.18s' }}>
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>

                        {/* Per-Item Customization — only shows if product has customization enabled from admin */}
                        {item.allow_customization && (
                          item.customization_note ? (
                            <div style={{
                              marginTop: '0.6rem',
                              padding: '0.5rem 0.65rem',
                              backgroundColor: '#FBF6EE',
                              border: '1px solid rgba(47, 125, 50, 0.25)',
                              borderRadius: '8px',
                              fontSize: '0.76rem',
                            }}>
                              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.15rem' }}>
                                <span style={{ fontWeight: '800', color: '#2F7D32', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                                  ✦ Special Instruction
                                </span>
                                <div style={{ display: 'flex', gap: '0.45rem' }}>
                                  <button
                                    type="button"
                                    onClick={() => setEditingCustomizationItem(item)}
                                    style={{ background: 'none', border: 'none', color: '#2F7D32', fontWeight: '800', cursor: 'pointer', padding: 0, fontSize: '0.72rem', textDecoration: 'underline' }}
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removeCartItemCustomization(itemKey)}
                                    style={{ background: 'none', border: 'none', color: '#DC2626', fontWeight: '700', cursor: 'pointer', padding: 0, fontSize: '0.72rem' }}
                                  >
                                    Remove
                                  </button>
                                </div>
                              </div>
                              <p style={{ margin: 0, color: '#3A1F14', fontStyle: 'italic', wordBreak: 'break-word', lineHeight: '1.35' }}>
                                "{item.customization_note}"
                              </p>
                            </div>
                          ) : (
                            <div style={{ marginTop: '0.4rem' }}>
                              <button
                                type="button"
                                onClick={() => setEditingCustomizationItem(item)}
                                style={{
                                  background: 'none',
                                  border: 'none',
                                  color: '#2F7D32',
                                  fontWeight: '700',
                                  fontSize: '0.75rem',
                                  cursor: 'pointer',
                                  padding: 0,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.2rem',
                                }}
                              >
                                <span>+ Add Special Instruction</span>
                              </button>
                            </div>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* ── COUPONS & OFFERS ── */}
              <div style={{
                padding: '1rem 1.15rem', borderRadius: '18px',
                background: '#FBF6ED', border: '1px solid rgba(120, 75, 40, 0.14)',
                display: 'flex', flexDirection: 'column', gap: '0.75rem',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <Tag size={14} color="#2F6B3A" />
                  <span style={{ fontSize: '0.78rem', fontWeight: '800', color: '#2A170F', letterSpacing: '0.08em', textTransform: 'uppercase' }}>Coupons & Offers</span>
                </div>

                {appliedCoupon ? (
                  <div style={{
                    padding: '0.85rem 1rem', borderRadius: '12px',
                    background: 'rgba(47, 107, 58, 0.1)', border: '1px solid rgba(47, 107, 58, 0.3)',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                  }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', color: '#2F6B3A', fontWeight: '800', fontSize: '0.85rem' }}>
                        <Check size={14} />
                        <span>{appliedCoupon.code} APPLIED</span>
                      </div>
                      <div style={{ fontSize: '0.74rem', color: '#634B3B', marginTop: '0.2rem', fontWeight: '600' }}>You saved ₹{formatPrice(couponDiscountAmount)}</div>
                    </div>
                    <button onClick={removeCoupon} style={{ background: 'none', border: 'none', color: '#d32f2f', fontSize: '0.76rem', fontWeight: '800', cursor: 'pointer' }}>Remove</button>
                  </div>
                ) : (
                  <div>
                    <form onSubmit={(e) => handleApplyCouponSubmit(e)} style={{ display: 'flex', gap: '0.5rem' }}>
                      <input
                        type="text"
                        placeholder="Enter coupon code (e.g. WELCOME10)"
                        value={couponInputCode}
                        onChange={(e) => { setCouponInputCode(e.target.value.toUpperCase()); setCouponError(''); }}
                        style={{
                          flexGrow: 1, padding: '0.6rem 0.85rem', borderRadius: '10px',
                          border: '1px solid rgba(120, 75, 40, 0.2)', background: '#FFFFFF',
                          color: '#2A170F', fontSize: '0.82rem', fontWeight: '600', outline: 'none', textTransform: 'uppercase',
                        }}
                      />
                      <button type="submit" disabled={couponLoading || !couponInputCode.trim()}
                        style={{
                          padding: '0.6rem 1.1rem', borderRadius: '10px',
                          background: '#2F6B3A',
                          color: '#FFFFFF', border: 'none',
                          fontSize: '0.78rem', fontWeight: '800',
                          cursor: couponLoading || !couponInputCode.trim() ? 'not-allowed' : 'pointer',
                          flexShrink: 0, opacity: couponLoading || !couponInputCode.trim() ? 0.55 : 1,
                        }}>
                        {couponLoading ? '...' : 'Apply'}
                      </button>
                    </form>
                    {couponError && <div style={{ color: '#d32f2f', fontSize: '0.73rem', marginTop: '0.4rem', fontWeight: '600' }}>{couponError}</div>}
                  </div>
                )}

                {!appliedCoupon && availableCoupons && availableCoupons.length > 0 && (
                  <div style={{ borderTop: '1px solid rgba(120, 75, 40, 0.12)', paddingTop: '0.65rem', marginTop: '0.1rem' }}>
                    <div style={{ fontSize: '0.7rem', fontWeight: '800', color: '#2F6B3A', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '0.5rem' }}>Available Offers</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                      {availableCoupons.map((coupon) => {
                        const isEligible = subtotal >= (coupon.minOrderAmount || 0);
                        const diff = roundPrice((coupon.minOrderAmount || 0) - subtotal);
                        return (
                          <div key={coupon.id || coupon.code} style={{
                            padding: '0.6rem 0.75rem', borderRadius: '10px',
                            background: '#FFFFFF', border: '1px dashed rgba(47, 107, 58, 0.3)',
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
                          }}>
                            <div>
                              <div style={{ fontSize: '0.78rem', fontWeight: '800', color: '#2A170F', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                <Percent size={11} color="#2F6B3A" />
                                <span>{coupon.code}</span>
                                <span style={{ fontSize: '0.66rem', padding: '0.08rem 0.35rem', borderRadius: '4px', background: 'rgba(47, 107, 58, 0.1)', color: '#2F6B3A' }}>{coupon.discountText}</span>
                              </div>
                              <div style={{ fontSize: '0.7rem', color: isEligible ? '#2F6B3A' : '#806B59', marginTop: '0.1rem', fontWeight: '600' }}>
                                {isEligible ? '✓ Eligible' : `Add ₹${diff} more to use`}
                              </div>
                            </div>
                            <button onClick={() => handleApplyCouponSubmit(null, coupon.code)} disabled={!isEligible || couponLoading}
                              style={{
                                padding: '0.3rem 0.75rem', borderRadius: '8px',
                                background: isEligible ? '#2F6B3A' : 'rgba(120, 75, 40, 0.08)',
                                color: isEligible ? '#FFFFFF' : '#806B59',
                                border: 'none',
                                fontSize: '0.72rem', fontWeight: '800',
                                cursor: isEligible ? 'pointer' : 'not-allowed', flexShrink: 0,
                              }}>Apply</button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* ── DELIVERY ── */}
              <div style={{ marginTop: '0.5rem' }}>
                <AllIndiaDeliveryBadge compact style={{ width: '100%', justifyContent: 'center', padding: '8px 14px' }} />
              </div>
            </>
          )}
        </div>

        {/* ── STICKY FOOTER SUMMARY ── */}
        {cartItems.length > 0 && (
          <div
            className="cart-drawer-footer"
            style={{
              borderTop: '1px solid rgba(120, 75, 40, 0.14)',
              padding: '1.35rem 1.5rem',
              backgroundColor: '#FBF6ED',
              boxShadow: '0 -10px 30px rgba(42, 23, 15, 0.08)',
              flexShrink: 0,
            }}
          >
            <FreeDeliveryProgress className="cart-drawer-progress" style={{ marginBottom: '0.9rem', background: isFreeDelivery ? 'rgba(47, 107, 58, 0.1)' : '#FFFFFF' }} />

            {/* Summary rows */}
            <div className="cart-drawer-summary" style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginBottom: '1.1rem', fontSize: '0.88rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#634B3B' }}>
                <span>Subtotal</span>
                <span style={{ fontWeight: '800', color: '#2A170F' }}>₹{formatPrice(subtotal)}</span>
              </div>
              {appliedCoupon && couponDiscountAmount > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#2F6B3A', fontWeight: '700' }}>
                  <span>Coupon ({appliedCoupon.code})</span>
                  <span>-₹{formatPrice(couponDiscountAmount)}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#634B3B' }}>
                <span>Delivery</span>
                {isFreeDelivery ? (
                  <span style={{ fontWeight: '800', color: '#2F6B3A' }}>FREE</span>
                ) : (
                  <span style={{ fontWeight: '700', color: '#634B3B', fontSize: '0.82rem' }}>
                    Calculated at Checkout
                  </span>
                )}
              </div>
              <div className="cart-drawer-total-row" style={{ display: 'flex', justifyContent: 'space-between', fontWeight: '900', fontSize: '1.25rem', color: '#2A170F', paddingTop: '0.65rem', marginTop: '0.15rem', borderTop: '1px solid rgba(120, 75, 40, 0.14)' }}>
                <span>Item Total</span>
                <span>₹{formatPrice(eligibleSubtotal)}</span>
              </div>
            </div>

            {ordersPaused && (
              <div
                role="status"
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '0.6rem',
                  padding: '0.75rem 0.9rem',
                  borderRadius: '12px',
                  backgroundColor: '#FFF7ED',
                  border: '1px solid #FDBA74',
                  color: '#9A3412',
                  fontSize: '0.8rem',
                  fontWeight: '600',
                  lineHeight: 1.45,
                  marginBottom: '0.85rem',
                }}
              >
                <PauseCircle size={17} color="#C2410C" style={{ flexShrink: 0, marginTop: '1px' }} />
                <span>{pauseMessage}</span>
              </div>
            )}

            {/* Proceed to Checkout CTA */}
            <button
              className="cart-drawer-checkout-btn"
              disabled={ordersPaused || hasUnavailableItems}
              onClick={() => {
                if (ordersPaused) {
                  showToast('Orders are temporarily paused.');
                  return;
                }
                if (cartItems.length === 0) {
                  showToast('Your cart is empty.');
                  return;
                }
                if (hasUnavailableItems) {
                  showToast('Please remove unavailable items before proceeding to checkout.');
                  return;
                }
                setIsCartOpen(false);
                if (!user) {
                  navigate('/login', { state: { from: '/checkout' } });
                } else {
                  navigate('/checkout');
                }
              }}
              style={{
                width: '100%', padding: '1.05rem', fontSize: '0.9rem',
                backgroundColor: (ordersPaused || hasUnavailableItems) ? '#9CA3AF' : '#2F6B3A',
                color: '#FFFFFF', border: 'none',
                borderRadius: '999px', fontWeight: '800', cursor: (ordersPaused || hasUnavailableItems) ? 'not-allowed' : 'pointer',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.6rem',
                textTransform: 'uppercase', letterSpacing: '0.1em',
                boxShadow: (ordersPaused || hasUnavailableItems) ? 'none' : '0 6px 20px rgba(47, 107, 58, 0.35)', transition: 'all 0.25s ease',
              }}
            >
              <span>
                {ordersPaused
                  ? 'Orders Temporarily Paused'
                  : hasUnavailableItems
                  ? 'Remove Unavailable Items'
                  : 'Proceed to Checkout'}
              </span>
              {!ordersPaused && !hasUnavailableItems && <ArrowRight size={16} />}
            </button>

            <div className="cart-drawer-meta">
              <div className="cart-drawer-secure" style={{ textAlign: 'center', marginTop: '0.8rem', fontSize: '0.78rem', color: '#634B3B', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem' }}>
                <Lock size={13} color="#2F6B3A" />
                <span>Secure checkout</span>
              </div>

              <div className="cart-drawer-bottom-quote" style={{ textAlign: 'center', marginTop: '0.5rem', fontSize: '0.78rem', fontStyle: 'italic', fontFamily: 'var(--font-serif)', color: '#806B59' }}>
                Millets for a better tomorrow ♡
              </div>
            </div>
          </div>
        )}
      </div>

      <CustomizeItemModal
        isOpen={Boolean(editingCustomizationItem)}
        onClose={() => setEditingCustomizationItem(null)}
        item={editingCustomizationItem}
        onSave={(targetId, newNote) => updateCartItemCustomization(targetId, newNote)}
        onRemove={(targetId) => removeCartItemCustomization(targetId)}
      />
    </div>
  );
}

