import crypto from 'node:crypto';
import type {
  InvoiceRecord,
  PaymentAuditLogRecord,
  PaymentRecord,
  ShipmentRecord,
} from '../src/types/logistics.ts';
import { getInvoiceByIdRepo } from './repo.ts';
import { store } from './store.ts';
import { getSupabaseAdminClient } from './supabase.ts';
import { findShipmentByIdRepo } from './trackingRepo.ts';

export type PaymentProviderName = 'stripe' | 'adyen' | 'mollie' | 'unconfigured';

export function getPaymentProviderConfig(): {
  provider: PaymentProviderName;
  configured: boolean;
  webhookConfigured: boolean;
} {
  const stripeKey = process.env.STRIPE_SECRET_KEY?.trim();
  const stripeWebhook = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  const requested = (process.env.PAYMENT_PROVIDER?.trim().toLowerCase() || '') as PaymentProviderName;

  if (stripeKey && (!requested || requested === 'stripe')) {
    return {
      provider: 'stripe',
      configured: true,
      webhookConfigured: Boolean(stripeWebhook),
    };
  }
  return {
    provider: 'unconfigured',
    configured: false,
    webhookConfigured: Boolean(stripeWebhook),
  };
}

export function verifyStripeWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  webhookSecret: string,
  toleranceSeconds = 300
): { valid: boolean; reason?: string } {
  if (!signatureHeader || !webhookSecret) {
    return { valid: false, reason: 'Missing Stripe signature header or webhook secret.' };
  }

  const parts = signatureHeader.split(',').map((p) => p.trim());
  let timestampStr = '';
  const v1Signatures: string[] = [];

  for (const part of parts) {
    const [k, v] = part.split('=');
    if (k === 't' && v) timestampStr = v;
    if (k === 'v1' && v) v1Signatures.push(v);
  }

  if (!timestampStr || v1Signatures.length === 0) {
    return { valid: false, reason: 'Malformed stripe-signature header.' };
  }

  const timestamp = Number(timestampStr);
  if (!Number.isFinite(timestamp)) {
    return { valid: false, reason: 'Invalid webhook timestamp.' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - timestamp) > toleranceSeconds) {
    return { valid: false, reason: 'Webhook timestamp outside replay tolerance window.' };
  }

  const signedPayload = `${timestampStr}.${rawBody.toString('utf8')}`;
  const expectedSig = crypto
    .createHmac('sha256', webhookSecret)
    .update(signedPayload)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedSig, 'hex');
  const matched = v1Signatures.some((sig) => {
    try {
      const sigBuf = Buffer.from(sig, 'hex');
      return sigBuf.length === expectedBuf.length && crypto.timingSafeEqual(sigBuf, expectedBuf);
    } catch {
      return false;
    }
  });

  return matched ? { valid: true } : { valid: false, reason: 'HMAC signature mismatch.' };
}

async function appendPaymentAudit(entry: Omit<PaymentAuditLogRecord, 'id' | 'timestamp'>): Promise<void> {
  const record: PaymentAuditLogRecord = {
    ...entry,
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  };

  const client = getSupabaseAdminClient();
  if (client) {
    await client.from('payment_audit_logs').insert({
      id: record.id,
      payment_id: record.paymentId || null,
      invoice_id: record.invoiceId,
      action: record.action,
      provider: record.provider,
      amount_usd: record.amountUsd,
      currency: record.currency,
      details: record.details,
      created_at: record.timestamp,
    });
    return;
  }

  const s = store.getState();
  s.paymentAuditLogs.unshift(record);
  if (s.paymentAuditLogs.length > 500) s.paymentAuditLogs.length = 500;
  store.save();
}

