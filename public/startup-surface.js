(function () {
  var FIREBASE_AUTH_STORAGE_PREFIX = 'firebase:authUser:';
  var AUTHENTICATED_SESSION_HINT_KEY = 'hhr_logged_this_session';
  // Startup UX contract:
  // - login: no spinner nuevo ni flash blanco; conservar solo el fondo/login real
  // - rutas internas sin pista de sesion: no cargar imagen de login como superficie temporal
  // - refresh autenticado en modulos: mostrar el mismo chrome real del
  //   modulo origen desde React bootstrap, no una recreacion en index.html
  // - no reintroducir loaders/skeletons/spinners full-screen en esta capa
  // Mirror src/shared/ui/loginBackgroundModeController.ts so the preboot
  // wallpaper matches the DÍA/NOCHE mode the login page will render — no
  // day-image flash for users who chose the night background.
  var resolveLoginBackgroundMode = function () {
    try {
      var storedMode = window.localStorage.getItem('hhr_login_background_mode');
      if (storedMode === 'day' || storedMode === 'night') {
        return storedMode;
      }
    } catch (error) {
      // Fall through to the time-based default.
    }
    // Hospital hour (CLINICAL_TIME_ZONE in src/utils/clinicalTimeZone.ts), not the device's.
    var hospitalHour = Number(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'Pacific/Easter',
        hour: '2-digit',
        hourCycle: 'h23',
      }).format(new Date())
    );
    return hospitalHour >= 8 && hospitalHour < 20 ? 'day' : 'night';
  };
  var LOGIN_SURFACE_IMAGE_PATHS = {
    day: '/images/login/hhr-login-day.webp',
    night: '/images/login/hhr-login-night.webp',
  };
  var LOGIN_SURFACE_IMAGES = {
    day: "url('/images/login/hhr-login-day.webp')",
    night: "url('/images/login/hhr-login-night.webp')",
  };
  var LOGIN_SURFACE_BACKDROPS = {
    day: '#10282c',
    night: '#09171c',
  };
  var loginBackgroundMode = resolveLoginBackgroundMode();
  var LOGIN_SURFACE_BACKGROUND = {
    color: '#f3efe6',
    // Responsive split-screen geometry comes from /app-chrome.css so preboot
    // matches LoginScreenLayout.tsx without a dark flash or aspect jump.
    image: 'var(--hhr-login-preboot-background)',
    position: 'var(--hhr-login-preboot-position)',
    repeat: 'no-repeat',
    size: 'var(--hhr-login-preboot-size)',
  };
  var APP_SURFACE_BACKGROUND = {
    color: '#eef4f8',
    // The stylesheet is loaded before this script, so preboot and React share
    // the same responsive dimensions, blue surface and decorative asset.
    image: 'var(--hhr-preboot-background)',
    position: 'var(--hhr-preboot-position)',
    repeat: 'no-repeat',
    size: 'var(--hhr-preboot-size)',
  };
  var normalizedPath = window.location.pathname.replace(/^\/+|\/+$/g, '');
  var isLoginSurfacePath = normalizedPath === '' || normalizedPath === 'login';

  var storageContainsPrefix = function (storage, prefix) {
    try {
      for (var index = 0; index < storage.length; index += 1) {
        var key = storage.key(index);
        if (key && key.indexOf(prefix) === 0) {
          return true;
        }
      }
    } catch (error) {
      return false;
    }

    return false;
  };
  var applyPrebootSurfaceBackground = function (surfaceBackground) {
    var rootStyle = document.documentElement.style;
    rootStyle.backgroundColor = surfaceBackground.color;
    rootStyle.backgroundImage = surfaceBackground.image;
    rootStyle.backgroundPosition = surfaceBackground.position;
    rootStyle.backgroundRepeat = surfaceBackground.repeat;
    rootStyle.backgroundSize = surfaceBackground.size;
  };

  var RECENT_MANUAL_LOGOUT_KEY = 'hhr_recent_manual_logout_v1';
  var RECENT_MANUAL_LOGOUT_TTL_MS = 120000;

  var hasRecentManualLogoutMarker = function () {
    try {
      var raw = window.sessionStorage.getItem(RECENT_MANUAL_LOGOUT_KEY);
      if (!raw) return false;
      var parsed = JSON.parse(raw);
      return (
        parsed &&
        parsed.reason === 'manual' &&
        typeof parsed.at === 'number' &&
        Date.now() - parsed.at <= RECENT_MANUAL_LOGOUT_TTL_MS
      );
    } catch (error) {
      return false;
    }
  };

  var hasPersistedFirebaseAuthHint = false;
  var hasRecentAuthenticatedSessionHint = false;

  try {
    // Auth persistence is tab-scoped (sessionStorage): ignore legacy localStorage keys.
    hasPersistedFirebaseAuthHint = storageContainsPrefix(
      window.sessionStorage,
      FIREBASE_AUTH_STORAGE_PREFIX
    );
    hasRecentAuthenticatedSessionHint =
      window.sessionStorage.getItem(AUTHENTICATED_SESSION_HINT_KEY) === 'true';
  } catch (error) {
    hasPersistedFirebaseAuthHint = false;
    hasRecentAuthenticatedSessionHint = false;
  }

  // A recent manual logout invalidates stale storage hints so refreshes after
  // signing out land on the login surface, never the authenticated wallpaper.
  var recentLogout = hasRecentManualLogoutMarker();
  var hasAnySessionHint =
    (hasPersistedFirebaseAuthHint || hasRecentAuthenticatedSessionHint) && !recentLogout;
  var shouldUseLoginSurface = isLoginSurfacePath && !hasAnySessionHint;

  document.documentElement.dataset.prebootSurface = shouldUseLoginSurface ? 'login' : 'app';
  if (shouldUseLoginSurface) {
    var rootStyle = document.documentElement.style;
    rootStyle.setProperty('--hhr-login-preboot-image', LOGIN_SURFACE_IMAGES[loginBackgroundMode]);
    rootStyle.setProperty(
      '--hhr-login-preboot-backdrop',
      LOGIN_SURFACE_BACKDROPS[loginBackgroundMode]
    );
    try {
      var preloadLink = document.createElement('link');
      preloadLink.rel = 'preload';
      preloadLink.as = 'image';
      preloadLink.href = LOGIN_SURFACE_IMAGE_PATHS[loginBackgroundMode];
      preloadLink.setAttribute('fetchpriority', 'high');
      document.head.appendChild(preloadLink);
    } catch (error) {
      // Preload hint is best-effort only.
    }
  }
  applyPrebootSurfaceBackground(
    shouldUseLoginSurface ? LOGIN_SURFACE_BACKGROUND : APP_SURFACE_BACKGROUND
  );

  // First-visit production loads have no cached Firebase config; the blocking
  // fetch to the Netlify Function is the longest serial step of the startup.
  // Kick it off from the preboot layer so it overlaps bundle download/parse.
  // The runtime config loader consumes window.__HHR_EARLY_CONFIG_FETCH__.
  try {
    var isLocalhostRuntime =
      window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (
      !isLocalhostRuntime &&
      typeof window.fetch === 'function' &&
      !window.localStorage.getItem('hhr_firebase_config')
    ) {
      window.__HHR_EARLY_CONFIG_FETCH__ = {
        startedAt: Date.now(),
        promise: window
          .fetch('/.netlify/functions/firebase-config', {
            cache: 'no-store',
          })
          .then(function (response) {
            return response.ok ? response.json() : null;
          })
          .catch(function () {
            return null;
          }),
      };
    }
  } catch (error) {
    // Preboot warm-up is best-effort only.
  }

  // Fetch static code only. Authentication still owns evaluation and data access.
  var censusPreload = document.currentScript && document.currentScript.dataset.censusPreload;
  if (normalizedPath === 'census' && !recentLogout && censusPreload) {
    censusPreload.split(' ').forEach(function (href) {
      var link = document.createElement('link');
      link.rel = 'modulepreload';
      link.crossOrigin = 'anonymous';
      link.href = href;
      document.head.appendChild(link);
    });
  }
})();
