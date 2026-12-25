import { db } from './lib/firebase';
import { doc, setDoc, onSnapshot } from 'firebase/firestore';
import {
  RESTRICTED_ADMIN_EMAIL,
  isCurrentDeviceAuthorizedForRestrictedAdmin,
  getCachedHighEntropyModel,
  initDeviceModelDetection,
} from './services/deviceLockService';
import { HISTORICAL_TREKS } from './data/historicalTreks';

if (typeof window !== 'undefined') {
  void initDeviceModelDetection();
}

const FULL_ADMINS_STORAGE_KEY = 'wnw_full_admin_emails';
const COORDINATORS_STORAGE_KEY = 'wnw_coordinator_emails';
const ROLES_DOC_PATH = 'pwa_metrics';
const ROLES_DOC_ID = 'admin_roles';

// Default Full Admin Level emails
export const DEFAULT_FULL_ADMIN_EMAILS: string[] = [
  'velinrai.vr@gmail.com',
  'thingbiraj77@gmail.com',
  'business.seekscape@gmail.com',
  'salinatmg.npl@gmail.com',
  'wanewasalina@gmail.com',
  'sundargurung110@gmail.com',
  'walknepalwalk@gmail.com'
];

// Default Team Coordinator Level emails
export const DEFAULT_COORDINATOR_EMAILS: string[] = [
  'raihochhali@gmail.com',
  'saraswotitamang2004@gmail.com',
  'themusafir29@gmail.com',
  'chiranjibisinghsaud484@gmail.com',
  'sujankhadka6492@gmail.com'
];

export const getFullAdminEmails = (): string[] => {
  try {
    const stored = localStorage.getItem(FULL_ADMINS_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return Array.from(new Set(parsed.map((e) => String(e).toLowerCase().trim()).filter(Boolean)));
      }
    }
  } catch (_) {}
  return [...DEFAULT_FULL_ADMIN_EMAILS];
};

export const getCoordinatorEmails = (): string[] => {
  try {
    const stored = localStorage.getItem(COORDINATORS_STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) {
        return Array.from(new Set(parsed.map((e) => String(e).toLowerCase().trim()).filter(Boolean)));
      }
    }
  } catch (_) {}
  return [...DEFAULT_COORDINATOR_EMAILS];
};

const notifyRolesUpdated = () => {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('wnw-admin-roles-updated'));
  }
};

