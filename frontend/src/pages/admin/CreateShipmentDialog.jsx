import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Truck,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Package,
  Download,
  ExternalLink,
  ShieldAlert,
} from 'lucide-react';
import api from '../../api/axios';

// Admin "Create Shipment": the only way a Shiprath shipment is created. Nothing is booked at checkout.
// The backend re-validates parcel dimensions, courier IDs, and concurrency locks so duplicate bookings cannot occur.

const MAX_WEIGHT_KG = 30;

const rateKey = (r) =>
  r ? `${String(r.carrier_id ?? '')}|${String(r.courier_id ?? '')}|${String(r.product_id ?? '')}` : '';

const ERROR_CATEGORY_LABELS = {
  INSUFFICIENT_WALLET: 'Insufficient Shiprath Wallet Balance',
  NON_SERVICEABLE: 'Destination Pincode Not Serviceable',
  NO_PRICING: 'No Courier Pricing Found',
  WEIGHT_LIMIT: 'Parcel Weight / Slab Limit Exceeded',
  PARTIAL_OR_EXISTING: 'Possible Partial / Existing Shipment — Reconciliation Required',
  UNCERTAIN_NETWORK: 'Uncertain Response — Verify Shiprath Dashboard Before Retrying',
};

export default function CreateShipmentDialog({ orderId, onClose, onCreated }) {
  const [preview, setPreview] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [pkg, setPkg] = useState({ weightKg: '', length: '', width: '', height: '' });
  const [calculatedPkg, setCalculatedPkg] = useState(null);

  // Live Shiprath courier rates state
  const [rates, setRates] = useState([]);
  const [rateQuoteId, setRateQuoteId] = useState(null);
  const [rateQuotedPkg, setRateQuotedPkg] = useState(null);
  const [ratesLoading, setRatesLoading] = useState(false);
  const [ratesError, setRatesError] = useState('');
  const [ratesEmptyReason, setRatesEmptyReason] = useState('');
  const [ratesStale, setRatesStale] = useState(false);
  const [selectedKey, setSelectedKey] = useState('');

  // Booking / retry / reconciliation state
  const [step, setStep] = useState('review'); // review → confirm → done
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null); // { message, failures[], uncertain, partialShipment, errorCategory, code }
  const [result, setResult] = useState(null);
  const [ackForce, setAckForce] = useState(false);
  const [ackUncertain, setAckUncertain] = useState(false);

  // Manual Shiprath dashboard booking link state
  const [manualOpen, setManualOpen] = useState(false);
  const [manualAwb, setManualAwb] = useState('');
  const [manualCourier, setManualCourier] = useState('');
  const [manualShipmentId, setManualShipmentId] = useState('');
  const [manualConfirmed, setManualConfirmed] = useState(false);
  const [manualSaving, setManualSaving] = useState(false);
  const [manualError, setManualError] = useState('');

  const fetchSeqRef = useRef(0);
  const debounceRef = useRef(null);

  const nums = ['weightKg', 'length', 'width', 'height'].map((k) => Number(pkg[k]));
  const pkgError = nums.some((v) => !Number.isFinite(v) || v <= 0)
    ? 'Enter a weight and all three dimensions (greater than 0).'
    : nums[0] > MAX_WEIGHT_KG
      ? `Weight above ${MAX_WEIGHT_KG} kg looks wrong — check the parcel.`
      : null;

  const fetchCourierRates = useCallback(async (pkgSnapshot) => {
    const targetPkg = pkgSnapshot || pkg;
    const pNums = ['weightKg', 'length', 'width', 'height'].map((k) => Number(targetPkg[k]));
    if (pNums.some((v) => !Number.isFinite(v) || v <= 0) || pNums[0] > MAX_WEIGHT_KG) {
      return;
    }

    const reqSeq = ++fetchSeqRef.current;
    setRatesLoading(true);
    setRatesError('');
    setRatesEmptyReason('');

    const payloadPkg = {
      weightKg: pNums[0],
      length: pNums[1],
      width: pNums[2],
      height: pNums[3],
    };

    try {
      const res = await api.post(`/orders/admin/${orderId}/courier-rates`, {
        package: payloadPkg,
      });
      if (reqSeq !== fetchSeqRef.current) return;

      const list = Array.isArray(res.data?.rates) ? res.data.rates : [];
      setRates(list);
      setRateQuoteId(res.data?.rateQuoteId || null);
      setRateQuotedPkg(payloadPkg);
      setRatesStale(false);
      setRatesEmptyReason(res.data?.emptyReason || (list.length === 0 ? 'No courier services available for this pincode and parcel size.' : ''));

      if (list.length > 0) {
        setSelectedKey((prevKey) => {
          // Keep current selection if still valid in refreshed list; otherwise prefer checkout quote, else cheapest
          if (prevKey && list.some((item) => rateKey(item) === prevKey)) {
            return prevKey;
          }
          const checkoutMatch = list.find((item) => item.isCheckoutQuote);
          return rateKey(checkoutMatch || list[0]);
        });
      } else {
        setSelectedKey('');
      }
    } catch (err) {
      if (reqSeq !== fetchSeqRef.current) return;
      setRates([]);
      setRateQuoteId(null);
      setSelectedKey('');
      setRatesError(err.response?.data?.message || err.message || 'Failed to fetch courier rates from Shiprath.');
    } finally {
      if (reqSeq === fetchSeqRef.current) {
        setRatesLoading(false);
      }
    }
  }, [orderId, pkg]);

  useEffect(() => {
    let alive = true;
    api.get(`/orders/admin/${orderId}/shipment-preview`)
      .then((res) => {
        if (!alive) return;
        setPreview(res.data);
        if (res.data.package) {
          const initialPkg = {
            weightKg: String(res.data.package.weightKg),
            length: String(res.data.package.length),
            width: String(res.data.package.width),
            height: String(res.data.package.height),
          };
          setPkg(initialPkg);
          setCalculatedPkg(initialPkg);
          if (!res.data.blockedReason) {
            fetchCourierRates(initialPkg);
          }
        }
      })
      .catch((e) => alive && setLoadError(e.response?.data?.message || 'Could not load order details.'));

    return () => {
      alive = false;
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [orderId]); // eslint-disable-line react-hooks/exhaustive-deps

  const handlePkgChange = (field, value) => {
    const nextPkg = { ...pkg, [field]: value };
    setPkg(nextPkg);
    // Immediately invalidate previously fetched rates so stale pricing/IDs can never be booked
    fetchSeqRef.current += 1;
    setRates([]);
    setRateQuoteId(null);
    setRateQuotedPkg(null);
    setSelectedKey('');
    setRatesError('');
    setRatesEmptyReason('');
    setRatesStale(true);
    setError(null);
    setStep('review');

    if (debounceRef.current) clearTimeout(debounceRef.current);
    const nextNums = ['weightKg', 'length', 'width', 'height'].map((k) => Number(nextPkg[k]));
    const nextValid = !nextNums.some((v) => !Number.isFinite(v) || v <= 0) && nextNums[0] <= MAX_WEIGHT_KG;
    if (nextValid && !preview?.blockedReason) {
      debounceRef.current = setTimeout(() => {
        fetchCourierRates(nextPkg);
      }, 450);
    }
  };

  const selectedCourier = useMemo(
    () => rates.find((r) => rateKey(r) === selectedKey) || null,
    [rates, selectedKey]
  );

  const o = preview?.order;
  const pkgEdited = calculatedPkg && ['weightKg', 'length', 'width', 'height'].some((k) => Number(pkg[k]) !== Number(calculatedPkg[k]));
  const needsForce = Boolean(preview?.inProgress || error?.code === 'IN_PROGRESS');
  const needsUncertainAck = Boolean(preview?.uncertainPreviousAttempt || error?.uncertain || error?.partialShipment);
  const ratesReady = !ratesLoading && !ratesStale && Boolean(selectedCourier);

  const canProceed = Boolean(
    preview &&
    !preview.blockedReason &&
    !pkgError &&
    ratesReady &&
    (!needsForce || ackForce) &&
    (!needsUncertainAck || ackUncertain)
  );

  const submit = async () => {
    if (submitting || !selectedCourier || ratesStale) return;
    setSubmitting(true);
    setError(null);
    try {
      const currentPkgObj = { weightKg: nums[0], length: nums[1], width: nums[2], height: nums[3] };
      const body = {
        ...((pkgEdited || !calculatedPkg) ? { package: currentPkgObj } : {}),
        selectedCourier: {
          carrier_id: selectedCourier.carrier_id,
          courier_id: selectedCourier.courier_id ?? '',
          product_id: selectedCourier.product_id,
          service_name: selectedCourier.service_name,
          service_provider: selectedCourier.service_provider,
          product_type_name: selectedCourier.product_type_name,
          service_type: selectedCourier.service_type,
          total_charges: selectedCourier.total_charges,
          zone_name: selectedCourier.zone_name || selectedCourier.zone || null,
          carrier_type: selectedCourier.carrier_type ?? null,
          rate_price: selectedCourier.rate_price ?? null,
        },
        ...(rateQuoteId ? { rateQuoteId } : {}),
        ...(rateQuotedPkg ? { ratePackage: rateQuotedPkg } : { ratePackage: currentPkgObj }),
        ...(needsForce ? { force: true } : {}),
        ...(needsUncertainAck ? { confirmNoExistingShipment: true } : {}),
      };

      const res = await api.post(`/orders/admin/${orderId}/book-shipment`, body);
      if (!res.data?.success) throw { response: { data: res.data } };
      setResult(res.data);
      setStep('done');
      onCreated?.(res.data);
    } catch (e) {
      const d = e.response?.data || {};
      const isUncertain = Boolean(d.uncertain || d.partialShipment || d.code === 'UNCERTAIN_PREVIOUS_ATTEMPT');
      if (isUncertain) {
        setAckUncertain(false);
      }
      if (['RATES_STALE', 'RATE_QUOTE_EXPIRED', 'RATE_QUOTE_REQUIRED', 'INVALID_RATE_QUOTE', 'RATE_TAMPERED'].includes(d.code)) {
        setRatesStale(true);
        setRateQuoteId(null);
        setSelectedKey('');
      }
      setError({
        message: d.rawError || d.message || e.message || 'Shipment creation failed.',
        failures: d.courierFailures || [],
        uncertain: isUncertain,
        partialShipment: Boolean(d.partialShipment),
        partialShipmentId: d.partialShipmentId || null,
        partialAwb: d.partialAwb || null,
        errorCategory: d.errorCategory || null,
        code: d.code || null,
      });
      setStep('review');
      onCreated?.(null); // refresh order list without closing dialog
    } finally {
      setSubmitting(false);
    }
  };

  const submitManualLink = async (e) => {
    e.preventDefault();
    if (manualSaving) return;
    if (!manualAwb.trim()) {
      setManualError('Enter the AWB number created in the Shiprath dashboard.');
      return;
    }
    if (!manualConfirmed) {
      setManualError('Please confirm that this AWB was manually booked in the Shiprath dashboard.');
      return;
    }
    setManualSaving(true);
    setManualError('');
    try {
      const res = await api.post(`/orders/admin/${orderId}/link-manual-shipment`, {
        awb_number: manualAwb.trim(),
        courier_name: manualCourier.trim() || o?.selected_service_name || 'Shiprath Manual Shipment',
        shipment_id: manualShipmentId.trim() || undefined,
        confirmManualLink: true,
      });
      if (!res.data?.success) throw new Error(res.data?.message || 'Failed to link shipment.');
      setResult(res.data);
      setStep('done');
      onCreated?.(res.data);
    } catch (err) {
      setManualError(err.response?.data?.message || err.message || 'Could not link manual shipment.');
    } finally {
      setManualSaving(false);
    }
  };

  const row = (label, value) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', fontSize: '0.82rem', flexWrap: 'wrap' }}>
      <span style={{ color: '#665A52' }}>{label}</span>
      <span style={{ color: '#21150F', fontWeight: '700', textAlign: 'right', wordBreak: 'break-word' }}>{value}</span>
    </div>
  );

  return createPortal(
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(20, 12, 8, 0.62)',
        zIndex: 100001,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0.75rem',
      }}
      onClick={submitting || manualSaving ? undefined : onClose}
    >
      <div
        className="admin-card"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '100%',
          maxWidth: '640px',
          maxHeight: '92vh',
          overflowY: 'auto',
          padding: '1.25rem',
          borderRadius: '16px',
          background: '#FDFBF7',
          border: '1px solid #E7DED5',
          display: 'flex',
          flexDirection: 'column',
          gap: '0.95rem',
          boxSizing: 'border-box',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.75rem' }}>
          <div>
            <span style={{ fontSize: '0.68rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.08em', color: '#C68A3A' }}>
              Create Shiprath Shipment
            </span>
            <h3 style={{ fontSize: '1.25rem', fontFamily: 'var(--font-serif)', color: '#21150F', margin: '0.1rem 0 0', fontWeight: '800' }}>
              {o?.order_number || '…'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting || manualSaving}
            aria-label="Close"
            style={{ background: 'none', border: 'none', color: '#665A52', cursor: 'pointer', padding: '0.2rem' }}
          >
            <X size={20} />
          </button>
        </div>

        {loadError && (
          <div style={{ color: '#C62828', fontSize: '0.85rem', fontWeight: '700' }}>{loadError}</div>
        )}
        {!preview && !loadError && (
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', color: '#665A52', fontSize: '0.85rem' }}>
            <RefreshCw size={16} className="animate-spin" /> Loading order details…
          </div>
        )}

        {/* Done State */}
        {step === 'done' && result && (
          <div style={{ background: '#E8F5E9', border: '1px solid #A5D6A7', borderRadius: '12px', padding: '1rem', color: '#1B5E20', fontSize: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: '800', fontSize: '0.92rem' }}>
              <CheckCircle2 size={18} />
              {result.alreadyBooked
                ? 'Shipment already existed — nothing new was created.'
                : result.manualLinked
                  ? 'Manual Shiprath dashboard shipment linked.'
                  : 'Shipment created with Shiprath.'}
            </div>
            <div>Order Status: <strong>Shipped</strong></div>
            <div>AWB: <code style={{ fontWeight: '800' }}>{result.awb || '(pending from carrier)'}</code></div>
            {result.shipment_id && <div>Shipment ID: <code>{result.shipment_id}</code></div>}
            <div>
              Courier: <strong>{result.courier_name || '—'}</strong>
              {result.service_provider ? ` (${result.service_provider})` : ''}
            </div>
            {(result.actual_booking_charge != null || result.quoted_shipping_charge != null) && (
              <div>
                Shiprath Charge:{' '}
                <strong>₹{Number(result.actual_booking_charge ?? result.quoted_shipping_charge).toFixed(2)}</strong>
                {result.actual_booking_charge != null && result.quoted_shipping_charge != null && result.actual_booking_charge !== result.quoted_shipping_charge
                  ? ` (Quoted: ₹${Number(result.quoted_shipping_charge).toFixed(2)})`
                  : ''}
              </div>
            )}
            <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.35rem' }}>
              {result.shipping_label_url && (
                <a
                  href={result.shipping_label_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    padding: '0.45rem 0.85rem',
                    borderRadius: '8px',
                    background: '#15803D',
                    color: '#FFFFFF',
                    textDecoration: 'none',
                    fontWeight: '700',
                    fontSize: '0.8rem',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                  }}
                >
                  <Download size={14} /> Download Shipping Slip
                </a>
              )}
              <button type="button" onClick={onClose} className="admin-btn-secondary">Done</button>
            </div>
          </div>
        )}

        {/* Review / Confirm State */}
        {preview && step !== 'done' && (
          <>
            {preview.blockedReason && (
              <div style={{ background: '#FEECEC', border: '1px solid #EF9A9A', borderRadius: '10px', padding: '0.75rem', color: '#C62828', fontSize: '0.82rem', fontWeight: '700' }}>
                {preview.blockedReason}
              </div>
            )}

            {/* Order & Checkout Quote Summary */}
            <div style={{ background: '#FFFFFF', border: '1px solid rgba(231,222,213,0.9)', borderRadius: '12px', padding: '0.9rem', display: 'flex', flexDirection: 'column', gap: '0.42rem' }}>
              {row('Customer', `${o.customer_name || '—'} · ${o.customer_phone || '—'}`)}
              {row('Address', `${o.shipping_address || '—'}${o.pincode ? ` — ${o.pincode}` : ''}`)}
              {row('Payment', `${String(o.payment_method || '').toUpperCase()} · ${o.payment_status}`)}
              {row('Delivery charge paid (customer)', `₹${o.delivery_fee}`)}
              {row('Courier quoted at checkout', o.selected_service_name ? `${o.selected_service_name}${o.selected_delivery_fee != null ? ` (₹${o.selected_delivery_fee})` : ''}` : '—')}
              {row('Shipment status', String(o.shipment_status || 'not_created').replace(/_/g, ' '))}
              <div style={{ fontSize: '0.8rem', color: '#4A3B2E', borderTop: '1px dashed #E7DED5', paddingTop: '0.45rem', marginTop: '0.15rem' }}>
                {(o.items || []).map((it, i) => (
                  <div key={i}>• {it.title}{it.variant ? ` (${it.variant})` : ''} × {it.quantity}</div>
                ))}
              </div>
            </div>

            {/* Parcel Weight & Dimensions */}
            {!preview.blockedReason && (
              <div style={{ background: '#FFFFFF', border: '1px solid rgba(231,222,213,0.9)', borderRadius: '12px', padding: '0.9rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.75rem', fontWeight: '800', textTransform: 'uppercase', color: '#5A2E16' }}>
                  <Package size={14} color="#C68A3A" />
                  <span>Parcel {calculatedPkg ? '(calculated — edit if packed differently)' : '(enter details)'}</span>
                </div>
                {preview.packageError && (
                  <div style={{ fontSize: '0.78rem', color: '#B45309' }}>
                    Automatic calculation failed: {preview.packageError}. Enter the packed parcel details.
                  </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.5rem' }}>
                  {[
                    ['weightKg', 'Weight (kg)'],
                    ['length', 'Length (cm)'],
                    ['width', 'Width (cm)'],
                    ['height', 'Height (cm)'],
                  ].map(([k, label]) => (
                    <label key={k} style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', fontSize: '0.72rem', fontWeight: '700', color: '#665A52' }}>
                      {label}
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        className="admin-input"
                        value={pkg[k]}
                        disabled={submitting || step === 'confirm'}
                        onChange={(e) => handlePkgChange(k, e.target.value)}
                      />
                    </label>
                  ))}
                </div>
                {pkgError && <div style={{ fontSize: '0.78rem', color: '#C62828', fontWeight: '700' }}>{pkgError}</div>}
              </div>
            )}

            {/* Select Courier Partner Section */}
            {!preview.blockedReason && (
              <div style={{ background: '#FFFFFF', border: '1px solid #E5D4BD', borderRadius: '12px', padding: '0.95rem', display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.78rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.04em', color: '#5A2E16' }}>
                      <Truck size={15} color="#C68A3A" />
                      <span>Select Courier Partner</span>
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#786C63', marginTop: '0.15rem' }}>
                      Admin can book any available courier. Customer&apos;s delivery fee (₹{o.delivery_fee}) stays unchanged.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => fetchCourierRates()}
                    disabled={ratesLoading || submitting || Boolean(pkgError) || step === 'confirm'}
                    style={{
                      padding: '0.4rem 0.75rem',
                      borderRadius: '8px',
                      border: '1px solid #C68A3A',
                      background: '#FBF6EE',
                      color: '#5A2E16',
                      fontSize: '0.74rem',
                      fontWeight: '800',
                      cursor: ratesLoading || pkgError ? 'not-allowed' : 'pointer',
                      opacity: ratesLoading || pkgError ? 0.6 : 1,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                    }}
                  >
                    <RefreshCw size={13} className={ratesLoading ? 'animate-spin' : ''} />
                    <span>{ratesLoading ? 'Fetching…' : 'Refresh Courier Rates'}</span>
                  </button>
                </div>

                {ratesLoading && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.75rem', borderRadius: '8px', background: '#FBF6EE', color: '#5A2E16', fontSize: '0.8rem', fontWeight: '600' }}>
                    <RefreshCw size={15} className="animate-spin" color="#C68A3A" />
                    <span>Fetching live courier rates from Shiprath…</span>
                  </div>
                )}

                {!ratesLoading && ratesStale && (
                  <div style={{ padding: '0.65rem 0.75rem', borderRadius: '8px', background: '#FFF7ED', border: '1px solid #FDBA74', color: '#9A3412', fontSize: '0.78rem', fontWeight: '700' }}>
                    Parcel weight or dimensions changed. Click &quot;Refresh Courier Rates&quot; before creating shipment.
                  </div>
                )}

                {!ratesLoading && ratesError && (
                  <div style={{ padding: '0.75rem', borderRadius: '8px', background: '#FEF2F2', border: '1px solid #FCA5A5', color: '#991B1B', fontSize: '0.79rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    <div style={{ fontWeight: '800', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                      <AlertTriangle size={14} /> {ratesError}
                    </div>
                  </div>
                )}

                {!ratesLoading && !ratesError && !ratesStale && rates.length === 0 && (
                  <div style={{ padding: '0.75rem', borderRadius: '8px', background: '#F8F5F0', border: '1px dashed #D6C7B5', color: '#665A52', fontSize: '0.8rem', fontWeight: '600' }}>
                    {ratesEmptyReason || 'No valid courier services returned by Shiprath for this pincode and parcel.'}
                  </div>
                )}

                {!ratesLoading && !ratesStale && rates.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', maxHeight: '250px', overflowY: 'auto', paddingRight: '0.15rem' }}>
                    {rates.map((r) => {
                      const key = rateKey(r);
                      const isSelected = key === selectedKey;
                      const providerLabel = r.service_provider || r.service_name;
                      const typeLabel = r.service_type || r.product_type_name;
                      const zoneLabel = r.zone_name || r.zone;
                      return (
                        <label
                          key={key}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: '0.75rem',
                            padding: '0.7rem 0.85rem',
                            borderRadius: '10px',
                            border: isSelected ? '2px solid #C68A3A' : '1px solid #E7DED5',
                            background: isSelected ? '#FBF6EE' : '#FFFFFF',
                            cursor: submitting || step === 'confirm' ? 'not-allowed' : 'pointer',
                            transition: 'border-color 0.15s ease, background 0.15s ease',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem', minWidth: 0, flex: 1 }}>
                            <input
                              type="radio"
                              name="shiprath-courier"
                              value={key}
                              checked={isSelected}
                              disabled={submitting || step === 'confirm'}
                              onChange={() => {
                                setSelectedKey(key);
                              }}
                              style={{ marginTop: '0.2rem', accentColor: '#381423', cursor: 'pointer' }}
                            />
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                                <span style={{ fontSize: '0.84rem', fontWeight: '800', color: '#21150F' }}>
                                  {providerLabel}
                                </span>
                                {typeLabel && (
                                  <span style={{
                                    fontSize: '0.66rem',
                                    fontWeight: '800',
                                    textTransform: 'uppercase',
                                    padding: '0.1rem 0.4rem',
                                    borderRadius: '999px',
                                    background: '#F3ECE2',
                                    color: '#5A2E16',
                                  }}>
                                    {typeLabel}
                                  </span>
                                )}
                                {r.isLowestCost && (
                                  <span style={{
                                    fontSize: '0.66rem',
                                    fontWeight: '800',
                                    padding: '0.1rem 0.45rem',
                                    borderRadius: '999px',
                                    background: '#DCFCE7',
                                    color: '#166534',
                                    border: '1px solid #86EFAC',
                                  }}>
                                    Lowest Cost
                                  </span>
                                )}
                                {r.isCheckoutQuote && (
                                  <span style={{
                                    fontSize: '0.66rem',
                                    fontWeight: '800',
                                    padding: '0.1rem 0.45rem',
                                    borderRadius: '999px',
                                    background: '#FEF3C7',
                                    color: '#92400E',
                                    border: '1px solid #FDE68A',
                                  }}>
                                    Checkout Quote
                                  </span>
                                )}
                              </div>
                              <div style={{ fontSize: '0.76rem', color: '#5A2E16', fontWeight: '600', wordBreak: 'break-word' }}>
                                {r.service_name}
                              </div>
                              {zoneLabel && (
                                <div style={{ fontSize: '0.7rem', color: '#786C63' }}>
                                  Zone: <strong>{zoneLabel}</strong>
                                </div>
                              )}
                            </div>
                          </div>

                          <div style={{ textAlign: 'right', flexShrink: 0 }}>
                            <div style={{ fontSize: '0.95rem', fontWeight: '900', color: '#21150F' }}>
                              ₹{Number(r.total_charges).toFixed(2)}
                            </div>
                            {r.courier_id === '' && (
                              <div style={{ fontSize: '0.64rem', color: '#8C6845' }}>carrier route</div>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Reconciliation / Stuck-Attempt Confirmation Checkboxes */}
            {needsForce && !preview.blockedReason && (
              <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', fontSize: '0.8rem', color: '#7A3E12', background: '#FFF6EE', border: '1px solid #F0C9A8', borderRadius: '10px', padding: '0.75rem', fontWeight: '700' }}>
                <input type="checkbox" checked={ackForce} onChange={(e) => setAckForce(e.target.checked)} style={{ marginTop: '0.15rem' }} />
                <span>A previous creation attempt is still marked &quot;Creating&quot;. I checked the Shiprath panel and confirmed no shipment exists for this order.</span>
              </label>
            )}

            {needsUncertainAck && !preview.blockedReason && (
              <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', fontSize: '0.8rem', color: '#7A3E12', background: '#FFF6EE', border: '1px solid #F0C9A8', borderRadius: '10px', padding: '0.75rem', fontWeight: '700' }}>
                <input type="checkbox" checked={ackUncertain} onChange={(e) => setAckUncertain(e.target.checked)} style={{ marginTop: '0.15rem' }} />
                <span>
                  <ShieldAlert size={14} style={{ verticalAlign: 'text-bottom', marginRight: '0.25rem' }} />
                  Reconciliation required: Shiprath&apos;s previous result was uncertain or partially saved. I checked the Shiprath dashboard and confirmed NO shipment exists for this order before retrying.
                </span>
              </label>
            )}

            {/* Detailed Booking Failure Banner */}
            {error && (
              <div style={{ background: '#FEECEC', border: '1px solid #EF9A9A', borderRadius: '10px', padding: '0.8rem', color: '#991B1B', fontSize: '0.8rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                {error.errorCategory && ERROR_CATEGORY_LABELS[error.errorCategory] && (
                  <div style={{ fontSize: '0.7rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.04em', color: '#B91C1C' }}>
                    {ERROR_CATEGORY_LABELS[error.errorCategory]}
                  </div>
                )}
                <div style={{ display: 'flex', gap: '0.4rem', fontWeight: '800' }}>
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: '0.1rem' }} />
                  <span>{error.message}</span>
                </div>
                {error.failures.length > 0 && (
                  <ul style={{ margin: '0.25rem 0 0', paddingLeft: '1.1rem' }}>
                    {error.failures.map((f, i) => <li key={i}>{f}</li>)}
                  </ul>
                )}
                {!error.uncertain && error.code !== 'ALREADY_BOOKED' && (
                  <div style={{ color: '#7A3E12', fontWeight: '600' }}>
                    The order and parcel details are preserved. Select another courier above or refresh rates to retry.
                  </div>
                )}
              </div>
            )}

            {/* Manual Dashboard Booking Link */}
            {!preview.blockedReason && (
              <div style={{ borderTop: '1px dashed #E7DED5', paddingTop: '0.55rem' }}>
                <button
                  type="button"
                  onClick={() => setManualOpen((v) => !v)}
                  style={{ background: 'none', border: 'none', padding: 0, color: '#8C6845', fontSize: '0.75rem', fontWeight: '700', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
                >
                  <ExternalLink size={12} />
                  <span>{manualOpen ? 'Hide manual Shiprath dashboard link' : 'Already booked manually in Shiprath dashboard? Link AWB instead'}</span>
                </button>
                {manualOpen && (
                  <form onSubmit={submitManualLink} style={{ marginTop: '0.55rem', padding: '0.75rem', borderRadius: '10px', background: '#FBF6EE', border: '1px solid #E5D4BD', display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                    <div style={{ fontSize: '0.74rem', fontWeight: '700', color: '#5A2E16' }}>
                      Record an existing Shiprath dashboard booking so no duplicate shipment is created:
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.45rem' }}>
                      <input
                        type="text"
                        placeholder="AWB Number *"
                        className="admin-input"
                        value={manualAwb}
                        onChange={(e) => setManualAwb(e.target.value)}
                      />
                      <input
                        type="text"
                        placeholder="Courier Name (e.g. Xpressbees)"
                        className="admin-input"
                        value={manualCourier}
                        onChange={(e) => setManualCourier(e.target.value)}
                      />
                      <input
                        type="text"
                        placeholder="Shipment ID (optional)"
                        className="admin-input"
                        value={manualShipmentId}
                        onChange={(e) => setManualShipmentId(e.target.value)}
                      />
                    </div>
                    <label style={{ display: 'flex', gap: '0.45rem', alignItems: 'flex-start', fontSize: '0.74rem', color: '#5A2E16', fontWeight: '600' }}>
                      <input
                        type="checkbox"
                        checked={manualConfirmed}
                        onChange={(e) => setManualConfirmed(e.target.checked)}
                        style={{ marginTop: '0.15rem' }}
                      />
                      <span>I confirm this AWB was already booked for order {o?.order_number} inside the Shiprath dashboard.</span>
                    </label>
                    {manualError && <div style={{ fontSize: '0.75rem', color: '#C62828', fontWeight: '700' }}>{manualError}</div>}
                    <button
                      type="submit"
                      disabled={manualSaving || !manualAwb.trim() || !manualConfirmed}
                      style={{ alignSelf: 'flex-start', padding: '0.45rem 0.9rem', borderRadius: '8px', border: 'none', background: '#381423', color: '#D4AF37', fontWeight: '800', fontSize: '0.76rem', cursor: manualSaving || !manualAwb.trim() || !manualConfirmed ? 'not-allowed' : 'pointer', opacity: manualSaving || !manualAwb.trim() || !manualConfirmed ? 0.6 : 1 }}
                    >
                      {manualSaving ? 'Linking…' : 'Link Existing Shipment'}
                    </button>
                  </form>
                )}
              </div>
            )}

            {/* Primary Action Footer */}
            {!preview.blockedReason && (
              step === 'review' ? (
                <button
                  type="button"
                  onClick={() => setStep('confirm')}
                  disabled={!canProceed}
                  style={{
                    padding: '0.68rem 1.15rem',
                    borderRadius: '10px',
                    border: 'none',
                    background: '#381423',
                    color: '#D4AF37',
                    fontWeight: '800',
                    fontSize: '0.85rem',
                    cursor: canProceed ? 'pointer' : 'not-allowed',
                    opacity: canProceed ? 1 : 0.55,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    alignSelf: 'flex-end',
                  }}
                >
                  <Truck size={15} />
                  <span>{error ? 'Retry Shipment Creation' : 'Create Shipment'}</span>
                </button>
              ) : (
                <div style={{ background: '#FFF6EE', border: '1px solid #F0C9A8', borderRadius: '12px', padding: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  <div style={{ fontSize: '0.84rem', fontWeight: '800', color: '#21150F' }}>
                    Book <strong>{selectedCourier?.service_name}</strong> (₹{Number(selectedCourier?.total_charges || 0).toFixed(2)}) for {o.order_number} ({nums[0]} kg, {nums[1]}×{nums[2]}×{nums[3]} cm)? This creates a real shipment charged to the Shiprath wallet.
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                    <button type="button" onClick={() => setStep('review')} disabled={submitting} className="admin-btn-secondary">
                      Back
                    </button>
                    <button
                      type="button"
                      onClick={submit}
                      disabled={submitting}
                      style={{
                        padding: '0.55rem 1rem',
                        borderRadius: '8px',
                        border: 'none',
                        background: '#2F7D32',
                        color: '#FFFFFF',
                        fontWeight: '800',
                        fontSize: '0.82rem',
                        cursor: submitting ? 'wait' : 'pointer',
                        opacity: submitting ? 0.7 : 1,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                      }}
                    >
                      {submitting ? <><RefreshCw size={14} className="animate-spin" /> Creating shipment…</> : 'Yes, Create Shipment'}
                    </button>
                  </div>
                </div>
              )
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
