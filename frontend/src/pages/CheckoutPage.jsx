import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, CreditCard, Truck, CheckCircle2, XCircle, Lock, ShoppingBag, MapPin, Plus, Edit3, Check, X, AlertTriangle, Gift, PauseCircle } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import { useDelivery } from '../context/DeliveryContext';
import { useStoreAvailability } from '../context/StoreAvailabilityContext';
import api from '../api/axios';
import ModalPortal from '../components/ModalPortal';
import CustomizeItemModal from '../components/CustomizeItemModal';
import AllIndiaDeliveryBadge from '../components/common/AllIndiaDeliveryBadge';
import VariantEditButton from '../components/VariantEditButton';
import { formatPrice, roundPrice } from '../utils/currency';

export default function CheckoutPage() {
  const navigate = useNavigate();
  const {
    cartItems,
    subtotal,
    appliedCoupon,
    couponDiscountAmount,
    updateCartItemCustomization,
    removeCartItemCustomization,
    removeFromCart,
    clearCart,
    isFreeDelivery,
    isCartItemAvailable,
    hasUnavailableItems,
    unavailableCartItems,
    refreshCartAvailability,
  } = useCart();
  const { user, isAuthenticated, addAddress, updateAddress } = useAuth();
  const { deliveryInfo, checkPincode } = useDelivery();
  const {
    ordersPaused,
    pauseMessage,
    refreshAvailability,
    applyServerAvailability,
  } = useStoreAvailability();

  const savedAddresses = user?.addresses || [];

  // Determine initial selected address ID (default address first, or first row)
  const getInitialSelectedId = () => {
    if (!savedAddresses || savedAddresses.length === 0) return null;
    const def = savedAddresses.find(a => a.isDefault);
    return def ? (def._id || def.id) : (savedAddresses[0]._id || savedAddresses[0].id);
  };

  const [selectedAddressId, setSelectedAddressId] = useState(getInitialSelectedId);
  const [showAddressSelectModal, setShowAddressSelectModal] = useState(false);
  const [showAddEditAddressModal, setShowAddEditAddressModal] = useState(false);
  const [editingAddrTarget, setEditingAddrTarget] = useState(null);

  // Derive current selected address object
  const selectedAddress = savedAddresses.find(
    a => (a._id === selectedAddressId || a.id === selectedAddressId)
  ) || (savedAddresses.length > 0 ? savedAddresses[0] : null);

  const [formData, setFormData] = useState({
    customerName: user?.name || selectedAddress?.fullName || '',
    email: user?.email || '',
    phone: selectedAddress?.phone || user?.phone || '',
    building: selectedAddress?.building || '',
    addressLine: selectedAddress?.addressLine || '',
    city: selectedAddress?.city || deliveryInfo?.city || '',
    state: selectedAddress?.state || deliveryInfo?.state || '',
    pincode: selectedAddress?.pincode || deliveryInfo?.pincode || '',
  });

  // "Deliver to someone else" (friend / family): the buyer stays the customer, the parcel goes to the recipient
  const [deliverToOther, setDeliverToOther] = useState(false);
  const [recipient, setRecipient] = useState({ name: '', phone: '', building: '', addressLine: '', city: '', state: '', pincode: '' });
  const [recipientErrors, setRecipientErrors] = useState({});
  const deliveryPincode = deliverToOther ? recipient.pincode : formData?.pincode;

  const handleRecipientChange = (e) => {
    const { name, value } = e.target;
    setRecipient(prev => ({ ...prev, [name]: value }));
    setErrorMessage('');
    if (recipientErrors[name]) setRecipientErrors(prev => ({ ...prev, [name]: '' }));
  };

  const [editingCustomizationItem, setEditingCustomizationItem] = useState(null);
  // Delivery charge quoted by the server. The courier is chosen automatically server-side;
  // the customer only ever sees the amount. { deliveryFee, quoteId }
  const [shippingQuote, setShippingQuote] = useState(null);
  const [fetchingShippingFee, setFetchingShippingFee] = useState(false);
  const [rateError, setRateError] = useState('');
  // Server-confirmed total, set when the server reports the total differs from what was displayed
  const [serverGrandTotal, setServerGrandTotal] = useState(null);

  const dynamicShippingFee = shippingQuote ? Number(shippingQuote.deliveryFee || 0) : 0;

  // Fetch the delivery charge for this pincode + cart
  useEffect(() => {
    const pin = String(deliveryPincode || '').trim();
    setServerGrandTotal(null);
    if (pin && /^\d{6}$/.test(pin)) {
      setFetchingShippingFee(true);
      setRateError('');
      api.post('/shipping/rates', { pincode: pin, items: cartItems })
        .then((res) => {
          if (res.data?.success && Number.isFinite(Number(res.data.deliveryFee))) {
            setShippingQuote({ deliveryFee: Number(res.data.deliveryFee), quoteId: res.data.quoteId || null });
          } else {
            setShippingQuote(null);
            setRateError('Delivery is not available for this pincode yet.');
          }
        })
        .catch((err) => {
          console.warn('Delivery charge fetch error:', err);
          setShippingQuote(null);
          setRateError(err.response?.data?.message || 'Could not calculate the delivery charge. Please try again.');
        })
        .finally(() => setFetchingShippingFee(false));
    } else {
      setShippingQuote(null);
    }
  }, [deliveryPincode, cartItems]);

  // Authentication & Empty Cart Guard
  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/login', { state: { from: '/checkout' }, replace: true });
      return;
    }
    if (!cartItems || cartItems.length === 0) {
      navigate('/shop', { replace: true });
    }
  }, [isAuthenticated, cartItems, navigate]);

  // Resume/reconcile any interrupted Razorpay payment session if the customer reloaded/returned
  useEffect(() => {
    if (!isAuthenticated) return;
    let rawPending = null;
    try { rawPending = sessionStorage.getItem('milasty_pending_payment'); } catch { return; }
    if (!rawPending) return;

    let parsed = null;
    try { parsed = JSON.parse(rawPending); } catch { return; }
    const pendingOrderId = parsed?.razorpayOrderId;
    const ageMs = Date.now() - Number(parsed?.createdAt || 0);
    if (!pendingOrderId || ageMs > 30 * 60 * 1000) {
      try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
      return;
    }

    let cancelled = false;
    api.get(`/payments/status/${encodeURIComponent(pendingOrderId)}`)
      .then((res) => {
        if (cancelled) return;
        if (res.data?.finalized && res.data?.orderId) {
          try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
          clearCart();
          navigate(`/order-success/${res.data.orderId}`, { replace: true });
        } else if (res.data?.status === 'cancelled' || res.data?.status === 'failed' || res.data?.status === 'expired') {
          try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
        }
      })
      .catch(() => {});

    return () => { cancelled = true; };
  }, [isAuthenticated, clearCart, navigate]);


  // Inline Add / Edit Address Form State
  const [addressModalForm, setAddressModalForm] = useState({
    fullName: '',
    phone: '',
    building: '',
    addressLine: '',
    city: '',
    state: '',
    pincode: '',
    addressType: 'Home',
  });
  const [savingAddress, setSavingAddress] = useState(false);

  const paymentMethod = 'Razorpay';
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [pendingPaymentRef, setPendingPaymentRef] = useState(() => {
    try {
      const saved = sessionStorage.getItem('milasty_pending_payment');
      if (!saved) return null;
      const parsed = JSON.parse(saved);
      if (parsed?.razorpayOrderId && Date.now() - Number(parsed.createdAt || 0) < 30 * 60 * 1000) {
        return parsed.razorpayOrderId;
      }
    } catch {}
    return null;
  });

  // Load Razorpay script dynamically
  useEffect(() => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    document.body.appendChild(script);
    return () => {
      document.body.removeChild(script);
    };
  }, []);

  // Sync formData when selectedAddressId or user addresses change
  useEffect(() => {
    if (savedAddresses.length > 0) {
      let target = savedAddresses.find(a => (a._id === selectedAddressId || a.id === selectedAddressId));
      if (!target) {
        target = savedAddresses.find(a => a.isDefault) || savedAddresses[0];
        if (target) {
          setSelectedAddressId(target._id || target.id);
        }
      }
      if (target) {
        setFormData(prev => ({
          ...prev,
          customerName: prev.customerName || target.fullName || user?.name || '',
          email: prev.email || user?.email || '',
          phone: target.phone || prev.phone || user?.phone || '',
          building: target.building || '',
          addressLine: target.addressLine || '',
          city: target.city || '',
          state: target.state || '',
          pincode: target.pincode || '',
        }));
        if (target.pincode && target.pincode.length === 6) {
          checkPincode(target.pincode.trim());
        }
      }
    }
  }, [selectedAddressId, user?.addresses]);

  // Auto check pincode on initial load if pincode present
  useEffect(() => {
    if (formData.pincode && formData.pincode.length === 6) {
      checkPincode(formData.pincode.trim());
    }
  }, []);

  // Revalidate cart availability and store availability against live backend on entering checkout
  useEffect(() => {
    refreshCartAvailability(true);
    refreshAvailability();
  }, [refreshCartAvailability, refreshAvailability]);

  // Handle switching selected address
  const handleSelectAddress = (addr) => {
    const addrId = addr._id || addr.id;
    setSelectedAddressId(addrId);
    setFormData(prev => ({
      ...prev,
      customerName: addr.fullName || prev.customerName,
      phone: addr.phone || prev.phone,
      building: addr.building || '',
      addressLine: addr.addressLine || '',
      city: addr.city || '',
      state: addr.state || '',
      pincode: addr.pincode || '',
    }));
    setShowAddressSelectModal(false);
    setErrorMessage('');
    if (addr.pincode && addr.pincode.length === 6) {
      checkPincode(addr.pincode.trim());
    }
  };

  // Open modal for adding a new address inline
  const handleOpenAddAddressInline = () => {
    setEditingAddrTarget(null);
    setAddressModalForm({
      fullName: user?.name || '',
      phone: user?.phone || '',
      building: '',
      addressLine: '',
      city: '',
      state: '',
      pincode: '',
      addressType: 'Home',
    });
    setShowAddressSelectModal(false);
    setShowAddEditAddressModal(true);
  };

  // Open modal for editing an address inline
  const handleOpenEditAddressInline = (addr) => {
    setEditingAddrTarget(addr);
    setAddressModalForm({
      fullName: addr.fullName || '',
      phone: addr.phone || '',
      building: addr.building || '',
      addressLine: addr.addressLine || '',
      city: addr.city || '',
      state: addr.state || '',
      pincode: addr.pincode || '',
      addressType: addr.addressType || 'Home',
    });
    setShowAddressSelectModal(false);
    setShowAddEditAddressModal(true);
  };

  // Save new / edited address inline
  const handleSaveAddressInline = async (e) => {
    e.preventDefault();
    const cleanPin = (addressModalForm.pincode || '').trim();
    if (!cleanPin || !/^\d{6}$/.test(cleanPin)) {
      setErrorMessage('Please enter a valid 6-digit Indian PIN code.');
      return;
    }

    setSavingAddress(true);
    try {
      let updatedList;
      if (editingAddrTarget) {
        const targetId = editingAddrTarget._id || editingAddrTarget.id;
        updatedList = await updateAddress(targetId, addressModalForm);
        setSelectedAddressId(targetId);
      } else {
        updatedList = await addAddress(addressModalForm);
        if (updatedList && updatedList.length > 0) {
          const newlyAdded = updatedList[updatedList.length - 1];
          setSelectedAddressId(newlyAdded._id || newlyAdded.id);
        }
      }
      setShowAddEditAddressModal(false);
      checkPincode(cleanPin);
    } catch (err) {
      setErrorMessage('Failed to save address. Please try again.');
    } finally {
      setSavingAddress(false);
    }
  };

  // Order total = products - discount + delivery (the server recalculates and is authoritative)
  const eligibleSubtotal = Math.max(0, roundPrice(subtotal - couponDiscountAmount));
  // Free delivery offer (Coupons tab) waives the courier charge; the server applies the same rule
  const effectiveDeliveryFee = isFreeDelivery ? 0 : roundPrice(dynamicShippingFee);

  const effectiveGrandTotal = serverGrandTotal !== null ? roundPrice(serverGrandTotal) : roundPrice(eligibleSubtotal + effectiveDeliveryFee);
  const canPay = Boolean(shippingQuote) && !fetchingShippingFee && !hasUnavailableItems;

  if (cartItems.length === 0) {
    return (
      <div style={{ padding: '6rem 0', textAlign: 'center', backgroundColor: 'var(--bg-main)', minHeight: '80vh' }}>
        <div style={{ maxWidth: '400px', margin: '0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1.25rem' }}>
          <ShoppingBag size={48} color="var(--accent-gold)" />
          <h2 style={{ fontFamily: 'var(--font-serif)', color: 'var(--text-light)', fontSize: '1.8rem', fontWeight: '800' }}>Your cart is empty</h2>
          <p style={{ color: 'var(--text-muted)', fontSize: '0.95rem' }}>Add some premium millet bakes to your basket to proceed.</p>
          <button onClick={() => navigate('/shop')} className="btn-primary" style={{ padding: '0.85rem 2rem', backgroundColor: 'var(--accent-gold)', color: '#24130D', border: 'none', borderRadius: '999px', cursor: 'pointer', fontWeight: '700' }}>
            Back to Shop
          </button>
        </div>
      </div>
    );
  }

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
    setErrorMessage('');
    if (fieldErrors[name]) {
      setFieldErrors(prev => ({ ...prev, [name]: '' }));
    }
  };

  const validateForm = () => {
    const errors = {};
    if (!formData.customerName.trim()) errors.customerName = 'Full name is required';

    // Phone validation
    const phoneVal = formData.phone.trim();
    if (!phoneVal) {
      errors.phone = 'Mobile number is required';
    } else if (!/^\d{10}$/.test(phoneVal.replace(/[\s-+]/g, '').slice(-10))) {
      errors.phone = 'Please enter a valid 10-digit mobile number';
    }

    // The buyer's own address is only needed when the order is delivered to them
    if (!deliverToOther) {
      if (!formData.addressLine.trim()) errors.addressLine = 'Street address is required';
      if (!formData.city.trim()) errors.city = 'City is required';
      if (!formData.state.trim()) errors.state = 'State is required';

      const pinVal = formData.pincode.trim();
      if (!pinVal) {
        errors.pincode = 'Pincode is required';
      } else if (!/^\d{6}$/.test(pinVal)) {
        errors.pincode = 'Please enter a valid 6-digit pincode';
      }
    }

    const rErrors = {};
    if (deliverToOther) {
      if (!recipient.name.trim()) rErrors.name = "Recipient's name is required";
      if (!/^\d{10}$/.test(recipient.phone.replace(/[\s-+]/g, '').slice(-10))) rErrors.phone = 'Enter a valid 10-digit mobile number';
      if (!recipient.addressLine.trim()) rErrors.addressLine = 'Street address is required';
      if (!recipient.city.trim()) rErrors.city = 'City is required';
      if (!recipient.state.trim()) rErrors.state = 'State is required';
      if (!/^\d{6}$/.test(recipient.pincode.trim())) rErrors.pincode = 'Enter a valid 6-digit pincode';
    }

    setFieldErrors(errors);
    setRecipientErrors(rErrors);
    return Object.keys(errors).length === 0 && Object.keys(rErrors).length === 0;
  };

  const handlePlaceOrder = async (e) => {
    e.preventDefault();

    if (!validateForm()) {
      setErrorMessage(deliverToOther
        ? "Please check your details and the recipient's delivery address."
        : 'Please correct the validation errors in delivery details.');
      return;
    }

    if (!shippingQuote) {
      setErrorMessage(rateError || 'Please wait while we calculate the delivery charge for your pincode.');
      return;
    }

    const latestMap = await refreshCartAvailability(true);
    const liveUnavailable = cartItems.some((item) => !isCartItemAvailable(item, latestMap));
    if (hasUnavailableItems || liveUnavailable) {
      setErrorMessage('One or more items in your cart are currently unavailable. Please remove them to complete checkout.');
      return;
    }

    setLoading(true);
    setErrorMessage('');

    try {
      // Block duplicate payment attempts while a previous Razorpay payment is awaiting verification/finalization
      if (pendingPaymentRef) {
        try {
          const checkRes = await api.get(`/payments/status/${encodeURIComponent(pendingPaymentRef)}`);
          if (checkRes.data?.finalized && checkRes.data?.orderId) {
            try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
            setPendingPaymentRef(null);
            clearCart();
            navigate(`/order-success/${checkRes.data.orderId}`);
            return;
          }
          if (
            checkRes.data?.paymentCaptured === true ||
            checkRes.data?.status === 'paid' ||
            checkRes.data?.status === 'created' ||
            checkRes.data?.status === 'captured_pending'
          ) {
            setErrorMessage(
              `Your previous payment (ref: ${pendingPaymentRef}) is still being checked. Please wait and do not pay again. If amount was debited, contact our helpline.`
            );
            setLoading(false);
            return;
          }
          // Terminal unpaid status (failed/cancelled/expired) — clear guard safely
          try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
          setPendingPaymentRef(null);
        } catch {
          setErrorMessage(
            `Checking status of your previous payment (ref: ${pendingPaymentRef}). Please do not pay again until verification completes.`
          );
          setLoading(false);
          return;
        }
      }

      // Re-verify store availability from backend before creating any new payment session
      const liveAvailability = await refreshAvailability();
      if (!liveAvailability.confirmed) {
        setErrorMessage('Unable to confirm store availability right now. Please try again in a moment.');
        setLoading(false);
        return;
      }
      if (liveAvailability.ordersPaused) {
        setErrorMessage(liveAvailability.pauseMessage || 'Orders are temporarily paused.');
        setLoading(false);
        return;
      }

      const checkoutPayload = {
        userId: user?.id || user?._id || null,
        customerName: formData.customerName,
        email: formData.email,
        phone: formData.phone,
        shippingAddress: deliverToOther
          ? {
              building: recipient.building,
              addressLine: recipient.addressLine,
              city: recipient.city,
              state: recipient.state,
              country: 'India',
              pincode: recipient.pincode.trim(),
            }
          : {
              building: formData.building,
              addressLine: formData.addressLine,
              city: formData.city,
              state: formData.state,
              country: 'India',
              pincode: formData.pincode,
            },
        pincode: deliverToOther ? recipient.pincode.trim() : formData.pincode,
        recipient: deliverToOther ? { name: recipient.name.trim(), phone: recipient.phone } : null,
        items: cartItems,
        couponCode: appliedCoupon ? appliedCoupon.code : null,
        paymentMethod: 'Razorpay',
        selectedAddressId: selectedAddressId || null,
        // The quote the customer saw. The server reuses it (same rate, same amount) and refuses to
        // charge a different amount without showing it to the customer first.
        quoteId: shippingQuote.quoteId,
        expectedDeliveryFee: shippingQuote.deliveryFee,
        expectedGrandTotal: effectiveGrandTotal,
      };

      // ONLINE RAZORPAY FLOW: Create payment session (No order in DB yet!)
      console.log('Initiating payment session on server...');
      let sessionRes;
      try {
        sessionRes = await api.post('/payments/create-session', checkoutPayload);
      } catch (err) {
        const data = err.response?.data;
        if (err.response?.status === 409 && (data?.code === 'SHIPPING_CHANGED' || data?.code === 'TOTAL_CHANGED')) {
          // Amount changed on the server — show the new amount and let the customer confirm
          setShippingQuote({ deliveryFee: Number(data.deliveryFee), quoteId: data.quoteId || null });
          if (data.code === 'TOTAL_CHANGED') setServerGrandTotal(Number(data.grandTotal));
          setErrorMessage(data.message);
          setLoading(false);
          return;
        }
        if (err.response?.status === 409 && data?.code === 'STORE_ORDERS_PAUSED') {
          applyServerAvailability({ ordersPaused: true, pauseMessage: data.pauseMessage || data.message });
          setErrorMessage(data.message || 'Orders are temporarily paused.');
          setLoading(false);
          return;
        }
        if (data?.code === 'ITEM_UNAVAILABLE' || data?.code === 'INVALID_VARIANT' || data?.code === 'INVALID_CART_ITEM') {
          await refreshCartAvailability(true);
          setErrorMessage(data.message || 'One or more items in your cart need to be updated before checkout.');
          setLoading(false);
          return;
        }
        throw err;
      }
      const { keyId, razorpayOrderId, amount, currency, grandTotal, deliveryFee } = sessionRes.data;

      console.log('Razorpay payment session created on backend', {
        razorpayOrderId,
        amountPaise: amount,
        grandTotalRupees: grandTotal,
        deliveryFee,
      });

      const postWithRetry = async (url, body) => {
        for (const waitMs of [0, 700, 1500]) {
          if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
          try {
            return await api.post(url, body);
          } catch (e) {
            if (e.response?.status >= 400 && e.response?.status < 500) throw e;
            if (waitMs === 1500) throw e;
          }
        }
      };

      const pollOrderStatus = async (rzpId) => {
        for (let p = 0; p < 3; p++) {
          await new Promise((r) => setTimeout(r, 1200));
          const res = await api.get(`/payments/status/${encodeURIComponent(rzpId)}`);
          if (res.data?.finalized && res.data?.orderId) return res.data.orderId;
        }
        return null;
      };

      const options = {
        key: keyId,
        amount, // In Paise (exact subtotal - discount + delivery_fee)
        currency,
        name: 'MILASTY Foods',
        description: 'Artisan Millet Bakes Purchase',
        image: '/images/image3.jpeg',
        order_id: razorpayOrderId,
        handler: async function (response) {
          console.log('Razorpay payment response captured:', response);
          try {
            const verifyRes = await postWithRetry('/payments/verify', {
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            });
            if (verifyRes.data.success) {
              try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
              setPendingPaymentRef(null);
              clearCart();
              navigate(`/order-success/${verifyRes.data.orderId}`);
              return;
            }
          } catch (err) {
            console.error('Razorpay payment verification failed on backend:', err);
            const rzpRef = response.razorpay_order_id || razorpayOrderId;
            try {
              const recoveredId = await pollOrderStatus(rzpRef);
              if (recoveredId) {
                try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
                setPendingPaymentRef(null);
                clearCart();
                navigate(`/order-success/${recoveredId}`);
                return;
              }
            } catch {}
            const isBadSig = err.response?.status === 400 && err.response?.data?.code === 'INVALID_PAYMENT_SIGNATURE';
            const isCaptureVerified = err.response?.data?.paymentCaptured === true;
            if (isBadSig) {
              try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
              setPendingPaymentRef(null);
              setErrorMessage('Error verifying payment signature. If amount was debited, contact our helpline.');
            } else if (isCaptureVerified) {
              setPendingPaymentRef(rzpRef);
              setErrorMessage(
                err.response?.data?.message ||
                `Your payment was received, but order confirmation is still finalizing. Please do not pay again. If amount was debited, contact our helpline (ref: ${rzpRef}).`
              );
            } else {
              // Generic network error or HMAC-only/unknown capture status — never claim "payment received" unverified
              setPendingPaymentRef(rzpRef);
              setErrorMessage(
                `We are still checking your payment status. Please do not pay again yet. If amount was debited, contact our helpline (ref: ${rzpRef}).`
              );
            }
            setLoading(false);
          }
        },
        prefill: {
          name: formData.customerName,
          email: formData.email,
          contact: formData.phone,
        },
        theme: {
          color: '#381423', // Deep Plum
        },
        modal: {
          ondismiss: function () {
            console.warn('Razorpay checkout dismissed/cancelled by user');
            try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
            setPendingPaymentRef(null);
            api.post('/payments/cancel', { razorpay_order_id: razorpayOrderId }).catch(() => { });
            setErrorMessage('Payment was cancelled. Your order has not been placed. You can try again whenever you\'re ready.');
            setLoading(false);
          }
        }
      };

      if (!window.Razorpay) {
        setErrorMessage('Payment gateway could not be loaded. Please refresh and try again.');
        setLoading(false);
        return;
      }

      try {
        sessionStorage.setItem('milasty_pending_payment', JSON.stringify({ razorpayOrderId, createdAt: Date.now() }));
        setPendingPaymentRef(razorpayOrderId);
      } catch {}

      console.log('Opening Razorpay Checkout...');
      const rzp = new window.Razorpay(options);
      rzp.on('payment.failed', function (response) {
        console.error('Razorpay payment failed:', response.error);
        try { sessionStorage.removeItem('milasty_pending_payment'); } catch {}
        setPendingPaymentRef(null);
        api.post('/payments/fail', { razorpay_order_id: razorpayOrderId }).catch(() => {});
        setErrorMessage(`Payment failed: ${response.error?.description || 'Unknown error'}. Please try again.`);
        setLoading(false);
      });
      rzp.open();
    } catch (error) {
      console.error('Razorpay payment session failed:', error);
      setErrorMessage(error.response?.data?.message || 'Error processing your order. Please try again.');
      setLoading(false);
    }
  };

  if (ordersPaused) {
    return (
      <div style={{
        minHeight: '100vh',
        backgroundColor: '#F5EBDD',
        backgroundImage: 'linear-gradient(rgba(245, 235, 221, 0.25), rgba(245, 235, 221, 0.25)), url(/images/about_background_image.jpeg)',
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundAttachment: 'fixed',
        padding: '4rem 1.25rem 5rem',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
      }}>
        <div style={{
          maxWidth: '580px',
          width: '100%',
          backgroundColor: '#FBF6ED',
          borderRadius: '24px',
          border: '1px solid #E4D1B7',
          boxShadow: '0 10px 35px rgba(43, 20, 11, 0.08)',
          padding: '2.5rem 2rem',
          textAlign: 'center',
        }}>
          <div style={{
            width: '68px',
            height: '68px',
            borderRadius: '50%',
            backgroundColor: '#FFF7ED',
            border: '1.5px solid #FDBA74',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 1.25rem',
          }}>
            <PauseCircle size={34} color="#C2410C" />
          </div>
          <h1 style={{ fontFamily: 'var(--font-serif)', fontSize: '1.9rem', fontWeight: '800', color: '#2B140B', margin: '0 0 0.75rem' }}>
            Orders Temporarily Paused
          </h1>
          <p style={{ fontSize: '0.96rem', color: '#5A3422', lineHeight: 1.6, margin: '0 0 1.25rem', fontWeight: '600' }}>
            {pauseMessage}
          </p>
          <p style={{ fontSize: '0.82rem', color: '#6B584C', margin: '0 0 1.75rem' }}>
            Don&apos;t worry — all items in your cart are safely saved. You can keep browsing or return when orders resume.
          </p>
          <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => navigate('/shop')}
              style={{
                padding: '0.85rem 1.85rem',
                borderRadius: '999px',
                border: 'none',
                backgroundColor: '#2F6B3A',
                color: '#FFFFFF',
                fontWeight: '800',
                fontSize: '0.9rem',
                cursor: 'pointer',
                boxShadow: '0 4px 14px rgba(47, 107, 58, 0.25)',
              }}
            >
              Continue Shopping
            </button>
            <button
              type="button"
              onClick={() => navigate('/cart')}
              style={{
                padding: '0.85rem 1.6rem',
                borderRadius: '999px',
                border: '1.5px solid #D8CCB8',
                backgroundColor: '#FFFFFF',
                color: '#2B140B',
                fontWeight: '700',
                fontSize: '0.9rem',
                cursor: 'pointer',
              }}
            >
              View Saved Cart
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{
      minHeight: '100vh',
      backgroundColor: '#F5EBDD',
      backgroundImage: 'linear-gradient(rgba(245, 235, 221, 0.25), rgba(245, 235, 221, 0.25)), url(/images/about_background_image.jpeg)',
      backgroundSize: 'cover',
      backgroundPosition: 'center',
      backgroundAttachment: 'fixed',
      padding: '3rem 0 5rem',
      color: '#2B140B'
    }}>
      <div className="container" style={{ maxWidth: '1150px' }}>

        {/* Step Indicator Header Banner */}
        <div style={{
          padding: '2.5rem 2rem 2rem',
          textAlign: 'center',
          backgroundColor: '#FBF6ED',
          marginBottom: '2.5rem',
          borderRadius: '24px',
          border: '1px solid #E4D1B7',
          boxShadow: '0 4px 20px rgba(43, 20, 11, 0.05)',
        }}>
          <h1 style={{ fontSize: '2.5rem', fontFamily: 'var(--font-serif)', color: '#2B140B', marginBottom: '0.4rem', fontWeight: '800', margin: '0 0 0.4rem' }}>
            Checkout
          </h1>
          <p style={{ color: '#6B584C', fontSize: '0.95rem', margin: '0 0 1.75rem', fontWeight: '500' }}>
            Almost there! Let's get your bakes to you.
          </p>

          {/* 3 Step Progress Indicator */}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '1.25rem', justifyContent: 'center', flexWrap: 'wrap' }}>
            {/* Step 1: Cart */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.35rem' }}>
              <div style={{ width: '32px', height: '32px', borderRadius: '50%', backgroundColor: '#2F6B3A', color: '#FFFFFF', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: '800', fontSize: '0.85rem' }}>
                1
              </div>
              <span style={{ fontSize: '0.7rem', fontWeight: '800', color: '#2F6B3A', letterSpacing: '0.08em' }}>CART</span>
            </div>

            <div style={{ width: '40px', height: '2px', backgroundColor: '#E4D1B7', marginTop: '-14px' }} />

            {/* Step 2: Delivery & Payment */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.35rem' }}>
              <div style={{ width: '32px', height: '32px', borderRadius: '50%', backgroundColor: '#2F6B3A', color: '#FFFFFF', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: '800', fontSize: '0.85rem', border: '2px solid #2F6B3A' }}>
                2
              </div>
              <span style={{ fontSize: '0.7rem', fontWeight: '800', color: '#2B140B', letterSpacing: '0.08em' }}>DELIVERY &amp; PAYMENT</span>
            </div>

            <div style={{ width: '40px', height: '2px', backgroundColor: '#E4D1B7', marginTop: '-14px' }} />

            {/* Step 3: Confirmation */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', alignItems: 'center' }}>
              <div style={{ width: '32px', height: '32px', borderRadius: '50%', backgroundColor: '#EFE1CF', color: '#A38C7A', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: '800', fontSize: '0.85rem' }}>
                3
              </div>
              <span style={{ fontSize: '0.7rem', fontWeight: '800', color: '#A38C7A', letterSpacing: '0.08em' }}>CONFIRMATION</span>
            </div>
          </div>
        </div>

        {/* Checkout Form */}
        <form onSubmit={handlePlaceOrder} className="checkout-form" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: '2.5rem', alignItems: 'start' }}>

          {/* LEFT: Shipping Details & Payments */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>

            {/* Delivery address details card */}
            <div style={{
              padding: '2rem',
              backgroundColor: '#FBF6ED',
              borderRadius: '24px',
              border: '1px solid #E4D1B7',
              boxShadow: '0 4px 20px rgba(43, 20, 11, 0.05)',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                <h2 style={{ fontSize: '1.25rem', fontFamily: 'var(--font-serif)', color: '#2B140B', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '0.5rem', margin: 0 }}>
                  <Truck size={20} color="#2F6B3A" />
                  <span>1. Delivery Address</span>
                </h2>

                {savedAddresses.length > 0 && !deliverToOther && (
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      type="button"
                      onClick={() => setShowAddressSelectModal(true)}
                      style={{
                        padding: '0.45rem 0.95rem',
                        fontSize: '0.78rem',
                        fontWeight: '800',
                        borderRadius: '999px',
                        border: '1px solid #2F6B3A',
                        backgroundColor: '#EAEFE5',
                        color: '#2F6B3A',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                      }}
                    >
                      <MapPin size={13} />
                      <span>Change Address ({savedAddresses.length})</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleOpenAddAddressInline}
                      style={{
                        padding: '0.45rem 0.85rem',
                        fontSize: '0.78rem',
                        fontWeight: '800',
                        borderRadius: '999px',
                        border: '1px solid #E4D1B7',
                        backgroundColor: '#FFFFFF',
                        color: '#2B140B',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                      }}
                    >
                      <Plus size={13} />
                      <span>Add New</span>
                    </button>
                  </div>
                )}
              </div>

              {/* DELIVER TO SOMEONE ELSE TOGGLE */}
              <button
                type="button"
                role="switch"
                aria-checked={deliverToOther}
                onClick={() => { setDeliverToOther(v => !v); setErrorMessage(''); }}
                style={{
                  width: '100%', display: 'flex', alignItems: 'center', gap: '0.85rem', textAlign: 'left',
                  padding: '0.9rem 1rem', marginBottom: '1.25rem', borderRadius: '14px', cursor: 'pointer',
                  backgroundColor: deliverToOther ? '#EAEFE5' : '#FFFFFF',
                  border: deliverToOther ? '1.5px solid #2F6B3A' : '1.5px solid #E4D1B7',
                  fontFamily: 'inherit',
                }}
              >
                <Gift size={20} color="#2F6B3A" style={{ flexShrink: 0 }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: '0.9rem', fontWeight: 800, color: '#2B140B' }}>Deliver to someone else</div>
                  <div style={{ fontSize: '0.76rem', color: '#6B584C', fontWeight: 600 }}>Send this order to a friend or family member's address</div>
                </div>
                <div style={{
                  width: '42px', height: '24px', borderRadius: '999px', flexShrink: 0, position: 'relative',
                  backgroundColor: deliverToOther ? '#2F6B3A' : '#D8CCB8', transition: 'background-color 0.2s',
                }}>
                  <div style={{
                    position: 'absolute', top: '3px', left: deliverToOther ? '21px' : '3px', width: '18px', height: '18px',
                    borderRadius: '50%', backgroundColor: '#FFFFFF', transition: 'left 0.2s', boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                  }} />
                </div>
              </button>

              {/* SAVED ADDRESS SELECTOR CARD */}
              {deliverToOther ? null : savedAddresses.length > 0 && selectedAddress ? (
                <div
                  style={{
                    backgroundColor: '#FFFFFF',
                    borderRadius: '16px',
                    padding: '1.25rem',
                    border: '1.5px solid #2F6B3A',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.85rem',
                    marginBottom: '1.5rem',
                    transition: 'border-color 0.2s'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontSize: '0.68rem', fontWeight: '800', textTransform: 'uppercase', backgroundColor: '#EAEFE5', color: '#2F6B3A', padding: '0.2rem 0.6rem', borderRadius: '6px' }}>
                        {selectedAddress.addressType || 'Home'}
                      </span>
                      {selectedAddress.isDefault && (
                        <span style={{ fontSize: '0.65rem', fontWeight: '800', textTransform: 'uppercase', backgroundColor: '#2F6B3A', color: '#FFFFFF', padding: '0.15rem 0.5rem', borderRadius: '999px' }}>
                          Default Address
                        </span>
                      )}
                      <span style={{ fontSize: '0.7rem', fontWeight: '800', color: '#2F6B3A', display: 'inline-flex', alignItems: 'center', gap: '0.2rem', marginLeft: '0.25rem' }}>
                        <CheckCircle2 size={13} /> Selected
                      </span>
                    </div>

                    <div style={{ display: 'flex', gap: '0.6rem' }}>
                      <button
                        type="button"
                        onClick={() => handleOpenEditAddressInline(selectedAddress)}
                        style={{ background: 'none', border: 'none', color: '#6B584C', fontSize: '0.78rem', fontWeight: '800', cursor: 'pointer', padding: 0 }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddressSelectModal(true)}
                        style={{ background: 'none', border: 'none', color: '#2F6B3A', fontSize: '0.78rem', fontWeight: '800', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
                      >
                        Change
                      </button>
                    </div>
                  </div>

                  <div>
                    <div style={{ fontWeight: '850', color: '#2B140B', fontSize: '0.98rem' }}>
                      {selectedAddress.fullName || formData.customerName}
                    </div>
                    <div style={{ fontSize: '0.88rem', color: '#5A3422', lineHeight: '1.5', marginTop: '0.25rem' }}>
                      {selectedAddress.building && `${selectedAddress.building}, `}{selectedAddress.addressLine}, {selectedAddress.city}, {selectedAddress.state} - <strong style={{ color: '#2B140B', fontFamily: 'monospace' }}>{selectedAddress.pincode}</strong>
                    </div>
                    <div style={{ fontSize: '0.8rem', color: '#6B584C', marginTop: '0.3rem', fontWeight: '600' }}>
                      Phone: {selectedAddress.phone || formData.phone}
                    </div>
                  </div>

                  {/* All India Delivery Available Badge */}
                  <AllIndiaDeliveryBadge compact style={{ marginTop: '0.65rem' }} />
                </div>
              ) : savedAddresses.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '1.75rem', backgroundColor: '#F3EDE2', borderRadius: '16px', border: '1.5px dashed #D8CCB8', marginBottom: '1.5rem' }}>
                  <MapPin size={32} color="#2F6B3A" style={{ margin: '0 auto 0.5rem' }} />
                  <div style={{ fontSize: '0.9rem', fontWeight: '800', color: '#2B140B', marginBottom: '0.25rem' }}>No saved delivery addresses found</div>
                  <p style={{ fontSize: '0.8rem', color: '#6B584C', margin: '0 0 1rem 0' }}>Add a delivery address below to proceed with your order.</p>
                  <button
                    type="button"
                    onClick={handleOpenAddAddressInline}
                    style={{
                      padding: '0.65rem 1.35rem',
                      fontSize: '0.82rem',
                      fontWeight: '800',
                      borderRadius: '999px',
                      backgroundColor: '#2F6B3A',
                      color: '#FFFFFF',
                      border: 'none',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                    }}
                  >
                    <Plus size={15} />
                    <span>Add New Address</span>
                  </button>
                </div>
              ) : null}

              {/* Form Input Fields */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>

                {deliverToOther && (
                  <div style={{ fontSize: '0.8rem', fontWeight: 800, color: '#2F6B3A', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    Your details
                  </div>
                )}

                {/* Full name input */}
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Full Name *</label>
                  <input
                    type="text"
                    required
                    name="customerName"
                    value={formData.customerName}
                    onChange={handleInputChange}
                    placeholder="Vansh Mittal"
                    style={{ width: '100%', padding: '0.75rem 0.95rem', borderRadius: '12px', border: fieldErrors.customerName ? '1.5px solid #C0392B' : '1.5px solid #D8CCB8', fontSize: '0.9rem', outline: 'none', fontFamily: 'inherit', backgroundColor: '#F3EDE2', color: '#2B140B', fontWeight: '600' }}
                  />
                  {fieldErrors.customerName && <span style={{ fontSize: '0.75rem', color: '#C0392B', fontWeight: '600', marginTop: '0.25rem', display: 'block' }}>{fieldErrors.customerName}</span>}
                </div>

                {/* Email and Phone grid */}
                <div className="checkout-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1rem' }}>
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Email <span style={{ fontSize: '0.72rem', fontWeight: 600, textTransform: 'none', letterSpacing: 0, color: '#8C7766' }}>(Optional)</span></label>
                    <input
                      type="email"
                      name="email"
                      value={formData.email}
                      onChange={handleInputChange}
                      placeholder="mvansh322@gmail.com"
                      style={{ width: '100%', padding: '0.75rem 0.95rem', borderRadius: '12px', border: '1.5px solid #D8CCB8', fontSize: '0.9rem', outline: 'none', fontFamily: 'inherit', backgroundColor: '#F3EDE2', color: '#2B140B', fontWeight: '600' }}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Mobile Number *</label>
                    <input
                      type="tel"
                      required
                      name="phone"
                      value={formData.phone}
                      onChange={handleInputChange}
                      placeholder="8791383595"
                      style={{ width: '100%', padding: '0.75rem 0.95rem', borderRadius: '12px', border: fieldErrors.phone ? '1.5px solid #C0392B' : '1.5px solid #D8CCB8', fontSize: '0.9rem', outline: 'none', fontFamily: 'inherit', backgroundColor: '#F3EDE2', color: '#2B140B', fontWeight: '600' }}
                    />
                    {fieldErrors.phone && <span style={{ fontSize: '0.75rem', color: '#C0392B', fontWeight: '600', marginTop: '0.25rem', display: 'block' }}>{fieldErrors.phone}</span>}
                  </div>
                </div>

                {!deliverToOther && (<>
                {/* Building / House Details */}
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Flat / House / Building Details</label>
                  <input
                    type="text"
                    name="building"
                    value={formData.building}
                    onChange={handleInputChange}
                    placeholder="Flat 402, B Block, Royal Palm Apartments"
                    style={{ width: '100%', padding: '0.75rem 0.95rem', borderRadius: '12px', border: '1.5px solid #D8CCB8', fontSize: '0.9rem', outline: 'none', fontFamily: 'inherit', backgroundColor: '#F3EDE2', color: '#2B140B', fontWeight: '600' }}
                  />
                </div>

                {/* Area / Locality */}
                <div>
                  <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Area / Locality *</label>
                  <textarea
                    rows={2}
                    required
                    name="addressLine"
                    value={formData.addressLine}
                    onChange={handleInputChange}
                    placeholder="Sector 76"
                    style={{ width: '100%', padding: '0.75rem 0.95rem', borderRadius: '12px', border: fieldErrors.addressLine ? '1.5px solid #C0392B' : '1.5px solid #D8CCB8', fontSize: '0.9rem', outline: 'none', fontFamily: 'inherit', backgroundColor: '#F3EDE2', color: '#2B140B', fontWeight: '600', resize: 'none' }}
                  />
                  {fieldErrors.addressLine && <span style={{ fontSize: '0.75rem', color: '#C0392B', fontWeight: '600', marginTop: '0.25rem', display: 'block' }}>{fieldErrors.addressLine}</span>}
                </div>

                {/* City, State, Pincode grid */}
                <div className="checkout-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.75rem' }}>
                  <div>
                    <label style={{ fontSize: '0.75rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>City *</label>
                    <input
                      type="text"
                      required
                      name="city"
                      value={formData.city}
                      onChange={handleInputChange}
                      placeholder="Noida"
                      style={{ width: '100%', padding: '0.75rem 0.75rem', borderRadius: '12px', border: fieldErrors.city ? '1.5px solid #C0392B' : '1.5px solid #D8CCB8', fontSize: '0.88rem', outline: 'none', fontFamily: 'inherit', backgroundColor: '#F3EDE2', color: '#2B140B', fontWeight: '600' }}
                    />
                    {fieldErrors.city && <span style={{ fontSize: '0.72rem', color: '#C0392B', fontWeight: '600', marginTop: '0.25rem', display: 'block' }}>{fieldErrors.city}</span>}
                  </div>
                  <div>
                    <label style={{ fontSize: '0.75rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>State *</label>
                    <input
                      type="text"
                      required
                      name="state"
                      value={formData.state}
                      onChange={handleInputChange}
                      placeholder="Uttar Pradesh"
                      style={{ width: '100%', padding: '0.75rem 0.75rem', borderRadius: '12px', border: fieldErrors.state ? '1.5px solid #C0392B' : '1.5px solid #D8CCB8', fontSize: '0.88rem', outline: 'none', fontFamily: 'inherit', backgroundColor: '#F3EDE2', color: '#2B140B', fontWeight: '600' }}
                    />
                    {fieldErrors.state && <span style={{ fontSize: '0.72rem', color: '#C0392B', fontWeight: '600', marginTop: '0.25rem', display: 'block' }}>{fieldErrors.state}</span>}
                  </div>
                  <div>
                    <label style={{ fontSize: '0.75rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Pincode *</label>
                    <input
                      type="text"
                      required
                      maxLength={6}
                      name="pincode"
                      value={formData.pincode}
                      onChange={handleInputChange}
                      placeholder="263153"
                      style={{ width: '100%', padding: '0.75rem 0.75rem', borderRadius: '12px', border: fieldErrors.pincode ? '1.5px solid #C0392B' : '1.5px solid #D8CCB8', fontSize: '0.88rem', outline: 'none', fontFamily: 'monospace', fontWeight: '700', backgroundColor: '#F3EDE2', color: '#2B140B' }}
                    />
                    {fieldErrors.pincode && <span style={{ fontSize: '0.72rem', color: '#C0392B', fontWeight: '600', marginTop: '0.25rem', display: 'block' }}>{fieldErrors.pincode}</span>}
                  </div>
                </div>
                </>)}

                {/* Recipient's delivery details ("Deliver to someone else") */}
                {deliverToOther && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', marginTop: '0.5rem', paddingTop: '1.25rem', borderTop: '1px dashed #D8CCB8' }}>
                    <div>
                      <div style={{ fontSize: '0.8rem', fontWeight: 800, color: '#2F6B3A', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Recipient's details</div>
                      <div style={{ fontSize: '0.76rem', color: '#6B584C', marginTop: '0.2rem' }}>The courier will deliver to this person and call this number.</div>
                    </div>
                    {[
                      [{ name: 'name', label: "Recipient's Name *", placeholder: 'Full name' }, { name: 'phone', label: 'Mobile Number *', placeholder: '10-digit mobile', type: 'tel' }],
                      [{ name: 'building', label: 'Flat / House / Building', placeholder: 'Flat 402, B Block' }],
                      [{ name: 'addressLine', label: 'Area / Locality *', placeholder: 'Street, area, landmark' }],
                      [{ name: 'city', label: 'City *', placeholder: 'City' }, { name: 'state', label: 'State *', placeholder: 'State' }, { name: 'pincode', label: 'Pincode *', placeholder: '6 digits', maxLength: 6 }],
                    ].map((row) => (
                      <div key={row[0].name} className="checkout-grid" style={{ display: 'grid', gridTemplateColumns: `repeat(${row.length}, 1fr)`, gap: '0.75rem' }}>
                        {row.map((f) => (
                          <div key={f.name}>
                            <label style={{ fontSize: '0.75rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{f.label}</label>
                            <input
                              type={f.type || 'text'}
                              name={f.name}
                              maxLength={f.maxLength}
                              value={recipient[f.name]}
                              onChange={handleRecipientChange}
                              placeholder={f.placeholder}
                              style={{ width: '100%', padding: '0.75rem 0.85rem', borderRadius: '12px', border: recipientErrors[f.name] ? '1.5px solid #C0392B' : '1.5px solid #D8CCB8', fontSize: '0.88rem', outline: 'none', fontFamily: f.name === 'pincode' ? 'monospace' : 'inherit', backgroundColor: '#F3EDE2', color: '#2B140B', fontWeight: '600', boxSizing: 'border-box' }}
                            />
                            {recipientErrors[f.name] && <div style={{ fontSize: '0.72rem', color: '#C0392B', fontWeight: '600', marginTop: '0.25rem' }}>{recipientErrors[f.name]}</div>}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

          </div>


          {/* RIGHT: Order Summary details */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', position: 'sticky', top: '100px' }}>
            <div style={{
              padding: '2rem',
              backgroundColor: '#FBF6ED',
              borderRadius: '24px',
              border: '1px solid #E4D1B7',
              boxShadow: '0 4px 20px rgba(43, 20, 11, 0.05)',
            }}>
              <h3 style={{ fontSize: '1.3rem', fontFamily: 'var(--font-serif)', color: '#2B140B', fontWeight: '800', margin: '0 0 1.25rem' }}>
                Order Summary
              </h3>

              {hasUnavailableItems && (
                <div style={{
                  padding: '0.85rem 1rem',
                  borderRadius: '12px',
                  backgroundColor: '#FEF2F2',
                  border: '1px solid #FCA5A5',
                  color: '#991B1B',
                  fontSize: '0.82rem',
                  fontWeight: '700',
                  marginBottom: '1rem',
                  lineHeight: 1.4,
                }}>
                  {unavailableCartItems.length === 1
                    ? '1 item in your cart is currently unavailable. Please remove it before paying.'
                    : `${unavailableCartItems.length} items in your cart are currently unavailable. Please remove them before paying.`}
                </div>
              )}

              {/* Items listing */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem', paddingBottom: '1.5rem', borderBottom: '1px solid #E4D1B7' }}>
                {cartItems.map((item, idx) => {
                  const itemKey = item.cartItemId || item.key || item.id;
                  const itemAvailable = isCartItemAvailable(item);
                  return (
                  <div key={itemKey || idx} style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', paddingBottom: '0.85rem', borderBottom: idx === cartItems.length - 1 ? 'none' : '1px dashed #E4D1B7', opacity: itemAvailable ? 1 : 0.8 }}>
                    <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
                      <img
                        src={item.image}
                        alt={item.title}
                        style={{ width: '64px', height: '64px', objectFit: 'cover', borderRadius: '12px', border: '1px solid #E4D1B7', flexShrink: 0 }}
                      />
                      <div style={{ flexGrow: 1 }}>
                        <h4 style={{ fontSize: '0.92rem', fontWeight: '800', color: '#2B140B', margin: '0 0 0.15rem 0', lineHeight: '1.25' }}>{item.title}</h4>
                        {!itemAvailable && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '0.68rem', fontWeight: '800', backgroundColor: '#FEE2E2', color: '#991B1B', border: '1px solid #FCA5A5', padding: '0.1rem 0.45rem', borderRadius: '6px' }}>
                              Temporarily Unavailable
                            </span>
                            <button
                              type="button"
                              onClick={() => removeFromCart(itemKey)}
                              style={{ background: 'none', border: 'none', color: '#C0392B', fontSize: '0.72rem', fontWeight: '800', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
                            >
                              Remove
                            </button>
                          </div>
                        )}
                        <div style={{ fontSize: '0.78rem', color: '#6B584C', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '0.78rem' }}>Qty: {item.quantity} • {item.variantName || 'Standard Pack'}</span>
                          <VariantEditButton item={item} />
                        </div>
                      </div>
                      <span style={{ fontWeight: '900', color: '#2B140B', fontSize: '1.05rem', flexShrink: 0 }}>
                        ₹{formatPrice(item.totalPrice ?? (Number(item.unitPrice ?? item.price ?? 0) * Number(item.quantity || 1)))}
                      </span>
                    </div>

                    {/* Per-Item Special Instruction */}
                    {item.customization_note ? (
                      <div style={{
                        padding: '0.5rem 0.75rem',
                        backgroundColor: '#FBF6EE',
                        border: '1px solid rgba(47, 125, 50, 0.25)',
                        borderRadius: '8px',
                        fontSize: '0.76rem',
                        marginTop: '0.2rem',
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.15rem' }}>
                          <span style={{ fontWeight: '800', color: '#2F7D32', fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                            ✦ Special Instruction
                          </span>
                          <button
                            type="button"
                            onClick={() => setEditingCustomizationItem(item)}
                            style={{ background: 'none', border: 'none', color: '#2F7D32', fontWeight: '800', cursor: 'pointer', padding: 0, fontSize: '0.72rem', textDecoration: 'underline' }}
                          >
                            Edit
                          </button>
                        </div>
                        <p style={{ margin: 0, color: '#3A1F14', fontStyle: 'italic', wordBreak: 'break-word', lineHeight: '1.35' }}>
                          "{item.customization_note}"
                        </p>
                      </div>
                    ) : (
                      <div>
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
                    )}
                  </div>
                  );
                })}
              </div>

              {/* Order Summary: products, delivery, discount — no courier details */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', padding: '1.25rem 0 0.75rem', borderBottom: '1px solid #E4D1B7', fontSize: '0.9rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#5A3422' }}>
                  <span>Products</span>
                  <span style={{ fontWeight: '700', color: '#2B140B' }}>₹{formatPrice(subtotal)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', color: '#5A3422' }}>
                  <span>Delivery</span>
                  {fetchingShippingFee ? (
                    <span style={{ color: '#A38C7A', fontSize: '0.82rem' }}>Calculating...</span>
                  ) : shippingQuote && isFreeDelivery ? (
                    <span style={{ fontWeight: '800', color: '#2F6B3A' }}>FREE</span>
                  ) : shippingQuote ? (
                    <span style={{ fontWeight: '700', color: '#2B140B' }}>₹{formatPrice(dynamicShippingFee)}</span>
                  ) : (
                    <span style={{ color: '#A38C7A', fontSize: '0.82rem' }}>
                      {/^\d{6}$/.test(String(formData.pincode || '').trim()) ? 'Unavailable' : 'Enter pincode'}
                    </span>
                  )}
                </div>
                {couponDiscountAmount > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: '#2F6B3A', fontWeight: '700' }}>
                    <span>Discount</span>
                    <span>-₹{formatPrice(couponDiscountAmount)}</span>
                  </div>
                )}
                {!fetchingShippingFee && rateError && (
                  <div style={{ fontSize: '0.75rem', color: '#C0392B', fontWeight: '600' }}>{rateError}</div>
                )}
              </div>

              {/* Grand Total */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1.5rem 0 1.25rem' }}>
                <span style={{ fontSize: '1.15rem', fontWeight: '850', color: '#2B140B' }}>Total</span>
                <span style={{ fontSize: '1.5rem', fontWeight: '900', color: '#2B140B' }}>₹{formatPrice(effectiveGrandTotal)}</span>
              </div>

              {errorMessage && (
                <div style={{ backgroundColor: '#FADBD8', border: '1px solid #C0392B', color: '#78281F', padding: '0.85rem 1rem', borderRadius: '12px', fontSize: '0.85rem', marginBottom: '1.5rem', fontWeight: '600', lineHeight: '1.4' }}>
                  <div>{errorMessage}</div>
                  {/enquiry|contact/i.test(errorMessage) && (
                    <div style={{ marginTop: '0.45rem' }}>
                      <a href="/contact" style={{ color: '#5B1E17', fontWeight: '800', textDecoration: 'underline' }}>
                        Open Enquiry Form &rarr;
                      </a>
                    </div>
                  )}
                </div>
              )}

              {/* All India Delivery Badge in Summary */}
              <div style={{ marginBottom: '0.85rem' }}>
                <AllIndiaDeliveryBadge compact style={{ width: '100%', justifyContent: 'center' }} />
              </div>

              {/* Freshness / prepaid-only note */}
              <p style={{
                margin: '0 0 1.25rem',
                padding: '0.75rem 0.95rem',
                backgroundColor: '#F4EBDD',
                border: '1px solid #E4D1B7',
                borderRadius: '12px',
                color: '#5A3422',
                fontSize: '0.8rem',
                fontWeight: '600',
                lineHeight: '1.5',
                textAlign: 'center',
              }}>
                Freshly prepared in small batches for every order. MILASTY accepts prepaid orders only to ensure freshness and minimise food wastage.
              </p>

              {/* Submit Checkout Button */}
              <button
                type="submit"
                disabled={loading || !canPay}
                style={{
                  width: '100%',
                  justifyContent: 'center',
                  padding: '1.1rem',
                  fontSize: '0.98rem',
                  backgroundColor: '#2F6B3A',
                  border: 'none',
                  borderRadius: '999px',
                  fontWeight: '800',
                  color: '#FFFFFF',
                  cursor: (loading || !canPay) ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  boxShadow: '0 4px 16px rgba(47, 107, 58, 0.25)',
                  transition: 'all 0.2s',
                  opacity: (loading || !canPay) ? 0.7 : 1
                }}
              >
                {loading ? (
                  <span>Initiating Secure Checkout...</span>
                ) : hasUnavailableItems ? (
                  <span>Remove Unavailable Items to Pay</span>
                ) : fetchingShippingFee ? (
                  <span>Calculating delivery...</span>
                ) : (
                  <>
                    <Lock size={16} />
                    <span>Pay ₹{formatPrice(effectiveGrandTotal)} Securely</span>
                  </>
                )}
              </button>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem', color: '#6B584C', fontSize: '0.75rem', fontWeight: '600', marginTop: '1.25rem' }}>
                <ShieldCheck size={14} color="#2F6B3A" />
                <span>Encrypted 256-bit SSL secure checkout payment</span>
              </div>

            </div>
          </div>

        </form>
      </div>

      {/* ==================================================
          MODAL 1: SELECT ADDRESS MODAL
         ================================================== */}
      <ModalPortal isOpen={showAddressSelectModal} onClose={() => setShowAddressSelectModal(false)}>
        <div
          style={{
            backgroundColor: '#FBF6ED',
            borderRadius: '24px',
            border: '1px solid #E4D1B7',
            width: '100%',
            maxWidth: '560px',
            maxHeight: '85vh',
            display: 'flex',
            flexDirection: 'column',
            boxShadow: '0 16px 48px rgba(43, 20, 11, 0.15)',
            overflow: 'hidden'
          }}
        >
          {/* Modal Header */}
          <div style={{ padding: '1.5rem', borderBottom: '1px solid #E4D1B7', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h3 style={{ fontSize: '1.15rem', fontFamily: 'var(--font-serif)', color: '#2B140B', fontWeight: '800', margin: 0 }}>
                Select Delivery Address
              </h3>
              <p style={{ fontSize: '0.78rem', color: '#6B584C', margin: '0.2rem 0 0 0' }}>
                Choose which address to deliver this order to
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowAddressSelectModal(false)}
              style={{ background: 'none', border: 'none', color: '#2B140B', cursor: 'pointer', padding: '0.25rem' }}
            >
              <X size={20} />
            </button>
          </div>

          {/* Address Cards Scrollable Area */}
          <div style={{ padding: '1.5rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1rem', flexGrow: 1 }}>
            {savedAddresses.map((addr) => {
              const addrId = addr._id || addr.id;
              const isSelected = addrId === selectedAddressId;

              return (
                <div
                  key={addrId}
                  onClick={() => handleSelectAddress(addr)}
                  style={{
                    backgroundColor: isSelected ? '#EAEFE5' : '#F3EDE2',
                    borderRadius: '16px',
                    border: isSelected ? '2px solid #2F6B3A' : '1.5px solid #D8CCB8',
                    padding: '1.15rem',
                    cursor: 'pointer',
                    transition: 'all 0.2s',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.75rem',
                    position: 'relative',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                      <span style={{ fontSize: '0.68rem', fontWeight: '800', textTransform: 'uppercase', backgroundColor: isSelected ? '#2F6B3A' : '#EFE1CF', color: isSelected ? '#FFFFFF' : '#2B140B', padding: '0.2rem 0.6rem', borderRadius: '6px' }}>
                        {addr.addressType || 'Home'}
                      </span>
                      {addr.isDefault && (
                        <span style={{ fontSize: '0.65rem', fontWeight: '800', textTransform: 'uppercase', backgroundColor: '#2F6B3A', color: '#FFFFFF', padding: '0.15rem 0.5rem', borderRadius: '999px' }}>
                          Default
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenEditAddressInline(addr);
                        }}
                        style={{ background: 'none', border: 'none', color: '#6B584C', fontSize: '0.78rem', fontWeight: '800', cursor: 'pointer', padding: 0 }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectAddress(addr);
                        }}
                        style={{
                          padding: '0.35rem 0.85rem',
                          fontSize: '0.75rem',
                          fontWeight: '800',
                          borderRadius: '999px',
                          backgroundColor: isSelected ? '#2F6B3A' : 'transparent',
                          color: isSelected ? '#FFFFFF' : '#2B140B',
                          border: isSelected ? 'none' : '1px solid #E4D1B7',
                          cursor: 'pointer',
                        }}
                      >
                        {isSelected ? 'Selected ✓' : 'Deliver Here'}
                      </button>
                    </div>
                  </div>

                  <div>
                    <div style={{ fontWeight: '850', color: '#2B140B', fontSize: '0.95rem' }}>
                      {addr.fullName}
                    </div>
                    <div style={{ fontSize: '0.85rem', color: '#5A3422', lineHeight: '1.5', marginTop: '0.2rem' }}>
                      {addr.building && `${addr.building}, `}{addr.addressLine}, {addr.city}, {addr.state} - <strong style={{ color: '#2B140B', fontFamily: 'monospace' }}>{addr.pincode}</strong>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#6B584C', marginTop: '0.25rem' }}>
                      Phone: {addr.phone}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Modal Footer */}
          <div style={{ padding: '1.25rem 1.5rem', borderTop: '1px solid #E4D1B7', display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#F5EBDD' }}>
            <button
              type="button"
              onClick={handleOpenAddAddressInline}
              style={{
                padding: '0.6rem 1.2rem',
                fontSize: '0.82rem',
                fontWeight: '800',
                borderRadius: '999px',
                backgroundColor: '#2F6B3A',
                color: '#FFFFFF',
                border: 'none',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
              }}
            >
              <Plus size={15} />
              <span>Add New Address</span>
            </button>

            <button
              type="button"
              onClick={() => setShowAddressSelectModal(false)}
              style={{
                padding: '0.6rem 1.2rem',
                fontSize: '0.82rem',
                fontWeight: '800',
                borderRadius: '999px',
                backgroundColor: 'transparent',
                color: '#2B140B',
                border: '1px solid #E4D1B7',
                cursor: 'pointer',
              }}
            >
              Close
            </button>
          </div>
        </div>
      </ModalPortal>

      {/* ==================================================
          MODAL 2: INLINE ADD / EDIT ADDRESS MODAL
         ================================================== */}
      <ModalPortal isOpen={showAddEditAddressModal} onClose={() => setShowAddEditAddressModal(false)}>
        <div
          style={{
            backgroundColor: '#FBF6ED',
            borderRadius: '24px',
            border: '1px solid #E4D1B7',
            width: '100%',
            maxWidth: '520px',
            maxHeight: '85vh',
            display: 'flex',
            flexDirection: 'column',
            boxShadow: '0 16px 48px rgba(43, 20, 11, 0.15)',
            overflow: 'hidden'
          }}
        >
          {/* Modal Header */}
          <div style={{ padding: '1.25rem 1.5rem', borderBottom: '1px solid #E4D1B7', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ fontSize: '1.1rem', fontFamily: 'var(--font-serif)', color: '#2B140B', fontWeight: '800', margin: 0 }}>
              {editingAddrTarget ? 'Edit Delivery Address' : 'Add New Delivery Address'}
            </h3>
            <button
              type="button"
              onClick={() => setShowAddEditAddressModal(false)}
              style={{ background: 'none', border: 'none', color: '#2B140B', cursor: 'pointer', padding: '0.25rem' }}
            >
              <X size={18} />
            </button>
          </div>

          {/* Modal Form Content */}
          <form onSubmit={handleSaveAddressInline} style={{ padding: '1.5rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1rem', flexGrow: 1 }}>

            {/* Address Type Selector */}
            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Address Label</label>
              <div style={{ display: 'flex', gap: '0.5rem' }}>
                {['Home', 'Work', 'Other'].map(type => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setAddressModalForm(prev => ({ ...prev, addressType: type }))}
                    style={{
                      padding: '0.45rem 1rem',
                      fontSize: '0.8rem',
                      fontWeight: '800',
                      borderRadius: '8px',
                      border: addressModalForm.addressType === type ? '1.5px solid #2F6B3A' : '1px solid #E4D1B7',
                      backgroundColor: addressModalForm.addressType === type ? '#EAEFE5' : '#EEE6D8',
                      color: addressModalForm.addressType === type ? '#2F6B3A' : '#6B584C',
                      cursor: 'pointer',
                    }}
                  >
                    {type}
                  </button>
                ))}
              </div>
            </div>

            {/* Full Name */}
            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Recipient Name *</label>
              <input
                type="text"
                required
                value={addressModalForm.fullName}
                onChange={(e) => setAddressModalForm(prev => ({ ...prev, fullName: e.target.value }))}
                placeholder="Yash Mittal"
                style={{ width: '100%', padding: '0.75rem 0.85rem', borderRadius: '12px', border: '1.5px solid #D8CCB8', fontSize: '0.88rem', outline: 'none', backgroundColor: '#F3EDE2', color: '#2B140B' }}
              />
            </div>

            {/* Phone */}
            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Mobile Phone *</label>
              <input
                type="tel"
                required
                value={addressModalForm.phone}
                onChange={(e) => setAddressModalForm(prev => ({ ...prev, phone: e.target.value }))}
                placeholder="9876543210"
                style={{ width: '100%', padding: '0.75rem 0.85rem', borderRadius: '12px', border: '1.5px solid #D8CCB8', fontSize: '0.88rem', outline: 'none', backgroundColor: '#F3EDE2', color: '#2B140B' }}
              />
            </div>

            {/* Building / Flat */}
            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>House / Flat / Building</label>
              <input
                type="text"
                value={addressModalForm.building}
                onChange={(e) => setAddressModalForm(prev => ({ ...prev, building: e.target.value }))}
                placeholder="Flat 402, B Block"
                style={{ width: '100%', padding: '0.75rem 0.85rem', borderRadius: '12px', border: '1.5px solid #D8CCB8', fontSize: '0.88rem', outline: 'none', backgroundColor: '#F3EDE2', color: '#2B140B' }}
              />
            </div>

            {/* Street Address */}
            <div>
              <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.45rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Street Address *</label>
              <textarea
                rows={2}
                required
                value={addressModalForm.addressLine}
                onChange={(e) => setAddressModalForm(prev => ({ ...prev, addressLine: e.target.value }))}
                placeholder="Sector 76, Main Road"
                style={{ width: '100%', padding: '0.75rem 0.85rem', borderRadius: '12px', border: '1.5px solid #D8CCB8', fontSize: '0.88rem', outline: 'none', backgroundColor: '#F3EDE2', color: '#2B140B', resize: 'none' }}
              />
            </div>

            {/* City, State, Pincode */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.75rem' }}>
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.4rem', textTransform: 'uppercase' }}>City *</label>
                <input
                  type="text"
                  required
                  value={addressModalForm.city}
                  onChange={(e) => setAddressModalForm(prev => ({ ...prev, city: e.target.value }))}
                  placeholder="Noida"
                  style={{ width: '100%', padding: '0.65rem 0.65rem', borderRadius: '10px', border: '1.5px solid #D8CCB8', fontSize: '0.85rem', outline: 'none', backgroundColor: '#F3EDE2', color: '#2B140B' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.4rem', textTransform: 'uppercase' }}>State *</label>
                <input
                  type="text"
                  required
                  value={addressModalForm.state}
                  onChange={(e) => setAddressModalForm(prev => ({ ...prev, state: e.target.value }))}
                  placeholder="Uttar Pradesh"
                  style={{ width: '100%', padding: '0.65rem 0.65rem', borderRadius: '10px', border: '1.5px solid #D8CCB8', fontSize: '0.85rem', outline: 'none', backgroundColor: '#F3EDE2', color: '#2B140B' }}
                />
              </div>
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: '800', color: '#5A3422', display: 'block', marginBottom: '0.4rem', textTransform: 'uppercase' }}>Pincode *</label>
                <input
                  type="text"
                  required
                  maxLength={6}
                  value={addressModalForm.pincode}
                  onChange={(e) => setAddressModalForm(prev => ({ ...prev, pincode: e.target.value }))}
                  placeholder="263153"
                  style={{ width: '100%', padding: '0.65rem 0.65rem', borderRadius: '10px', border: '1.5px solid #D8CCB8', fontSize: '0.85rem', outline: 'none', fontFamily: 'monospace', fontWeight: '700', backgroundColor: '#F3EDE2', color: '#2B140B' }}
                />
              </div>
            </div>

            {/* Modal Submit Buttons */}
            <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.75rem' }}>
              <button
                type="submit"
                disabled={savingAddress}
                style={{
                  flexGrow: 1,
                  padding: '0.85rem',
                  fontSize: '0.88rem',
                  fontWeight: '800',
                  borderRadius: '999px',
                  backgroundColor: '#2F6B3A',
                  color: '#FFFFFF',
                  border: 'none',
                  cursor: 'pointer',
                }}
              >
                {savingAddress ? 'Saving Address...' : (editingAddrTarget ? 'Save & Select Address' : 'Add & Select Address')}
              </button>
              <button
                type="button"
                onClick={() => setShowAddEditAddressModal(false)}
                style={{
                  padding: '0.85rem 1.2rem',
                  fontSize: '0.88rem',
                  fontWeight: '800',
                  borderRadius: '999px',
                  backgroundColor: 'transparent',
                  color: '#2B140B',
                  border: '1px solid #E4D1B7',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            </div>

          </form>
        </div>
      </ModalPortal>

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
