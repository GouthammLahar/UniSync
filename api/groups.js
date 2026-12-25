/**
 * api/groups.js — Vercel Serverless: Secure Squad Management
 * POST /api/groups
 * Body: { action: 'check-code' | 'create' | 'join' | 'regenerate-code', ... }
 *
 * Security guarantees:
 * - All operations require a verified Firebase ID token.
 * - Squad creation, joining (including legacy CLA-XXXX), and code regeneration
 *   execute atomically via Firebase Admin SDK, preventing client-side squad
 *   enumeration and unauthorized membership creation.
 */

import crypto from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import {
  verifyToken as defaultVerifyToken,
  getAdminFirestore as defaultGetAdminFirestore,
  isAuthError
} from './_utils/admin.js';

export function normaliseJoinCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function toLegacyCodeFormat(normalisedCode) {
  if (typeof normalisedCode === 'string' && /^CLA\d{4}$/.test(normalisedCode)) {
    return `CLA-${normalisedCode.slice(3)}`;
  }
  return null;
}

export function validateCustomJoinCode(raw) {
  const str = String(raw || '').trim();
  if (!str) return { valid: true, error: null, code: '' };
  if (/[^A-Za-z0-9]/.test(str)) {
    return { valid: false, error: 'Joining code can only contain letters and numbers (no spaces or special characters).' };
  }
  const code = str.toUpperCase();
  if (code.length < 4) return { valid: false, error: 'Joining code must be at least 4 characters.' };
  if (code.length > 12) return { valid: false, error: 'Joining code must be at most 12 characters.' };
  return { valid: true, error: null, code };
}

function generateAutoCodeCandidate(fiveDigits = false) {
  if (fiveDigits) {
    return `CLA${crypto.randomInt(10000, 100000)}`;
  }
  return `CLA${crypto.randomInt(1000, 10000)}`;
}

const GROUP_RATE_LIMITS = {
  'check-code': { maxRequests: 20, windowMs: 60 * 1000 },
  join: { maxRequests: 10, windowMs: 5 * 60 * 1000 }
};

/**
 * Distributed per-user rate limiting backed by Firestore transactions.
 * Prevents brute-force code enumeration and join spamming across serverless instances.
 */
async function enforceGroupRateLimit(db, uid, action) {
  const cfg = GROUP_RATE_LIMITS[action];
  if (!cfg) return;

  const limitRef = db.collection('groupRateLimits').doc(`${uid}_${action}`);
  const nowMs = Date.now();

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(limitRef);
    const data = snap.exists ? snap.data() : null;
    const windowStart = typeof data?.windowStart === 'number' ? data.windowStart : nowMs;
    const count = typeof data?.count === 'number' ? data.count : 0;

    if (nowMs - windowStart >= cfg.windowMs) {
      tx.set(limitRef, { uid, action, windowStart: nowMs, count: 1, updatedAt: nowMs });
      return;
    }

    if (count >= cfg.maxRequests) {
      const retryAfterSecs = Math.max(1, Math.ceil((cfg.windowMs - (nowMs - windowStart)) / 1000));
      const err = new Error(`Too many requests. Please wait ${retryAfterSecs}s and try again.`);
      err.code = 'RATE_LIMIT_EXCEEDED';
      err.retryAfterSecs = retryAfterSecs;
      throw err;
    }

    tx.set(limitRef, { uid, action, windowStart, count: count + 1, updatedAt: nowMs });
  });
}

async function isCodeTaken(db, normalisedCode, tx = null) {
  const getTarget = (refOrQuery) => (tx ? tx.get(refOrQuery) : refOrQuery.get());

  const codeSnap = await getTarget(db.collection('groupCodes').doc(normalisedCode));
  if (codeSnap.exists) return true;

  const legacySnap = await getTarget(
    db.collection('groups').where('code', '==', normalisedCode).limit(1)
  );
  if (!legacySnap.empty) return true;

  const hyphenCode = toLegacyCodeFormat(normalisedCode);
  if (hyphenCode) {
    const hyphenSnap = await getTarget(
      db.collection('groups').where('code', '==', hyphenCode).limit(1)
    );
    if (!hyphenSnap.empty) return true;
  }

  return false;
}

