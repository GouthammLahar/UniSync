import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyError,
  assertOnline,
  createOfflineError,
  generateClientRequestId
} from '../network-utils.js';

test('classifyError separates auth expiry from network/offline errors', () => {
  assert.equal(classifyError(new Error('anything'), 401), 'AUTH_EXPIRED');
  assert.equal(classifyError({ code: 'auth/id-token-expired', message: 'Token expired' }), 'AUTH_EXPIRED');
  assert.equal(classifyError({ code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' }), 'AUTH_EXPIRED');

  assert.equal(classifyError(createOfflineError()), 'NETWORK_OFFLINE');
  assert.equal(classifyError({ code: 'auth/network-request-failed', message: 'Network error' }), 'NETWORK_OFFLINE');
  assert.equal(classifyError({ code: 'unavailable', message: 'The service is currently unavailable' }), 'NETWORK_OFFLINE');
  assert.equal(classifyError(new TypeError('Failed to fetch')), 'NETWORK_OFFLINE');

  assert.equal(classifyError({ code: 'permission-denied', message: 'Denied' }), 'PERMISSION_DENIED');
  assert.equal(classifyError(new Error('Rate limit'), 429), 'RATE_LIMITED');
});

test('assertOnline fails fast when navigator.onLine is false', () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false }
    });
    assert.throws(() => assertOnline('Offline test'), (err) => err.code === 'NETWORK_OFFLINE');

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: true }
    });
    assert.doesNotThrow(() => assertOnline('Online test'));
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'navigator', originalDescriptor);
    } else {
      delete globalThis.navigator;
    }
  }
});

test('generateClientRequestId produces distinct non-empty keys', () => {
  const a = generateClientRequestId();
  const b = generateClientRequestId();
  assert.ok(typeof a === 'string' && a.length >= 8);
  assert.notEqual(a, b);
});
