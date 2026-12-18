/**
 * Privacy of places in grants (master plan §10). A credential is readable by every site it is
 * shown to, so a precise circle (or a small polygon) around someone's home tells those sites where
 * they live. These helpers find such areas and offer coarser circles that still contain the original.
 */

const COARSE_DECIMALS = 2;          // 0.01° ≈ 1.1 km of latitude
const PRECISE_RADIUS_M = 1000;
const EARTH_RADIUS_M = 6371008.8;

function decimals(value) {
  const text = String(value);
  if (/e/i.test(text)) return 20;
  return (text.split('.')[1] || '').length;
}

function distanceM(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad; const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

const isArea = a => a && typeof a === 'object' && Number.isFinite(a.lat) && Number.isFinite(a.lon) && Number.isFinite(a.radius_m);
const isPoint = p => p && typeof p === 'object' && Number.isFinite(p.lat) && Number.isFinite(p.lon);
const isPolygon = a => a && typeof a === 'object' && Array.isArray(a.polygon) && a.polygon.length > 0 && a.polygon.every(isPoint);
/** The polygon's corners' mean, and the farthest corner from it (in meters). */
function polygonCircle(area) {
  const n = area.polygon.length;
  const center = { lat: area.polygon.reduce((s, p) => s + p.lat, 0) / n, lon: area.polygon.reduce((s, p) => s + p.lon, 0) / n };
  return { ...center, radius_m: Math.max(...area.polygon.map(p => distanceM(center, p))) };
}

/**
 * True when an area pinpoints a place: a circle under 1 km across or centered more precisely
 * than ~100 m, or a polygon whose corners all lie within 1 km of their middle.
 */
export function isPreciseArea(area) {
  if (isPolygon(area)) return polygonCircle(area).radius_m < PRECISE_RADIUS_M;
  return isArea(area) && (area.radius_m < PRECISE_RADIUS_M || decimals(area.lat) > COARSE_DECIMALS + 1 || decimals(area.lon) > COARSE_DECIMALS + 1);
}

/** Every precise area in a grant list, as { grant, area } index pairs. */
export function preciseAreas(grants) {
  const found = [];
  if (!Array.isArray(grants)) return found;
  grants.forEach((grant, g) => (Array.isArray(grant?.where?.areas) ? grant.where.areas : []).forEach((area, a) => { if (isPreciseArea(area)) found.push({ grant: g, area: a }); }));
  return found;
}

/**
 * A coarser area that still contains the original circle: center rounded to 0.01°, radius
 * grown by the distance the center moved, rounded up to 100 m, and at least 1 km. A small polygon
 * becomes such a circle around all its corners.
 */
export function coarsenArea(area) {
  if (isPolygon(area)) return coarsenArea(polygonCircle(area));
  if (!isArea(area)) return area;
  const round = v => Number(v.toFixed(COARSE_DECIMALS));
  const center = { lat: round(area.lat), lon: round(area.lon) };
  const radius = Math.max(PRECISE_RADIUS_M, Math.ceil((area.radius_m + distanceM(area, center)) / 100) * 100);
  return { ...area, ...center, radius_m: radius };
}

/** A copy of the grants with every precise area coarsened. */
export function coarsenGrants(grants) {
  if (!Array.isArray(grants)) return grants;
  return grants.map(grant => {
    if (!Array.isArray(grant?.where?.areas)) return grant;
    return { ...grant, where: { ...grant.where, areas: grant.where.areas.map(a => isPreciseArea(a) ? coarsenArea(a) : a) } };
  });
}

/** The warning shown next to precise areas. */
export const PRECISE_AREA_WARNING = 'This credential pinpoints a place: every site it is shown to can read the area, so a small one around a home or office reveals where that is. Coarser areas (about 1 km or more) still keep the device near the place.';
