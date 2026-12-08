export const PRICING_TIERS = ['standard', 'enterprise', 'legacy'] as const;

export type PricingTier = (typeof PRICING_TIERS)[number];

export interface CheckoutInput {
  readonly subtotal: number;
  readonly tier: PricingTier;
  readonly tenant: string | undefined;
  readonly legacyCheckout: boolean;
  readonly expressShipping: boolean;
  readonly couponCode: string | undefined;
}

export interface CheckoutQuote {
  readonly total: number;
  readonly shipping: number;
  readonly appliedRule: string;
  readonly effectiveCoupon: string;
}

/**
 * Evaluates a checkout quote across feature-flag, Tenant, pricing-tier,
 * shipping, and coupon fallback branches so coldpath can observe live hits.
 */
export function evaluateCheckout(input: CheckoutInput): CheckoutQuote {
  const shipping = input.expressShipping ? 25 : 0;
  const effectiveCoupon = input.couponCode ?? 'NONE';

  if (input.legacyCheckout) {
    return {
      total: Math.max(0, input.subtotal - 10) + shipping,
      shipping,
      appliedRule: 'legacy-flat-discount',
      effectiveCoupon,
    };
  }

  let discount: number;
  let appliedRule: string;

  switch (input.tier) {
    case 'enterprise': {
      discount = Math.round(input.subtotal * 0.15);
      appliedRule = 'enterprise-tier-15pct';
      break;
    }
    case 'legacy': {
      discount = Math.round(input.subtotal * 0.05);
      appliedRule = 'legacy-tier-5pct';
      break;
    }
    default: {
      discount = 0;
      appliedRule = 'standard-pricing';
      break;
    }
  }

  if (input.tenant === 'acme-corp') {
    discount += 20;
    appliedRule = `${appliedRule}+acme-override`;
  }

  if (effectiveCoupon === 'VIP20' && input.subtotal >= 100) {
    discount += 20;
    appliedRule = `${appliedRule}+vip20`;
  }

  return {
    total: Math.max(0, input.subtotal - discount) + shipping,
    shipping,
    appliedRule,
    effectiveCoupon,
  };
}
