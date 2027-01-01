/**
 * network-utils.js — Shared network, error classification, and retry-safety helpers
 * Used by both frontend modules and Node.js unit tests.
 */

export function isNavigatorOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

/**
 * Classifies an error or HTTP status into a distinct category so
 * authentication expiry is never confused with a transient network outage.
 * @returns {'AUTH_EXPIRED' | 'NETWORK_OFFLINE' | 'PERMISSION_DENIED' | 'RATE_LIMITED' | 'SERVER_ERROR' | 'UNKNOWN'}
 */
export function classifyError(err, httpStatus = null) {
  if (httpStatus === 401) return 'AUTH_EXPIRED';
  if (httpStatus === 403) return 'PERMISSION_DENIED';
  if (httpStatus === 429) return 'RATE_LIMITED';
  if (typeof httpStatus === 'number' && httpStatus >= 500) return 'SERVER_ERROR';

  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();

  if (
    code.includes('unauthenticated') ||
    code.includes('token-expired') ||
    code.includes('user-token-expired') ||
    code.includes('id-token-expired') ||
    code === 'no_token' ||
    code === 'invalid_token' ||
    msg === 'unauthenticated' ||
    msg.includes('session has expired') ||
    msg.includes('id token has expired')
  ) {
    return 'AUTH_EXPIRED';
  }

  if (
    code === 'network_offline' ||
    code.includes('unavailable') ||
    code.includes('network-request-failed') ||
    err?.name === 'TypeError' && msg.includes('fetch') ||
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('offline')
  ) {
    return 'NETWORK_OFFLINE';
  }

  if (code.includes('permission-denied') || msg.includes('permission-denied')) {
    return 'PERMISSION_DENIED';
  }

  return 'UNKNOWN';
}

export function createOfflineError(message = 'You are currently offline. Your changes were not sent — please retry when reconnected.') {
  const err = new Error(message);
  err.code = 'NETWORK_OFFLINE';
  return err;
}

export function assertOnline(message) {
  if (!isNavigatorOnline()) {
    throw createOfflineError(message);
  }
}

export function generateClientRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}
