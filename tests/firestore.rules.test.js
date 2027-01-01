/**
 * Runtime Firestore Security Rules Test Suite
 * Runs against the local Firebase Firestore Emulator via @firebase/rules-unit-testing.
 *
 * Execute with:
 *   npm run test:rules
 */

import test, { before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  getDocs,
  addDoc,
  serverTimestamp
} from 'firebase/firestore';

const PROJECT_ID = 'unisync-rules-test';
let testEnv;

before(async () => {
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: process.env.FIRESTORE_EMULATOR_HOST?.split(':')[0] || '127.0.0.1',
      port: Number(process.env.FIRESTORE_EMULATOR_HOST?.split(':')[1] || 8080)
    }
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

async function seedSquad(groupId = 'squad_1') {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'groups', groupId), {
      name: 'Alpha Squad',
      code: 'ALPHA1',
      adminUid: 'admin_1',
      createdAt: '2026-01-01T00:00:00.000Z'
    });
    await setDoc(doc(db, 'groups', groupId, 'members', 'admin_1'), {
      uid: 'admin_1',
      email: 'admin@uni.edu',
      name: 'Admin User',
      nameLower: 'admin user',
      nicknames: ['ad'],
      joinedAt: '2026-01-01T00:00:00.000Z'
    });
    await setDoc(doc(db, 'groups', groupId, 'members', 'member_1'), {
      uid: 'member_1',
      email: 'member@uni.edu',
      name: 'Member One',
      nameLower: 'member one',
      nicknames: ['m1'],
      joinedAt: '2026-01-01T00:00:00.000Z'
    });
    await setDoc(doc(db, 'groups', groupId, 'schedules', 'member_1'), {
      schedule: { Monday: [] },
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
  });
}

// ==========================================
// USERS
// ==========================================
test('Users: owner can read/create/update own groups; cannot access others or set protected fields', async () => {
  const aliceDb = testEnv.authenticatedContext('alice').firestore();
  const bobDb = testEnv.authenticatedContext('bob').firestore();

  // Owner can create own user doc with only groups
  await assertSucceeds(setDoc(doc(aliceDb, 'users', 'alice'), { groups: ['g1'] }));
  await assertSucceeds(getDoc(doc(aliceDb, 'users', 'alice')));
  await assertSucceeds(updateDoc(doc(aliceDb, 'users', 'alice'), { groups: ['g1', 'g2'] }));

  // Owner cannot write protected/arbitrary fields
  await assertFails(setDoc(doc(aliceDb, 'users', 'alice'), { groups: ['g1'], role: 'admin' }));
  await assertFails(updateDoc(doc(aliceDb, 'users', 'alice'), { isAdmin: true }));

  // Bob cannot read or write Alice's user doc
  await assertFails(getDoc(doc(bobDb, 'users', 'alice')));
  await assertFails(updateDoc(doc(bobDb, 'users', 'alice'), { groups: [] }));

  // Backward compatibility: legacy user doc with extra fields can still update groups
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', 'legacy_u'), {
      groups: ['g1'],
      legacyDisplayName: 'Legacy User'
    });
  });
  const legacyDb = testEnv.authenticatedContext('legacy_u').firestore();
  await assertSucceeds(updateDoc(doc(legacyDb, 'users', 'legacy_u'), { groups: ['g1', 'g2'] }));
});

// ==========================================
// SQUADS
// ==========================================
test('Squads: non-members cannot read/list; members can read; client create/join blocked; admin-only rename/delete', async () => {
  await seedSquad('squad_1');

  const adminDb = testEnv.authenticatedContext('admin_1').firestore();
  const memberDb = testEnv.authenticatedContext('member_1').firestore();
  const outsiderDb = testEnv.authenticatedContext('outsider_1').firestore();

  // Members can read squad metadata & members; outsiders cannot
  await assertSucceeds(getDoc(doc(memberDb, 'groups', 'squad_1')));
  await assertSucceeds(getDocs(collection(memberDb, 'groups', 'squad_1', 'members')));
  await assertFails(getDoc(doc(outsiderDb, 'groups', 'squad_1')));
  await assertFails(getDocs(collection(outsiderDb, 'groups', 'squad_1', 'members')));
  await assertFails(getDocs(collection(outsiderDb, 'groups')));

  // Direct client-side squad creation & membership creation are blocked
  await assertFails(setDoc(doc(outsiderDb, 'groups', 'squad_new'), {
    name: 'Rogue',
    code: 'ROGUE1',
    adminUid: 'outsider_1',
    createdAt: '2026-01-01T00:00:00.000Z'
  }));
  await assertFails(setDoc(doc(outsiderDb, 'groups', 'squad_1', 'members', 'outsider_1'), {
    uid: 'outsider_1',
    name: 'Rogue'
  }));

  // Admin can rename squad, cannot tamper with code/adminUid; member cannot rename or delete
  await assertSucceeds(updateDoc(doc(adminDb, 'groups', 'squad_1'), { name: 'Renamed Squad' }));
  await assertFails(updateDoc(doc(adminDb, 'groups', 'squad_1'), { code: 'HACKED' }));
  await assertFails(updateDoc(doc(adminDb, 'groups', 'squad_1'), { adminUid: 'member_1' }));
  await assertFails(updateDoc(doc(memberDb, 'groups', 'squad_1'), { name: 'Member Rename' }));
  await assertFails(deleteDoc(doc(memberDb, 'groups', 'squad_1')));
  await assertSucceeds(deleteDoc(doc(adminDb, 'groups', 'squad_1')));
});