const syncRolesToRemote = async (fullAdmins: string[], coordinators: string[]) => {
  try {
    const docRef = doc(db, ROLES_DOC_PATH, ROLES_DOC_ID);
    await setDoc(
      docRef,
      {
        fullAdmins,
        coordinators,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[AdminRoles] Failed to sync roles to Firestore:', err);
  }
};

export const saveFullAdminEmails = (emails: string[]): void => {
  const clean = Array.from(new Set(emails.map((e) => String(e).toLowerCase().trim()).filter(Boolean)));
  try {
    localStorage.setItem(FULL_ADMINS_STORAGE_KEY, JSON.stringify(clean));
  } catch (_) {}
  notifyRolesUpdated();
  syncRolesToRemote(clean, getCoordinatorEmails());
};

export const saveCoordinatorEmails = (emails: string[]): void => {
  const clean = Array.from(new Set(emails.map((e) => String(e).toLowerCase().trim()).filter(Boolean)));
  try {
    localStorage.setItem(COORDINATORS_STORAGE_KEY, JSON.stringify(clean));
  } catch (_) {}
  notifyRolesUpdated();
  syncRolesToRemote(getFullAdminEmails(), clean);
};

export const addFullAdminEmail = (email: string): boolean => {
  const normalized = email.toLowerCase().trim();
  if (!normalized || !normalized.includes('@')) return false;
  const currentFull = getFullAdminEmails();
  const newFull = currentFull.includes(normalized) ? currentFull : [...currentFull, normalized];
  const currentCoords = getCoordinatorEmails().filter((e) => e !== normalized);

  try {
    localStorage.setItem(FULL_ADMINS_STORAGE_KEY, JSON.stringify(newFull));
    localStorage.setItem(COORDINATORS_STORAGE_KEY, JSON.stringify(currentCoords));
  } catch (_) {}

  notifyRolesUpdated();
  syncRolesToRemote(newFull, currentCoords);
  return true;
};

export const removeFullAdminEmail = (email: string): boolean => {
  const normalized = email.toLowerCase().trim();
  const newFull = getFullAdminEmails().filter((e) => e !== normalized);
  const currentCoords = getCoordinatorEmails();

  try {
    localStorage.setItem(FULL_ADMINS_STORAGE_KEY, JSON.stringify(newFull));
  } catch (_) {}

  notifyRolesUpdated();
  syncRolesToRemote(newFull, currentCoords);
  return true;
};

export const addCoordinatorEmail = (email: string): boolean => {
  const normalized = email.toLowerCase().trim();
  if (!normalized || !normalized.includes('@')) return false;
  const currentCoords = getCoordinatorEmails();
  const newCoords = currentCoords.includes(normalized) ? currentCoords : [...currentCoords, normalized];
  const newFull = getFullAdminEmails().filter((e) => e !== normalized);

  try {
    localStorage.setItem(COORDINATORS_STORAGE_KEY, JSON.stringify(newCoords));
    localStorage.setItem(FULL_ADMINS_STORAGE_KEY, JSON.stringify(newFull));
  } catch (_) {}

  notifyRolesUpdated();
  syncRolesToRemote(newFull, newCoords);
  return true;
};

export const removeCoordinatorEmail = (email: string): boolean => {
  const normalized = email.toLowerCase().trim();
  const newCoords = getCoordinatorEmails().filter((e) => e !== normalized);
  const currentFull = getFullAdminEmails();

  try {
    localStorage.setItem(COORDINATORS_STORAGE_KEY, JSON.stringify(newCoords));
  } catch (_) {}

  notifyRolesUpdated();
  syncRolesToRemote(currentFull, newCoords);
  return true;
};

export const isFullAdminEmail = (email?: string | null): boolean => {
  if (!email) return false;
  const clean = email.toLowerCase().trim();
  if (!getFullAdminEmails().includes(clean)) return false;
  if (clean === RESTRICTED_ADMIN_EMAIL) {
    return isCurrentDeviceAuthorizedForRestrictedAdmin();
  }
  return true;
};

export const isCoordinatorEmail = (email?: string | null): boolean => {
  if (!email) return false;
  const clean = email.toLowerCase().trim();
  if (clean === RESTRICTED_ADMIN_EMAIL && !isCurrentDeviceAuthorizedForRestrictedAdmin()) {
    return false;
  }
  return getCoordinatorEmails().includes(clean);
};

export const isAdminEmail = (email?: string | null): boolean => {
  if (!email) return false;
  const clean = email.toLowerCase().trim();
  return isFullAdminEmail(clean) || isCoordinatorEmail(clean);
};

// Start Firestore real-time listener for multi-device sync
if (typeof window !== 'undefined') {
  try {
    const docRef = doc(db, ROLES_DOC_PATH, ROLES_DOC_ID);
    onSnapshot(
      docRef,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          if (Array.isArray(data.fullAdmins)) {
            const mergedFull = Array.from(
              new Set([
                ...DEFAULT_FULL_ADMIN_EMAILS,
                ...data.fullAdmins.map((e: any) => String(e).toLowerCase().trim()),
              ])
            ).filter(Boolean);
            localStorage.setItem(FULL_ADMINS_STORAGE_KEY, JSON.stringify(mergedFull));
          }
          if (Array.isArray(data.coordinators)) {
            const cleanCoords = Array.from(
              new Set(data.coordinators.map((e: any) => String(e).toLowerCase().trim()))
            ).filter(Boolean);
            localStorage.setItem(COORDINATORS_STORAGE_KEY, JSON.stringify(cleanCoords));
          }
          notifyRolesUpdated();
        }
      },
      (err) => {
        console.warn('[AdminRoles] Firestore listener error:', err);
      }
    );
  } catch (err) {
    console.warn('[AdminRoles] Failed to subscribe to Firestore admin roles:', err);
  }
}

// Backwards compatibility getters
export const FULL_ADMIN_EMAILS = getFullAdminEmails();
export const COORDINATOR_EMAILS = getCoordinatorEmails();
export const ADMIN_EMAILS = [...FULL_ADMIN_EMAILS, ...COORDINATOR_EMAILS];

const DEVICE_ID_KEY = 'wnw_admin_device_id';
const DEVICE_NAME_KEY = 'wnw_admin_device_name';

const getGpuRenderer = (): string => {
  if (typeof document === 'undefined') return '';
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return '';
    const debugInfo = (gl as any).getExtension('WEBGL_debug_renderer_info');
    if (!debugInfo) return '';
    return String((gl as any).getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '');
  } catch {
    return '';
  }
};

