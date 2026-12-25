/**
 * Authenticated Client-to-Emulator E2E Test Suite
 * Exercises real Firebase Client SDK (Auth + Firestore) + Admin SDK API handlers
 * against the local Firebase Emulators (127.0.0.1:9099 & 127.0.0.1:8080).
 *
 * Execute with:
 *   npm run test:e2e
 */

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import {
  getAuth,
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut
} from 'firebase/auth';
import {
  getFirestore,
  connectFirestoreEmulator,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  addDoc,
  getDocs,
  collection,
  serverTimestamp
} from 'firebase/firestore';
import { handleGroupsRequest } from '../api/groups.js';
import createMeetingHandler from '../api/meetings/create.js';
import respondMeetingHandler from '../api/meetings/respond.js';
import cancelMeetingHandler from '../api/meetings/cancel.js';

const PROJECT_ID = 'unisynclive';

let aliceApp;
let bobApp;
let outsiderApp;

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error('FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST must be set for E2E tests.');
  }
});

after(async () => {
  await Promise.all([
    aliceApp ? deleteApp(aliceApp) : Promise.resolve(),
    bobApp ? deleteApp(bobApp) : Promise.resolve(),
    outsiderApp ? deleteApp(outsiderApp) : Promise.resolve()
  ]);
});

function createClientInstance(name) {
  const app = initializeApp({
    apiKey: 'fake-emulator-api-key',
    authDomain: `${PROJECT_ID}.firebaseapp.com`,
    projectId: PROJECT_ID
  }, name);
  const auth = getAuth(app);
  const db = getFirestore(app);
  connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  connectFirestoreEmulator(db, process.env.FIRESTORE_EMULATOR_HOST.split(':')[0], Number(process.env.FIRESTORE_EMULATOR_HOST.split(':')[1]));
  return { app, auth, db };
}

