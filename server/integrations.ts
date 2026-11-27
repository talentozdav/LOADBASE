import { testSupabaseLiveConnection } from './supabase.ts';

export interface IntegrationTestResult {
  id: string;
  ok: boolean;
  status: 'connected' | 'not_configured' | 'error';
  message: string;
  latencyMs: number;
  details?: Record<string, unknown>;
}

export async function testServerIntegration(id: string): Promise<IntegrationTestResult> {
  const start = Date.now();

  if (id === 'supabase') {
    const res = await testSupabaseLiveConnection();
    return {
      id: 'supabase',
      ok: res.status === 'connected',
      status: res.status === 'connected' ? 'connected' : res.status === 'not_configured' ? 'not_configured' : 'error',
      message: res.message,
      latencyMs: res.latencyMs,
      details: {
        migrationVersion: res.migrationVersion,
        migrationVerified: res.migrationVerified,
        tablesChecked: res.tablesChecked,
        columnsChecked: res.columnsChecked,
        rpcChecked: res.rpcChecked,
        bucketsChecked: res.bucketsChecked,
      },
    };
  }

  if (id === 'stripe') {
    const key = process.env.STRIPE_SECRET_KEY?.trim();
    if (!key) {
      return {
        id,
        ok: false,
        status: 'not_configured',
        message: 'STRIPE_SECRET_KEY is not configured on the server.',
        latencyMs: Date.now() - start,
      };
    }
    try {
      const resp = await fetch('https://api.stripe.com/v1/balance', {
        headers: { Authorization: `Bearer ${key}` },
      });
      const json = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
      return {
        id,
        ok: resp.ok,
        status: resp.ok ? 'connected' : 'error',
        message: resp.ok
          ? `Stripe API authenticated cleanly (HTTP ${resp.status}). Webhook secret ${process.env.STRIPE_WEBHOOK_SECRET?.trim() ? 'configured' : 'missing'}.`
          : `Stripe API returned HTTP ${resp.status}: ${String((json.error as Record<string, unknown> | undefined)?.message || 'Verification failed')}`,
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      return {
        id,
        ok: false,
        status: 'error',
        message: err instanceof Error ? err.message : 'Stripe network request failed.',
        latencyMs: Date.now() - start,
      };
    }
  }

  if (id === 'maps') {
    const key = process.env.GOOGLE_MAPS_API_KEY?.trim() || process.env.VITE_GOOGLE_MAPS_API_KEY?.trim();
    if (!key) {
      return {
        id,
        ok: false,
        status: 'not_configured',
        message: 'GOOGLE_MAPS_API_KEY is not configured on the server.',
        latencyMs: Date.now() - start,
      };
    }
    try {
      const resp = await fetch(
        `https://maps.googleapis.com/maps/api/geocode/json?address=Frankfurt+Airport&key=${encodeURIComponent(key)}`
      );
      const json = (await resp.json().catch(() => ({}))) as { status?: string; error_message?: string };
      const ok = resp.ok && json.status === 'OK';
      return {
        id,
        ok,
        status: ok ? 'connected' : 'error',
        message: ok
          ? 'Google Maps Geocoding & Routing API verified.'
          : json.error_message || `Google Maps returned status: ${json.status || resp.status}`,
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      return {
        id,
        ok: false,
        status: 'error',
        message: err instanceof Error ? err.message : 'Google Maps API request failed.',
        latencyMs: Date.now() - start,
      };
    }
  }

  if (id === 'resend') {
    const key = process.env.RESEND_API_KEY?.trim();
    if (!key) {
      return {
        id,
        ok: false,
        status: 'not_configured',
        message: 'RESEND_API_KEY is not configured on the server.',
        latencyMs: Date.now() - start,
      };
    }
    try {
      const resp = await fetch('https://api.resend.com/domains', {
        headers: { Authorization: `Bearer ${key}` },
      });
      return {
        id,
        ok: resp.ok,
        status: resp.ok ? 'connected' : 'error',
        message: resp.ok ? 'Resend transactional email API authenticated.' : `Resend returned HTTP ${resp.status}`,
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      return {
        id,
        ok: false,
        status: 'error',
        message: err instanceof Error ? err.message : 'Resend verification request failed.',
        latencyMs: Date.now() - start,
      };
    }
  }

  if (id === 'twilio') {
    const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
    const token = process.env.TWILIO_AUTH_TOKEN?.trim();
    if (!sid || !token) {
      return {
        id,
        ok: false,
        status: 'not_configured',
        message: 'TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN are not configured on the server.',
        latencyMs: Date.now() - start,
      };
    }
    try {
      const basic = Buffer.from(`${sid}:${token}`).toString('base64');
      const resp = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, {
        headers: { Authorization: `Basic ${basic}` },
      });
      return {
        id,
        ok: resp.ok,
        status: resp.ok ? 'connected' : 'error',
        message: resp.ok ? 'Twilio SMS account verified.' : `Twilio returned HTTP ${resp.status}`,
        latencyMs: Date.now() - start,
      };
    } catch (err: unknown) {
      return {
        id,
        ok: false,
        status: 'error',
        message: err instanceof Error ? err.message : 'Twilio verification request failed.',
        latencyMs: Date.now() - start,
      };
    }
  }

  return {
    id,
    ok: false,
    status: 'not_configured',
    message: `No live probe configured for integration "${id}". Set required environment variables first.`,
    latencyMs: Date.now() - start,
  };
}