export async function createPaymentCheckoutSession(params: {
  invoice: InvoiceRecord;
  shipment: ShipmentRecord | undefined;
  originUrl: string;
  idempotencyKey?: string;
}): Promise<{
  ok: boolean;
  statusCode: number;
  checkoutUrl?: string;
  sessionId?: string;
  payment?: PaymentRecord;
  error?: string;
}> {
  const cfg = getPaymentProviderConfig();
  if (!cfg.configured || cfg.provider !== 'stripe') {
    return {
      ok: false,
      statusCode: 503,
      error:
        'Online payment gateway is not configured on this server (STRIPE_SECRET_KEY missing). Configure Stripe credentials or contact NINECARGO billing for corporate wire settlement.',
    };
  }

  if (params.invoice.status === 'paid') {
    return {
      ok: false,
      statusCode: 400,
      error: 'Invoice is already settled.',
    };
  }

  const client = getSupabaseAdminClient();
  if (params.idempotencyKey) {
    if (client) {
      const { data: existingRow } = await client
        .from('payments')
        .select('*')
        .eq('invoice_id', params.invoice.id)
        .eq('idempotency_key', params.idempotencyKey)
        .maybeSingle();
      if (existingRow?.checkout_session_id) {
        return {
          ok: true,
          statusCode: 200,
          sessionId: String(existingRow.checkout_session_id),
          payment: {
            id: String(existingRow.id),
            invoiceId: String(existingRow.invoice_id),
            shipmentId: String(existingRow.shipment_id),
            customerId: String(existingRow.customer_id),
            provider: existingRow.provider as PaymentRecord['provider'],
            checkoutSessionId: String(existingRow.checkout_session_id),
            amountUsd: Number(existingRow.amount_usd),
            currency: String(existingRow.currency),
            status: existingRow.status as PaymentRecord['status'],
            idempotencyKey: params.idempotencyKey,
            createdAt: String(existingRow.created_at),
          },
        };
      }
    } else {
      const s = store.getState();
      const existing = s.payments.find(
        (p) => p.invoiceId === params.invoice.id && p.idempotencyKey === params.idempotencyKey
      );
      if (existing && existing.checkoutSessionId) {
        return {
          ok: true,
          statusCode: 200,
          sessionId: existing.checkoutSessionId,
          payment: existing,
        };
      }
    }
  }

  const stripeKey = process.env.STRIPE_SECRET_KEY!.trim();
  const currency = (params.invoice.currency || params.shipment?.currency || 'USD').toLowerCase();
  const unitAmountCents = Math.round(params.invoice.amountUsd * 100);
  const paymentId = crypto.randomUUID();

  const form = new URLSearchParams();
  form.set('mode', 'payment');
  form.set('success_url', `${params.originUrl}/?payment=success&invoice=${encodeURIComponent(params.invoice.id)}`);
  form.set('cancel_url', `${params.originUrl}/?payment=cancelled&invoice=${encodeURIComponent(params.invoice.id)}`);
  form.set('customer_email', params.invoice.customerEmail);
  form.set('client_reference_id', params.invoice.id);
  form.set('line_items[0][quantity]', '1');
  form.set('line_items[0][price_data][currency]', currency);
  form.set('line_items[0][price_data][unit_amount]', String(unitAmountCents));
  form.set(
    'line_items[0][price_data][product_data][name]',
    `NINECARGO Shipment ${params.invoice.trackingNumber} (${params.invoice.invoiceNumber})`
  );
  form.set('metadata[invoice_id]', params.invoice.id);
  form.set('metadata[shipment_id]', params.invoice.shipmentId);
  form.set('metadata[tracking_number]', params.invoice.trackingNumber);
  form.set('metadata[payment_id]', paymentId);

  const headers: Record<string, string> = {
    Authorization: `Bearer ${stripeKey}`,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (params.idempotencyKey) {
    headers['Idempotency-Key'] = params.idempotencyKey;
  }

  const resp = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers,
    body: form.toString(),
  });
  const body = (await resp.json().catch(() => ({}))) as {
    id?: string;
    url?: string;
    error?: { message?: string };
  };

  if (!resp.ok || !body.id || !body.url) {
    await appendPaymentAudit({
      paymentId,
      invoiceId: params.invoice.id,
      action: 'CHECKOUT_SESSION_FAILED',
      provider: 'stripe',
      amountUsd: params.invoice.amountUsd,
      currency: currency.toUpperCase(),
      details: body.error?.message || `Stripe returned HTTP ${resp.status}`,
    });
    return {
      ok: false,
      statusCode: 502,
      error: body.error?.message || 'Unable to initialize Stripe Checkout session.',
    };
  }

  const nowIso = new Date().toISOString();
  const paymentRecord: PaymentRecord = {
    id: paymentId,
    invoiceId: params.invoice.id,
    shipmentId: params.invoice.shipmentId,
    customerId: params.invoice.customerId,
    provider: 'stripe',
    checkoutSessionId: body.id,
    amountUsd: params.invoice.amountUsd,
    currency: currency.toUpperCase(),
    status: 'pending',
    idempotencyKey: params.idempotencyKey,
    createdAt: nowIso,
  };

  params.invoice.status = 'pending';
  params.invoice.checkoutSessionId = body.id;
  params.invoice.paymentId = paymentId;
  params.invoice.paymentMode = 'Stripe Checkout Pending';
  if (params.shipment) {
    params.shipment.paymentStatus = 'pending';
  }

  if (client) {
    await client.from('payments').insert({
      id: paymentRecord.id,
      invoice_id: paymentRecord.invoiceId,
      shipment_id: paymentRecord.shipmentId,
      customer_id: paymentRecord.customerId,
      provider: 'stripe',
      checkout_session_id: body.id,
      amount_usd: paymentRecord.amountUsd,
      currency: paymentRecord.currency,
      status: 'pending',
      idempotency_key: params.idempotencyKey || null,
    });
    await client
      .from('invoices')
      .update({
        status: 'pending',
        checkout_session_id: body.id,
        payment_id: paymentId,
        payment_mode: params.invoice.paymentMode,
      })
      .eq('id', params.invoice.id);
    if (params.shipment) {
      await client.from('shipments').update({ payment_status: 'pending' }).eq('id', params.shipment.id);
    }
  } else {
    const s = store.getState();
    s.payments.unshift(paymentRecord);
    store.save();
  }

  await appendPaymentAudit({
    paymentId,
    invoiceId: params.invoice.id,
    action: 'CHECKOUT_SESSION_CREATED',
    provider: 'stripe',
    amountUsd: params.invoice.amountUsd,
    currency: currency.toUpperCase(),
    details: `Stripe Checkout session ${body.id} initialized; awaiting webhook verification.`,
  });

  return {
    ok: true,
    statusCode: 200,
    checkoutUrl: body.url,
    sessionId: body.id,
    payment: paymentRecord,
  };
}

