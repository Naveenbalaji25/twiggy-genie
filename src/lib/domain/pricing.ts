/**
 * Deterministic delivery ETA, distance, and integer-paise pricing calculator.
 *
 * FEE POLICY (Phase 2C requirement):
 *   Optional delivery, packaging, and GST fees are configurable via environment
 *   variables and DEFAULT TO ZERO (`0`) so official dataset budget tests
 *   (e.g., "a dessert under ₹150") are never broken by invented surcharges.
 *
 * ETA ASSUMPTIONS:
 *   - Distance: Haversine great-circle km between restaurant and user address.
 *   - Urban delivery speed: 15 km/h average (4 minutes per km).
 *   - Pickup/handoff buffer: 5 minutes.
 *   - Travel time: max(5, ceil(distanceKm * 4)) + 5 minutes.
 *   - Multi-item prep time: max(prep_minutes) across items (parallel kitchen prep).
 *   - Total ETA = prepMinutes + travelMinutes.
 */

export const EARTH_RADIUS_KM = 6371;
export const TRAVEL_MINUTES_PER_KM = 4; // 15 km/h average city traffic
export const MIN_DRIVE_MINUTES = 5;
export const PICKUP_BUFFER_MINUTES = 5;

export interface FeeConfig {
  deliveryFeePaise: number;
  packagingFeePaise: number;
  /** GST rate in basis points (100 bps = 1%, 500 bps = 5%). Defaults to 0. */
  gstRateBps: number;
}

export interface PriceBreakdown {
  subtotalPaise: number;
  deliveryFeePaise: number;
  packagingFeePaise: number;
  gstPaise: number;
  totalPaise: number;
  chargesConfig: FeeConfig;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return fallback;
  return parsed;
}

export function getFeeConfig(source: Record<string, string | undefined> = process.env): FeeConfig {
  return {
    deliveryFeePaise: parseNonNegativeInt(source.FEE_DELIVERY_PAISE, 0),
    packagingFeePaise: parseNonNegativeInt(source.FEE_PACKAGING_PAISE, 0),
    gstRateBps: parseNonNegativeInt(source.FEE_GST_BPS, 0),
  };
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
}

export function calculateTravelMinutes(distanceKm: number): number {
  const driveMinutes = Math.max(MIN_DRIVE_MINUTES, Math.ceil(distanceKm * TRAVEL_MINUTES_PER_KM));
  return driveMinutes + PICKUP_BUFFER_MINUTES;
}

export function calculateDeliveryEta(
  prepMinutesList: readonly number[],
  distanceKm: number
): {
  distanceKm: number;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
} {
  const prepMinutes = prepMinutesList.length > 0 ? Math.max(...prepMinutesList) : 0;
  const travelMinutes = calculateTravelMinutes(distanceKm);
  return {
    distanceKm,
    prepMinutes,
    travelMinutes,
    etaMinutes: prepMinutes + travelMinutes,
  };
}

/**
 * Compute exact integer-paise totals. All optional charges default to 0.
 */
export function calculatePriceBreakdown(
  items: readonly { unitPricePaise: number; quantity: number }[],
  config: FeeConfig = getFeeConfig()
): PriceBreakdown {
  let subtotalPaise = 0;
  for (const item of items) {
    if (!Number.isInteger(item.unitPricePaise) || item.unitPricePaise <= 0) {
      throw new Error(`Invalid unitPricePaise: ${item.unitPricePaise}`);
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error(`Invalid quantity: ${item.quantity}`);
    }
    subtotalPaise += item.unitPricePaise * item.quantity;
  }

  const hasItems = items.length > 0;
  const deliveryFeePaise = hasItems ? config.deliveryFeePaise : 0;
  const packagingFeePaise = hasItems ? config.packagingFeePaise : 0;
  const taxableBase = subtotalPaise + packagingFeePaise;
  const gstPaise = hasItems ? Math.round((taxableBase * config.gstRateBps) / 10_000) : 0;
  const totalPaise = subtotalPaise + deliveryFeePaise + packagingFeePaise + gstPaise;

  return {
    subtotalPaise,
    deliveryFeePaise,
    packagingFeePaise,
    gstPaise,
    totalPaise,
    chargesConfig: config,
  };
}
