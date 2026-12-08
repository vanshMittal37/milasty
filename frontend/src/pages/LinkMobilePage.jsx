import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { Mail, Lock, Phone, ShieldCheck, ArrowRight, ArrowLeft, Eye, EyeOff, RefreshCw, Edit2, CheckCircle2, MessageSquare } from 'lucide-react';
import api from '../api/axios';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { AuthLayout, AuthInput, AuthButton, AuthAlert } from '../components/common/AuthComponents';
import { parseMobileNumber } from '../utils/loginIdentifier';

export default function LinkMobilePage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { applyAuthSession } = useAuth();
  const { toast } = useToast();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let timer;
    if (cooldown > 0) {
      timer = setInterval(() => setCooldown((prev) => prev - 1), 1000);
    }
    return () => clearInterval(timer);
  }, [cooldown]);

  const handleSendOtp = async (e) => {
    if (e) e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter the email address registered on your account.');
      return;
    }
    if (!password) {
      setError('Please enter your account password to verify ownership.');
      return;
    }
    const parsedPhone = parseMobileNumber(phone);
    if (parsedPhone.error) {
      setError(parsedPhone.error);
      return;
    }

    setError('');
    setLoading(true);
    try {
      const res = await api.post('/auth/link-mobile/send-otp', {
        email: cleanEmail,
        password,
        phone: parsedPhone.value,
      });
      setOtpSent(true);
      setCooldown(res.data?.resendCooldown || 60);
      toast.success('Verification code sent to your WhatsApp number!');
    } catch (err) {
      const msg = err.response?.data?.message || 'Could not send verification code. Please check your details.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyAndLink = async (e) => {
    e.preventDefault();
    const cleanOtp = otp.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setError('Please enter the 6-digit verification code.');
      return;
    }
    const parsedPhone = parseMobileNumber(phone);
    if (parsedPhone.error) {
      setError(parsedPhone.error);
      return;
    }

    setError('');
    setLoading(true);
    try {
      const res = await api.post('/auth/link-mobile/verify', {
        email: email.trim().toLowerCase(),
        password,
        phone: parsedPhone.value,
        otp: cleanOtp,
      });
      applyAuthSession(res.data);
      toast.success('Mobile number verified and linked to your account!');
      navigate(location.state?.from || '/account', { replace: true });
    } catch (err) {
      const msg = err.response?.data?.message || 'Verification failed. Please check the code and try again.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      badge="ACCOUNT RECOVERY"
      titleLine1="Link Your"
      titleLine2="Mobile Number"
      subtitle="Verify your existing email account to link a 10-digit WhatsApp mobile number for sign-in."
    >
      <AuthAlert message={error} type="error" />

      <form onSubmit={otpSent ? handleVerifyAndLink : handleSendOtp} style={{ display: 'flex', flexDirection: 'column', gap: '1.05rem' }}>
        <AuthInput
          label="REGISTERED EMAIL ADDRESS *"
          type="email"
          icon={Mail}
          value={email}
          onChange={(e) => { setEmail(e.target.value); if (error) setError(''); }}
          placeholder="Enter your registered email"
          required
          disabled={otpSent}
          autoComplete="email"
          id="link-email"
        />

        <AuthInput
          label="ACCOUNT PASSWORD *"
          type={showPassword ? 'text' : 'password'}
          icon={Lock}
          value={password}
          onChange={(e) => { setPassword(e.target.value); if (error) setError(''); }}
          placeholder="Enter your password"
          required
          disabled={otpSent}
          autoComplete="current-password"
          id="link-password"
          rightElement={
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              style={{ background: 'none', border: 'none', color: '#5A4438', cursor: 'pointer', display: 'flex', alignItems: 'center', padding: '4px' }}
            >
              {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          }
        />

        <AuthInput
          label="NEW MOBILE NUMBER *"
          type="tel"
          inputMode="numeric"
          icon={Phone}
          value={phone}
          onChange={(e) => { setPhone(e.target.value); if (error) setError(''); }}
          placeholder="Enter 10-digit Indian mobile number"
          required
          disabled={otpSent}
          autoComplete="tel-national"
          id="link-phone"
        />

        {otpSent && (
          <div style={{ padding: '1rem', backgroundColor: '#F7F3EB', borderRadius: '14px', border: '1.5px solid #1F5A28', display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <div style={{ width: '32px', height: '32px', borderRadius: '50%', backgroundColor: '#CDE5CB', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#1F5A28' }}>
                  <MessageSquare size={16} />
                </div>
                <div>
                  <div style={{ fontSize: '0.84rem', fontWeight: '800', color: '#2B1710' }}>WhatsApp Verification Code</div>
                  <div style={{ fontSize: '0.74rem', color: '#5A4438' }}>Sent to {phone.trim()}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => { setOtpSent(false); setOtp(''); setError(''); }}
                style={{ background: 'none', border: 'none', color: '#1F5A28', fontSize: '0.78rem', fontWeight: '700', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '0.25rem' }}
              >
                <Edit2 size={13} /> Edit
              </button>
            </div>

            <AuthInput
              label="ENTER 6-DIGIT CODE *"
              type="text"
              icon={ShieldCheck}
              value={otp}
              onChange={(e) => { setOtp(e.target.value.replace(/\D/g, '').slice(0, 6)); if (error) setError(''); }}
              placeholder="000000"
              required
              autoFocus
              inputMode="numeric"
              maxLength={6}
              id="link-otp"
            />

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.8rem' }}>
              <span style={{ color: '#5A4438' }}>Didn&apos;t receive the code?</span>
              <button
                type="button"
                onClick={handleSendOtp}
                disabled={cooldown > 0 || loading}
                style={{ background: 'none', border: 'none', color: cooldown > 0 ? '#8C7A6F' : '#1F5A28', fontWeight: '800', cursor: cooldown > 0 ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
              >
                <RefreshCw size={13} />
                <span>{cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend WhatsApp OTP'}</span>
              </button>
            </div>
          </div>
        )}

        {!otpSent ? (
          <AuthButton loading={loading} loadingText="Sending Code..." icon={ArrowRight}>
            Send WhatsApp Verification Code
          </AuthButton>
        ) : (
          <AuthButton loading={loading} loadingText="Verifying & Linking..." icon={CheckCircle2}>
            Verify & Link Mobile Number
          </AuthButton>
        )}
      </form>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', fontSize: '0.84rem', paddingTop: '0.2rem' }}>
        <Link to="/login" style={{ color: '#1F5A28', fontWeight: '700', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
          <ArrowLeft size={14} /> Back to Login
        </Link>
        <Link to="/forgot-password" style={{ color: '#5A4438', fontWeight: '700', textDecoration: 'none' }}>
          Forgot email password?
        </Link>
      </div>
    </AuthLayout>
  );
}
