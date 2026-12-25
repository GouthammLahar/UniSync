/**
 * meetings-db.js — UniSync Meeting Scheduler Database Layer
 * All Firestore interactions for meetings and notifications.
 */

import {
  getFirestore, collection, doc, updateDoc, getDoc, getDocs,
  onSnapshot, serverTimestamp, query, where, orderBy, limit,
  writeBatch
} from 'firebase/firestore';
import { getApp } from 'firebase/app';

// Reuse the already-initialized Firestore instance
const db = getFirestore(getApp());

/* =========================================================
   MEETINGS COLLECTION (Read-only on client; mutations via /api/meetings/*)
========================================================= */

/**
 * Fetches all meetings where the current user is a participant.
 */
export async function getMeetingsForUser(uid) {
  const q = query(
    collection(db, 'meetings'),
    where('participants', 'array-contains', uid)
  );
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

/**
 * Gets a single meeting by ID.
 */
export async function getMeeting(meetingId) {
  const snap = await getDoc(doc(db, 'meetings', meetingId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/**
 * Listens to real-time updates of meetings for the current user.
 * @returns unsubscribe function
 */
export function listenToUserMeetings(uid, callback) {
  const q = query(
    collection(db, 'meetings'),
    where('participants', 'array-contains', uid)
  );
  return onSnapshot(q, snap => {
    const meetings = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    callback(meetings);
  }, err => console.error('meetings listener error:', err));
}


/* =========================================================
   NOTIFICATIONS COLLECTION (Created by Backend Admin SDK only)
========================================================= */

/**
 * Listens to real-time notifications for the current user.
 * @returns unsubscribe function
 */
export function listenToNotifications(uid, callback) {
  const q = query(
    collection(db, 'notifications'),
    where('recipientId', '==', uid),
    orderBy('createdAt', 'desc'),
    limit(30)
  );
  return onSnapshot(q, snap => {
    const notifs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    callback(notifs);
  }, err => console.error('notifications listener error:', err));
}

/**
 * Marks a single notification as read.
 */
export async function markNotificationRead(notifId) {
  await updateDoc(doc(db, 'notifications', notifId), { read: true });
}

/**
 * Marks ALL unread notifications for a user as read.
 */
export async function markAllNotificationsRead(uid) {
  const q = query(
    collection(db, 'notifications'),
    where('recipientId', '==', uid),
    where('read', '==', false)
  );
  const snap = await getDocs(q);
  if (snap.empty) return;
  const batch = writeBatch(db);
  snap.docs.forEach(d => batch.update(d.ref, { read: true }));
  await batch.commit();
}

/* =========================================================
   FCM TOKEN STORAGE
========================================================= */

export async function saveFCMToken(uid, token) {
  const tokenDocRef = doc(db, 'fcmTokens', `${uid}_web`);
  await updateDoc(tokenDocRef, { token, updatedAt: serverTimestamp() }).catch(async () => {
    // Doc doesn't exist yet — create it
    const { setDoc } = await import('firebase/firestore');
    await setDoc(tokenDocRef, {
      userId: uid,
      token,
      platform: 'web',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  });
}

export async function deleteFCMToken(uid) {
  const { deleteDoc } = await import('firebase/firestore');
  await deleteDoc(doc(db, 'fcmTokens', `${uid}_web`)).catch(() => {});
}
