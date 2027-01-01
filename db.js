import { initializeApp } from 'firebase/app';
import {
  initializeFirestore, getFirestore, persistentLocalCache, persistentMultipleTabManager,
  connectFirestoreEmulator, collection, doc, setDoc, getDocs, getDoc, updateDoc, deleteDoc
} from 'firebase/firestore';
import {
  getAuth, connectAuthEmulator, GoogleAuthProvider,
  signInWithPopup, signInWithRedirect, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, updateProfile, signOut, onAuthStateChanged
} from 'firebase/auth';
import { firebaseConfig } from './config.js?v=10';
import { checkStudentBusy, timeToMinutes } from './schedule-utils.js?v=10';
import { assertOnline, classifyError, createOfflineError } from './network-utils.js';

const app = initializeApp(firebaseConfig);

function initDb(firebaseApp) {
  try {
    return initializeFirestore(firebaseApp, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
    });
  } catch {
    return getFirestore(firebaseApp);
  }
}

export const db = initDb(app);
export const auth = getAuth(app);

// Local-only emulator connection: tree-shaken out of production builds by Vite.
if (import.meta.env.DEV && import.meta.env.VITE_USE_EMULATORS === 'true') {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

/* =========================================================
   AUTHENTICATION
========================================================= */
export async function loginWithGoogle() {
  const provider = new GoogleAuthProvider();
  try {
    return await signInWithPopup(auth, provider);
  } catch (err) {
    if (err?.code === 'auth/popup-blocked') {
      return signInWithRedirect(auth, provider);
    }
    throw err;
  }
}

/**
 * Local-only synthetic sign-in helper for Firebase Auth Emulator testing.
 * Completely tree-shaken out of production builds (`import.meta.env.DEV`).
 */
export async function loginWithEmulatorTestAccount(email = 'teststudent@unisync.local', displayName = 'Test Student') {
  if (!(import.meta.env.DEV && import.meta.env.VITE_USE_EMULATORS === 'true')) {
    throw new Error('Emulator test sign-in is only available in local emulator mode.');
  }
  const pass = 'EmulatorPass123!';
  try {
    return await signInWithEmailAndPassword(auth, email, pass);
  } catch (err) {
    if (err?.code === 'auth/user-not-found' || err?.code === 'auth/invalid-credential') {
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      await updateProfile(cred.user, { displayName });
      return cred;
    }
    throw err;
  }
}
export async function logoutUser() { return signOut(auth); }
export function onAuthChange(callback) { return onAuthStateChanged(auth, callback); }

/* =========================================================
   GROUP MANAGEMENT (CORE)
========================================================= */
export async function getUserGroups() {
  if (!auth.currentUser) return [];
  const uid = auth.currentUser.uid;
  const userRef = doc(db, "users", uid);
  const userSnap = await getDoc(userRef);
  
  if (!userSnap.exists()) return [];
  const groupIds = userSnap.data().groups || [];
  
  if (groupIds.length === 0) return [];
  
  const groups = [];
  let hasCachedData = false;
  for (const gid of groupIds) {
    try {
      const gSnap = await getDoc(doc(db, "groups", gid));
      if (gSnap.metadata?.fromCache) hasCachedData = true;
      if (gSnap.exists()) {
        groups.push({ id: gSnap.id, ...gSnap.data(), _fromCache: Boolean(gSnap.metadata?.fromCache) });
      } else if (!gSnap.metadata?.fromCache) {
        // Group was deleted by admin (confirmed by server) — clean up user's array
        leaveGroup(gid).catch(e => console.error("Failed auto-cleanup", e));
      }
    } catch (err) {
      if (err?.code === 'permission-denied') {
        // User was kicked or is no longer a member — clean up stale reference
        leaveGroup(gid).catch(e => console.error("Failed stale group cleanup", e));
      } else {
        throw err;
      }
    }
  }
  groups._fromCache = hasCachedData || Boolean(userSnap.metadata?.fromCache);
  return groups;
}

// =====================================================
// JOINING CODE HELPERS
// =====================================================

/** Strip all non-alphanumeric chars and uppercase the result. */
export function normaliseJoinCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Resolves a joining code to its legacy format if applicable.
 * Legacy codes were generated as "CLA-" + 4 digits (e.g. "CLA-1234").
 */
export function toLegacyCodeFormat(normalisedCode) {
  if (typeof normalisedCode === 'string' && /^CLA\d{4}$/.test(normalisedCode)) {
    return `CLA-${normalisedCode.slice(3)}`;
  }
  return null;
}

/** Validate a custom joining code (empty string = no custom code, which is fine). */
export function validateJoinCode(raw) {
  const str = String(raw || '').trim();
  if (str.length === 0) return { valid: true, error: null }; // optional field
  if (/[^A-Za-z0-9]/.test(str)) {
    return { valid: false, error: 'Joining code can only contain letters and numbers (no spaces or special characters).' };
  }
  const code = str.toUpperCase();
  if (code.length < 4)  return { valid: false, error: 'Joining code must be at least 4 characters.' };
  if (code.length > 12) return { valid: false, error: 'Joining code must be at most 12 characters.' };
  return { valid: true, error: null, code };
}

async function callGroupsApi(payload) {
  if (!auth.currentUser) throw new Error('Not authenticated');
  assertOnline('You are offline. Squad changes require an internet connection.');

  let idToken;
  try {
    idToken = await auth.currentUser.getIdToken();
  } catch (err) {
    if (classifyError(err) === 'NETWORK_OFFLINE') {
      throw createOfflineError('Network unavailable while verifying your session. Please reconnect and retry.');
    }
    throw err;
  }

  let resp;
  try {
    resp = await fetch('/api/groups', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${idToken}`
      },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    if (classifyError(err) === 'NETWORK_OFFLINE') {
      throw createOfflineError('Network connection lost. Please retry when back online.');
    }
    throw err;
  }

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const apiErr = new Error(data.error || 'Request failed');
    if (resp.status === 401) apiErr.code = 'UNAUTHENTICATED';
    throw apiErr;
  }
  return data;
}

/**
 * Check if a normalised code is available (true = available).
 * Uses the authenticated backend API so group IDs and metadata are never exposed.
 */
export async function checkCodeAvailability(normalisedCode) {
  if (!auth.currentUser) throw new Error('Not authenticated');

  const clean = normaliseJoinCode(normalisedCode);
  if (!clean || clean.length < 4 || clean.length > 12) return false;

  const data = await callGroupsApi({ action: 'check-code', code: clean });
  return Boolean(data.available);
}

export async function createGroup(groupName, customCode = '') {
  if (!auth.currentUser) throw new Error('Not authenticated');
  if (!groupName || !groupName.trim()) throw new Error('Squad name is required.');

  if (customCode && customCode.trim()) {
    const validation = validateJoinCode(customCode);
    if (!validation.valid) throw new Error(validation.error);
  }

  return callGroupsApi({
    action: 'create',
    name: groupName.trim(),
    customCode: customCode ? customCode.trim() : ''
  });
}

export async function joinGroup(code) {
  if (!auth.currentUser) throw new Error('Not authenticated');
  if (!code || !code.trim()) throw new Error('Please enter a joining code.');

  const normalised = normaliseJoinCode(code);
  if (!normalised) throw new Error('Invalid joining code. Please check and try again.');

  return callGroupsApi({
    action: 'join',
    code: code.trim()
  });
}

export async function leaveGroup(groupId) {
  assertOnline('You are offline. Reconnect before leaving a squad.');
  const uid = auth.currentUser.uid;
  // 1. Remove from local user array
  const userRef = doc(db, "users", uid);
  const snap = await getDoc(userRef);
  if (snap.exists()) {
    const groups = (snap.data().groups || []).filter(id => id !== groupId);
    await setDoc(userRef, { groups }, { merge: true });
  }
  // 2. Delete member and schedule docs
  await deleteDoc(doc(db, "groups", groupId, "members", uid)).catch(()=>{});
  await deleteDoc(doc(db, "groups", groupId, "schedules", uid)).catch(()=>{});
}

/* =========================================================
   GROUP ADMIN POWERS
========================================================= */
export async function renameGroup(groupId, newName) {
  assertOnline('You are offline. Reconnect to rename this squad.');
  await updateDoc(doc(db, "groups", groupId), { name: newName });
}

export async function regenerateGroupCode(groupId) {
  const data = await callGroupsApi({ action: 'regenerate-code', groupId });
  return data.code;
}

export async function kickMember(groupId, memberUid) {
  assertOnline('You are offline. Reconnect to remove a member.');
  await deleteDoc(doc(db, "groups", groupId, "members", memberUid)).catch(()=>{});
  await deleteDoc(doc(db, "groups", groupId, "schedules", memberUid)).catch(()=>{});
}

export async function deleteGroup(groupId) {
  if (!auth.currentUser) throw new Error('Not authenticated');
  if (!groupId) throw new Error('groupId is required');
  return callGroupsApi({ action: 'delete', groupId });
}


/* =========================================================
   PROFILE & SCHEDULE (PER-GROUP SCOPED)
========================================================= */
export async function getGroupProfile(groupId, targetUid = null) {
  const uid = targetUid || auth.currentUser.uid;
  const snap = await getDoc(doc(db, "groups", groupId, "members", uid));
  return snap.exists() ? snap.data() : null;
}

export async function getGroupMemberCount(groupId) {
  const snap = await getDocs(collection(db, "groups", groupId, "members"));
  return snap.size;
}

export async function updateGroupProfile(groupId, name, nicknamesArray) {
  assertOnline('You are offline. Reconnect to save profile changes.');
  const uid = auth.currentUser.uid;
  const userRef = doc(db, "groups", groupId, "members", uid);
  const cleanName = String(name || '').trim();
  const cleanNicknames = (nicknamesArray || [])
    .map(n => String(n || '').toLowerCase().trim())
    .filter(Boolean)
    .slice(0, 20);

  await updateDoc(userRef, {
    name: cleanName,
    nameLower: cleanName.toLowerCase(),
    nicknames: cleanNicknames
  });
}

export async function saveGroupSchedule(groupId, scheduleData) {
  assertOnline('You are offline. Your timetable changes are still in the editor — reconnect and save again.');
  const uid = auth.currentUser.uid;
  await setDoc(doc(db, "groups", groupId, "schedules", uid), {
    schedule: scheduleData,
    updatedAt: new Date().toISOString()
  }, { merge: true });
  return true;
}

export async function getFriendSchedule(groupId, friendUid) {
  const snap = await getDoc(doc(db, "groups", groupId, "schedules", friendUid));
  if (!snap.exists()) return null;
  return { ...snap.data(), _fromCache: Boolean(snap.metadata?.fromCache) };
}

export async function deleteGroupSchedule(groupId) {
  assertOnline('You are offline. Reconnect before deleting your timetable.');
  const uid = auth.currentUser.uid;
  await deleteDoc(doc(db, "groups", groupId, "schedules", uid));
}


/* =========================================================
   QUERIES (PER-GROUP SCOPED)
========================================================= */
export async function getAllGroupStudents(groupId) {
  const membersSnap = await getDocs(collection(db, "groups", groupId, "members"));
  const results = [];
  
  // We need to fetch schedules as well to feed the intersection logic
  for (const mDoc of membersSnap.docs) {
    const mData = mDoc.data();
    if (!mData.name) continue;
    
    // Attempt to grab schedule
    const sSnap = await getDoc(doc(db, "groups", groupId, "schedules", mDoc.id));
    const sched = sSnap.exists() ? sSnap.data().schedule : null;
    
    results.push({ id: mDoc.id, ...mData, schedule: sched });
  }
  
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

export async function searchGroupFriends(groupId, searchQuery = '') {
  const qLower = (searchQuery || '').toLowerCase().trim();
  const membersSnap = await getDocs(collection(db, "groups", groupId, "members"));
  
  const results = [];
  for (const mDoc of membersSnap.docs) {
    const data = mDoc.data();
    if (!data.name) continue;
    
    let matches = false;
    if (!qLower) {
      matches = true;
    } else {
      if (data.nameLower && data.nameLower.includes(qLower)) matches = true;
      if (data.nicknames && data.nicknames.some(n => n.includes(qLower))) matches = true;
    }
    
    if (matches) {
      results.push({ id: mDoc.id, ...data });
    }
  }
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getGroupSquadStatus(groupId, day, timeQuery) {
  const students = await getAllGroupStudents(groupId);
  const results = [];

  let qStart = 0;
  let qEnd = null;

  if (timeQuery && timeQuery.includes('-')) {
    const [t1, t2] = timeQuery.split('-').map(s => s.trim());
    qStart = timeToMinutes(t1);
    qEnd = timeToMinutes(t2);
  } else if (timeQuery) {
    qStart = timeToMinutes(timeQuery);
    qEnd = qStart + 1;
  }

  students.forEach(student => {
    const check = checkStudentBusy(student.schedule, day, qStart, qEnd);
    if (check.isBusy) {
      results.push({
        name: student.name,
        status: "In Class",
        subject: check.class.subject || "Class",
        room: check.class.room || "",
        startTime: check.class.startTime,
        endTime: check.class.endTime
      });
    } else {
      results.push({
        name: student.name,
        status: "Free",
        subject: "",
        room: "",
        startTime: null,
        endTime: null
      });
    }
  });

  return results.sort((a, b) => {
    if (a.status === "Free" && b.status !== "Free") return -1;
    if (a.status !== "Free" && b.status === "Free") return 1;
    return a.name.localeCompare(b.name);
  });
}