const detectOs = (ua: string, uaPlatform?: string): string => {
  if (uaPlatform) return uaPlatform;
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone/i.test(ua)) return 'iOS (iPhone)';
  if (/iPad/i.test(ua)) return 'iPadOS';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/CrOS/i.test(ua)) return 'ChromeOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return '';
};

const detectBrowser = (ua: string): string => {
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/OPR\/|Opera/i.test(ua)) return 'Opera';
  if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet';
  if (/Firefox\//i.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS/i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua)) return 'Safari';
  return '';
};

const extractHardwareModel = (ua: string, gpuRenderer: string): { modelName: string; tagPrefix: string } => {
  const highEntropyModel = getCachedHighEntropyModel();
  if (highEntropyModel && (/SM-S938/i.test(highEntropyModel) || /S25\s*Ultra/i.test(highEntropyModel))) {
    return { modelName: 'Samsung S25 Ultra', tagPrefix: 'S25' };
  }
  // 1. Android model from User-Agent (e.g., SM-S938B, SM-S928B, Pixel 8)
  const androidModelMatch = ua.match(/;\s*([^;]+?)\s+Build\//i) || ua.match(/Android[^;]+;\s*([^;)]+)\)/i);
  if (androidModelMatch && androidModelMatch[1]) {
    const raw = androidModelMatch[1].trim();
    if (!/^(K|wv|Linux|Mobile)$/i.test(raw)) {
      if (/SM-S938/i.test(raw) || /S25\s*Ultra/i.test(raw)) return { modelName: 'Samsung S25 Ultra', tagPrefix: 'S25' };
      if (/SM-S928/i.test(raw) || /S24\s*Ultra/i.test(raw)) return { modelName: 'Samsung S24 Ultra', tagPrefix: 'S24' };
      if (/SM-S918/i.test(raw) || /S23\s*Ultra/i.test(raw)) return { modelName: 'Samsung S23 Ultra', tagPrefix: 'S23' };
      const cleanTag = raw.replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase();
      return { modelName: raw, tagPrefix: cleanTag || 'AND' };
    }
  }

  // 2. Windows PC (only label Acer Nitro if explicitly present in UA or model)
  if (/Windows/i.test(ua)) {
    if (/Nitro/i.test(ua)) {
      return { modelName: 'Acer Nitro (Windows PC)', tagPrefix: 'NITRO' };
    }
    return { modelName: 'Windows PC', tagPrefix: 'WIN' };
  }

  // 3. Apple devices (fact-based)
  if (/iPhone/i.test(ua)) return { modelName: 'iPhone', tagPrefix: 'IPHONE' };
  if (/iPad/i.test(ua)) return { modelName: 'iPad', tagPrefix: 'IPAD' };
  if (/Macintosh|Mac OS X/i.test(ua)) {
    return { modelName: 'MacBook', tagPrefix: 'MAC' };
  }

  // 4. Android general
  if (/Android/i.test(ua)) {
    return { modelName: 'Android Mobile', tagPrefix: 'AND' };
  }

  // 5. Linux
  if (/Linux/i.test(ua)) {
    return { modelName: 'Linux Workstation', tagPrefix: 'LNX' };
  }

  return { modelName: '', tagPrefix: 'DEV' };
};

/**
 * Persistent, per-browser device identity (never derived from the login email).
 * Same browser => same ID for any admin email; same email on another browser => different ID.
 * Only values actually detected are used. If storage is unavailable, ID/name are omitted.
 */
export const getAdminDeviceMetadata = (): { device_name?: string; device_id?: string; user_agent?: string } => {
  if (typeof navigator === 'undefined') return {};
  const ua = navigator.userAgent || '';
  const result: { device_name?: string; device_id?: string; user_agent?: string } = {};
  if (ua) result.user_agent = ua;

  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    let name = localStorage.getItem(DEVICE_NAME_KEY);

    if (!id || !name) {
      const gpu = getGpuRenderer();
      const uaData = (navigator as any).userAgentData;
      const os = detectOs(ua, uaData?.platform);
      const browser = detectBrowser(ua);
      const { modelName, tagPrefix } = extractHardwareModel(ua, gpu);

      name = modelName
        ? `${modelName} (${[browser, os].filter(Boolean).join(' on ')})`
        : [browser, os && `on ${os}`].filter(Boolean).join(' ');

      const rand = crypto.getRandomValues(new Uint32Array(1))[0] % 10000;
      id = `#DEV-${tagPrefix}-${String(rand).padStart(4, '0')}`;

      if (name) localStorage.setItem(DEVICE_NAME_KEY, name);
      localStorage.setItem(DEVICE_ID_KEY, id);

      // Async upgrade when High-Entropy Model is available on Chromium
      uaData?.getHighEntropyValues?.(['model'])
        .then((v: { model?: string }) => {
          if (v?.model && v.model.trim()) {
            const upgradedModel = v.model.trim();
            const upgradedName = `${upgradedModel} (${[browser, os].filter(Boolean).join(' on ')})`;
            localStorage.setItem(DEVICE_NAME_KEY, upgradedName);
          }
        })
        .catch(() => {});
    }

    if (name) result.device_name = name;
    if (id) result.device_id = id;
  } catch {
    // Storage blocked: omit ID/name rather than invent them
  }
  return result;
};

