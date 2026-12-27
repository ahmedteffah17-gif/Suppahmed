import Decimal from 'decimal.js';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

/**
 * Converts a major currency value (e.g., 145.50 DZD) to integer minor units (14550 centimes).
 */
export function toMinor(major: number | string, decimalPlaces = 2): number {
  const factor = new Decimal(10).pow(decimalPlaces);
  return new Decimal(major || 0).mul(factor).round().toNumber();
}

/**
 * Converts integer minor units (14550) to major decimal number (145.50).
 */
export function fromMinor(minor: number, decimalPlaces = 2): number {
  const factor = new Decimal(10).pow(decimalPlaces);
  return new Decimal(minor || 0).div(factor).toNumber();
}

export function addMoney(...values: number[]): number {
  return values.reduce((acc, v) => acc + Math.round(v || 0), 0);
}

export function subMoney(a: number, b: number): number {
  return Math.round(a || 0) - Math.round(b || 0);
}

/**
 * Multiplies a quantity (which may be fractional for weighted/volume items) by minor-unit price safely.
 */
export function mulQtyMoney(qty: number, unitMinor: number): number {
  return new Decimal(qty || 0).mul(unitMinor || 0).round().toNumber();
}

/**
 * Calculates percentage of a minor-unit amount safely with half-up rounding.
 */
export function pctOfMoney(amountMinor: number, percent: number): number {
  return new Decimal(amountMinor || 0)
    .mul(percent || 0)
    .div(100)
    .round()
    .toNumber();
}

/**
 * Divides a minor-unit total across a quantity using Decimal precision.
 */
export function divMoneyByQty(totalMinor: number, qty: number): number {
  if (!qty || qty <= 0) return 0;
  return new Decimal(totalMinor || 0).div(qty).round().toNumber();
}

/**
 * Weighted average unit cost (integer minor units).
 */
export function calcWeightedAvgCost(
  existingQty: number,
  existingAvgCostMinor: number,
  incomingQty: number,
  incomingUnitCostMinor: number
): number {
  const safeExistingQty = Math.max(0, existingQty);
  const totalQty = new Decimal(safeExistingQty).plus(incomingQty);
  if (totalQty.lte(0)) return incomingUnitCostMinor;
  const existingVal = new Decimal(safeExistingQty).mul(existingAvgCostMinor);
  const incomingVal = new Decimal(incomingQty).mul(incomingUnitCostMinor);
  return existingVal.plus(incomingVal).div(totalQty).round().toNumber();
}

/**
 * Profit margin % = ((price - cost) / price) * 100
 */
export function calcMarginPercent(priceMinor: number, costMinor: number): number {
  if (priceMinor <= 0) return 0;
  return new Decimal(priceMinor - costMinor)
    .div(priceMinor)
    .mul(100)
    .toDecimalPlaces(2)
    .toNumber();
}

/**
 * Markup % = ((price - cost) / cost) * 100
 */
export function calcMarkupPercent(priceMinor: number, costMinor: number): number {
  if (costMinor <= 0) return 0;
  return new Decimal(priceMinor - costMinor)
    .div(costMinor)
    .mul(100)
    .toDecimalPlaces(2)
    .toNumber();
}

import { formatNumber, toLatinDigits } from './format';

export function formatMoney(
  minor: number,
  currencySymbol = 'د.ج',
  decimalPlaces = 2,
  locale: 'ar' | 'fr' | 'en' = 'ar'
): string {
  const val = fromMinor(minor, decimalPlaces);
  const formatted = formatNumber(val, {
    minDecimals: decimalPlaces,
    maxDecimals: decimalPlaces,
    locale,
  });
  return `${toLatinDigits(formatted)} ${currencySymbol}`;
}
