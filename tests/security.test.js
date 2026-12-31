import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { handleGroupsRequest, normaliseJoinCode, toLegacyCodeFormat } from '../api/groups.js';
import { isAuthError } from '../api/_utils/admin.js';
import { createSignedState, verifySignedState } from '../api/_utils/gmail.js';
import cronHandler from '../api/reminders/cron.js';

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

function createInMemoryDb(initial = {}) {
  const store = new Map();
  for (const [k, v] of Object.entries(initial)) {
    store.set(k, structuredClone(v));
  }

  let autoCounter = 1;

  function makeDocRef(docPath) {
    const parts = docPath.split('/');
    return {
      id: parts[parts.length - 1],
      path: docPath,
      collection(sub) {
        return makeCollectionRef(`${docPath}/${sub}`);
      },
      async get() {
        const data = store.get(docPath);
        return {
          id: parts[parts.length - 1],
          exists: data !== undefined,
          data: () => (data !== undefined ? structuredClone(data) : undefined)
        };
      }
    };
  }

  function makeCollectionRef(colPath) {
    return {
      doc(id) {
        const docId = id || `auto_${autoCounter++}`;
        return makeDocRef(`${colPath}/${docId}`);
      },
      async get() {
        const prefix = `${colPath}/`;
        const docs = [];
        for (const [k, v] of store.entries()) {
          if (!k.startsWith(prefix)) continue;
          const rest = k.slice(prefix.length);
          if (rest.includes('/')) continue;
          docs.push({ id: rest, ref: makeDocRef(k), data: () => structuredClone(v) });
        }
        return { empty: docs.length === 0, docs };
      },
      limit(n) {
        return {
          async get() {
            const prefix = `${colPath}/`;
            const docs = [];
            for (const [k, v] of store.entries()) {
              if (!k.startsWith(prefix)) continue;
              const rest = k.slice(prefix.length);
              if (rest.includes('/')) continue;
              docs.push({ id: rest, ref: makeDocRef(k), data: () => structuredClone(v) });
              if (docs.length >= n) break;
            }
            return { empty: docs.length === 0, docs };
          }
        };
      },
      where(field, op, value) {
        return {
          limit() {
            return {
              async get() {
                const prefix = `${colPath}/`;
                const docs = [];
                for (const [k, v] of store.entries()) {
                  if (!k.startsWith(prefix)) continue;
                  const rest = k.slice(prefix.length);
                  if (rest.includes('/')) continue;
                  if (op === '==' && v[field] === value) {
                    docs.push({ id: rest, data: () => structuredClone(v) });
                  }
                }
                return { empty: docs.length === 0, docs };
              }
            };
          }
        };
      }
    };
  }

  function applyValue(existing, key, val) {
    if (val && typeof val === 'object' && val.constructor?.name === 'ArrayUnionTransform') {
      const prev = Array.isArray(existing[key]) ? existing[key] : [];
      const toAdd = val.elements || [];
      return Array.from(new Set([...prev, ...toAdd]));
    }
    if (val && typeof val === 'object' && val.constructor?.name === 'ArrayRemoveTransform') {
      const prev = Array.isArray(existing[key]) ? existing[key] : [];
      const toRemove = new Set(val.elements || []);
      return prev.filter(item => !toRemove.has(item));
    }
    return val;
  }

  return {
    store,
    collection(colPath) {
      return makeCollectionRef(colPath);
    },
    doc(docPath) {
      return makeDocRef(docPath);
    },
    batch() {
      const ops = [];
      return {
        set(ref, data, opts = {}) {
          ops.push(() => {
            const prev = opts.merge ? (store.get(ref.path) || {}) : {};
            const next = { ...prev };
            for (const [k, v] of Object.entries(data)) {
              next[k] = applyValue(prev, k, v);
            }
            store.set(ref.path, next);
          });
        },
        delete(ref) {
          ops.push(() => store.delete(ref.path));
        },
        async commit() {
          for (const op of ops) op();
        }
      };
    },
    async runTransaction(fn) {
      const tx = {
        async get(target) {
          return target.get();
        },
        set(ref, data, opts = {}) {
          const prev = opts.merge ? (store.get(ref.path) || {}) : {};
          const next = { ...prev };
          for (const [k, v] of Object.entries(data)) {
            next[k] = applyValue(prev, k, v);
          }
          store.set(ref.path, next);
        },
        update(ref, data) {
          const prev = store.get(ref.path) || {};
          store.set(ref.path, { ...prev, ...data });
        },
        delete(ref) {
          store.delete(ref.path);
        }
      };
      return fn(tx);
    }
  };
}

