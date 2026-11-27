import crypto from 'node:crypto';
import type { NotificationLogRecord, NotificationRecord } from '../src/types/logistics.ts';
import { SERVER_BRAND } from './brand.ts';
import { store } from './store.ts';
import { getSupabaseAdminClient } from './supabase.ts';

export function getNotificationProviderStatus(): {
  emailProvider: 'resend' | 'unconfigured';
  smsProvider: 'twilio' | 'unconfigured';
} {
  return {
    emailProvider: process.env.RESEND_API_KEY?.trim() ? 'resend' : 'unconfigured',
    smsProvider:
      process.env.TWILIO_ACCOUNT_SID?.trim() &&
      process.env.TWILIO_AUTH_TOKEN?.trim() &&
      process.env.TWILIO_FROM_NUMBER?.trim()
        ? 'twilio'
        : 'unconfigured',
  };
}

async function fetchWithOneRetry(url: string, init: RequestInit): Promise<{ ok: boolean; status: number; errorText?: string }> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const resp = await fetch(url, init);
      if (resp.ok) return { ok: true, status: resp.status };
      const body = await resp.text().catch(() => '');
      if (resp.status < 500 || attempt === 2) {
        return { ok: false, status: resp.status, errorText: body.slice(0, 240) };
      }
    } catch (err: unknown) {
      if (attempt === 2) {
        return { ok: false, status: 0, errorText: err instanceof Error ? err.message : 'Network error' };
      }
    }
  }
  return { ok: false, status: 0, errorText: 'Max retries exceeded' };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function persistNotificationLog(entry: NotificationLogRecord): Promise<void> {
  const client = getSupabaseAdminClient();
  if (client) {
    await client.from('notification_logs').insert({
      id: entry.id,
      user_id: entry.userId && UUID_REGEX.test(entry.userId) ? entry.userId : null,
      recipient: entry.recipient,
      channel: entry.channel,
      provider: entry.provider,
      subject: entry.subject || null,
      status: entry.status,
      attempts: entry.attempts,
      error_message: entry.errorMessage || null,
      tracking_number: entry.trackingNumber || null,
      created_at: entry.createdAt,
    });
    return;
  }

  const s = store.getState();
  s.notificationLogs.unshift(entry);
  if (s.notificationLogs.length > 500) s.notificationLogs.length = 500;
  store.save();
}

export async function dispatchTransactionalNotification(params: {
  userId?: string;
  email?: string;
  phone?: string;
  prefs?: { email: boolean; sms: boolean; inApp: boolean };
  subject: string;
  body: string;
  trackingNumber?: string;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const client = getSupabaseAdminClient();

  if (params.userId && (params.prefs?.inApp ?? true)) {
    const inApp: NotificationRecord = {
      id: crypto.randomUUID(),
      userId: params.userId,
      channel: 'in_app',
      title: params.subject,
      body: params.body,
      trackingNumber: params.trackingNumber,
      read: false,
      createdAt: nowIso,
    };

    if (client) {
      if (UUID_REGEX.test(params.userId)) {
        await client.from('notifications').insert({
          id: inApp.id,
          user_id: inApp.userId,
          channel: 'in_app',
          title: inApp.title,
          body: inApp.body,
          tracking_number: inApp.trackingNumber || null,
          read: false,
          created_at: inApp.createdAt,
        });
      }
    } else {
      const s = store.getState();
      s.notifications.unshift(inApp);
      if (s.notifications.length > 500) s.notifications.length = 500;
      store.save();
    }
  }

  // Email delivery (only sends & records 'sent' when Resend is configured and HTTP 2xx returned)
  if (params.email && (params.prefs?.email ?? true)) {
    const resendKey = process.env.RESEND_API_KEY?.trim();
    const fromAddr = process.env.EMAIL_FROM?.trim() || `${SERVER_BRAND.companyName} <${SERVER_BRAND.supportEmail}>`;

    if (!resendKey) {
      await persistNotificationLog({
        id: crypto.randomUUID(),
        userId: params.userId,
        recipient: params.email,
        channel: 'email',
        provider: 'resend',
        subject: params.subject,
        status: 'not_configured',
        attempts: 0,
        errorMessage: 'RESEND_API_KEY not configured; email delivery skipped.',
        trackingNumber: params.trackingNumber,
        createdAt: nowIso,
      });
    } else {
      const result = await fetchWithOneRetry('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromAddr,
          to: [params.email],
          subject: params.subject,
          text: params.body,
        }),
      });
      await persistNotificationLog({
        id: crypto.randomUUID(),
        userId: params.userId,
        recipient: params.email,
        channel: 'email',
        provider: 'resend',
        subject: params.subject,
        status: result.ok ? 'sent' : 'failed',
        attempts: 1,
        errorMessage: result.ok ? undefined : result.errorText || `HTTP ${result.status}`,
        trackingNumber: params.trackingNumber,
        createdAt: nowIso,
      });
    }
  }

  // SMS delivery (Twilio)
  if (params.phone && (params.prefs?.sms ?? false)) {
    const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
    const authToken = process.env.TWILIO_AUTH_TOKEN?.trim();
    const fromPhone = process.env.TWILIO_FROM_NUMBER?.trim();

    if (!sid || !authToken || !fromPhone) {
      await persistNotificationLog({
        id: crypto.randomUUID(),
        userId: params.userId,
        recipient: params.phone,
        channel: 'sms',
        provider: 'twilio',
        subject: params.subject,
        status: 'not_configured',
        attempts: 0,
        errorMessage: 'TWILIO credentials not configured; SMS delivery skipped.',
        trackingNumber: params.trackingNumber,
        createdAt: nowIso,
      });
    } else {
      const form = new URLSearchParams();
      form.set('To', params.phone);
      form.set('From', fromPhone);
      form.set('Body', `${SERVER_BRAND.companyName}: ${params.subject} — ${params.body}`.slice(0, 320));
      const basic = Buffer.from(`${sid}:${authToken}`).toString('base64');
      const result = await fetchWithOneRetry(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${basic}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
        }
      );
      await persistNotificationLog({
        id: crypto.randomUUID(),
        userId: params.userId,
        recipient: params.phone,
        channel: 'sms',
        provider: 'twilio',
        subject: params.subject,
        status: result.ok ? 'sent' : 'failed',
        attempts: 1,
        errorMessage: result.ok ? undefined : result.errorText || `HTTP ${result.status}`,
        trackingNumber: params.trackingNumber,
        createdAt: nowIso,
      });
    }
  }
}
