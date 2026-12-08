import React, { createContext, useContext, useState, useEffect } from 'react';
import api from '../api/axios';

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() => {
    try {
      const saved = localStorage.getItem('milasty_user');
      return saved ? JSON.parse(saved) : null;
    } catch (e) {
      return null;
    }
  });

  const [token, setToken] = useState(() => {
    return localStorage.getItem('milasty_token') || null;
  });

  useEffect(() => {
    if (token) {
      api.defaults.headers.common['Authorization'] = `Bearer ${token}`;
      localStorage.setItem('milasty_token', token);
    } else {
      delete api.defaults.headers.common['Authorization'];
      localStorage.removeItem('milasty_token');
    }
  }, [token]);

  useEffect(() => {
    if (user) {
      localStorage.setItem('milasty_user', JSON.stringify(user));
    } else {
      localStorage.removeItem('milasty_user');
    }
  }, [user]);

  // identifier: email address or mobile number (customer login passes loginMode='mobile')
  const login = async (identifier, password, loginMode = null) => {
    const res = await api.post('/auth/login', {
      identifier,
      password,
      ...(loginMode ? { loginMode } : {}),
    });
    if (res.data?.token) {
      api.defaults.headers.common['Authorization'] = `Bearer ${res.data.token}`;
      localStorage.setItem('milasty_token', res.data.token);
    }
    setUser(res.data);
    setToken(res.data.token);
    return res.data;
  };

  const applyAuthSession = (authData) => {
    if (authData?.token) {
      api.defaults.headers.common['Authorization'] = `Bearer ${authData.token}`;
      localStorage.setItem('milasty_token', authData.token);
      setToken(authData.token);
    }
    setUser(authData);
    return authData;
  };

  const register = async (name, email, password, phone, otp = null) => {
    const endpoint = otp ? '/auth/signup/verify-otp' : '/auth/register';
    const payload = otp ? { name, email, password, phone, otp } : { name, email, password, phone };
    const res = await api.post(endpoint, payload);
    if (res.data?.token) {
      api.defaults.headers.common['Authorization'] = `Bearer ${res.data.token}`;
      localStorage.setItem('milasty_token', res.data.token);
    }
    setUser(res.data);
    setToken(res.data.token);
    return res.data;
  };

  const loginWithGoogle = async (credentialOrPayload) => {
    const payload = typeof credentialOrPayload === 'string'
      ? { credential: credentialOrPayload }
      : credentialOrPayload;
    const res = await api.post('/auth/google', payload);
    if (res.data?.token) {
      api.defaults.headers.common['Authorization'] = `Bearer ${res.data.token}`;
      localStorage.setItem('milasty_token', res.data.token);
    }
    setUser(res.data);
    setToken(res.data.token);
    return res.data;
  };

  const logout = () => {
    // Clear authorization headers
    delete api.defaults.headers.common['Authorization'];

    // Clear main authentication storage
    localStorage.removeItem('milasty_user');
    localStorage.removeItem('milasty_token');

    // Reset user/token context state
    setUser(null);
    setToken(null);
  };

  const addAddress = async (addressData) => {
    const res = await api.post('/auth/address', addressData);
    const updatedAddresses = res.data;
    setUser((prev) => ({ ...prev, addresses: updatedAddresses }));
    return updatedAddresses;
  };

  const deleteAddress = async (addressId) => {
    const res = await api.delete(`/auth/address/${addressId}`);
    const updatedAddresses = res.data;
    setUser((prev) => ({ ...prev, addresses: updatedAddresses }));
    return updatedAddresses;
  };

  const updateProfile = async (profileData) => {
    const res = await api.put('/auth/profile', profileData);
    const updatedUser = res.data;
    setUser((prev) => ({ ...prev, ...updatedUser }));
    return updatedUser;
  };

  const updateAddress = async (addressId, addressData) => {
    const res = await api.put(`/auth/address/${addressId}`, addressData);
    const updatedAddresses = res.data;
    setUser((prev) => ({ ...prev, addresses: updatedAddresses }));
    return updatedAddresses;
  };

  const setDefaultAddress = async (addressId) => {
    const res = await api.put(`/auth/address/${addressId}/default`);
    const updatedAddresses = res.data;
    setUser((prev) => ({ ...prev, addresses: updatedAddresses }));
    return updatedAddresses;
  };

  const getPreferences = async () => {
    const res = await api.get('/auth/preferences');
    if (res.data?.preferences) {
      setUser((prev) => ({ ...prev, notification_preferences: res.data.preferences }));
    }
    return res.data?.preferences;
  };

  const updatePreferences = async (preferences) => {
    const res = await api.put('/auth/preferences', preferences);
    const updatedPrefs = res.data?.preferences || preferences;
    setUser((prev) => ({ ...prev, notification_preferences: updatedPrefs }));
    return updatedPrefs;
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: !!token,
        isAdmin: user?.role === 'admin',
        login,
        applyAuthSession,
        loginWithGoogle,
        register,
        logout,
        addAddress,
        deleteAddress,
        updateProfile,
        updateAddress,
        setDefaultAddress,
        getPreferences,
        updatePreferences,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