export async function processVerifiedPaymentWebhook(params: {
  provider: string;
  rawBody: Buffer;
  signatureHeader: string | undefined;
}): Promise<{
  ok: boolean;
  statusCode: number;
  message: string;
  duplicate?: boolean;
  invoice?: InvoiceRecord;
}> {
  if (params.provider !== 'stripe') {
    return { ok: false, statusCode: 400, message: `Unsupported webhook provider: ${params.provider}` };
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!webhookSecret) {
    return {
      ok: false,
      statusCode: 503,
      message: 'STRIPE_WEBHOOK_SECRET is not configured on the server.',
    };
  }

  const verification = verifyStripeWebhookSignature(params.rawBody, params.signatureHeader, webhookSecret);
  if (!verification.valid) {
    return {
      ok: false,
      statusCode: 401,
      message: verification.reason || 'Webhook signature verification failed.',
    };
  }

  let event: {
    id?: string;
    type?: string;
    data?: {
      object?: {
        id?: string;
        payment_intent?: string;
        client_reference_id?: string;
        amount_total?: number;
        amount_received?: number;
        amount?: number;
        currency?: string;
        payment_status?: string;
        metadata?: Record<string, string>;
        last_payment_error?: { message?: string };
      };
    };
  };

  try {
    event = JSON.parse(params.rawBody.toString('utf8'));
  } catch {
    return { ok: false, statusCode: 400, message: 'Invalid webhook JSON payload.' };
  }

  if (!event.id || !event.type || !event.data?.object) {
    return { ok: false, statusCode: 400, message: 'Incomplete webhook event structure.' };
  }

  const client = getSupabaseAdminClient();
  if (client) {
    const { data: existingEvent } = await client
      .from('payment_webhook_events')
      .select('event_id')
      .eq('event_id', event.id)
      .maybeSingle();
    if (existingEvent) {
      return { ok: true, statusCode: 200, duplicate: true, message: 'Webhook event already processed.' };
    }
  } else {
    const s = store.getState();
    const alreadyProcessed = s.paymentWebhookEvents.find((w) => w.eventId === event.id);
    if (alreadyProcessed) {
      return { ok: true, statusCode: 200, duplicate: true, message: 'Webhook event already processed.' };
    }
  }

  const obj = event.data.object;
  const invoiceId = obj.metadata?.invoice_id || obj.client_reference_id;
  let invoice: InvoiceRecord | null = null;
  if (client) {
    if (invoiceId) {
      invoice = await getInvoiceByIdRepo(invoiceId);
    }
    if (!invoice && obj.id) {
      const { data: bySession } = await client
        .from('invoices')
        .select('id')
        .eq('checkout_session_id', obj.id)
        .maybeSingle();
      if (bySession?.id) {
        invoice = await getInvoiceByIdRepo(String(bySession.id));
      }
    }
  } else {
    const s = store.getState();
    invoice =
      s.invoices.find(
        (inv) => inv.id === invoiceId || (obj.id && inv.checkoutSessionId === obj.id)
      ) || null;
  }

  if (!invoice) {
    if (client) {
      await client.from('payment_webhook_events').insert({
        event_id: event.id,
        provider: 'stripe',
        event_type: event.type,
        status: 'ignored',
        processed_at: new Date().toISOString(),
      });
    } else {
      const s = store.getState();
      s.paymentWebhookEvents.push({
        eventId: event.id,
        provider: 'stripe',
        eventType: event.type,
        status: 'ignored',
        processedAt: new Date().toISOString(),
      });
      store.save();
    }
    return { ok: true, statusCode: 200, message: 'Webhook acknowledged; no matching invoice.' };
  }

  const nowIso = new Date().toISOString();
  const shipment = client
    ? (await findShipmentByIdRepo(invoice.shipmentId)).shipment
    : store.getState().shipments.find((sh) => sh.id === invoice!.shipmentId) || null;
  const expectedCents = Math.round(invoice.amountUsd * 100);
  const expectedCurrency = (invoice.currency || shipment?.currency || 'USD').toLowerCase();
  const paidCents = obj.amount_total ?? obj.amount_received ?? obj.amount ?? 0;
  const paidCurrency = (obj.currency || expectedCurrency).toLowerCase();

  let webhookOutcome: 'processed' | 'failed' | 'ignored' = 'processed';

  if (event.type === 'checkout.session.completed' || event.type === 'payment_intent.succeeded') {
    if (event.type === 'checkout.session.completed' && obj.payment_status && obj.payment_status !== 'paid') {
      webhookOutcome = 'ignored';
    } else if (Math.abs(paidCents - expectedCents) > 1 || paidCurrency !== expectedCurrency) {
      webhookOutcome = 'failed';
      invoice.status = 'failed';
      if (shipment) shipment.paymentStatus = 'failed';
      await appendPaymentAudit({
        paymentId: invoice.paymentId,
        invoiceId: invoice.id,
        action: 'WEBHOOK_AMOUNT_CURRENCY_MISMATCH',
        provider: 'stripe',
        amountUsd: invoice.amountUsd,
        currency: expectedCurrency.toUpperCase(),
        details: `Expected ${expectedCents} ${expectedCurrency}, got ${paidCents} ${paidCurrency} (${event.id}).`,
      });
      if (client) {
        await client.from('payment_webhook_events').insert({
          event_id: event.id,
          provider: 'stripe',
          event_type: event.type,
          status: 'failed',
          processed_at: nowIso,
        });
        await client.from('invoices').update({ status: 'failed' }).eq('id', invoice.id);
        if (shipment) {
          await client.from('shipments').update({ payment_status: 'failed' }).eq('id', shipment.id);
        }
      } else {
        const s = store.getState();
        s.paymentWebhookEvents.push({
          eventId: event.id,
          provider: 'stripe',
          eventType: event.type,
          status: 'failed',
          processedAt: nowIso,
        });
        store.save();
      }
      return {
        ok: false,
        statusCode: 400,
        message: 'Payment amount or currency mismatch detected during webhook verification.',
      };
    } else {
      invoice.status = 'paid';
      invoice.paidAt = nowIso;
      invoice.paymentMode = 'Stripe Verified Checkout';

      if (client) {
        if (obj.id) {
          await client
            .from('payments')
            .update({
              status: 'succeeded',
              paid_at: nowIso,
              provider_payment_id: obj.payment_intent || obj.id,
            })
            .eq('checkout_session_id', obj.id);
        } else {
          await client
            .from('payments')
            .update({
              status: 'succeeded',
              paid_at: nowIso,
              provider_payment_id: obj.payment_intent || obj.id || null,
            })
            .eq('invoice_id', invoice.id);
        }

        if (shipment) {
          await client
            .from('shipments')
            .update({ payment_status: 'paid', updated_at: nowIso })
            .eq('id', shipment.id);
          await client.from('tracking_events').insert({
            shipment_id: shipment.id,
            tracking_number: shipment.trackingNumber,
            status: 'Payment Confirmed',
            location: `${shipment.senderCity}, ${shipment.senderCountry}`,
            facility_code: shipment.originFacilityCode,
            scan_method: 'System Event',
            occurred_at: nowIso,
            notes: `Payment verified via Stripe webhook (${event.id}) for invoice ${invoice.invoiceNumber}.`,
            public_visible: true,
            handler: 'Billing Verification Engine',
            operator_role: 'system',
          });
        }
      } else {
        const s = store.getState();
        const paymentRec = s.payments.find(
          (p) => p.invoiceId === invoice!.id || p.checkoutSessionId === obj.id
        );
        if (paymentRec) {
          paymentRec.status = 'succeeded';
          paymentRec.paidAt = nowIso;
          paymentRec.providerPaymentId = obj.payment_intent || obj.id;
        }

        if (shipment) {
          shipment.paymentStatus = 'paid';
          shipment.updatedAt = nowIso;
          shipment.events.push({
            id: `ev_${crypto.randomUUID().slice(0, 8)}`,
            shipmentId: shipment.id,
            trackingNumber: shipment.trackingNumber,
            status: 'Payment Confirmed',
            location: `${shipment.senderCity}, ${shipment.senderCountry}`,
            facilityCode: shipment.originFacilityCode,
            scanMethod: 'System Event',
            timestamp: nowIso,
            notes: `Payment verified via Stripe webhook (${event.id}) for invoice ${invoice.invoiceNumber}.`,
            handler: 'Billing Verification Engine',
            operatorRole: 'system',
          });
        }
      }

      await appendPaymentAudit({
        paymentId: invoice.paymentId,
        invoiceId: invoice.id,
        action: 'PAYMENT_VERIFIED_PAID',
        provider: 'stripe',
        amountUsd: invoice.amountUsd,
        currency: expectedCurrency.toUpperCase(),
        details: `Verified via ${event.type} (${event.id}).`,
      });
    }
  } else if (event.type === 'payment_intent.payment_failed') {
    invoice.status = 'failed';
    invoice.paymentMode = 'Payment Failed';
    if (client) {
      await client
        .from('payments')
        .update({
          status: 'failed',
          failure_reason: obj.last_payment_error?.message || 'Payment declined',
        })
        .eq('invoice_id', invoice.id);
      if (shipment) {
        await client.from('shipments').update({ payment_status: 'failed' }).eq('id', shipment.id);
      }
    } else {
      const s = store.getState();
      if (shipment) shipment.paymentStatus = 'failed';
      const paymentRec = s.payments.find((p) => p.invoiceId === invoice!.id);
      if (paymentRec) {
        paymentRec.status = 'failed';
        paymentRec.failureReason = obj.last_payment_error?.message || 'Payment declined';
      }
    }
    await appendPaymentAudit({
      paymentId: invoice.paymentId,
      invoiceId: invoice.id,
      action: 'PAYMENT_FAILED',
      provider: 'stripe',
      amountUsd: invoice.amountUsd,
      currency: expectedCurrency.toUpperCase(),
      details: obj.last_payment_error?.message || 'Payment failed notification received.',
    });
  } else if (event.type === 'charge.refunded') {
    invoice.status = 'refunded';
    invoice.paymentMode = 'Refunded via Stripe';
    if (client) {
      await client.from('payments').update({ status: 'refunded' }).eq('invoice_id', invoice.id);
      if (shipment) {
        await client.from('shipments').update({ payment_status: 'refunded' }).eq('id', shipment.id);
      }
    } else {
      const s = store.getState();
      if (shipment) shipment.paymentStatus = 'refunded';
      const paymentRec = s.payments.find((p) => p.invoiceId === invoice!.id);
      if (paymentRec) paymentRec.status = 'refunded';
    }
    await appendPaymentAudit({
      paymentId: invoice.paymentId,
      invoiceId: invoice.id,
      action: 'PAYMENT_REFUNDED',
      provider: 'stripe',
      amountUsd: invoice.amountUsd,
      currency: expectedCurrency.toUpperCase(),
      details: `Refund confirmed via webhook (${event.id}).`,
    });
  } else {
    webhookOutcome = 'ignored';
  }

  if (client) {
    await client.from('payment_webhook_events').insert({
      event_id: event.id,
      provider: 'stripe',
      event_type: event.type,
      status: webhookOutcome,
      processed_at: nowIso,
    });
    await client
      .from('invoices')
      .update({
        status: invoice.status,
        paid_at: invoice.paidAt || null,
        payment_mode: invoice.paymentMode,
      })
      .eq('id', invoice.id);
  } else {
    const s = store.getState();
    s.paymentWebhookEvents.push({
      eventId: event.id,
      provider: 'stripe',
      eventType: event.type,
      status: webhookOutcome,
      processedAt: nowIso,
    });
    store.save();
  }

  return {
    ok: true,
    statusCode: 200,
    message: `Processed ${event.type} for invoice ${invoice.invoiceNumber}.`,
    invoice,
  };
}