async function resolveGroupIdByCode(db, rawCode) {
  const normalised = normaliseJoinCode(rawCode);
  const rawUpper = String(rawCode || '').trim().toUpperCase();

  if (!normalised || normalised.length < 4 || normalised.length > 12) {
    return null;
  }

  // 1. Primary lookup in groupCodes registry
  const codeSnap = await db.collection('groupCodes').doc(normalised).get();
  if (codeSnap.exists) {
    return codeSnap.data()?.groupId || null;
  }

  // 2. Legacy fallback: exact normalised code on groups
  const q1 = await db.collection('groups').where('code', '==', normalised).limit(1).get();
  if (!q1.empty) {
    return q1.docs[0].id;
  }

  // 3. Legacy fallback: hyphenated CLA-XXXX format
  const legacyHyphen = toLegacyCodeFormat(normalised);
  if (legacyHyphen) {
    const q2 = await db.collection('groups').where('code', '==', legacyHyphen).limit(1).get();
    if (!q2.empty) {
      return q2.docs[0].id;
    }
  }

  // 4. Legacy fallback: raw uppercase if different
  if (rawUpper && rawUpper !== normalised && rawUpper !== legacyHyphen) {
    const q3 = await db.collection('groups').where('code', '==', rawUpper).limit(1).get();
    if (!q3.empty) {
      return q3.docs[0].id;
    }
  }

  return null;
}

async function handleCheckCode(db, uid, body, res) {
  const normalised = normaliseJoinCode(body?.code);
  if (!normalised || normalised.length < 4 || normalised.length > 12) {
    return res.status(400).json({ error: 'Code must be 4–12 alphanumeric characters' });
  }

  await enforceGroupRateLimit(db, uid, 'check-code');

  const taken = await isCodeTaken(db, normalised);
  return res.status(200).json({ available: !taken });
}

async function handleCreateGroup(db, decoded, body, res) {
  const uid = decoded.uid;
  const cleanName = String(body?.name || '').trim();
  if (!cleanName) {
    return res.status(400).json({ error: 'Squad name is required.' });
  }
  if (cleanName.length > 80) {
    return res.status(400).json({ error: 'Squad name must be 80 characters or fewer.' });
  }

  const customCodeRaw = String(body?.customCode || '').trim();
  const isCustom = Boolean(customCodeRaw);

  let requestedCode = '';
  if (isCustom) {
    const validation = validateCustomJoinCode(customCodeRaw);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.error });
    }
    requestedCode = validation.code;
  }

  const displayName = String(decoded.name || decoded.email?.split('@')[0] || 'Admin').trim().slice(0, 100);
  const email = String(decoded.email || '').trim();
  const nowIso = new Date().toISOString();
  const maxAttempts = isCustom ? 1 : 10;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidateCode = isCustom
      ? requestedCode
      : generateAutoCodeCandidate(attempt >= 6);

    try {
      const created = await db.runTransaction(async (tx) => {
        const taken = await isCodeTaken(db, candidateCode, tx);
        if (taken) {
          const err = new Error('CODE_TAKEN');
          err.code = 'CODE_TAKEN';
          throw err;
        }

        const groupRef = db.collection('groups').doc();
        const groupId = groupRef.id;
        const codeRef = db.collection('groupCodes').doc(candidateCode);
        const memberRef = groupRef.collection('members').doc(uid);
        const userRef = db.collection('users').doc(uid);

        const groupDoc = {
          name: cleanName,
          code: candidateCode,
          adminUid: uid,
          createdAt: nowIso
        };

        tx.set(groupRef, groupDoc);
        tx.set(codeRef, { groupId, createdAt: nowIso });
        tx.set(memberRef, {
          uid,
          email,
          name: displayName,
          nameLower: displayName.toLowerCase(),
          nicknames: [],
          joinedAt: nowIso
        });
        tx.set(userRef, { groups: FieldValue.arrayUnion(groupId) }, { merge: true });

        return { id: groupId, ...groupDoc };
      });

      return res.status(201).json(created);
    } catch (err) {
      if (err?.code === 'CODE_TAKEN') {
        if (isCustom) {
          return res.status(409).json({ error: 'This joining code is already in use. Please choose another.' });
        }
        continue;
      }
      throw err;
    }
  }

  return res.status(503).json({ error: 'Unable to reserve a unique squad code. Please try again.' });
}