test('firestore.rules locks down groups, members, notifications, meetings, fcmTokens, and groupCodes', () => {
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');

  assert.match(rules, /match \/users\/\{userId\}[\s\S]*?allow create:[\s\S]*?hasOnly\(\['groups'\]\)/);
  assert.match(rules, /match \/users\/\{userId\}[\s\S]*?allow update:[\s\S]*?affectedKeys\(\)\.hasOnly\(\['groups'\]\)/);
  assert.match(rules, /match \/groups\/\{groupId\}[\s\S]*?allow get: if isGroupMember\(\);/);
  assert.match(rules, /match \/groups\/\{groupId\}[\s\S]*?allow list: if false;/);
  assert.match(rules, /match \/groups\/\{groupId\}[\s\S]*?allow create: if false;/);
  assert.match(rules, /match \/members\/\{memberUid\}[\s\S]*?allow create: if false;/);
  assert.match(rules, /match \/members\/\{memberUid\}[\s\S]*?affectedKeys\(\)\.hasOnly\(\['name', 'nameLower', 'nicknames'\]\)/);
  assert.match(rules, /match \/schedules\/\{scheduleUid\}[\s\S]*?allow delete:[\s\S]*?isGroupAdmin\(\)/);
  assert.match(rules, /match \/meetings\/\{meetingId\}[\s\S]*?allow create, update, delete: if false;/);
  assert.match(rules, /match \/notifications\/\{notifId\}[\s\S]*?allow create, delete: if false;/);
  assert.match(rules, /match \/groupCodes\/\{codeId\}[\s\S]*?allow read, write: if false;/);
  assert.match(rules, /match \/groupRateLimits\/\{docId\}[\s\S]*?allow read, write: if false;/);
  assert.match(rules, /match \/fcmTokens\/\{tokenId\}[\s\S]*?tokenId == request\.auth\.uid \+ '_web'/);
});

test('join code normalisation and legacy CLA-XXXX conversion', () => {
  assert.equal(normaliseJoinCode(' cla-1234 '), 'CLA1234');
  assert.equal(toLegacyCodeFormat('CLA1234'), 'CLA-1234');
  assert.equal(toLegacyCodeFormat('CS2026'), null);
});

test('API /api/groups rejects unauthenticated callers with 401', async () => {
  const req = { method: 'POST', body: { action: 'join', code: 'CLA1234' }, headers: {} };
  const res = createMockRes();

  await handleGroupsRequest(req, res, {
    verifyToken: async () => {
      const err = new Error('No authorization token provided');
      err.code = 'NO_TOKEN';
      throw err;
    },
    getAdminFirestore: () => createInMemoryDb()
  });

  assert.equal(res.statusCode, 401);
});

test('API /api/groups creates squad, initializes membership & groupCodes, and prevents duplicate custom code', async () => {
  const db = createInMemoryDb();
  const verifyAdmin = async () => ({ uid: 'admin_1', name: 'Alice', email: 'alice@lpu.in' });

  const createReq = {
    method: 'POST',
    body: { action: 'create', name: 'CSE Squad', customCode: 'CSE2026' },
    headers: { authorization: 'Bearer valid' }
  };
  const createRes = createMockRes();
  await handleGroupsRequest(createReq, createRes, { verifyToken: verifyAdmin, getAdminFirestore: () => db });

  assert.equal(createRes.statusCode, 201);
  assert.equal(createRes.body.code, 'CSE2026');
  assert.equal(createRes.body.adminUid, 'admin_1');
  const gid = createRes.body.id;
  assert.ok(db.store.has(`groups/${gid}/members/admin_1`));
  assert.equal(db.store.get('groupCodes/CSE2026').groupId, gid);

  // Duplicate custom code must fail with 409
  const dupRes = createMockRes();
  await handleGroupsRequest(createReq, dupRes, { verifyToken: verifyAdmin, getAdminFirestore: () => db });
  assert.equal(dupRes.statusCode, 409);

  // check-code returns { available: false } without leaking groupId
  const checkRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'check-code', code: 'CSE2026' }, headers: {} },
    checkRes,
    { verifyToken: verifyAdmin, getAdminFirestore: () => db }
  );
  assert.equal(checkRes.statusCode, 200);
  assert.deepEqual(checkRes.body, { available: false });
});

