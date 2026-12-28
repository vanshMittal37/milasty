import React, { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { Phone, Lock, ArrowRight, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { AuthLayout, AuthInput, AuthButton, AuthAlert } from '../components/common/AuthComponents';
import { parseMobileNumber, sanitizeMobileInput } from '../utils/loginIdentifier';
import GoogleAuthButton, { AuthDivider } from '../components/GoogleAuthButton';

export default function LoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();
  const { toast } = useToast();
  const [mobile, setMobile] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const parsed = parseMobileNumber(mobile);
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      const user = await login(parsed.value, password, 'mobile');
      toast.success(`Welcome back, ${user?.name || 'Customer'}!`);
      const returnTarget = location.state?.from || (user?.role === 'admin' ? '/admin/dashboard' : '/account');
      navigate(returnTarget, { replace: true });
    } catch (err) {
      const fallback = 'Invalid mobile number or password. Please try again.';
      const msg = err.response?.data?.message || (err.response ? fallback : 'Could not reach MILASTY. Please check your connection and try again.');
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      badge="CUSTOMER PORTAL"
      titleLine1="Welcome"
      titleLine2="Back"
      subtitle="Sign in to manage your orders, addresses, and wishlist."
    >
      {/* Error Alert */}
      <AuthAlert message={error} type="error" />

      {/* Google Authentication Option */}
      <GoogleAuthButton text="Continue with Google" />

      {/* Clear Divider */}
      <AuthDivider text="OR CONTINUE WITH MOBILE NUMBER" />

      {/* Login Form */}
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
        {/* Mobile Number */}
        <AuthInput
          label="MOBILE NUMBER"
          type="tel"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={10}
          icon={Phone}
          value={mobile}
          onChange={(e) => {
            setMobile(sanitizeMobileInput(e.target.value));
            if (error) setError('');
          }}
          onPaste={(e) => {
            e.preventDefault();
            const pasted = e.clipboardData?.getData('text') || '';
            setMobile(sanitizeMobileInput(pasted));
            if (error) setError('');
          }}
          placeholder="Enter 10-digit mobile number"
          required
          autoComplete="tel-national"
          autoCapitalize="none"
          spellCheck={false}
          id="login-mobile"
        />

        {/* Password Field with Forgot Link & Eye Toggle */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <label
              htmlFor="login-password"
              className="auth-label"
              style={{
                fontSize: '0.74rem',
                fontWeight: '700',
                color: '#3A2922',
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
              }}
            >
              PASSWORD
            </label>
          </div>

          <AuthInput
            type={showPassword ? 'text' : 'password'}
            icon={Lock}
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError('');
            }}
            placeholder="Enter your password"
            required
            autoComplete="current-password"
            id="login-password"
            rightElement={
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#5A4438',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  padding: '4px',
                  borderRadius: '4px',
                }}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            }
          />

          <div style={{ textAlign: 'right', marginTop: '0.15rem' }}>
            <Link
              to="/forgot-password"
              style={{
                fontSize: '0.84rem',
                color: '#1F5A28',
                fontWeight: '700',
                textDecoration: 'none',
              }}
            >
              Forgot password?
            </Link>
          </div>
        </div>

        {/* Primary Action Button - Sign In to Account */}
        <AuthButton loading={loading} loadingText="Signing In..." icon={ArrowRight}>
          Sign In to Account
        </AuthButton>
      </form>

      {/* Switch to Register & Email-Only Account Recovery */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', textAlign: 'center', paddingTop: '0.2rem' }}>
        <div style={{ fontSize: '0.9rem', color: '#4A3525', fontWeight: '600' }}>
          Don&apos;t have an account?{' '}
          <Link to="/register" state={{ from: location.state?.from }} style={{ color: '#1F5A28', fontWeight: '800', textDecoration: 'none' }}>
            Create one here
          </Link>
        </div>
        <div style={{ fontSize: '0.8rem', color: '#634B3B', fontWeight: '600' }}>
          Registered earlier with email only?{' '}
          <Link to="/link-mobile" state={{ from: location.state?.from }} style={{ color: '#1F5A28', fontWeight: '700', textDecoration: 'none' }}>
            Link mobile number
          </Link>
        </div>
      </div>
    </AuthLayout>
  );
}
