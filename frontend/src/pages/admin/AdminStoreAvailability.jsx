import React, { useState, useEffect, useCallback } from 'react';
import {
  PauseCircle,
  CheckCircle2,
  RefreshCw,
  Save,
  Clock,
  Eye,
  AlertTriangle,
} from 'lucide-react';
import api from '../../api/axios';
import ConfirmationModal from '../../components/ConfirmationModal';
import { useToast } from '../../context/ToastContext';
import { useStoreAvailability, DEFAULT_PAUSE_MESSAGE } from '../../context/StoreAvailabilityContext';

const MAX_LENGTH = 300;

export default function AdminStoreAvailability() {
  const { toast } = useToast();
  const { applyServerAvailability } = useStoreAvailability();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [migrationPending, setMigrationPending] = useState(false);

  const [ordersPaused, setOrdersPaused] = useState(false);
  const [savedOrdersPaused, setSavedOrdersPaused] = useState(false);
  const [pauseMessage, setPauseMessage] = useState(DEFAULT_PAUSE_MESSAGE);
  const [savedPauseMessage, setSavedPauseMessage] = useState(DEFAULT_PAUSE_MESSAGE);
  const [updatedAt, setUpdatedAt] = useState(null);
  const [updatedBy, setUpdatedBy] = useState(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingToggleValue, setPendingToggleValue] = useState(false);

  const fetchSettings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/admin/store/availability');
      const data = res.data || {};
      const paused = Boolean(data.ordersPaused);
      const msg = data.pauseMessage || DEFAULT_PAUSE_MESSAGE;
      setOrdersPaused(paused);
      setSavedOrdersPaused(paused);
      setPauseMessage(msg);
      setSavedPauseMessage(msg);
      setUpdatedAt(data.updatedAt || null);
      setUpdatedBy(data.updatedBy || null);
      setMigrationPending(Boolean(data.migrationPending));
      applyServerAvailability({ ordersPaused: paused, pauseMessage: msg });
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to load store availability settings.');
    } finally {
      setLoading(false);
    }
  }, [applyServerAvailability]);

  useEffect(() => {
    fetchSettings();
  }, [fetchSettings]);

  const trimmedMessage = pauseMessage.trim();
  const isDirty = ordersPaused !== savedOrdersPaused || trimmedMessage !== savedPauseMessage.trim();

  const handleToggleRequest = () => {
    setPendingToggleValue(!ordersPaused);
    setConfirmOpen(true);
  };

  const handleConfirmToggle = () => {
    setOrdersPaused(pendingToggleValue);
    setConfirmOpen(false);
    setSuccessMsg('');
    setError('');
  };

  const handleSave = async (e) => {
    if (e) e.preventDefault();
    setError('');
    setSuccessMsg('');

    if (ordersPaused && !trimmedMessage) {
      setError('Please enter a customer announcement message before pausing new orders.');
      return;
    }
    if (trimmedMessage.length > MAX_LENGTH) {
      setError(`Announcement message must be ${MAX_LENGTH} characters or fewer.`);
      return;
    }

    setSaving(true);
    try {
      const res = await api.patch('/admin/store/availability', {
        ordersPaused,
        pauseMessage: trimmedMessage || DEFAULT_PAUSE_MESSAGE,
      });
      const data = res.data || {};
      const nextPaused = Boolean(data.ordersPaused);
      const nextMsg = data.pauseMessage || DEFAULT_PAUSE_MESSAGE;
      setOrdersPaused(nextPaused);
      setSavedOrdersPaused(nextPaused);
      setPauseMessage(nextMsg);
      setSavedPauseMessage(nextMsg);
      setUpdatedAt(data.updatedAt || new Date().toISOString());
      setUpdatedBy(data.updatedBy || null);
      setMigrationPending(false);
      applyServerAvailability({ ordersPaused: nextPaused, pauseMessage: nextMsg });
      setSuccessMsg(data.message || 'Store availability settings saved.');
      toast.success(data.message || 'Store availability updated.');
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to save store availability settings.';
      setError(msg);
      toast.error(msg);
    } finally {
      setSaving(false);
    }
  };

  const formattedUpdatedAt = updatedAt
    ? new Date(updatedAt).toLocaleString('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Kolkata',
      })
    : 'Not updated yet';

  const previewText = trimmedMessage || DEFAULT_PAUSE_MESSAGE;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', maxWidth: '900px' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <p style={{ fontSize: '0.68rem', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.07em', color: '#665A52', margin: '0 0 0.2rem 0' }}>
            Settings
          </p>
          <h2 style={{ fontSize: 'clamp(1.2rem, 2.5vw, 1.5rem)', fontFamily: 'var(--font-serif)', color: '#21150F', fontWeight: '800', margin: 0 }}>
            Store Availability
          </h2>
          <p style={{ color: '#4A3B2E', fontSize: '0.82rem', margin: '0.25rem 0 0 0', fontWeight: '500' }}>
            Temporarily pause new orders while keeping the storefront, account portal, and order fulfillment active.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchSettings}
          disabled={loading || saving}
          className="admin-btn-secondary"
          style={{ padding: '0.45rem 0.9rem', fontSize: '0.78rem' }}
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Migration warning */}
      {migrationPending && (
        <div
          role="alert"
          style={{
            display: 'flex',
            gap: '0.75rem',
            alignItems: 'flex-start',
            padding: '0.9rem 1.1rem',
            borderRadius: '12px',
            backgroundColor: '#FFFBEB',
            border: '1px solid #FCD34D',
            color: '#92400E',
            fontSize: '0.82rem',
            fontWeight: '600',
          }}
        >
          <AlertTriangle size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
          <div>
            Migration 39 (<code>backend/scripts/39_store_availability_settings.sql</code>) has not been executed in Supabase yet. Run it before saving pause mode changes.
          </div>
        </div>
      )}

      {/* Current Store Status Card */}
      <div
        className="admin-card"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem',
          flexWrap: 'wrap',
          borderLeft: `5px solid ${savedOrdersPaused ? '#DC2626' : '#16A34A'}`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.9rem' }}>
          <div
            style={{
              width: '44px',
              height: '44px',
              borderRadius: '12px',
              backgroundColor: savedOrdersPaused ? '#FEE2E2' : '#DCFCE7',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {savedOrdersPaused ? (
              <PauseCircle size={24} color="#DC2626" />
            ) : (
              <CheckCircle2 size={24} color="#16A34A" />
            )}
          </div>
          <div>
            <div style={{ fontSize: '0.7rem', textTransform: 'uppercase', fontWeight: '800', letterSpacing: '0.06em', color: '#665A52' }}>
              Current Store Status
            </div>
            <div
              style={{
                fontSize: '1.05rem',
                fontWeight: '800',
                color: savedOrdersPaused ? '#991B1B' : '#166534',
                marginTop: '0.15rem',
              }}
            >
              {savedOrdersPaused
                ? 'Store is temporarily not accepting new orders.'
                : 'Store is accepting orders.'}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.76rem', color: '#665A52', fontWeight: '600' }}>
          <Clock size={14} />
          <span>
            Last Updated: <strong style={{ color: '#21150F' }}>{formattedUpdatedAt}</strong>
            {updatedBy ? ` by ${updatedBy}` : ''}
          </span>
        </div>
      </div>

      {/* Controls Form */}
      <form onSubmit={handleSave} className="admin-card" style={{ display: 'flex', flexDirection: 'column', gap: '1.4rem' }}>
        {/* Toggle Row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '1rem',
            flexWrap: 'wrap',
            padding: '1rem 1.15rem',
            borderRadius: '12px',
            backgroundColor: ordersPaused ? '#FEF2F2' : '#F0FDF4',
            border: `1px solid ${ordersPaused ? '#FECACA' : '#BBF7D0'}`,
          }}
        >
          <div>
            <div style={{ fontSize: '0.92rem', fontWeight: '800', color: '#21150F' }}>
              Pause New Orders
            </div>
            <div style={{ fontSize: '0.78rem', color: '#4A3B2E', marginTop: '0.2rem' }}>
              {ordersPaused
                ? 'New checkout, COD, and Razorpay payment initiation will be blocked when saved.'
                : 'Storefront is open for new prepaid and COD orders.'}
            </div>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={ordersPaused}
            aria-label="Pause New Orders"
            disabled={loading || saving}
            onClick={handleToggleRequest}
            style={{
              width: '56px',
              height: '30px',
              borderRadius: '999px',
              border: 'none',
              padding: '3px',
              backgroundColor: ordersPaused ? '#DC2626' : '#16A34A',
              cursor: loading || saving ? 'not-allowed' : 'pointer',
              position: 'relative',
              transition: 'background-color 0.2s ease',
              flexShrink: 0,
            }}
          >
            <span
              style={{
                display: 'block',
                width: '24px',
                height: '24px',
                borderRadius: '50%',
                backgroundColor: '#FFFFFF',
                boxShadow: '0 1px 4px rgba(0,0,0,0.25)',
                transform: ordersPaused ? 'translateX(26px)' : 'translateX(0)',
                transition: 'transform 0.2s ease',
              }}
            />
          </button>
        </div>

        {/* Customer Announcement Message */}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.45rem' }}>
            <label
              htmlFor="pause-message-input"
              style={{ fontSize: '0.75rem', fontWeight: '800', color: '#4A3B2E', textTransform: 'uppercase', letterSpacing: '0.04em' }}
            >
              Customer Announcement Message
            </label>
            <span style={{ fontSize: '0.72rem', fontWeight: '700', color: pauseMessage.length > MAX_LENGTH ? '#DC2626' : '#665A52' }}>
              {pauseMessage.length}/{MAX_LENGTH}
            </span>
          </div>
          <textarea
            id="pause-message-input"
            rows={3}
            maxLength={MAX_LENGTH}
            value={pauseMessage}
            onChange={(e) => {
              setPauseMessage(e.target.value);
              setSuccessMsg('');
            }}
            placeholder={DEFAULT_PAUSE_MESSAGE}
            className="admin-input"
            style={{ resize: 'vertical', lineHeight: 1.5 }}
            disabled={loading || saving}
          />
          <p style={{ fontSize: '0.72rem', color: '#665A52', margin: '0.35rem 0 0 0' }}>
            Shown as plain text in the top announcement strip, cart drawer, cart page, and checkout page when paused. HTML tags are stripped automatically.
          </p>
        </div>

        {/* Live Announcement Strip Preview */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.75rem', fontWeight: '800', color: '#4A3B2E', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.5rem' }}>
            <Eye size={14} />
            <span>Message Preview</span>
          </div>
          <div
            style={{
              backgroundColor: ordersPaused ? '#7C2D12' : '#1A0C05',
              color: '#FCFAF6',
              fontSize: '0.82rem',
              padding: '0.65rem 1rem',
              borderRadius: '10px',
              textAlign: 'center',
              fontWeight: '600',
              lineHeight: 1.4,
            }}
          >
            {ordersPaused ? previewText : `${previewText} (Shown on storefront when Pause New Orders is ON)`}
          </div>
        </div>

        {/* Feedback */}
        {error && (
          <div role="alert" style={{ padding: '0.75rem 1rem', borderRadius: '10px', backgroundColor: '#FEF2F2', border: '1px solid #FECACA', color: '#991B1B', fontSize: '0.82rem', fontWeight: '700' }}>
            {error}
          </div>
        )}
        {successMsg && (
          <div role="status" style={{ padding: '0.75rem 1rem', borderRadius: '10px', backgroundColor: '#F0FDF4', border: '1px solid #BBF7D0', color: '#166534', fontSize: '0.82rem', fontWeight: '700' }}>
            {successMsg}
          </div>
        )}

        {/* Save Button */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.76rem', color: '#665A52', fontWeight: '600' }}>
            {isDirty ? 'You have unsaved changes. Click "Save Changes" to apply.' : 'All changes are saved.'}
          </span>
          <button
            type="submit"
            disabled={loading || saving || !isDirty}
            className="admin-btn-primary"
            style={{
              padding: '0.65rem 1.4rem',
              fontSize: '0.85rem',
              opacity: loading || saving || !isDirty ? 0.6 : 1,
            }}
          >
            <Save size={15} />
            <span>{saving ? 'Saving...' : 'Save Changes'}</span>
          </button>
        </div>
      </form>

      {/* Safety Note */}
      <div className="admin-card" style={{ padding: '1rem 1.25rem', fontSize: '0.78rem', color: '#4A3B2E', lineHeight: 1.55 }}>
        <strong style={{ color: '#21150F' }}>Existing Orders & Payments Stay Protected:</strong> Pausing new orders only blocks new checkout, COD placement, and new Razorpay payment sessions. Razorpay webhooks, already-initiated payment verifications, reconciliation, shipping, Shiprath pickups, WhatsApp updates, and refunds continue running normally.
      </div>

      {/* Confirmation Dialog */}
      <ConfirmationModal
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={handleConfirmToggle}
        title={pendingToggleValue ? 'Pause New Orders?' : 'Resume Accepting Orders?'}
        message={
          pendingToggleValue
            ? 'After you click "Save Changes", customers will no longer be able to start checkout or place new prepaid/COD orders. Existing orders and payments will continue normally.'
            : 'After you click "Save Changes", normal checkout, COD, Razorpay payments, and promotional announcements will be restored immediately.'
        }
        confirmText={pendingToggleValue ? 'Turn Pause ON' : 'Turn Pause OFF'}
        cancelText="Cancel"
        variant={pendingToggleValue ? 'danger' : 'success'}
      />
    </div>
  );
}