export async function recordOfflineSettlement(params: {
  invoice: InvoiceRecord;
  settlementMethod: 'wire' | 'net30';
  reference: string;
  actorId: string;
  actorEmail: string;
}): Promise<{ ok: boolean; error?: string; invoice: InvoiceRecord }> {
  const ref = params.reference.trim();
  if (ref.length < 4) {
    return {
      ok: false,
      error: 'A valid bank wire or corporate Net-30 reference number is required.',
      invoice: params.invoice,
    };
  }
  const nowIso = new Date().toISOString();
  const paymentId = crypto.randomUUID();
  const paymentRecord: PaymentRecord = {
    id: paymentId,
    invoiceId: params.invoice.id,
    shipmentId: params.invoice.shipmentId,
    customerId: params.invoice.customerId,
    provider: params.settlementMethod,
    providerPaymentId: ref,
    amountUsd: params.invoice.amountUsd,
    currency: params.invoice.currency || 'USD',
    status: 'succeeded',
    createdAt: nowIso,
    paidAt: nowIso,
  };

  params.invoice.status = 'paid';
  params.invoice.paidAt = nowIso;
  params.invoice.paymentId = paymentId;
  params.invoice.paymentMode =
    params.settlementMethod === 'wire'
      ? `Bank Wire Verified (${ref})`
      : `Corporate Net-30 (${ref})`;

  const client = getSupabaseAdminClient();
  if (client) {
    await client.from('payments').insert({
      id: paymentRecord.id,
      invoice_id: paymentRecord.invoiceId,
      shipment_id: paymentRecord.shipmentId,
      customer_id: paymentRecord.customerId,
      provider: paymentRecord.provider,
      provider_payment_id: ref,
      amount_usd: paymentRecord.amountUsd,
      currency: paymentRecord.currency,
      status: 'succeeded',
      created_at: nowIso,
      paid_at: nowIso,
    });
    await client
      .from('invoices')
      .update({
        status: 'paid',
        paid_at: nowIso,
        payment_id: paymentId,
        payment_mode: params.invoice.paymentMode,
      })
      .eq('id', params.invoice.id);

    const { shipment } = await findShipmentByIdRepo(params.invoice.shipmentId);
    if (shipment) {
      await client
        .from('shipments')
        .update({ payment_status: 'paid', updated_at: nowIso })
        .eq('id', shipment.id);
      await client.from('tracking_events').insert({
        shipment_id: shipment.id,
        tracking_number: shipment.trackingNumber,
        status: 'Payment Confirmed',
        location: `${shipment.senderCity}, ${shipment.senderCountry}`,
        facility_code: shipment.originFacilityCode,
        scan_method: 'System Event',
        occurred_at: nowIso,
        notes: `Finance offline settlement verified (${params.invoice.paymentMode}) by ${params.actorEmail}.`,
        public_visible: true,
        handler: 'Finance Reconciliation',
        staff_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.actorId)
          ? params.actorId
          : null,
        operator_role: 'finance_officer',
      });
    }
  } else {
    const s = store.getState();
    s.payments.unshift(paymentRecord);
    const shipment = s.shipments.find((sh) => sh.id === params.invoice.shipmentId);
    if (shipment) {
      shipment.paymentStatus = 'paid';
      shipment.updatedAt = nowIso;
      shipment.events.push({
        id: `ev_${crypto.randomUUID().slice(0, 8)}`,
        shipmentId: shipment.id,
        trackingNumber: shipment.trackingNumber,
        status: 'Payment Confirmed',
        location: `${shipment.senderCity}, ${shipment.senderCountry}`,
        facilityCode: shipment.originFacilityCode,
        scanMethod: 'System Event',
        timestamp: nowIso,
        notes: `Finance offline settlement verified (${params.invoice.paymentMode}) by ${params.actorEmail}.`,
        handler: 'Finance Reconciliation',
        staffId: params.actorId,
        operatorRole: 'finance_officer',
      });
    }
    store.save();
  }

  await appendPaymentAudit({
    paymentId,
    invoiceId: params.invoice.id,
    action: 'OFFLINE_SETTLEMENT_VERIFIED',
    provider: params.settlementMethod,
    amountUsd: params.invoice.amountUsd,
    currency: params.invoice.currency || 'USD',
    details: `Settled by ${params.actorEmail} with reference ${ref}.`,
  });

  return { ok: true, invoice: params.invoice };
}
