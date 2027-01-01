/**
 * api/meetings/create.js — Vercel Serverless: Create a meeting
 * POST /api/meetings/create
 * Body: { meetingData: { ... } }
 */

import { verifyToken, getAdminFirestore, sendFCMToTokens, getTokensForUsers, isAuthError } from '../_utils/admin.js';
import { sendGmailMeetingInvites } from '../_utils/gmail.js';
import { getSafeMeetingTimeZone } from '../reminders/_tz.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const decoded = await verifyToken(req);
    const uid = decoded.uid;
    const { meetingData } = req.body || {};

    if (!meetingData || typeof meetingData !== 'object') {
      return res.status(400).json({ error: 'Missing required meeting fields' });
    }

    const title = String(meetingData.title || '').trim();
    const date = String(meetingData.date || '').trim();
    const startTime = String(meetingData.startTime || '').trim();
    const endTime = String(meetingData.endTime || '').trim();

    if (!title || title.length > 120) {
      return res.status(400).json({ error: 'Meeting title is required (max 120 characters)' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(endTime)) {
      return res.status(400).json({ error: 'Valid date (YYYY-MM-DD) and start/end times (HH:MM) are required' });
    }
    if (startTime >= endTime) {
      return res.status(400).json({ error: 'End time must be after start time' });
    }
    if (!Array.isArray(meetingData.participants) || meetingData.participants.length === 0) {
      return res.status(400).json({ error: 'At least one participant is required' });
    }

    const db = getAdminFirestore();
    const FieldValue = (await import('firebase-admin/firestore')).FieldValue;

    const clientRequestId = typeof meetingData.clientRequestId === 'string'
      ? meetingData.clientRequestId.trim().slice(0, 100)
      : '';
    if (clientRequestId) {
      const existingByReq = await db.collection('meetings')
        .where('organizerUid', '==', uid)
        .where('clientRequestId', '==', clientRequestId)
        .limit(1)
        .get();
      if (!existingByReq.empty) {
        return res.status(200).json({
          success: true,
          meetingId: existingByReq.docs[0].id,
          deduplicated: true
        });
      }
    }

    const participants = Array.from(new Set(meetingData.participants.map(p => String(p).trim()).filter(Boolean)));
    if (!participants.includes(uid)) participants.unshift(uid);
    if (participants.length > 50) {
      return res.status(400).json({ error: 'A meeting can have at most 50 participants' });
    }

    const groupId = meetingData.groupId ? String(meetingData.groupId).trim() : null;
    if (groupId) {
      const memberChecks = await Promise.all(
        participants.map(pid => db.doc(`groups/${groupId}/members/${pid}`).get())
      );
      if (!memberChecks[participants.indexOf(uid)]?.exists) {
        return res.status(403).json({ error: 'You must be a member of the squad to schedule a meeting' });
      }
      if (memberChecks.some(snap => !snap.exists)) {
        return res.status(403).json({ error: 'All participants in a squad meeting must be members of the squad' });
      }
    }

    const responses = {};
    participants.forEach(pid => { responses[pid] = pid === uid ? 'accepted' : 'pending'; });

    const sanitizedMeetingData = {
      title,
      description: String(meetingData.description || '').trim().slice(0, 1000),
      organizerUid: uid,
      organizerName: String(meetingData.organizerName || decoded.name || 'Organizer').trim().slice(0, 100),
      groupId,
      groupName: String(meetingData.groupName || '').trim().slice(0, 100) || null,
      participants,
      participantNames: (meetingData.participantNames && typeof meetingData.participantNames === 'object') ? meetingData.participantNames : {},
      responses,
      date,
      startTime,
      endTime,
      durationMins: Number(meetingData.durationMins) || 60,
      timezone: getSafeMeetingTimeZone(meetingData.timezone),
      location: String(meetingData.location || '').trim().slice(0, 200),
      notes: String(meetingData.notes || '').trim().slice(0, 1000),
      meetingType: ['friend', 'squad', 'study', 'project', 'other'].includes(meetingData.meetingType) ? meetingData.meetingType : 'friend',
      ...(clientRequestId ? { clientRequestId } : {}),
      status: 'pending',
      reminderSent: false,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    };

    const meetingRef = await db.collection('meetings').add(sanitizedMeetingData);
    const meetingId = meetingRef.id;
    const finalMeetingData = sanitizedMeetingData;

    // Create in-app notifications for participants (except organizer) with duplicate check
    const others = participants.filter(p => p !== uid);
    for (const pid of others) {
      const existingSnap = await db.collection('notifications')
        .where('recipientId', '==', pid)
        .where('meetingId', '==', meetingId)
        .where('type', '==', 'meeting_invite')
        .limit(1)
        .get();

      if (existingSnap.empty) {
        await db.collection('notifications').add({
          recipientId: pid,
          senderId: uid,
          type: 'meeting_invite',
          title: `Meeting invite: "${finalMeetingData.title}"`,
          message: `${finalMeetingData.organizerName} invited you to a meeting on ${finalMeetingData.date} at ${finalMeetingData.startTime}.`,
          meetingId,
          read: false,
          createdAt: FieldValue.serverTimestamp()
        });
      }
    }

    // Send FCM push notifications to others
    const tokens = await getTokensForUsers(others);
    if (tokens.length > 0) {
      await sendFCMToTokens(tokens,
        { title: `📅 Meeting Invite: ${finalMeetingData.title}`, body: `Scheduled for ${finalMeetingData.date} at ${finalMeetingData.startTime}` },
        { type: 'meeting_invite', meetingId }
      );
    }

    // Send email invitations via organizer's connected Gmail (non-blocking)
    try {
      await sendGmailMeetingInvites(finalMeetingData, meetingId);
    } catch (emailErr) {
      console.error('[api/meetings/create] Gmail dispatch error:', emailErr);
    }

    return res.status(200).json({ success: true, meetingId });
  } catch (err) {
    console.error('create meeting error:', err);
    return res.status(isAuthError(err) ? 401 : 500).json({ error: err.message });
  }
}