test('API /api/groups supports joining legacy CLA-XXXX squads and blocks non-admin code regeneration', async () => {
  const db = createInMemoryDb({
    'groups/legacy_1': { name: 'Legacy Squad', code: 'CLA-4321', adminUid: 'admin_legacy' },
    'groups/legacy_1/members/admin_legacy': { uid: 'admin_legacy', name: 'Owner' }
  });

  const joinRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'join', code: 'cla4321' }, headers: {} },
    joinRes,
    {
      verifyToken: async () => ({ uid: 'student_2', name: 'Bob', email: 'bob@lpu.in' }),
      getAdminFirestore: () => db
    }
  );

  assert.equal(joinRes.statusCode, 200);
  assert.equal(joinRes.body.id, 'legacy_1');
  assert.ok(db.store.has('groups/legacy_1/members/student_2'));

  // Re-joining same squad returns 409
  const rejoinRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'join', code: 'CLA-4321' }, headers: {} },
    rejoinRes,
    {
      verifyToken: async () => ({ uid: 'student_2', name: 'Bob', email: 'bob@lpu.in' }),
      getAdminFirestore: () => db
    }
  );
  assert.equal(rejoinRes.statusCode, 409);

  // Non-admin cannot regenerate code
  const regenDeniedRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'regenerate-code', groupId: 'legacy_1' }, headers: {} },
    regenDeniedRes,
    {
      verifyToken: async () => ({ uid: 'student_2' }),
      getAdminFirestore: () => db
    }
  );
  assert.equal(regenDeniedRes.statusCode, 403);

  // Admin can regenerate code
  const regenOkRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'regenerate-code', groupId: 'legacy_1' }, headers: {} },
    regenOkRes,
    {
      verifyToken: async () => ({ uid: 'admin_legacy' }),
      getAdminFirestore: () => db
    }
  );
  assert.equal(regenOkRes.statusCode, 200);
  assert.match(regenOkRes.body.code, /^CLA\d{4,5}$/);
  const newCode = regenOkRes.body.code;
  assert.equal(db.store.get(`groupCodes/${newCode}`).groupId, 'legacy_1');

  // Old code must be immediately invalidated and rejected for new joins
  const oldCodeJoinRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'join', code: 'CLA-4321' }, headers: {} },
    oldCodeJoinRes,
    {
      verifyToken: async () => ({ uid: 'student_3', name: 'Carol', email: 'carol@lpu.in' }),
      getAdminFirestore: () => db
    }
  );
  assert.equal(oldCodeJoinRes.statusCode, 404);

  // Even if an orphaned groupCodes entry existed, in-transaction group.code check rejects stale code
  db.store.set('groupCodes/STALE99', { groupId: 'legacy_1', createdAt: new Date().toISOString() });
  const staleJoinRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'join', code: 'STALE99' }, headers: {} },
    staleJoinRes,
    {
      verifyToken: async () => ({ uid: 'student_3', name: 'Carol', email: 'carol@lpu.in' }),
      getAdminFirestore: () => db
    }
  );
  assert.equal(staleJoinRes.statusCode, 404);

  // Regenerating again must delete the previous groupCodes/{newCode} entry
  const regen2Res = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'regenerate-code', groupId: 'legacy_1' }, headers: {} },
    regen2Res,
    {
      verifyToken: async () => ({ uid: 'admin_legacy' }),
      getAdminFirestore: () => db
    }
  );
  assert.equal(regen2Res.statusCode, 200);
  if (regen2Res.body.code !== newCode) {
    assert.equal(db.store.has(`groupCodes/${newCode}`), false);
  }
});

test('API /api/groups enforces distributed per-user rate limits on check-code and join', async () => {
  const db = createInMemoryDb();
  const verifyUser = async () => ({ uid: 'rate_user_1', name: 'Tester', email: 't@lpu.in' });

  for (let i = 0; i < 20; i++) {
    const res = createMockRes();
    await handleGroupsRequest(
      { method: 'POST', body: { action: 'check-code', code: `CODE${String(i).padStart(2, '0')}` }, headers: {} },
      res,
      { verifyToken: verifyUser, getAdminFirestore: () => db }
    );
    assert.equal(res.statusCode, 200);
  }

  const limitedCheckRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'check-code', code: 'CODE99' }, headers: {} },
    limitedCheckRes,
    { verifyToken: verifyUser, getAdminFirestore: () => db }
  );
  assert.equal(limitedCheckRes.statusCode, 429);

  for (let i = 0; i < 10; i++) {
    const res = createMockRes();
    await handleGroupsRequest(
      { method: 'POST', body: { action: 'join', code: 'NOPE99' }, headers: {} },
      res,
      { verifyToken: verifyUser, getAdminFirestore: () => db }
    );
    assert.equal(res.statusCode, 404);
  }

  const limitedJoinRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'join', code: 'NOPE99' }, headers: {} },
    limitedJoinRes,
    { verifyToken: verifyUser, getAdminFirestore: () => db }
  );
  assert.equal(limitedJoinRes.statusCode, 429);
});

