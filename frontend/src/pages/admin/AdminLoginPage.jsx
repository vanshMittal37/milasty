import React, { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { User, Lock, ArrowRight, Eye, EyeOff } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { AuthLayout, AuthInput, AuthButton, AuthAlert } from '../../components/common/AuthComponents';
import { parseLoginIdentifier } from '../../utils/loginIdentifier';

export default function AdminLoginPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { login, logout } = useAuth();
  const { toast } = useToast();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const parsed = parseLoginIdentifier(identifier);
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
      const user = await login(parsed.value, password);
      if (user?.role !== 'admin') {
        logout();
        const msg = 'Admin privileges are required for this portal. Customers should use the storefront login.';
        setError(msg);
        toast.error(msg);
        return;
      }
      toast.success(`Welcome back, ${user?.name || 'Admin'}!`);
      navigate(location.state?.from || '/admin/dashboard', { replace: true });
    } catch (err) {
      const msg = err.response?.data?.message || 'Invalid admin credentials. Please try again.';
      setError(msg);
      toast.error(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      badge="ADMIN PORTAL"
      titleLine1="Admin"
      titleLine2="Sign In"
      subtitle="Authorized MILASTY staff access for orders, shipments, and catalog management."
      trustBadges={[]}
    >
      <AuthAlert message={error} type="error" />

      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1.15rem' }}>
        <AuthInput
          label="ADMIN EMAIL OR MOBILE NUMBER"
          type="text"
          icon={User}
          value={identifier}
          onChange={(e) => { setIdentifier(e.target.value); if (error) setError(''); }}
          placeholder="admin@milasty.com"
          required
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          id="admin-login-identifier"
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
          <label
            htmlFor="admin-login-password"
            className="auth-label"
            style={{ fontSize: '0.74rem', fontWeight: '700', color: '#3A2922', textTransform: 'uppercase', letterSpacing: '0.06em' }}
          >
            PASSWORD
          </label>
          <AuthInput
            type={showPassword ? 'text' : 'password'}
            icon={Lock}
            value={password}
            onChange={(e) => { setPassword(e.target.value); if (error) setError(''); }}
            placeholder="Enter admin password"
            required
            autoComplete="current-password"
            id="admin-login-password"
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
        </div>

        <AuthButton loading={loading} loadingText="Signing In..." icon={ArrowRight}>
          Sign In to Admin Portal
        </AuthButton>
      </form>

      <div style={{ textAlign: 'center', fontSize: '0.84rem', color: '#4A3525', fontWeight: '600' }}>
        Customer storefront?{' '}
        <Link to="/login" style={{ color: '#1F5A28', fontWeight: '800', textDecoration: 'none' }}>
          Customer Login
        </Link>
      </div>
    </AuthLayout>
  );
}
