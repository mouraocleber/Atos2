import api from './api';

export type PlanTier = 'FREE' | 'PRO' | 'BUSINESS';
export type BillingCycle = 'MONTHLY' | 'ANNUAL';
export type SubscriptionPaymentMethod = 'PIX' | 'CARD' | 'SOLANA_USDC';

export interface PlanDefinition {
  name: PlanTier;
  label: string;
  priceMonthly: number;
  priceAnnual: number;
  audioMinutesLimit: number;
  audioSecondsLimit: number;
  menuMaxItems: number | null;
  allowBulkImport: boolean;
  allowKeywords: boolean;
  deviceLimit: number | null;
}

export const PLAN_CATALOG: Record<PlanTier, PlanDefinition> = {
  FREE: {
    name: 'FREE',
    label: 'Gratuito',
    priceMonthly: 0,
    priceAnnual: 0,
    audioMinutesLimit: 15,
    audioSecondsLimit: 900,
    menuMaxItems: 0,
    allowBulkImport: false,
    allowKeywords: false,
    deviceLimit: null,
  },
  PRO: {
    name: 'PRO',
    label: 'PRO',
    priceMonthly: 59.9,
    priceAnnual: 599.0,
    audioMinutesLimit: 180,
    audioSecondsLimit: 10800,
    menuMaxItems: 100,
    allowBulkImport: false,
    allowKeywords: true,
    deviceLimit: null,
  },
  BUSINESS: {
    name: 'BUSINESS',
    label: 'BUSINESS',
    priceMonthly: 99.9,
    priceAnnual: 999.0,
    audioMinutesLimit: 600,
    audioSecondsLimit: 36000,
    menuMaxItems: null,
    allowBulkImport: true,
    allowKeywords: true,
    deviceLimit: null,
  },
};

export interface SubscriptionStatusResponse {
  plan: PlanTier;
  planExpiresAt: string | null;
  audioSecondsUsed: number;
  audioSecondsLimit: number;
  audioSecondsRemaining: number;
  audioMinutesUsed: number;
  audioMinutesLimit: number;
  audioMinutesRemaining: number;
  audioQuotaResetAt: string | null;
  menuItemsCount: number;
  menuMaxItems: number | null;
  allowBulkImport: boolean;
  allowKeywords: boolean;
  recentOrders?: Array<{
    id: string;
    plan: PlanTier;
    billing_cycle: BillingCycle;
    payment_method: SubscriptionPaymentMethod;
    amount_brl: string;
    amount_usdc?: string | null;
    status: 'PENDING' | 'PAID' | 'EXPIRED' | 'FAILED';
    paid_at?: string | null;
    created_at: string;
  }>;
}

export interface SubscriptionCheckoutResponse {
  orderId: string;
  plan: PlanTier;
  billingCycle: BillingCycle;
  paymentMethod: SubscriptionPaymentMethod;
  amountBrl: number;
  amountUsdc?: number;
  usdRate?: number;
  referenceKey?: string;
  walletAddress?: string;
  solanaUri?: string;
  sessionId?: string;
  sessionUrl?: string;
  pix?: {
    id: string | number;
    status: string;
    qr_code?: string;
    qr_code_base64?: string;
    ticket_url?: string;
  };
}

export async function getSubscriptionStatus(): Promise<SubscriptionStatusResponse> {
  const res = await api.get('/subscriptions/status');
  return res.data.data;
}

export async function createSubscriptionCheckout(params: {
  plan: 'PRO' | 'BUSINESS';
  billingCycle: BillingCycle;
  paymentMethod: SubscriptionPaymentMethod;
}): Promise<SubscriptionCheckoutResponse> {
  const res = await api.post('/subscriptions/checkout', params);
  return res.data.data;
}

export async function verifySubscriptionOrder(orderId: string): Promise<{
  paid: boolean;
  status: string;
  txHash?: string;
  quota?: SubscriptionStatusResponse;
}> {
  const res = await api.get(`/subscriptions/verify/${encodeURIComponent(orderId)}`);
  return res.data.data;
}

export async function reportAudioTranslationUsage(seconds: number): Promise<SubscriptionStatusResponse & { allowed: boolean }> {
  const res = await api.post('/subscriptions/usage/audio', { seconds: Math.max(1, Math.round(seconds)) });
  return res.data.data;
}

export function getPlanLimits(plan?: string) {
  const normalized = String(plan || 'FREE').toUpperCase();
  if (normalized === 'ENTERPRISE' || normalized === 'BUSINESS') return PLAN_CATALOG.BUSINESS;
  if (normalized === 'PRO') return PLAN_CATALOG.PRO;
  return PLAN_CATALOG.FREE;
}
