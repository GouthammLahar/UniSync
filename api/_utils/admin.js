/**
 * api/_utils/admin.js — Firebase Admin SDK singleton for Vercel serverless functions.
 * Uses environment variables set in Vercel dashboard.
 */

import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

let _adminApp = null;

export function getAdminApp() {
  if (_adminApp) return _adminApp;

  const apps = getApps();
  if (apps.length > 0) {
    _adminApp = apps[0];
    return _adminApp;
  }

  const projectId = process.env.FIREBASE_ADMIN_PROJECT_ID || 'unisynclive';
  const privateKey = process.env.FIREBASE_ADMIN_PRIVATE_KEY?.replace(/\\n/g, '\n');
  const useEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST);

  if (useEmulator && !privateKey) {
    _adminApp = initializeApp({ projectId });
    return _adminApp;
  }

  _adminApp = initializeApp({
    credential: cert({
      projectId,
      clientEmail: process.env.FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey
    })
  });

  return _adminApp;
}

export function getAdminFirestore() {
  getAdminApp();
  return getFirestore();
}

export function getAdminMessaging() {
  getAdminApp();
  return getMessaging();
}

/**
 * Verifies a Firebase ID token from request Authorization header.
 * @param {Request} req
 * @returns {Object} decodedToken with uid
 */
export async function verifyToken(req) {
  const authHeader = req.headers.authorization || req.headers.Authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    const err = new Error('No authorization token provided');
    err.code = 'NO_TOKEN';
    throw err;
  }
  const { getAuth } = await import('firebase-admin/auth');
  getAdminApp();
  try {
    return await getAuth().verifyIdToken(token);
  } catch (err) {
    if (err?.code) {
      throw err;
    }
    const authErr = new Error(err?.message || 'Invalid or expired token');
    authErr.code = 'INVALID_TOKEN';
    throw authErr;
  }
}

/**
 * Returns true if an error was thrown by Firebase token verification.
 */
export function isAuthError(err) {
  const code = String(err?.code || '');
  return code === 'NO_TOKEN' || code === 'INVALID_TOKEN' || code.startsWith('auth/');
}

/**
 * Sends FCM notifications to multiple tokens.
 * @param {string[]} tokens
 * @param {Object} notification — { title, body }
 * @param {Object} data — key-value pairs
 */
export async function sendFCMToTokens(tokens, notification, data = {}) {
  if (!tokens || tokens.length === 0) return;
  const msg = getAdminMessaging();
  const stringData = {};
  Object.entries(data).forEach(([k, v]) => { stringData[k] = String(v || ''); });

  const results = await msg.sendEachForMulticast({
    tokens,
    notification,
    data: stringData,
    webpush: {
      notification: {
        ...notification,
        icon: '/logo.png',
        badge: '/logo.png'
      }
    }
  });
  console.log(`FCM sent: ${results.successCount} success, ${results.failureCount} failures`);
  return results;
}

/**
 * Gets FCM tokens for a list of user UIDs.
 */
export async function getTokensForUsers(uids) {
  const db = getAdminFirestore();
  const tokens = [];
  for (const uid of uids) {
    const snap = await db.doc(`fcmTokens/${uid}_web`).get();
    if (snap.exists) {
      const data = snap.data();
      if (data?.userId === uid && data?.token) {
        tokens.push(data.token);
      }
    }
  }
  return tokens;
}