/**
 * Shared parser for event/trek date strings across admin components.
 */
export const parseEventDate = (dateStr?: string): Date | null => {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  if (!trimmed || trimmed.toLowerCase() === 'tbd' || trimmed.toLowerCase() === 'flexible') return null;

  if (trimmed.includes('/')) {
    const parts = trimmed.split('/');
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
        if (!isNaN(d.getTime())) return d;
      } else {
        const d = new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
        if (!isNaN(d.getTime())) return d;
      }
    }
  }

  if ((trimmed.includes('-') || trimmed.includes('.')) && !trimmed.match(/[a-zA-Z]/)) {
    const delimiter = trimmed.includes('-') ? '-' : '.';
    const parts = trimmed.split(delimiter);
    if (parts.length === 3) {
      if (parts[2].length === 4) {
        const d = new Date(parseInt(parts[2], 10), parseInt(parts[1], 10) - 1, parseInt(parts[0], 10));
        if (!isNaN(d.getTime())) return d;
      } else if (parts[0].length === 4) {
        const d = new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
        if (!isNaN(d.getTime())) return d;
      }
    }
  }

  const d = new Date(trimmed);
  if (!isNaN(d.getTime())) return d;

  try {
    const yearMatch = trimmed.match(/\b(20\d\d)\b/);
    const year = yearMatch ? yearMatch[1] : '';
    const cleanRange = trimmed.replace(/\(.*?\)/g, '').trim();
    const parts = cleanRange.split(/[–—\-]/);
    if (parts.length > 1 && year) {
      const firstPart = parts[0]
        .replace(/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+/i, '')
        .trim();
      const rangeDate = new Date(`${firstPart} ${year}`);
      if (!isNaN(rangeDate.getTime())) return rangeDate;
    }
  } catch {}

  return null;
};

export const parseTrekDate = parseEventDate;

/**
 * Parses the end date of a date range string (e.g. "Wed 14 Oct – Sun 18 Oct 2026 (5 Days)"),
 * falling back to parseEventDate for single-date strings.
 */
export const parseEventEndDate = (dateStr?: string): Date | null => {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  if (!trimmed || trimmed.toLowerCase() === 'tbd' || trimmed.toLowerCase() === 'flexible') return null;

  try {
    const cleanRange = trimmed.replace(/\(.*?\)/g, '').trim();
    const yearMatch = trimmed.match(/\b(20\d\d)\b/);
    const year = yearMatch ? yearMatch[1] : '';

    // Split only on en-dash / em-dash / spaced hyphen / "to", or letter-containing range hyphens
    const hasExplicitRangeSep = /[–—]|\s+-\s+|\s+to\s+/i.test(cleanRange);
    const hasAlphaRangeHyphen = /[a-zA-Z]/.test(cleanRange) && cleanRange.includes('-');
    if (hasExplicitRangeSep || hasAlphaRangeHyphen) {
      const parts = cleanRange.split(/[–—]|\s+-\s+|\s+to\s+|-/i);
      if (parts.length > 1) {
        const lastPart = parts[parts.length - 1]
          .replace(/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+/i, '')
          .trim();
        if (lastPart) {
          const parsedDirect = parseEventDate(lastPart);
          if (parsedDirect) return parsedDirect;
          if (year && !lastPart.includes(year)) {
            const withYear = new Date(`${lastPart} ${year}`);
            if (!isNaN(withYear.getTime())) return withYear;
          }
        }
      }
    }
  } catch {}

  return parseEventDate(trimmed);
};

export const extractNumericHikeNumber = (val?: string | number | null): number | null => {
  if (val === undefined || val === null) return null;
  const trimmed = String(val).trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (
    lower === 'tbd' ||
    lower === 'tba' ||
    lower === 'n/a' ||
    lower === 'private' ||
    lower === 'none' ||
    lower === 'draft' ||
    lower === 'preview'
  ) {
    return null;
  }
  const match = trimmed.match(/\d+/);
  if (!match) return null;
  const num = parseInt(match[0], 10);
  return Number.isFinite(num) && num > 0 ? num : null;
};