test('Squads: members can update only profile fields (name, nameLower, nicknames) and not protected fields', async () => {
  await seedSquad('squad_1');
  const memberDb = testEnv.authenticatedContext('member_1').firestore();

  await assertSucceeds(updateDoc(doc(memberDb, 'groups', 'squad_1', 'members', 'member_1'), {
    name: 'Updated Name',
    nameLower: 'updated name',
    nicknames: ['upd']
  }));

  // Cannot modify protected uid/email/joinedAt or add extra fields
  await assertFails(updateDoc(doc(memberDb, 'groups', 'squad_1', 'members', 'member_1'), {
    email: 'spoof@uni.edu'
  }));
  await assertFails(updateDoc(doc(memberDb, 'groups', 'squad_1', 'members', 'member_1'), {
    joinedAt: '2020-01-01T00:00:00.000Z'
  }));
  await assertFails(updateDoc(doc(memberDb, 'groups', 'squad_1', 'members', 'member_1'), {
    uid: 'admin_1'
  }));
});

test('Squad chat: enforces membership, senderId, content validation, server timestamp, and immutability', async () => {
  await seedSquad('squad_1');
  const memberDb = testEnv.authenticatedContext('member_1').firestore();
  const outsiderDb = testEnv.authenticatedContext('outsider_1').firestore();

  // Valid message succeeds
  const msgRef = await assertSucceeds(addDoc(collection(memberDb, 'groups', 'squad_1', 'messages'), {
    senderId: 'member_1',
    senderName: 'Member One',
    message: 'Hey squad, anyone free at 2pm?',
    createdAt: serverTimestamp()
  }));

  // Spoofed senderId, whitespace-only message, extra fields, and outsider send all fail
  await assertFails(addDoc(collection(memberDb, 'groups', 'squad_1', 'messages'), {
    senderId: 'admin_1',
    senderName: 'Member One',
    message: 'Spoofed!',
    createdAt: serverTimestamp()
  }));
  await assertFails(addDoc(collection(memberDb, 'groups', 'squad_1', 'messages'), {
    senderId: 'member_1',
    senderName: 'Member One',
    message: '   ',
    createdAt: serverTimestamp()
  }));
  await assertFails(addDoc(collection(memberDb, 'groups', 'squad_1', 'messages'), {
    senderId: 'member_1',
    senderName: 'Member One',
    message: 'Valid',
    extra: 'bad',
    createdAt: serverTimestamp()
  }));
  await assertFails(addDoc(collection(outsiderDb, 'groups', 'squad_1', 'messages'), {
    senderId: 'outsider_1',
    senderName: 'Outsider',
    message: 'Hello',
    createdAt: serverTimestamp()
  }));

  // Messages are immutable (no update/delete)
  await assertFails(updateDoc(msgRef, { message: 'Edited' }));
  await assertFails(deleteDoc(msgRef));
});

// ==========================================
// SCHEDULES
// ==========================================
test('Schedules: members read authorized schedules; cannot edit others; admin can delete kicked member schedule', async () => {
  await seedSquad('squad_1');
  const adminDb = testEnv.authenticatedContext('admin_1').firestore();
  const memberDb = testEnv.authenticatedContext('member_1').firestore();
  const outsiderDb = testEnv.authenticatedContext('outsider_1').firestore();

  // Member can read and write own schedule; outsider cannot read
  await assertSucceeds(getDoc(doc(memberDb, 'groups', 'squad_1', 'schedules', 'member_1')));
  await assertSucceeds(setDoc(doc(memberDb, 'groups', 'squad_1', 'schedules', 'member_1'), {
    schedule: { Tuesday: [] },
    updatedAt: '2026-01-02T00:00:00.000Z'
  }));
  await assertFails(getDoc(doc(outsiderDb, 'groups', 'squad_1', 'schedules', 'member_1')));

  // Member cannot modify admin's schedule or delete admin's schedule
  await assertFails(setDoc(doc(memberDb, 'groups', 'squad_1', 'schedules', 'admin_1'), {
    schedule: {}
  }));
  await assertFails(deleteDoc(doc(memberDb, 'groups', 'squad_1', 'schedules', 'admin_1')));

  // Admin can delete a kicked member's schedule
  await assertSucceeds(deleteDoc(doc(adminDb, 'groups', 'squad_1', 'schedules', 'member_1')));
});

