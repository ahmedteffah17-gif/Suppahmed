import { mulQtyMoney, pctOfMoney } from './money';
import type { Customer, CustomerGroup, Product, Promotion } from './types';

export interface PricedLineInput {
  product: Product;
  qty: number;
  manualDiscountMinor?: number;
}

export interface PricedLineResult {
  unitPriceMinor: number;
  baseTotalMinor: number;
  promoDiscountMinor: number;
  appliedPromoId?: string;
  appliedPromoName?: string;
  manualDiscountMinor: number;
  netTotalMinor: number;
}

export function isPromotionEligibleNow(promo: Promotion, nowIso: string): boolean {
  if (!promo.isActive) return false;
  if (promo.maxUsageCount && promo.usageCount >= promo.maxUsageCount) return false;
  return nowIso >= promo.startDate && nowIso <= promo.endDate;
}

/**
 * Determines base unit price considering customer group (wholesale vs retail) and group discount.
 */
export function resolveCustomerUnitPrice(
  product: Product,
  customer?: Customer | null,
  group?: CustomerGroup | null
): number {
  let unitPrice = product.retailPriceMinor;
  if (group?.useWholesalePrice && product.wholesalePriceMinor > 0) {
    unitPrice = product.wholesalePriceMinor;
  }
  if (group && group.discountPercent > 0) {
    const disc = pctOfMoney(unitPrice, group.discountPercent);
    unitPrice = Math.max(product.minAllowedPriceMinor || 0, unitPrice - disc);
  }
  return unitPrice;
}

/**
 * Evaluates all active promotions for a cart line and resolves conflicts deterministically:
 * highest priority wins; ties break by maximum discount for the customer.
 */
export function evaluateLinePromotion(
  input: PricedLineInput,
  promotions: Promotion[],
  nowIso: string,
  customer?: Customer | null,
  group?: CustomerGroup | null
): PricedLineResult {
  const unitPriceMinor = resolveCustomerUnitPrice(input.product, customer, group);
  const baseTotalMinor = mulQtyMoney(input.qty, unitPriceMinor);

  const candidates = promotions
    .filter((p) => isPromotionEligibleNow(p, nowIso))
    .filter((p) => {
      if (p.type === 'min_purchase') return false;
      const productMatch =
        p.eligibleProductIds.length === 0 || p.eligibleProductIds.includes(input.product.id);
      const categoryMatch =
        p.eligibleCategoryIds.length === 0 ||
        p.eligibleCategoryIds.includes(input.product.categoryId);
      const qtyMatch = input.qty >= (p.minQty || 1);
      return productMatch && categoryMatch && qtyMatch;
    })
    .map((promo) => {
      let discount = 0;
      if (promo.type === 'percentage' && promo.discountPercent) {
        discount = pctOfMoney(baseTotalMinor, promo.discountPercent);
      } else if (promo.type === 'fixed' && promo.discountFixedMinor) {
        discount = Math.min(baseTotalMinor, mulQtyMoney(input.qty, promo.discountFixedMinor));
      } else if (promo.type === 'bogo') {
        const freeUnits = Math.floor(input.qty / 2);
        discount = mulQtyMoney(freeUnits, unitPriceMinor);
      } else if (promo.type === 'buy_x_get_y' && promo.buyQty && promo.getQty) {
        const cycle = promo.buyQty + promo.getQty;
        const freeSets = Math.floor(input.qty / cycle);
        const freeUnits = freeSets * promo.getQty;
        discount = mulQtyMoney(freeUnits, unitPriceMinor);
      } else if (promo.type === 'quantity_tier' && promo.discountPercent) {
        if (input.qty >= promo.minQty) {
          discount = pctOfMoney(baseTotalMinor, promo.discountPercent);
        }
      } else if (promo.type === 'bundle' && promo.discountFixedMinor) {
        if (input.qty >= (promo.minQty || 2)) {
          discount = Math.min(baseTotalMinor, promo.discountFixedMinor);
        }
      }
      return { promo, discount };
    })
    .filter((x) => x.discount > 0);

  candidates.sort((a, b) => {
    if (b.promo.priority !== a.promo.priority) {
      return b.promo.priority - a.promo.priority;
    }
    return b.discount - a.discount;
  });

  const best = candidates[0];
  const promoDiscountMinor = best ? best.discount : 0;
  const manualDiscountMinor = Math.min(
    Math.max(0, input.manualDiscountMinor || 0),
    Math.max(0, baseTotalMinor - promoDiscountMinor)
  );

  return {
    unitPriceMinor,
    baseTotalMinor,
    promoDiscountMinor,
    appliedPromoId: best?.promo.id,
    appliedPromoName: best?.promo.name,
    manualDiscountMinor,
    netTotalMinor: Math.max(0, baseTotalMinor - promoDiscountMinor - manualDiscountMinor),
  };
}

/**
 * Evaluates cart-level minimum-purchase promotions after line discounts.
 */
export function evaluateCartPromotion(
  cartSubtotalAfterLinesMinor: number,
  promotions: Promotion[],
  nowIso: string
): { promoId?: string; promoName?: string; discountMinor: number } {
  const candidates = promotions
    .filter((p) => isPromotionEligibleNow(p, nowIso) && p.type === 'min_purchase')
    .filter((p) => cartSubtotalAfterLinesMinor >= (p.minPurchaseMinor || 0))
    .map((p) => {
      let disc = 0;
      if (p.discountPercent) {
        disc = pctOfMoney(cartSubtotalAfterLinesMinor, p.discountPercent);
      } else if (p.discountFixedMinor) {
        disc = Math.min(cartSubtotalAfterLinesMinor, p.discountFixedMinor);
      }
      return { p, disc };
    })
    .filter((x) => x.disc > 0)
    .sort((a, b) => b.p.priority - a.p.priority || b.disc - a.disc);

  if (!candidates[0]) return { discountMinor: 0 };
  return {
    promoId: candidates[0].p.id,
    promoName: candidates[0].p.name,
    discountMinor: candidates[0].disc,
  };
}
