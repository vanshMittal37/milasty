import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import api from '../api/axios';
import { useAuth } from './AuthContext';
import { roundPrice } from '../utils/currency';

const CartContext = createContext();

export const CartProvider = ({ children }) => {
  const { user } = useAuth();
  const currentUserId = user ? (user.id || user._id) : null;
  const prevUserIdRef = useRef(currentUserId);
  const isSyncingRef = useRef(false);

  // Load cart initially based on whether user is logged in or guest
  const [cartItems, setCartItems] = useState(() => {
    try {
      if (currentUserId) {
        const userSaved = localStorage.getItem(`milasty_cart_${currentUserId}`);
        if (userSaved) return JSON.parse(userSaved);
      } else {
        const guestSaved = localStorage.getItem('milasty_guest_cart');
        if (guestSaved) return JSON.parse(guestSaved);
      }
      const saved = localStorage.getItem('milasty_cart_items');
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      return [];
    }
  });

  const [isCartOpen, setIsCartOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState(null);
  const [appliedCoupon, setAppliedCoupon] = useState(() => {
    try {
      const saved = sessionStorage.getItem('milasty_applied_coupon');
      return saved ? JSON.parse(saved) : null;
    } catch (e) {
      return null;
    }
  });

  const [couponDiscountAmount, setCouponDiscountAmount] = useState(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Helper to generate unique item key based on product_id + variant + customization_note
  const getItemKey = (item) => {
    const pId = item.productId || item.product_id || item._id || item.id || item.slug || '';
    const vName = item.variantName || item.variant_name || item.weight || 'Standard Pack';
    const vId = item.variantId || item.variant_id || vName;
    const note = String(item.customization_note || item.customizationNote || '').trim();
    return `${pId}_${vId}_${note}`;
  };

  // Helper to merge guest cart items with user server cart items
  const mergeCartLists = (userCart = [], guestCart = []) => {
    const map = new Map();

    (userCart || []).forEach((item) => {
      const key = getItemKey(item);
      map.set(key, { ...item });
    });

    (guestCart || []).forEach((guestItem) => {
      const key = getItemKey(guestItem);
      if (map.has(key)) {
        const existing = map.get(key);
        const newQty = Number(existing.quantity || 0) + Number(guestItem.quantity || 0);
        const unitPrice = roundPrice(existing.unitPrice || guestItem.unitPrice || 0);
        map.set(key, {
          ...existing,
          quantity: newQty,
          totalPrice: roundPrice(unitPrice * newQty),
        });
      } else {
        map.set(key, { ...guestItem });
      }
    });

    return Array.from(map.values());
  };

  const showToast = (msg) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage(null);
    }, 3000);
  };

  // Load and sync server cart for authenticated users
  const syncServerCart = useCallback(async (activeUserId) => {
    if (!activeUserId || isSyncingRef.current) return;
    isSyncingRef.current = true;

    try {
      // 1. Fetch authenticated user's cart from Supabase backend
      const res = await api.get('/cart');
      const serverCart = Array.isArray(res.data?.items) ? res.data.items : [];

      // 2. Check for guest cart items in localStorage to merge
      let guestCart = [];
      try {
        const guestSaved = localStorage.getItem('milasty_guest_cart');
        if (guestSaved) {
          guestCart = JSON.parse(guestSaved);
        }
      } catch (e) {}

      let finalCart = serverCart;

      if (guestCart && guestCart.length > 0) {
        // Merge guest cart into server cart
        finalCart = mergeCartLists(serverCart, guestCart);
        // Persist merged cart back to server
        await api.put('/cart', { items: finalCart });
        // Clear guest cart from localStorage
        try {
          localStorage.removeItem('milasty_guest_cart');
        } catch (e) {}
      }

      setCartItems(finalCart);

      // Cache locally for instant UX
      try {
        localStorage.setItem(`milasty_cart_${activeUserId}`, JSON.stringify(finalCart));
        localStorage.setItem('milasty_cart_items', JSON.stringify(finalCart));
      } catch (e) {}
    } catch (error) {
      console.error('Failed to sync server cart:', error);
      showToast('Unable to synchronize cart with server. Retrying...');
    } finally {
      isSyncingRef.current = false;
    }
  }, []);

  // Handle Auth transitions (login / logout) & initial load
  useEffect(() => {
    const prevUserId = prevUserIdRef.current;
    const activeUserId = currentUserId;

    if (activeUserId) {
      // User is logged in — fetch server cart
      syncServerCart(activeUserId);
    } else if (prevUserId && !activeUserId) {
      // Logout transition — reset UI cart, do NOT erase server cart
      setCartItems([]);
      setAppliedCoupon(null);
      setCouponDiscountAmount(0);
      try {
        localStorage.removeItem('milasty_cart_items');
        localStorage.removeItem('milasty_guest_cart');
        sessionStorage.removeItem('milasty_applied_coupon');
      } catch (e) {}
    }

    prevUserIdRef.current = activeUserId;
  }, [currentUserId, syncServerCart]);

  // Save changes to server/localStorage helper
  const persistCartChanges = async (newCart) => {
    const activeUserId = user ? (user.id || user._id) : null;
    if (activeUserId) {
      try {
        const res = await api.put('/cart', { items: newCart });
        const serverSaved = Array.isArray(res.data?.items) ? res.data.items : newCart;
        localStorage.setItem(`milasty_cart_${activeUserId}`, JSON.stringify(serverSaved));
        localStorage.setItem('milasty_cart_items', JSON.stringify(serverSaved));
      } catch (error) {
        console.error('Failed to persist cart changes to server:', error);
        showToast('Cart saved locally. Reconnecting to server...');
      }
    } else {
      try {
        localStorage.setItem('milasty_guest_cart', JSON.stringify(newCart));
        localStorage.setItem('milasty_cart_items', JSON.stringify(newCart));
      } catch (e) {}
    }
  };

  const addToCart = async (product, variant, qty = 1, customizationNote = '') => {
    if (!product) return false;

    const isProdAvailable =
      product.isAvailable !== false &&
      product.is_available !== false &&
      product.inStock !== false;
    const selectedVariant = variant || (product.variants && product.variants[0]) || {};
    const hasVariant = Boolean(variant || (product.variants && product.variants[0]));
    const isVariantAvailable = !hasVariant
      ? true
      : selectedVariant.effectiveAvailable !== undefined
      ? Boolean(selectedVariant.effectiveAvailable)
      : (isProdAvailable &&
         selectedVariant.isAvailable !== false &&
         selectedVariant.is_available !== false &&
         selectedVariant.in_stock !== false);

    if (!isProdAvailable || !isVariantAvailable) {
      showToast('This item is currently unavailable.');
      return false;
    }

    const unitPrice = roundPrice(selectedVariant.price !== undefined ? selectedVariant.price : (product.price || 0));
    const variantName = selectedVariant.name || selectedVariant.variantName || product.netWeight || product.net_weight || 'Standard Pack';
    const variantId = selectedVariant.id || selectedVariant._id || (selectedVariant.name ? variantName : 'base');
    const pId = product._id || product.id || product.slug || 'item';
    const cleanNote = String(customizationNote || '').trim().slice(0, 300);
    
    const cartItemId = `${pId}_${variantId}_${cleanNote ? encodeURIComponent(cleanNote.slice(0, 15)) + '_' + Date.now() : 'std'}`;
    const image = product.image || product.image_url || product.primary_image || '/images/image1.jpeg';
    const title = product.title || product.name || 'MILASTY Bake';
    const allowCustomization = Boolean(product.allow_customization || product.allowCustomization);
    const placeholder = product.customization_placeholder || product.customizationPlaceholder || null;

    let updatedList = [];
    const existingIdx = cartItems.findIndex((item) => {
      const itemPId = item.productId || item.product_id;
      const itemVId = item.variantId || item.variant_id || item.variantName;
      const itemNote = String(item.customization_note || item.customizationNote || '').trim();
      return itemPId === pId && (itemVId === variantId || item.variantName === variantName) && itemNote === cleanNote;
    });

    if (existingIdx > -1) {
      updatedList = [...cartItems];
      const newQty = updatedList[existingIdx].quantity + qty;
      const existingUnit = roundPrice(updatedList[existingIdx].unitPrice ?? unitPrice);
      updatedList[existingIdx] = {
        ...updatedList[existingIdx],
        quantity: newQty,
        totalPrice: roundPrice(existingUnit * newQty),
      };
    } else {
      updatedList = [
        ...cartItems,
        {
          cartItemId,
          productId: pId,
          title,
          image,
          variantName,
          variantId: selectedVariant.id || selectedVariant._id || null,
          weight: selectedVariant.weight || product.netWeight || product.net_weight || product.nutritionFacts?.net_weight || product.weight || null,
          variantWeight: selectedVariant.weight || product.netWeight || product.net_weight || product.nutritionFacts?.net_weight || product.weight || null,
          unitPrice,
          originalPrice: roundPrice(selectedVariant.originalPrice || selectedVariant.price || product.originalPrice || product.price || unitPrice),
          shipping_weight: selectedVariant.shipping_weight || selectedVariant.shippingWeight || product.shipping_weight || product.shippingWeight || null,
          quantity: qty,
          totalPrice: roundPrice(unitPrice * qty),
          customization_note: cleanNote || null,
          allow_customization: allowCustomization,
          customization_placeholder: placeholder,
        },
      ];
    }

    setCartItems(updatedList);
    await persistCartChanges(updatedList);
    showToast(`✓ Added ${title} (${variantName}) to cart`);
  };

  const updateCartItemCustomization = async (targetId, newNote) => {
    if (!targetId) return;
    const cleanNote = String(newNote || '').trim().slice(0, 300);

    const updatedList = cartItems.map((item) => {
      const matches = item.cartItemId === targetId || item.id === targetId || item._id === targetId;
      if (matches) {
        return {
          ...item,
          customization_note: cleanNote || null,
        };
      }
      return item;
    });

    setCartItems(updatedList);
    await persistCartChanges(updatedList);
    showToast('✓ Special instruction updated');
  };

  const removeCartItemCustomization = async (targetId) => {
    if (!targetId) return;

    const updatedList = cartItems.map((item) => {
      const matches = item.cartItemId === targetId || item.id === targetId || item._id === targetId;
      if (matches) {
        return {
          ...item,
          customization_note: null,
        };
      }
      return item;
    });

    setCartItems(updatedList);
    await persistCartChanges(updatedList);
    showToast('Special instruction removed');
  };

  const updateQuantity = async (targetId, newQty) => {
    if (!targetId) return;
    if (newQty <= 0) {
      await removeFromCart(targetId);
      return;
    }

    const updatedList = cartItems.map((item) => {
      const matches =
        (item.cartItemId && item.cartItemId === targetId) ||
        (item.productId && item.productId === targetId) ||
        (item._id && item._id === targetId) ||
        (item.id && item.id === targetId) ||
        (item.key && item.key === targetId);

      if (matches) {
        return {
          ...item,
          quantity: newQty,
          totalPrice: roundPrice(Number(item.unitPrice ?? item.price ?? 0) * newQty),
        };
      }
      return item;
    });

    setCartItems(updatedList);
    await persistCartChanges(updatedList);
  };

  const removeFromCart = async (targetId) => {
    if (!targetId) return;

    const updatedList = cartItems.filter((item) => {
      const idMatches =
        (item.cartItemId && item.cartItemId === targetId) ||
        (item.productId && item.productId === targetId) ||
        (item._id && item._id === targetId) ||
        (item.id && item.id === targetId) ||
        (item.key && item.key === targetId);
      return !idMatches;
    });

    setCartItems(updatedList);
    await persistCartChanges(updatedList);
  };

  // Live catalog details per product in the cart (productId -> { isAvailable, variants }),
  // used to switch pack sizes and detect items marked unavailable after being added to cart.
  const [productCatalogMap, setProductCatalogMap] = useState({});
  const requestedCatalogIdsRef = useRef(new Set());

  const refreshCartAvailability = useCallback(async (force = false) => {
    const productIds = [...new Set(cartItems.map((i) => i.productId || i.product_id).filter(Boolean))];
    const targetIds = force
      ? productIds
      : productIds.filter((id) => !requestedCatalogIdsRef.current.has(id));
    if (targetIds.length === 0) return {};

    const results = {};
    await Promise.all(
      targetIds.map(async (id) => {
        requestedCatalogIdsRef.current.add(id);
        try {
          const res = await api.get(`/products/${id}`);
          const p = res.data;
          if (p) {
            const isAvailable = p.isAvailable !== false && p.is_available !== false && p.inStock !== false;
            const variants = Array.isArray(p.variants) ? p.variants : [];
            results[id] = { isAvailable, variants };
          }
        } catch {
          requestedCatalogIdsRef.current.delete(id);
        }
      })
    );

    if (Object.keys(results).length > 0) {
      setProductCatalogMap((prev) => ({ ...prev, ...results }));
    }
    return results;
  }, [cartItems]);

  useEffect(() => {
    refreshCartAvailability(false);
  }, [refreshCartAvailability]);

  useEffect(() => {
    if (isCartOpen) {
      refreshCartAvailability(true);
    }
  }, [isCartOpen, refreshCartAvailability]);

  const getVariantsForItem = (item) => {
    const info = productCatalogMap[item.productId || item.product_id];
    return info ? info.variants || [] : [];
  };

  const isCartItemAvailable = useCallback((item, overrideMap = null) => {
    const pId = item.productId || item.product_id;
    const map = overrideMap || productCatalogMap;
    const info = map[pId];
    if (!info) return true;
    if (info.isAvailable === false) return false;

    const variants = info.variants || [];
    if (variants.length > 0) {
      const targetVId = item.variantId || item.variant_id;
      const targetVName = String(item.variantName || item.variant_name || '').trim().toLowerCase();
      const matched = variants.find((v) =>
        (targetVId && String(v.id || v._id) === String(targetVId)) ||
        (targetVName && String(v.name || v.weight || '').trim().toLowerCase() === targetVName)
      );
      if (matched) {
        return matched.effectiveAvailable !== false && matched.isAvailable !== false && matched.is_available !== false;
      }
    }
    return true;
  }, [productCatalogMap]);

  const unavailableCartItems = cartItems.filter((item) => !isCartItemAvailable(item));
  const hasUnavailableItems = unavailableCartItems.length > 0;

  // Switch a cart line to another variant of the same product. If the cart already holds that
  // variant (with the same special instruction), the two lines are merged.
  const changeCartItemVariant = async (targetId, variant) => {
    if (!targetId || !variant) return;
    const source = cartItems.find((item) => item.cartItemId === targetId);
    if (!source) return;

    const prodInfo = productCatalogMap[source.productId || source.product_id];
    if (
      (prodInfo && prodInfo.isAvailable === false) ||
      variant.effectiveAvailable === false ||
      variant.isAvailable === false ||
      variant.is_available === false
    ) {
      showToast('This variant is temporarily unavailable.');
      return;
    }

    const unitPrice = roundPrice(variant.price || 0);
    const newVariantId = variant.id || variant._id || null;
    const newVariantName = variant.name || variant.weight || source.variantName;
    const note = String(source.customization_note || '').trim();

    const duplicate = cartItems.find((item) =>
      item.cartItemId !== targetId &&
      (item.productId || item.product_id) === (source.productId || source.product_id) &&
      newVariantId && (item.variantId || item.variant_id) === newVariantId &&
      String(item.customization_note || '').trim() === note
    );

    let updatedList;
    if (duplicate) {
      const qty = duplicate.quantity + source.quantity;
      updatedList = cartItems
        .filter((item) => item.cartItemId !== targetId)
        .map((item) => (item.cartItemId === duplicate.cartItemId
          ? { ...item, quantity: qty, totalPrice: roundPrice(Number(item.unitPrice ?? item.price ?? 0) * qty) }
          : item));
    } else {
      updatedList = cartItems.map((item) => (item.cartItemId === targetId
        ? {
            ...item,
            variantName: newVariantName,
            variantId: newVariantId,
            weight: variant.weight || item.weight,
            variantWeight: variant.weight || item.variantWeight,
            unitPrice,
            originalPrice: roundPrice(variant.originalPrice || variant.price || unitPrice),
            shipping_weight: variant.shippingWeight ?? variant.shipping_weight ?? item.shipping_weight ?? null,
            totalPrice: roundPrice(unitPrice * item.quantity),
          }
        : item));
    }

    setCartItems(updatedList);
    await persistCartChanges(updatedList);
    showToast(`✓ Changed to ${newVariantName}`);
  };

  const clearCart = async () => {
    setCartItems([]);
    setAppliedCoupon(null);
    setCouponDiscountAmount(0);

    if (currentUserId) {
      try {
        await api.delete('/cart');
        localStorage.removeItem(`milasty_cart_${currentUserId}`);
        localStorage.removeItem('milasty_cart_items');
      } catch (error) {
        console.error('Failed to clear cart on server:', error);
      }
    } else {
      try {
        localStorage.removeItem('milasty_guest_cart');
        localStorage.removeItem('milasty_cart_items');
      } catch (e) {}
    }

    try {
      sessionStorage.removeItem('milasty_applied_coupon');
    } catch (e) {}
  };

  const subtotal = roundPrice(
    cartItems.reduce(
      (acc, item) => acc + roundPrice(item.totalPrice ?? (Number(item.unitPrice ?? item.price ?? 0) * Number(item.quantity || 1))),
      0
    )
  );

  // Recalculate or revalidate coupon discount when subtotal modifies
  useEffect(() => {
    if (!appliedCoupon) {
      setCouponDiscountAmount(0);
      return;
    }

    if (subtotal <= 0) {
      setAppliedCoupon(null);
      setCouponDiscountAmount(0);
      return;
    }

    const minOrder = Number(appliedCoupon.minOrderAmount || 0);
    if (subtotal < minOrder) {
      const couponCodeMsg = appliedCoupon.code;
      setAppliedCoupon(null);
      setCouponDiscountAmount(0);
      sessionStorage.removeItem('milasty_applied_coupon');
      showToast(`Coupon ${couponCodeMsg} removed because minimum order requirement (₹${minOrder}) is no longer met.`);
      return;
    }

    let newDiscount = 0;
    const valNum = Number(appliedCoupon.discountValue || 0);
    const maxCap = Number(appliedCoupon.maxDiscount || 0);

    if (appliedCoupon.discountType === 'percentage') {
      let calc = Math.round((subtotal * valNum) / 100);
      if (maxCap > 0 && calc > maxCap) {
        calc = maxCap;
      }
      newDiscount = roundPrice(Math.min(subtotal, calc));
    } else {
      newDiscount = roundPrice(Math.min(subtotal, valNum));
    }

    setCouponDiscountAmount(newDiscount);
  }, [subtotal, appliedCoupon]);

  // Free delivery offer managed by admin in the Coupons tab (applied automatically above the threshold).
  // Refreshed whenever the cart opens so admin changes show up without a reload.
  const [freeDeliveryThreshold, setFreeDeliveryThreshold] = useState(null);
  useEffect(() => {
    api.get('/coupons/free-delivery')
      .then((res) => setFreeDeliveryThreshold(res.data?.active ? roundPrice(res.data.threshold) : null))
      .catch(() => setFreeDeliveryThreshold(null));
  }, [isCartOpen]);

  const hasFreeDeliveryOffer = freeDeliveryThreshold !== null;
  const isFreeDelivery = hasFreeDeliveryOffer && subtotal >= freeDeliveryThreshold;
  const amountForFreeDelivery = hasFreeDeliveryOffer ? Math.max(0, roundPrice(freeDeliveryThreshold - subtotal)) : 0;

  const deliveryFee = 0;
  const grandTotal = Math.max(0, roundPrice(subtotal - couponDiscountAmount));
  const totalItemCount = cartItems.reduce((acc, item) => acc + item.quantity, 0);

  const applyCoupon = async (code) => {
    const upperCode = String(code || '').toUpperCase().trim();
    if (!upperCode) {
      const msg = 'Please enter a coupon code.';
      showToast(msg);
      return { success: false, message: msg };
    }

    try {
      const res = await api.post('/coupons/validate', {
        code: upperCode,
        subtotal,
        userId: user ? (user.id || user._id) : null,
      });

      if (res.data && res.data.valid) {
        setAppliedCoupon(res.data);
        setCouponDiscountAmount(roundPrice(res.data.discountAmount));
        showToast(res.data.message);
        return { success: true, message: res.data.message };
      }
      const msg = res.data?.message || 'Invalid coupon code';
      showToast(msg);
      return { success: false, message: msg };
    } catch (error) {
      const msg = error.response?.data?.message || 'Unable to apply coupon. Please try again.';
      showToast(msg);
      return { success: false, message: msg };
    }
  };

  const removeCoupon = () => {
    setAppliedCoupon(null);
    setCouponDiscountAmount(0);
    try {
      sessionStorage.removeItem('milasty_applied_coupon');
    } catch (e) {}
    showToast('Coupon removed');
  };

  const openCart = () => {
    setMobileNavOpen(false);
    setIsCartOpen(true);
  };

  const openNav = () => {
    setIsCartOpen(false);
    setMobileNavOpen(true);
  };

  return (
    <CartContext.Provider
      value={{
        cartItems,
        addToCart,
        updateCartItemCustomization,
        removeCartItemCustomization,
        updateQuantity,
        removeFromCart,
        clearCart,
        isCartOpen,
        setIsCartOpen,
        mobileNavOpen,
        setMobileNavOpen,
        openCart,
        openNav,
        subtotal,
        deliveryFee,
        grandTotal,
        totalAmount: grandTotal,
        totalItemCount,
        toastMessage,
        setToastMessage,
        showToast,
        appliedCoupon,
        couponDiscountAmount,
        applyCoupon,
        removeCoupon,
        syncServerCart,
        freeDeliveryThreshold,
        isFreeDelivery,
        amountForFreeDelivery,
        getVariantsForItem,
        changeCartItemVariant,
        isCartItemAvailable,
        unavailableCartItems,
        hasUnavailableItems,
        refreshCartAvailability,
      }}
    >
      {children}
    </CartContext.Provider>
  );
};

export const useCart = () => useContext(CartContext);

