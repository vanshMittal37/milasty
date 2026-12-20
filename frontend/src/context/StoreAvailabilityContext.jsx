import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import api from '../api/axios';

export const DEFAULT_PAUSE_MESSAGE =
  "We're taking a short break to prepare your favourite treats. Orders will resume soon. Thank you for your patience!";

const StoreAvailabilityContext = createContext({
  ordersPaused: false,
  pauseMessage: DEFAULT_PAUSE_MESSAGE,
  loading: false,
  availabilityError: false,
  availabilityConfirmed: false,
  refreshAvailability: async () => ({ ordersPaused: false, pauseMessage: DEFAULT_PAUSE_MESSAGE, confirmed: false }),
  applyServerAvailability: () => {},
});

const POLL_INTERVAL_MS = 25000;

export function StoreAvailabilityProvider({ children }) {
  const [ordersPaused, setOrdersPaused] = useState(false);
  const [pauseMessage, setPauseMessage] = useState(DEFAULT_PAUSE_MESSAGE);
  const [loading, setLoading] = useState(true);
  const [availabilityError, setAvailabilityError] = useState(false);
  const [availabilityConfirmed, setAvailabilityConfirmed] = useState(false);
  const inFlightRef = useRef(null);

  const applyServerAvailability = useCallback((data) => {
    if (!data || typeof data.ordersPaused !== 'boolean') return;
    setOrdersPaused(Boolean(data.ordersPaused));
    setPauseMessage(
      typeof data.pauseMessage === 'string' && data.pauseMessage.trim()
        ? data.pauseMessage.trim()
        : DEFAULT_PAUSE_MESSAGE
    );
    setAvailabilityError(false);
    setAvailabilityConfirmed(true);
  }, []);

  const refreshAvailability = useCallback(async () => {
    if (inFlightRef.current) return inFlightRef.current;

    const promise = (async () => {
      try {
        const res = await api.get('/store/availability', {
          params: { _t: Date.now() },
        });
        const paused = Boolean(res.data?.ordersPaused);
        const msg =
          typeof res.data?.pauseMessage === 'string' && res.data.pauseMessage.trim()
            ? res.data.pauseMessage.trim()
            : DEFAULT_PAUSE_MESSAGE;
        setOrdersPaused(paused);
        setPauseMessage(msg);
        setAvailabilityError(false);
        setAvailabilityConfirmed(true);
        return { ordersPaused: paused, pauseMessage: msg, confirmed: true };
      } catch {
        setAvailabilityError(true);
        setAvailabilityConfirmed(false);
        return { ordersPaused, pauseMessage, confirmed: false };
      } finally {
        setLoading(false);
        inFlightRef.current = null;
      }
    })();

    inFlightRef.current = promise;
    return promise;
  }, [ordersPaused, pauseMessage]);

  useEffect(() => {
    refreshAvailability();

    const intervalId = setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        refreshAvailability();
      }
    }, POLL_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshAvailability();
      }
    };
    const handleFocus = () => {
      refreshAvailability();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, [refreshAvailability]);

  return (
    <StoreAvailabilityContext.Provider
      value={{
        ordersPaused,
        pauseMessage,
        loading,
        availabilityError,
        availabilityConfirmed,
        refreshAvailability,
        applyServerAvailability,
      }}
    >
      {children}
    </StoreAvailabilityContext.Provider>
  );
}

export function useStoreAvailability() {
  return useContext(StoreAvailabilityContext);
}
