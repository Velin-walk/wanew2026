import { Trek } from '../types';

export function isCustomTrek(trek: Partial<Trek> | { data?: any; category?: string } | null | undefined): boolean {
  if (!trek) return false;
  const t: any = trek;
  const data = (t.data && typeof t.data === 'object' ? t.data : {}) as any;
  if (
    Boolean(
      t.is_custom_trek ||
      t.isCustomTrek ||
      data.isCustomTrek ||
      data.is_custom_trek ||
      data.departureType === 'custom'
    )
  ) {
    return true;
  }
  const catStr = String(t.category || data.category || t.type_of_trail || '').toLowerCase();
  return catStr.includes('custom');
}

export function isMultiDayTrek(trek: Partial<Trek> | null | undefined): boolean {
  if (!trek) return false;
  const data = (trek.data as any) || {};
  const catStr = String(trek.category || data.category || trek.type_of_trail || '').toLowerCase();
  const daysStr = String(
    trek.days ||
      trek.days_label ||
      (trek as any).expected_duration ||
      data.days ||
      data.overview?.days ||
      data.overview?.expectedDuration ||
      ''
  ).toLowerCase();

  const isOvernight =
    catStr.includes('overnight') ||
    catStr.includes('bus') ||
    daysStr.includes('overnight') ||
    daysStr.includes('1n') ||
    daysStr.includes('2d') ||
    daysStr === '2';

  if (catStr.includes('multi')) return true;
  if (isOvernight) return false;

  if (catStr.includes('trek') && !catStr.includes('day')) return true;
  if (daysStr.includes('trek')) return true;

  if (
    !catStr.includes('day') &&
    !catStr.includes('subs') &&
    !daysStr.includes('day hike') &&
    !daysStr.includes('subs')
  ) {
    const m = daysStr.match(/(\d+)\s*(?:d|day)/i) || daysStr.match(/^(\d+)$/);
    if (m && parseInt(m[1], 10) >= 3) return true;
  }

  return false;
}

export function getWhatsAppPriceEnquiryUrl(trek: Partial<Trek> | null | undefined): string {
  const data = (trek?.data as any) || {};
  const hikeNumber = data.hikeNumber || trek?.hike_number || '';
  const title = data.title || trek?.name || trek?.title || 'Multi-Day Trek';
  const hikeLabel = hikeNumber ? `Hike #${hikeNumber} (${title})` : title;
  const msg = encodeURIComponent(
    `Hi Walk Nepal Walk, I would like to inquire about the price and package details for ${hikeLabel}.`
  );
  return `https://wa.me/9779803568612?text=${msg}`;
}