test('API /api/groups safely deletes squad, subcollections, groupCodes, and user memberships (admin only)', async () => {
  const db = createInMemoryDb({
    'groups/del_1': { name: 'Delete Squad', code: 'DEL2026', adminUid: 'admin_del' },
    'groupCodes/DEL2026': { groupId: 'del_1' },
    'groups/del_1/members/admin_del': { uid: 'admin_del', name: 'Admin' },
    'groups/del_1/members/mem_2': { uid: 'mem_2', name: 'Member' },
    'groups/del_1/schedules/admin_del': { schedule: {} },
    'groups/del_1/schedules/mem_2': { schedule: {} },
    'groups/del_1/messages/msg_1': { message: 'hello' },
    'users/admin_del': { groups: ['del_1', 'other_1'] },
    'users/mem_2': { groups: ['del_1'] }
  });

  // Non-admin cannot delete
  const nonAdminRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'delete', groupId: 'del_1' }, headers: {} },
    nonAdminRes,
    { verifyToken: async () => ({ uid: 'mem_2' }), getAdminFirestore: () => db }
  );
  assert.equal(nonAdminRes.statusCode, 403);
  assert.ok(db.store.has('groups/del_1'));

  // Admin deletes squad and all orphaned records
  const adminRes = createMockRes();
  await handleGroupsRequest(
    { method: 'POST', body: { action: 'delete', groupId: 'del_1' }, headers: {} },
    adminRes,
    { verifyToken: async () => ({ uid: 'admin_del' }), getAdminFirestore: () => db }
  );
  assert.equal(adminRes.statusCode, 200);
  assert.equal(db.store.has('groups/del_1'), false);
  assert.equal(db.store.has('groupCodes/DEL2026'), false);
  assert.equal(db.store.has('groups/del_1/members/admin_del'), false);
  assert.equal(db.store.has('groups/del_1/members/mem_2'), false);
  assert.equal(db.store.has('groups/del_1/schedules/admin_del'), false);
  assert.equal(db.store.has('groups/del_1/schedules/mem_2'), false);
  assert.equal(db.store.has('groups/del_1/messages/msg_1'), false);
  assert.deepEqual(db.store.get('users/admin_del').groups, ['other_1']);
  assert.deepEqual(db.store.get('users/mem_2').groups, []);
});

test('isAuthError accurately distinguishes auth failures from application errors', () => {
  assert.equal(isAuthError({ code: 'NO_TOKEN', message: 'missing' }), true);
  assert.equal(isAuthError({ code: 'INVALID_TOKEN', message: 'bad jwt' }), true);
  assert.equal(isAuthError({ code: 'auth/id-token-expired', message: 'expired' }), true);
  assert.equal(isAuthError({ code: 'INTERNAL', message: 'FCM token delivery failed' }), false);

  // Simulate FirebaseError with getter-only `code` property (no setter)
  const getterErr = new Error('Token expired');
  Object.defineProperty(getterErr, 'code', { get: () => undefined });
  assert.throws(() => { getterErr.code = 'INVALID_TOKEN'; }, TypeError);
});

test('Gmail OAuth signed state rejects missing secret and tampered tokens', () => {
  const prevGoogle = process.env.GOOGLE_CLIENT_SECRET;
  const prevCron = process.env.CRON_SECRET;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.CRON_SECRET;

  assert.throws(() => createSignedState('uid_123'), /OAuth state secret is not configured/);

  process.env.GOOGLE_CLIENT_SECRET = 'test-secret-key';
  const token = createSignedState('uid_123');
  assert.equal(verifySignedState(token), 'uid_123');
  const flippedChar = token[5] === 'A' ? 'B' : 'A';
  const tampered = token.slice(0, 5) + flippedChar + token.slice(6);
  assert.equal(verifySignedState(tampered), null);

  if (prevGoogle !== undefined) process.env.GOOGLE_CLIENT_SECRET = prevGoogle;
  else delete process.env.GOOGLE_CLIENT_SECRET;
  if (prevCron !== undefined) process.env.CRON_SECRET = prevCron;
  else delete process.env.CRON_SECRET;
});

test('Cron endpoint fails closed (401) when CRON_SECRET is missing or invalid', async () => {
  const req = { headers: {} };
  const res = createMockRes();
  await cronHandler(req, res);
  assert.equal(res.statusCode, 401);
});