test('E2E: Authenticated Auth -> Squad -> Profile/Timetable -> Chat -> Meetings -> Privacy isolation', async () => {
  const alice = createClientInstance('e2e-alice');
  const bob = createClientInstance('e2e-bob');
  const outsider = createClientInstance('e2e-outsider');
  aliceApp = alice.app;
  bobApp = bob.app;
  outsiderApp = outsider.app;

  // 1. User registration, sign-out, and sign-in via Auth Emulator
  const suffix = Date.now();
  const aliceCred = await createUserWithEmailAndPassword(alice.auth, `alice_${suffix}@uni.edu`, 'TestPass123!');
  await signOut(alice.auth);
  const aliceSignedIn = await signInWithEmailAndPassword(alice.auth, `alice_${suffix}@uni.edu`, 'TestPass123!');
  const aliceToken = await aliceSignedIn.user.getIdToken();
  const aliceUid = aliceCred.user.uid;

  const bobCred = await createUserWithEmailAndPassword(bob.auth, `bob_${suffix}@uni.edu`, 'TestPass123!');
  const bobToken = await bobCred.user.getIdToken();
  const bobUid = bobCred.user.uid;

  const outsiderCred = await createUserWithEmailAndPassword(outsider.auth, `outsider_${suffix}@uni.edu`, 'TestPass123!');
  const outsiderUid = outsiderCred.user.uid;

  // 2. Squad creation via /api/groups (Admin SDK -> Emulator)
  const createRes = createMockRes();
  await handleGroupsRequest(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${aliceToken}` },
      body: { action: 'create', name: 'E2E Squad', customCode: `E2E${String(suffix).slice(-5)}` }
    },
    createRes
  );
  assert.equal(createRes.statusCode, 201);
  const groupId = createRes.body.id;
  const joinCode = createRes.body.code;

  // 3. Bob joins squad via /api/groups
  const joinRes = createMockRes();
  await handleGroupsRequest(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${bobToken}` },
      body: { action: 'join', code: joinCode }
    },
    joinRes
  );
  assert.equal(joinRes.statusCode, 200);
  assert.equal(joinRes.body.id, groupId);

  // 4. Client SDK reads user profile, squad, and updates timetable/profile
  const aliceUserSnap = await getDoc(doc(alice.db, 'users', aliceUid));
  assert.ok(aliceUserSnap.exists());
  assert.ok(aliceUserSnap.data().groups.includes(groupId));

  await updateDoc(doc(alice.db, 'groups', groupId, 'members', aliceUid), {
    name: 'Alice E2E',
    nameLower: 'alice e2e',
    nicknames: ['ali']
  });

  await setDoc(doc(alice.db, 'groups', groupId, 'schedules', aliceUid), {
    schedule: { Monday: [{ startTime: '09:00', endTime: '10:00', subject: 'CS101' }] },
    updatedAt: new Date().toISOString()
  });

  const bobReadsAliceSched = await getDoc(doc(bob.db, 'groups', groupId, 'schedules', aliceUid));
  assert.ok(bobReadsAliceSched.exists());

  // 5. Squad chat via Client SDK
  await addDoc(collection(alice.db, 'groups', groupId, 'messages'), {
    senderId: aliceUid,
    senderName: 'Alice E2E',
    message: 'E2E emulator chat message',
    createdAt: serverTimestamp()
  });
  const chatSnap = await getDocs(collection(bob.db, 'groups', groupId, 'messages'));
  assert.equal(chatSnap.size, 1);

  // 6. Unauthorized outsider cannot read Alice's user doc or squad data
  await assert.rejects(getDoc(doc(outsider.db, 'users', aliceUid)));
  await assert.rejects(getDoc(doc(outsider.db, 'groups', groupId)));
  await assert.rejects(getDoc(doc(outsider.db, 'groups', groupId, 'schedules', aliceUid)));

  // 7. Meeting creation, idempotent retry, RSVP, reading, and cancellation via /api/meetings/* + Client SDK
  const clientRequestId = `e2e-req-${suffix}`;
  const meetPayload = {
    meetingData: {
      title: 'E2E Study Sync',
      date: '2026-12-30',
      startTime: '14:00',
      endTime: '15:00',
      groupId,
      participants: [aliceUid, bobUid],
      participantNames: { [aliceUid]: 'Alice E2E', [bobUid]: 'Bob E2E' },
      meetingType: 'squad',
      clientRequestId
    }
  };
  const meetCreateRes = createMockRes();
  await createMeetingHandler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${aliceToken}` },
      body: meetPayload
    },
    meetCreateRes
  );
  assert.equal(meetCreateRes.statusCode, 200);
  const meetingId = meetCreateRes.body.meetingId;

  // Duplicate retry with same clientRequestId must return same meetingId
  const meetRetryRes = createMockRes();
  await createMeetingHandler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${aliceToken}` },
      body: meetPayload
    },
    meetRetryRes
  );
  assert.equal(meetRetryRes.statusCode, 200);
  assert.equal(meetRetryRes.body.meetingId, meetingId);
  assert.equal(meetRetryRes.body.deduplicated, true);

  const bobMeetSnap = await getDoc(doc(bob.db, 'meetings', meetingId));
  assert.ok(bobMeetSnap.exists());
  assert.equal(bobMeetSnap.data().status, 'pending');

  // Outsider cannot read the meeting
  await assert.rejects(getDoc(doc(outsider.db, 'meetings', meetingId)));

  // Bob accepts via /api/meetings/respond
  const rsvpRes = createMockRes();
  await respondMeetingHandler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${bobToken}` },
      body: { meetingId, response: 'accepted' }
    },
    rsvpRes
  );
  assert.equal(rsvpRes.statusCode, 200);
  assert.equal(rsvpRes.body.newStatus, 'confirmed');

  // Alice cancels via /api/meetings/cancel
  const cancelRes = createMockRes();
  await cancelMeetingHandler(
    {
      method: 'POST',
      headers: { authorization: `Bearer ${aliceToken}` },
      body: { meetingId }
    },
    cancelRes
  );
  assert.equal(cancelRes.statusCode, 200);
  assert.equal(outsiderUid !== aliceUid, true);
});