export const hasValidHikeNumber = (val?: string | number | null): boolean => {
  return extractNumericHikeNumber(val) !== null;
};

export const isDraftHikeNumberKey = (val?: string | number | null): boolean => {
  if (val === undefined || val === null) return false;
  return /^DRAFT-[A-Z]+$/.test(String(val).trim());
};

export const isStockHikeNumberKey = (val?: string | number | null): boolean => {
  if (val === undefined || val === null) return false;
  return /^STOCK-[A-Z]+$/.test(String(val).trim());
};

/**
 * Deterministic, unique, digit-free primary key for unnumbered drafts stored in
 * D1 (`treks.hike_number PRIMARY KEY`). Bijective nibble encoding (A-P) prevents
 * collisions across draft/copy/clone IDs while staying invisible to numeric parsers.
 */
export const toDraftHikeNumberKey = (id: string): string => {
  const raw = String(id || 'draft').trim();
  let encoded = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    encoded += String.fromCharCode(65 + ((code >> 4) & 0x0f));
    encoded += String.fromCharCode(65 + (code & 0x0f));
  }
  return `DRAFT-${encoded || 'TEMP'}`;
};

export const toStockHikeNumberKey = (id: string): string => {
  const raw = String(id || 'stock').trim();
  let encoded = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    encoded += String.fromCharCode(65 + ((code >> 4) & 0x0f));
    encoded += String.fromCharCode(65 + (code & 0x0f));
  }
  return `STOCK-${encoded || 'TEMP'}`;
};

export const computeNextHikeNumber = (
  hikes: Array<{
    hikeNumber?: string;
    hike_number?: string;
    data?: { hikeNumber?: string; hike_number?: string };
  }> = [],
  extraNumbers: Array<string | number | null | undefined> = []
): string => {
  let maxNum = 0;

  for (const h of HISTORICAL_TREKS) {
    const n = extractNumericHikeNumber(h.hike_number);
    if (n !== null && n > maxNum) maxNum = n;
  }

  for (const h of hikes) {
    if (!h) continue;
    const candidates = [h.hikeNumber, h.hike_number, h.data?.hikeNumber, h.data?.hike_number];
    for (const c of candidates) {
      const n = extractNumericHikeNumber(c);
      if (n !== null && n > maxNum) maxNum = n;
    }
  }

  for (const raw of extraNumbers) {
    const n = extractNumericHikeNumber(raw);
    if (n !== null && n > maxNum) maxNum = n;
  }

  return String(maxNum + 1);
};

/**
 * A hike is complete (event declared past) when it is not a draft/stock and either
 * its execution_status is 'Completed' or its event date is strictly before today.
 */
export const isHikeCompleted = (hike?: { status?: string; data?: any } | null): boolean => {
  if (!hike) return false;
  const status = String(hike.status || hike.data?.status || '').toLowerCase().trim();
  if (status === 'draft' || status === 'stock') return false;

  const execStatus = String(hike.data?.execution_status || '').toLowerCase().trim();
  if (execStatus === 'completed') return true;

  const rawDate =
    hike.data?.hikeDate ||
    hike.data?.date ||
    hike.data?.schedule?.eventDate ||
    '';
  const endDate = parseEventEndDate(rawDate);
  if (!endDate) return false;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const endDay = new Date(endDate);
  endDay.setHours(0, 0, 0, 0);

  return endDay.getTime() < today.getTime();
};

export const getGenderCategory = (gender?: string | null): 'female' | 'male' | 'other' => {
  const g = String(gender || '').toLowerCase().trim();
  if (!g) return 'other';
  if (g === 'f' || g.includes('female') || g.includes('woman')) return 'female';
  if (g === 'm' || g.includes('male') || g.includes('man')) return 'male';
  return 'other';
};

export const formatAdminGender = (gender?: string | null, fallback = ''): string => {
  const raw = String(gender || '').trim();
  if (!raw) return fallback;
  const cat = getGenderCategory(raw);
  if (cat === 'female') return 'F';
  if (cat === 'male') return 'M';
  return raw;
};

export const getGenderTextColorClass = (
  gender?: string | null,
  fallback = 'text-stone-700'
): string => {
  const cat = getGenderCategory(gender);
  if (cat === 'female') return 'text-purple-700';
  if (cat === 'male') return 'text-blue-700';
  return fallback;
};