async function handleJoinGroup(db, decoded, body, res) {
  const uid = decoded.uid;
  const rawCode = String(body?.code || '').trim();
  if (!rawCode) {
    return res.status(400).json({ error: 'Please enter a joining code.' });
  }

  const normalised = normaliseJoinCode(rawCode);
  if (!normalised || normalised.length < 4 || normalised.length > 12) {
    return res.status(400).json({ error: 'Invalid joining code. Please check and try again.' });
  }

  await enforceGroupRateLimit(db, uid, 'join');

  const groupId = await resolveGroupIdByCode(db, rawCode);
  if (!groupId) {
    return res.status(404).json({ error: 'Invalid joining code. Please check and try again.' });
  }

  const displayName = String(decoded.name || decoded.email?.split('@')[0] || 'New Member').trim().slice(0, 100);
  const email = String(decoded.email || '').trim();
  const nowIso = new Date().toISOString();

  const txResult = await db.runTransaction(async (tx) => {
    const groupRef = db.collection('groups').doc(groupId);
    const groupSnap = await tx.get(groupRef);
    if (!groupSnap.exists) {
      return { status: 404, error: 'This squad no longer exists.' };
    }

    const groupData = groupSnap.data();
    // Verify inside the transaction that the submitted code is still the squad's current code
    if (normaliseJoinCode(groupData.code) !== normalised) {
      return { status: 404, error: 'Invalid joining code. Please check and try again.' };
    }

    const memberRef = groupRef.collection('members').doc(uid);
    const memberSnap = await tx.get(memberRef);
    const userRef = db.collection('users').doc(uid);

    if (memberSnap.exists) {
      // Keep users/{uid}.groups consistent if out of sync
      tx.set(userRef, { groups: FieldValue.arrayUnion(groupId) }, { merge: true });
      return { status: 409, error: 'You are already in this squad!' };
    }

    tx.set(memberRef, {
      uid,
      email,
      name: displayName,
      nameLower: displayName.toLowerCase(),
      nicknames: [],
      joinedAt: nowIso
    });
    tx.set(userRef, { groups: FieldValue.arrayUnion(groupId) }, { merge: true });

    return { status: 200, group: { id: groupId, ...groupSnap.data() } };
  });

  if (txResult.error) {
    return res.status(txResult.status).json({ error: txResult.error });
  }

  return res.status(200).json(txResult.group);
}

async function handleRegenerateCode(db, decoded, body, res) {
  const uid = decoded.uid;
  const groupId = String(body?.groupId || '').trim();
  if (!groupId) {
    return res.status(400).json({ error: 'groupId is required.' });
  }

  const nowIso = new Date().toISOString();

  for (let attempt = 0; attempt < 10; attempt++) {
    const candidateCode = generateAutoCodeCandidate(attempt >= 6);

    try {
      const result = await db.runTransaction(async (tx) => {
        const groupRef = db.collection('groups').doc(groupId);
        const groupSnap = await tx.get(groupRef);
        if (!groupSnap.exists) {
          return { status: 404, error: 'Squad not found.' };
        }
        if (groupSnap.data().adminUid !== uid) {
          return { status: 403, error: 'Only the squad admin can regenerate the joining code.' };
        }

        const taken = await isCodeTaken(db, candidateCode, tx);
        if (taken) {
          const err = new Error('CODE_TAKEN');
          err.code = 'CODE_TAKEN';
          throw err;
        }

        const oldCode = normaliseJoinCode(groupSnap.data().code);
        if (oldCode && oldCode !== candidateCode) {
          tx.delete(db.collection('groupCodes').doc(oldCode));
        }

        tx.update(groupRef, { code: candidateCode });
        tx.set(db.collection('groupCodes').doc(candidateCode), { groupId, createdAt: nowIso });
        return { status: 200, code: candidateCode };
      });

      if (result.error) {
        return res.status(result.status).json({ error: result.error });
      }
      return res.status(200).json({ code: result.code });
    } catch (err) {
      if (err?.code === 'CODE_TAKEN') continue;
      throw err;
    }
  }

  return res.status(503).json({ error: 'Code collision during regeneration — please try again.' });
}