// ==========================================
// MEETINGS & NOTIFICATIONS
// ==========================================
test('Meetings & Notifications: participant/recipient read-only enforcement and read-state rules', async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'meetings', 'meet_1'), {
      title: 'Project Sync',
      organizerUid: 'alice',
      participants: ['alice', 'bob'],
      status: 'pending'
    });
    await setDoc(doc(db, 'notifications', 'notif_1'), {
      recipientId: 'bob',
      senderId: 'alice',
      type: 'meeting_invite',
      title: 'Invite',
      read: false
    });
  });

  const aliceDb = testEnv.authenticatedContext('alice').firestore();
  const bobDb = testEnv.authenticatedContext('bob').firestore();
  const eveDb = testEnv.authenticatedContext('eve').firestore();

  // Meetings: participants can read, non-participants denied, all client writes denied
  await assertSucceeds(getDoc(doc(bobDb, 'meetings', 'meet_1')));
  await assertFails(getDoc(doc(eveDb, 'meetings', 'meet_1')));
  await assertFails(updateDoc(doc(aliceDb, 'meetings', 'meet_1'), { status: 'cancelled' }));
  await assertFails(deleteDoc(doc(aliceDb, 'meetings', 'meet_1')));
  await assertFails(setDoc(doc(aliceDb, 'meetings', 'meet_2'), {
    title: 'Client Meet',
    participants: ['alice']
  }));

  // Notifications: only recipient reads and marks read; client create/delete blocked
  await assertSucceeds(getDoc(doc(bobDb, 'notifications', 'notif_1')));
  await assertFails(getDoc(doc(aliceDb, 'notifications', 'notif_1')));
  await assertSucceeds(updateDoc(doc(bobDb, 'notifications', 'notif_1'), { read: true }));
  await assertFails(updateDoc(doc(bobDb, 'notifications', 'notif_1'), { title: 'Tampered', read: true }));
  await assertFails(deleteDoc(doc(bobDb, 'notifications', 'notif_1')));
  await assertFails(setDoc(doc(aliceDb, 'notifications', 'notif_2'), {
    recipientId: 'bob',
    read: false
  }));
});

// ==========================================
// PROTECTED COLLECTIONS & FCM TOKENS
// ==========================================
test('Protected collections are completely inaccessible to clients; FCM tokens enforce strict UID_web ownership', async () => {
  const protectedCols = [
    'groupCodes',
    'groupRateLimits',
    'assistantUsage',
    'userCredentials',
    'meetingEmails',
    'meetingActionTokens'
  ];

  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const col of protectedCols) {
      await setDoc(doc(db, col, 'doc_1'), { secret: 'server-only' });
    }
  });

  const aliceDb = testEnv.authenticatedContext('alice').firestore();
  const bobDb = testEnv.authenticatedContext('bob').firestore();

  for (const col of protectedCols) {
    await assertFails(getDoc(doc(aliceDb, col, 'doc_1')));
    await assertFails(setDoc(doc(aliceDb, col, 'doc_2'), { tampered: true }));
  }

  // FCM Tokens: strict {uid}_web ownership
  await assertSucceeds(setDoc(doc(aliceDb, 'fcmTokens', 'alice_web'), {
    userId: 'alice',
    token: 'fcm-tok-123'
  }));
  await assertSucceeds(getDoc(doc(aliceDb, 'fcmTokens', 'alice_web')));
  await assertSucceeds(updateDoc(doc(aliceDb, 'fcmTokens', 'alice_web'), {
    userId: 'alice',
    token: 'fcm-tok-456'
  }));
  await assertFails(setDoc(doc(aliceDb, 'fcmTokens', 'alice_mobile'), {
    userId: 'alice',
    token: 'bad-id'
  }));
  await assertFails(getDoc(doc(bobDb, 'fcmTokens', 'alice_web')));
  await assertFails(setDoc(doc(bobDb, 'fcmTokens', 'alice_web'), {
    userId: 'bob',
    token: 'hijack'
  }));
  await assertSucceeds(deleteDoc(doc(aliceDb, 'fcmTokens', 'alice_web')));
});
