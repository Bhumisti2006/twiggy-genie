/**
 * Distance and Delivery ETA calculation (M2):
 * Delivery ETA = prep_minutes + travel_minutes(user_location, restaurant_location).
 */

const EARTH_RADIUS_KM = 6371;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((EARTH_RADIUS_KM * c).toFixed(2));
}

export function estimateTravelMinutes(distanceKm: number): number {
  // ~20 km/h urban courier speed (3 min/km) + 3 min pickup/handoff overhead, min 5 min
  return Math.max(5, Math.round(distanceKm * 3 + 3));
}

export function estimateDeliveryEta(
  prepMinutes: number,
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): { distance_km: number; travel_minutes: number; prep_minutes: number; eta_minutes: number } {
  const distance_km = haversineKm(userLat, userLng, restLat, restLng);
  const travel_minutes = estimateTravelMinutes(distance_km);
  return {
    distance_km,
    travel_minutes,
    prep_minutes: prepMinutes,
    eta_minutes: prepMinutes + travel_minutes,
  };
}