async function deleteCollectionDocs(db, colRef, batchSize = 400) {
  while (true) {
    const snap = await colRef.limit(batchSize).get();
    if (snap.empty) break;

    const batch = db.batch();
    for (const docSnap of snap.docs) {
      batch.delete(docSnap.ref);
    }
    await batch.commit();

    if (snap.docs.length < batchSize) break;
  }
}

async function handleDeleteGroup(db, decoded, body, res) {
  const uid = decoded.uid;
  const groupId = String(body?.groupId || '').trim();
  if (!groupId) {
    return res.status(400).json({ error: 'groupId is required.' });
  }

  const groupRef = db.collection('groups').doc(groupId);
  const groupSnap = await groupRef.get();
  if (!groupSnap.exists) {
    return res.status(404).json({ error: 'Squad not found.' });
  }

  const groupData = groupSnap.data();
  if (groupData.adminUid !== uid) {
    return res.status(403).json({ error: 'Only the squad admin can delete this squad.' });
  }

  // 1. Collect member UIDs and remove groupId from each member's users/{uid}.groups
  const membersSnap = await groupRef.collection('members').get();
  const memberUids = membersSnap.docs.map(d => d.id);
  for (let i = 0; i < memberUids.length; i += 400) {
    const chunk = memberUids.slice(i, i + 400);
    const batch = db.batch();
    for (const memberUid of chunk) {
      batch.set(
        db.collection('users').doc(memberUid),
        { groups: FieldValue.arrayRemove(groupId) },
        { merge: true }
      );
    }
    await batch.commit();
  }

  // 2. Delete subcollections (members, schedules, messages)
  await deleteCollectionDocs(db, groupRef.collection('members'));
  await deleteCollectionDocs(db, groupRef.collection('schedules'));
  await deleteCollectionDocs(db, groupRef.collection('messages'));

  // 3. Release joining code reservation and delete the root group document
  const batch = db.batch();
  const oldCode = normaliseJoinCode(groupData.code);
  if (oldCode) {
    batch.delete(db.collection('groupCodes').doc(oldCode));
  }
  batch.delete(groupRef);
  await batch.commit();

  return res.status(200).json({ success: true, deletedGroupId: groupId });
}

export async function handleGroupsRequest(req, res, deps = {}) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const verify = deps.verifyToken || defaultVerifyToken;
  const getDb = deps.getAdminFirestore || defaultGetAdminFirestore;

  try {
    const decoded = await verify(req);
    const db = getDb();
    const body = req.body || {};
    const action = body.action || (req.url?.includes('check-code') ? 'check-code' : '');

    switch (action) {
      case 'check-code':
        return await handleCheckCode(db, decoded.uid, body, res);
      case 'create':
        return await handleCreateGroup(db, decoded, body, res);
      case 'join':
        return await handleJoinGroup(db, decoded, body, res);
      case 'regenerate-code':
        return await handleRegenerateCode(db, decoded, body, res);
      case 'delete':
        return await handleDeleteGroup(db, decoded, body, res);
      default:
        return res.status(400).json({ error: 'Invalid group action' });
    }
  } catch (err) {
    console.error('[API Groups Error]:', err?.message || err);
    if (err?.code === 'RATE_LIMIT_EXCEEDED') {
      if (err.retryAfterSecs) res.setHeader?.('Retry-After', String(err.retryAfterSecs));
      return res.status(429).json({ error: err.message });
    }
    return res.status(isAuthError(err) ? 401 : 500).json({ error: err?.message || 'Server error' });
  }
}

export default async function handler(req, res) {
  return handleGroupsRequest(req, res);
}

