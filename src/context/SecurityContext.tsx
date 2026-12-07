import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';

interface SecurityConfig {
  pin: string | null;
  lockOnStartup: boolean;
  inactivityTimeoutMinutes: number; // 0 means disabled
}

interface SecurityContextType {
  isLocked: boolean;
  config: SecurityConfig;
  setPin: (pin: string) => void;
  clearPin: () => void;
  setLockOnStartup: (enabled: boolean) => void;
  setInactivityTimeout: (minutes: number) => void;
  unlock: (pin: string) => boolean;
  lock: () => void;
  hasPin: boolean;
}

const STORAGE_KEY = 'hhr_security_config';
const MINUTE_IN_MS = 60 * 1000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const WINDOW_IDLE_ACTIVITY_EVENTS = [
  'mousedown',
  'mousemove',
  'keydown',
  'scroll',
  'touchstart',
] as const;

const DEFAULT_CONFIG: SecurityConfig = {
  pin: null,
  lockOnStartup: false,
  inactivityTimeoutMinutes: 0,
};

export const resolveSecurityIdleTimeoutMs = (inactivityTimeoutMinutes: number): number =>
  inactivityTimeoutMinutes > 0
    ? Math.min(inactivityTimeoutMinutes * MINUTE_IN_MS, MAX_TIMEOUT_MS)
    : MAX_TIMEOUT_MS;

const SecurityContext = createContext<SecurityContextType | undefined>(undefined);

const parseStoredSecurityConfig = (raw: string): SecurityConfig => {
  const parsed = JSON.parse(raw) as Partial<SecurityConfig> | null;
  if (!parsed || typeof parsed !== 'object') {
    return DEFAULT_CONFIG;
  }
  return {
    pin: typeof parsed.pin === 'string' && parsed.pin.length > 0 ? parsed.pin : null,
    lockOnStartup: Boolean(parsed.lockOnStartup),
    inactivityTimeoutMinutes:
      typeof parsed.inactivityTimeoutMinutes === 'number' &&
      Number.isFinite(parsed.inactivityTimeoutMinutes) &&
      parsed.inactivityTimeoutMinutes >= 0
        ? parsed.inactivityTimeoutMinutes
        : 0,
  };
};

const readInitialSecurityConfig = (): SecurityConfig => {
  if (typeof window === 'undefined') return DEFAULT_CONFIG;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? parseStoredSecurityConfig(saved) : DEFAULT_CONFIG;
  } catch {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage may be blocked in hardened/private browsers.
    }
    return DEFAULT_CONFIG;
  }
};

export const SecurityProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Load config once from localStorage (Initial state for speed)
  const [config, setConfig] = useState<SecurityConfig>(readInitialSecurityConfig);
  const configRef = useRef(config);

  // Determine initial lock state from the already-parsed config
  const [isLocked, setIsLocked] = useState<boolean>(() =>
    Boolean(config.pin && config.lockOnStartup)
  );

  // This privacy lock is intentionally device-local UX.
  // It does not participate in auth, RBAC, or server-side permission checks.
  const patchConfig = useCallback((patch: Partial<SecurityConfig>) => {
    const nextConfig: SecurityConfig = { ...configRef.current, ...patch };
    configRef.current = nextConfig;
    setConfig(nextConfig);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextConfig));
    } catch {
      // Storage may be full or restricted; keep in-memory state consistent.
    }
  }, []);

  const clearPin = useCallback(() => {
    configRef.current = DEFAULT_CONFIG;
    setConfig(DEFAULT_CONFIG);
    setIsLocked(false);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage may be restricted; local lock is still cleared in memory.
    }
  }, []);

  const idleTimeoutMs = resolveSecurityIdleTimeoutMs(config.inactivityTimeoutMinutes);

  const setPin = useCallback(
    (pin: string) => {
      patchConfig({ pin });
    },
    [patchConfig]
  );

  const setLockOnStartup = useCallback(
    (enabled: boolean) => {
      patchConfig({ lockOnStartup: enabled });
    },
    [patchConfig]
  );

  const setInactivityTimeout = useCallback(
    (minutes: number) => {
      patchConfig({ inactivityTimeoutMinutes: minutes });
    },
    [patchConfig]
  );

  const unlock = useCallback(
    (enteredPin: string): boolean => {
      if (enteredPin === config.pin) {
        setIsLocked(false);
        return true;
      }
      return false;
    },
    [config.pin]
  );

  const lock = useCallback(() => {
    if (config.pin) {
      setIsLocked(true);
    }
  }, [config.pin]);

  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      isLocked ||
      !config.pin ||
      config.inactivityTimeoutMinutes <= 0
    ) {
      return undefined;
    }

    let idleTimer: number | null = null;

    const clearIdleTimer = () => {
      if (idleTimer !== null) {
        window.clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const scheduleIdleLock = () => {
      clearIdleTimer();
      idleTimer = window.setTimeout(() => {
        lock();
      }, idleTimeoutMs);
    };

    const handleActivity = () => {
      if (document.visibilityState === 'hidden') {
        return;
      }
      scheduleIdleLock();
    };

    scheduleIdleLock();
    WINDOW_IDLE_ACTIVITY_EVENTS.forEach(eventName => {
      window.addEventListener(eventName, handleActivity, { passive: true });
    });
    document.addEventListener('visibilitychange', handleActivity);

    return () => {
      clearIdleTimer();
      WINDOW_IDLE_ACTIVITY_EVENTS.forEach(eventName => {
        window.removeEventListener(eventName, handleActivity);
      });
      document.removeEventListener('visibilitychange', handleActivity);
    };
  }, [config.inactivityTimeoutMinutes, config.pin, idleTimeoutMs, isLocked, lock]);

  const contextValue = useMemo(
    () => ({
      isLocked,
      config,
      setPin,
      clearPin,
      setLockOnStartup,
      setInactivityTimeout,
      unlock,
      lock,
      hasPin: !!config.pin,
    }),
    [clearPin, config, isLocked, lock, setInactivityTimeout, setLockOnStartup, setPin, unlock]
  );

  return <SecurityContext.Provider value={contextValue}>{children}</SecurityContext.Provider>;
};

export const useSecurity = () => {
  const context = useContext(SecurityContext);
  if (!context) {
    throw new Error('useSecurity must be used within a SecurityProvider');
  }
  return context;
};
