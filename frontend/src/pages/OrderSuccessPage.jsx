import React, { useEffect, useState, useRef } from 'react';
import { useParams, Link } from 'react-router-dom';
import { CheckCircle2, XCircle, ArrowRight, Truck, ShieldCheck, Navigation, Calendar, Clock } from 'lucide-react';
import api from '../api/axios';
import EstimatedDeliveryCard from '../components/EstimatedDeliveryCard';
import { formatDateOnly, formatTimeOnly, formatDateTime, estimatedDeliveryFrom } from '../utils/orderDateTime';
import { formatPrice } from '../utils/currency';

export default function OrderSuccessPage() {
  const { orderId } = useParams();
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const pollRef = useRef(null);
  const pollCount = useRef(0);

  useEffect(() => {
    fetchOrderDetails();
    return () => { if (pollRef.current) clearTimeout(pollRef.current); };
  }, [orderId]);

  const fetchOrderDetails = async () => {
    try {
      const res = await api.get(`/orders/detail/${orderId}`);
      const fetched = res.data;
      setOrder(fetched);
      const cancelled = String(fetched?.orderStatus || fetched?.status || '').toLowerCase() === 'cancelled';
      // If AWB not yet assigned, poll a few more times to catch fast Shiprath bookings
      if (!cancelled && !fetched?.awb_number && !fetched?.awb && pollCount.current < 3) {
        pollCount.current += 1;
        pollRef.current = setTimeout(fetchOrderDetails, 3000);
      }
    } catch (err) {
      console.error('Error fetching order details:', err);
    } finally {
      setLoading(false);
    }
  };

  const formattedAddressString = typeof order?.shippingAddress === 'object' && order?.shippingAddress !== null
    ? [order.shippingAddress.building, order.shippingAddress.addressLine, order.shippingAddress.city, order.shippingAddress.state, order.shippingAddress.pincode].filter(Boolean).join(', ')
    : String(order?.shippingAddress || 'Delivery Address Provided');

  const isRazorpay = String(order?.rawPaymentMethod || order?.paymentMethod || '').toLowerCase() === 'razorpay';
  const isCod = String(order?.rawPaymentMethod || order?.paymentMethod || '').toLowerCase() === 'cod';
  const isPaid = String(order?.paymentStatus || '').toLowerCase() === 'paid';
  
  let displayPaymentStatus = 'PENDING';
  if (isPaid) {
    displayPaymentStatus = '✓ PAID SUCCESSFULLY';
  } else if (isCod) {
    displayPaymentStatus = 'CASH ON DELIVERY (PENDING UPON DELIVERY)';
  } else {
    displayPaymentStatus = String(order?.paymentStatus || 'Pending').toUpperCase();
  }

  // Transaction timestamp handling: only actual timestamps; no fabricated data for COD or missing records
  let transactionTimestampDisplay = null;
  if (isCod) {
    transactionTimestampDisplay = 'Not applicable (Cash on Delivery — collected on delivery)';
  } else if (isPaid) {
    const rawPaidAt = order?.paid_at || order?.paidAt || order?.createdAt;
    transactionTimestampDisplay = rawPaidAt ? formatDateTime(rawPaidAt) : 'Recorded upon payment confirmation';
  } else {
    transactionTimestampDisplay = 'Awaiting payment confirmation';
  }

  const orderPlacementDate = order?.createdAt ? formatDateOnly(order.createdAt) : '—';
  const orderPlacementTime = order?.createdAt ? formatTimeOnly(order.createdAt) : '—';
  const isCancelled = String(order?.orderStatus || order?.status || '').toLowerCase() === 'cancelled';
  const recipientName = order?.recipient_name || null;

  return (
    <div style={{
      backgroundColor: '#F5EBDD',
      backgroundImage: 'linear-gradient(rgba(245, 235, 221, 0.25), rgba(245, 235, 221, 0.25)), url(/images/about_background_image.jpeg)',
      backgroundSize: 'cover',
      backgroundPosition: 'center',
      backgroundAttachment: 'fixed',
      minHeight: '90vh',
      padding: '5rem 0 6rem',
      display: 'flex',
      alignItems: 'center'
    }}>
      <div className="container" style={{ maxWidth: '640px' }}>
        
        {/* Step Indicator Header */}
        <div style={{ textAlign: 'center', marginBottom: '2.5rem' }}>
          <div 
            style={{ 
              display: 'inline-flex', 
              alignItems: 'center', 
              gap: '0.75rem', 
              fontSize: '0.8rem', 
              fontWeight: '700', 
              textTransform: 'uppercase', 
              letterSpacing: '0.08em',
              backgroundColor: '#FBF6ED',
              padding: '0.5rem 1.25rem',
              borderRadius: '999px',
              border: '1px solid #E4D1B7'
            }}
          >
            <span style={{ color: '#2F6B3A' }}>✓ Cart</span>
            <span style={{ color: '#E4D1B7' }}>•</span>
            <span style={{ color: '#2F6B3A' }}>✓ Delivery & Payment</span>
            <span style={{ color: '#E4D1B7' }}>•</span>
            <span style={{ color: '#2F6B3A', fontWeight: '800' }}>
              ✓ Confirmation
            </span>
          </div>
        </div>

        {/* Main Success Card */}
        <div 
          className="glass-card animate-slide-up" 
          style={{ 
            padding: '3.5rem 2.5rem', 
            textAlign: 'center', 
            backgroundColor: '#FBF6ED',
            borderRadius: '24px',
            border: '1px solid #E4D1B7',
            boxShadow: '0 4px 20px rgba(43, 20, 11, 0.06)',
            position: 'relative',
            overflow: 'hidden'
          }}
        >
          {/* Animated decorative sparks */}
          <div style={{ position: 'absolute', top: '1rem', left: '1rem', color: '#2F6B3A', opacity: 0.3 }}>✦</div>
          <div style={{ position: 'absolute', bottom: '1.5rem', right: '1.5rem', color: '#2F6B3A', opacity: 0.3 }}>✦</div>

          {/* Checkmark Badge */}
          <div 
            style={{ 
              width: '80px', 
              height: '80px', 
              borderRadius: '50%', 
              backgroundColor: isCancelled ? '#FEECEC' : '#EAEFE5',
              color: isCancelled ? '#C62828' : '#2F6B3A',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginBottom: '1.75rem',
              border: `2px solid ${isCancelled ? '#C62828' : '#2F6B3A'}`,
              boxShadow: isCancelled ? '0 4px 12px rgba(198, 40, 40, 0.12)' : '0 4px 12px rgba(47, 107, 58, 0.15)'
            }}
          >
            {isCancelled ? <XCircle size={44} strokeWidth={1.5} /> : <CheckCircle2 size={44} strokeWidth={1.5} />}
          </div>

          <h1 style={{ fontSize: '2.1rem', fontFamily: 'var(--font-serif)', color: '#2B140B', fontWeight: '800', marginBottom: '0.75rem', letterSpacing: '-0.01em' }}>
            {isCancelled ? 'Order Cancelled' : 'Order Confirmed'}
          </h1>
          <p style={{ color: '#6B584C', fontSize: '0.98rem', lineHeight: '1.6', marginBottom: '2.25rem', maxWidth: '480px', margin: '0 auto 2.25rem' }}>
            {isCancelled
              ? 'This order has been cancelled and will not be prepared or shipped. Refund details are on your order page.'
              : 'Thank you for choosing MILASTY. Your order has been placed successfully and queued for fresh artisan baking.'}
          </p>

          {/* Details summary block */}
          {loading ? (
            <div style={{ padding: '2rem 0', color: '#6B584C', fontSize: '0.9rem' }}>Loading order details...</div>
          ) : (
            order && (
              <div 
                className="order-success-detail-card"
                style={{ 
                  backgroundColor: '#F8F2E7', 
                  padding: '1.5rem', 
                  borderRadius: '16px', 
                  textAlign: 'left', 
                  marginBottom: '2.5rem', 
                  border: '1.5px solid #D9C4A8',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.85rem'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.9rem' }}>
                  <span style={{ color: '#6B584C', fontWeight: '600' }}>Order ID:</span>
                  <span style={{ fontWeight: '800', color: '#2B140B' }}>#{order.orderNumber || order.orderId}</span>
                </div>

                {/* Placement Date & Time */}
                <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.9rem' }}>
                  <span style={{ color: '#6B584C', fontWeight: '600', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                    <Calendar size={13} color="#C68A3A" /> Order Date &amp; Time:
                  </span>
                  <span style={{ fontWeight: '700', color: '#2B140B' }}>
                    {orderPlacementDate} at {orderPlacementTime}
                  </span>
                </div>

                {order.customerName && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.9rem' }}>
                    <span style={{ color: '#6B584C', fontWeight: '600' }}>Customer:</span>
                    <span style={{ fontWeight: '700', color: '#2B140B' }}>{order.customerName}</span>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.9rem' }}>
                  <span style={{ color: '#6B584C', fontWeight: '600' }}>Payment Method:</span>
                  <span style={{ fontWeight: '800', color: isPaid ? '#2F6B3A' : '#7C3D20' }}>{order.paymentMethod}</span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.9rem' }}>
                  <span style={{ color: '#6B584C', fontWeight: '600' }}>Payment Status:</span>
                  <span style={{ fontWeight: '800', color: isPaid ? '#2F6B3A' : '#D4AC0D', display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                    <ShieldCheck size={14} />
                    {displayPaymentStatus}
                  </span>
                </div>

                {/* Payment Transaction Date & Time */}
                <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.85rem' }}>
                  <span style={{ color: '#6B584C', fontWeight: '600', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                    <Clock size={13} color="#2F6B3A" /> Transaction Time:
                  </span>
                  <span style={{ fontWeight: '700', color: '#2B140B', textAlign: 'right' }}>
                    {transactionTimestampDisplay}
                  </span>
                </div>

                {order.paymentId && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.85rem' }}>
                    <span style={{ color: '#6B584C', fontWeight: '600' }}>Payment ID:</span>
                    <span style={{ fontWeight: '700', color: '#2B140B', fontFamily: 'monospace' }}>{order.paymentId}</span>
                  </div>
                )}

                {/* Estimated delivery: placement date + the standard delivery period */}
                {!isCancelled && <EstimatedDeliveryCard date={estimatedDeliveryFrom(order.createdAt)} />}

                {recipientName && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.9rem' }}>
                    <span style={{ color: '#6B584C', fontWeight: '600' }}>Recipient:</span>
                    <span style={{ fontWeight: '700', color: '#2B140B', textAlign: 'right' }}>
                      {recipientName}{order.recipient_phone ? ` · ${order.recipient_phone}` : ''}
                    </span>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.9rem' }}>
                  <span style={{ color: '#6B584C', fontWeight: '600' }}>Delivery To:</span>
                  <span style={{ fontWeight: '700', color: '#2B140B', textAlign: 'right', maxWidth: '300px', fontSize: '0.85rem' }}>
                    {formattedAddressString}
                  </span>
                </div>

                {/* Shipment status */}
                {isCancelled ? (
                  <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.85rem' }}>
                    <span style={{ color: '#6B584C', fontWeight: '600' }}>Shipment:</span>
                    <span style={{ fontWeight: '700', color: '#C62828', fontSize: '0.82rem' }}>Not shipped — order cancelled</span>
                  </div>
                ) : (order.awb_number || order.awb) ? (
                  <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.9rem' }}>
                    <span style={{ color: '#6B584C', fontWeight: '600', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                      <Navigation size={14} style={{ color: '#2F6B3A' }} /> Tracking (AWB):
                    </span>
                    <span style={{ fontWeight: '800', color: '#2F6B3A', fontFamily: 'monospace' }}>
                      {order.awb_number || order.awb}
                    </span>
                  </div>
                ) : (
                  <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.85rem' }}>
                    <span style={{ color: '#6B584C', fontWeight: '600' }}>Shipment:</span>
                    <span style={{ fontWeight: '600', color: '#B7791F', fontSize: '0.82rem' }}>Processing for dispatch…</span>
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '1px solid #E4D1B7', paddingBottom: '0.65rem', fontSize: '0.9rem' }}>
                  <span style={{ color: '#6B584C', fontWeight: '600' }}>Delivery:</span>
                  <span style={{ fontWeight: '700', color: '#2B140B' }}>₹{formatPrice(order.deliveryFee || 0)}</span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: '0.4rem', fontSize: '1.1rem', fontWeight: '900', color: '#2B140B' }}>
                  <span>Total Amount Paid:</span>
                  <span>₹{formatPrice(order.totalAmount || order.grandTotal || 0)}</span>
                </div>

                {/* YOUR ORDER ITEMS LIST WITH PER-PRODUCT INSTRUCTION */}
                {Array.isArray(order.items || order.order_items) && (order.items || order.order_items).length > 0 && (
                  <div style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid #E4D1B7' }}>
                    <h4 style={{ fontSize: '0.85rem', fontWeight: '800', color: '#2B140B', marginBottom: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      YOUR ORDERED ITEMS
                    </h4>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                      {(order.items || order.order_items).map((item, idx) => {
                        const title = item.product_title || item.title || item.name || 'MILASTY Bake';
                        const vName = item.variant_name || item.variantName || 'Standard Pack';
                        const qty = item.quantity || 1;
                        const price = item.total_price || item.totalPrice || (item.unit_price ? item.unit_price * qty : 0);
                        const note = item.customization_note || item.customizationNote || null;

                        return (
                          <div key={idx} style={{ backgroundColor: '#F4EBDD', border: '1px solid #E4D1B7', borderRadius: '12px', padding: '0.85rem' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                              <div>
                                <strong style={{ fontSize: '0.92rem', color: '#2B140B' }}>{title}</strong>
                                <span style={{ fontSize: '0.78rem', color: '#6B584C', display: 'block' }}>
                                  Qty: {qty} • {vName}
                                </span>
                              </div>
                              <span style={{ fontWeight: '800', color: '#2B140B', fontSize: '0.95rem' }}>₹{formatPrice(price)}</span>
                            </div>
                            {note && (
                              <div style={{ marginTop: '0.5rem', paddingTop: '0.4rem', borderTop: '1px dashed #E4D1B7', fontSize: '0.78rem', color: '#2F6B3A' }}>
                                <span style={{ fontWeight: '800', textTransform: 'uppercase', fontSize: '0.7rem' }}>✦ Special Instruction: </span>
                                <span style={{ fontStyle: 'italic', color: '#3A1F14' }}>"{note}"</span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )
          )}

          {/* Action CTAs */}
          <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center', flexWrap: 'wrap', alignItems: 'center' }}>
            <Link 
              to="/account/orders" 
              className="btn-primary" 
              style={{ 
                padding: '14px 26px', 
                backgroundColor: '#215C27', 
                color: '#FFFFFF',
                border: '1px solid #215C27',
                borderRadius: '999px',
                fontWeight: '600',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.5rem',
                fontSize: '0.92rem',
                minHeight: '52px',
                boxShadow: '0 8px 20px rgba(33,92,39,0.16)',
                flex: '1 1 180px',
                boxSizing: 'border-box',
                textDecoration: 'none'
              }}
            >
              <Truck size={17} />
              <span>Track My Order</span>
            </Link>
            <Link 
              to="/shop" 
              className="btn-secondary" 
              style={{ 
                padding: '14px 26px',
                backgroundColor: 'rgba(255, 255, 255, 0.35)',
                border: '1.5px solid rgba(58, 31, 20, 0.45)',
                color: '#3A1F14',
                borderRadius: '999px',
                fontWeight: '600',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.5rem',
                fontSize: '0.92rem',
                minHeight: '52px',
                flex: '1 1 180px',
                boxSizing: 'border-box',
                textDecoration: 'none'
              }}
            >
              <span>Continue Shopping</span>
              <ArrowRight size={17} />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
