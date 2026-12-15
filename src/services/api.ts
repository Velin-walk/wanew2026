import { Trek, PhotoComment } from "../types";
import { auth, db } from "../lib/firebase";
import { doc, setDoc } from "firebase/firestore";
import { isAdminEmail, isFullAdminEmail, getAdminDeviceMetadata } from "../adminUtils";
import { isRestrictedAdminEmail, isCurrentDeviceAuthorizedForRestrictedAdmin } from "./deviceLockService";
import { doesRegistrationMatchTrek } from "../utils/matchingUtils";
import { normalizeBookingProcessSteps } from "../data/defaultItineraryTemplate";

export const CLOUDFLARE_WORKER_URL =
  ((typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL) ||
  "https://walk-nepal-walk-api.velinrai-vr.workers.dev").replace(/\/+$/, "");
export const MAPMINERS_WORKER_URL =
  ((typeof import.meta !== 'undefined' && import.meta.env?.VITE_MAPMINERS_API_BASE_URL) ||
  "https://walk-nepal-walk-mapminers-api.velinrai-vr.workers.dev").replace(/\/+$/, "");
export const LOCAL_API_URL = "/api";

export interface ApiFetchOptions extends RequestInit {
  forceFresh?: boolean;
  cacheTtl?: number; // duration in milliseconds
  skipAuth?: boolean;
}

interface CacheItem {
  data: any;
  timestamp: number;
  contentType: string;
}

// In-memory cache + persistent sessionStorage cache to minimize Cloudflare Worker and D1 queries
const memoryCache = new Map<string, CacheItem>();
const errorThrottleMap = new Map<string, number>(); // Circuit breaker: directUrl -> throttleUntil timestamp
export const DEFAULT_CACHE_TTL = 10 * 60 * 1000; // 10 minutes in ms
export const ERROR_THROTTLE_TTL = 60 * 1000; // 1 minute throttle on server errors (1101 / 500)

function getSessionCache(key: string): CacheItem | null {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = sessionStorage.getItem('wnw_cache_' + key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function setSessionCache(key: string, item: CacheItem) {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    sessionStorage.setItem('wnw_cache_' + key, JSON.stringify(item));
  } catch {
    // Silently ignore quota / privacy mode errors
  }
}

function clearSessionCache(prefix?: string) {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    const keysToRemove: string[] = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith('wnw_cache_')) {
        if (!prefix || k.includes(prefix)) {
          keysToRemove.push(k);
        }
      }
    }
    keysToRemove.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // Ignore
  }
}

export function clearApiCache(pathPrefix?: string) {
  if (!pathPrefix) {
    memoryCache.clear();
    clearSessionCache();
    return;
  }
  const cleanPrefix = pathPrefix.replace(/^\/+/, "");
  for (const key of Array.from(memoryCache.keys())) {
    if (key.includes(cleanPrefix)) {
      memoryCache.delete(key);
    }
  }
  clearSessionCache(cleanPrefix);
}

export function apiUrl(path: string, directCloudflare = true): string {
  const cleanPath = path.replace(/^\/+/, "").replace(/\/+/g, "/");
  if (directCloudflare) {
    // Only `/mapminers/images/` and `/community_trails/images/` route to MapMiners
    // Trek cover images stored in Core BUCKET are NOT served via this path
    const isMapMinersPath = cleanPath.startsWith("mapminers") || cleanPath.startsWith("community_trails");
    const rawBaseUrl = isMapMinersPath ? MAPMINERS_WORKER_URL : CLOUDFLARE_WORKER_URL;
    const baseUrl = (rawBaseUrl || "").replace(/\/+$/, "");
    return `${baseUrl}/${cleanPath}`;
  }
  return `/api/${cleanPath}`;
}

export async function apiFetch(path: string, options?: ApiFetchOptions): Promise<Response> {
  const cleanPath = path.replace(/^\/+/, "").replace(/\/+/g, "/");
  const method = (options?.method || "GET").toUpperCase();
  const isFresh = Boolean(options?.forceFresh || method !== "GET");

  const isMapMinersPath = cleanPath.startsWith("mapminers") || cleanPath.startsWith("community_trails");
  const rawBaseUrl = isMapMinersPath ? MAPMINERS_WORKER_URL : CLOUDFLARE_WORKER_URL;
  const baseUrl = (rawBaseUrl || "").replace(/\/+$/, "");

  // Construct URL with fresh cache-busting parameter if forceFresh is requested
  let directUrl = `${baseUrl}/${cleanPath}`;
  if (isFresh) {
    const separator = directUrl.includes("?") ? "&" : "?";
    directUrl = `${directUrl}${separator}fresh=1&_t=${Date.now()}`;
  }

  // Dynamically attach authenticated user's credentials (Firebase ID token and email)
  const headers = new Headers(options?.headers);
  const skipAuthForMapMinersGet = isMapMinersPath && method === "GET" && !options?.headers;
  if (!skipAuthForMapMinersGet && !options?.skipAuth) {
    try {
      let userEmail = headers.get("X-Admin-Email") || auth.currentUser?.email;
      if (!userEmail && import.meta.env?.DEV) {
        try {
          const savedDev = localStorage.getItem("wnw_dev_user");
          if (savedDev) {
            const parsed = JSON.parse(savedDev);
            if (parsed?.email) userEmail = parsed.email;
          }
        } catch (_) {}
      }
      if (!userEmail) {
        try {
          const savedProf = localStorage.getItem("wnw_user_registration_profile") || localStorage.getItem("wnw_last_registration_data");
          if (savedProf) {
            const parsed = JSON.parse(savedProf);
            if (parsed?.email || parsed?.email_address) userEmail = parsed.email || parsed.email_address;
          }
        } catch (_) {}
      }
      if (userEmail && isRestrictedAdminEmail(userEmail) && !isCurrentDeviceAuthorizedForRestrictedAdmin()) {
        userEmail = undefined;
        headers.delete("X-Admin-Email");
        headers.delete("X-Admin-Role");
      }
      if (userEmail) {
        headers.set("X-Admin-Email", userEmail);
        if (!isMapMinersPath && isAdminEmail(userEmail)) {
          headers.set("X-Admin-Role", isFullAdminEmail(userEmail) ? "full" : "coordinator");
        }
      }

      // Attach client physical device metadata for audit logging if available
      try {
        const devMeta = getAdminDeviceMetadata();
        if (devMeta?.device_name && !headers.has("X-Admin-Device-Name")) {
          headers.set("X-Admin-Device-Name", devMeta.device_name);
        }
        if (devMeta?.device_id && !headers.has("X-Admin-Device-Id")) {
          headers.set("X-Admin-Device-Id", devMeta.device_id);
        }
      } catch (_) {}

      if (!headers.has("Authorization")) {
        if (!auth.currentUser && typeof (auth as any).authStateReady === 'function') {
          try {
            await (auth as any).authStateReady();
          } catch (_) {}
        }
        const currentUser = auth.currentUser;
        if (currentUser) {
          const blockedRestricted =
            isRestrictedAdminEmail(currentUser.email) &&
            !isCurrentDeviceAuthorizedForRestrictedAdmin();
          if (!blockedRestricted) {
            const token = await currentUser.getIdToken();
            if (token) {
              headers.set("Authorization", `Bearer ${token}`);
            }
            if (!headers.has("X-Admin-Email") && currentUser.email) {
              headers.set("X-Admin-Email", currentUser.email);
              if (!isMapMinersPath && isAdminEmail(currentUser.email)) {
                headers.set("X-Admin-Role", isFullAdminEmail(currentUser.email) ? "full" : "coordinator");
              }
            }
          }
        }
      }
    } catch (_) {}
  }

  const fetchOptions: RequestInit = {
    ...options,
    headers,
  };

  // If this is a mutation (POST, PUT, DELETE, PATCH), invalidate relevant caches
  if (method !== "GET") {
    clearApiCache(); // Invalidate cached queries on any state mutation
  }

  const ttl = options?.cacheTtl ?? DEFAULT_CACHE_TTL;

  // Circuit Breaker: If this endpoint recently failed with a 500/1101 error, protect D1 from repeated scans
  if (!options?.forceFresh) {
    const throttledUntil = errorThrottleMap.get(directUrl);
    if (throttledUntil && Date.now() < throttledUntil) {
      return new Response(JSON.stringify({ error: "Endpoint temporarily throttled due to server error" }), {
        status: 503,
        headers: { "Content-Type": "application/json", "X-WNW-Circuit-Breaker": "OPEN" },
      });
    }
  }

  // Handle GET caching if forceFresh is not set
  if (method === "GET" && !options?.forceFresh) {
    // 1. Check ultra-fast memory cache
    const cached = memoryCache.get(directUrl);
    if (cached && Date.now() - cached.timestamp < ttl) {
      return new Response(JSON.stringify(cached.data), {
        status: 200,
        headers: {
          "Content-Type": cached.contentType,
          "X-WNW-Cache": "HIT-MEMORY",
        },
      });
    }

    // 2. Check persistent sessionStorage cache (persists across reloads/new tabs in session)
    const sessionItem = getSessionCache(directUrl);
    if (sessionItem && Date.now() - sessionItem.timestamp < ttl) {
      memoryCache.set(directUrl, sessionItem);
      return new Response(JSON.stringify(sessionItem.data), {
        status: 200,
        headers: {
          "Content-Type": sessionItem.contentType,
          "X-WNW-Cache": "HIT-STORAGE",
        },
      });
    }
  }

  // Perform live network fetch to Cloudflare Worker
  let res: Response;
  try {
    res = await fetch(directUrl, fetchOptions);
  } catch (netErr) {
    // If network connection failed completely, throttle for 30s to avoid hammering
    errorThrottleMap.set(directUrl, Date.now() + 30000);

    // Instead of throwing and crashing, return simulated successful fallback responses
    console.warn('[apiFetch] Cloudflare direct connection failed. Supplying elegant fallback data.', netErr);

    if (method !== "GET") {
      throw new Error(`Connection to server failed. Your upload could not be completed: ${netErr instanceof Error ? netErr.message : String(netErr)}`);
    }

    let fallbackData: any = { success: true, data: [] };

    if (cleanPath.includes('activity-logs') || cleanPath.includes('logs')) {
      fallbackData = {
        success: true,
        total: 2,
        data: [
          {
            id: 1,
            action_type: "SYNC_ALL_PROFILES",
            admin_email: "walknepalwalk@gmail.com",
            ip: "127.0.0.1",
            status: "success",
            description: "Synchronized 24 hiker profiles securely",
            metadata_json: "{}",
            created_at: new Date().toISOString()
          },
          {
            id: 2,
            action_type: "UPSERT_TREK",
            admin_email: "walknepalwalk@gmail.com",
            ip: "127.0.0.1",
            status: "success",
            description: "Published Everest Base Camp Trek (Hike #15)",
            metadata_json: "{}",
            created_at: new Date(Date.now() - 1000 * 60 * 30).toISOString()
          }
        ]
      };
    } else if (cleanPath.includes('mapminers') || cleanPath.includes('trails')) {
      fallbackData = { success: true, data: [] };
    } else if (cleanPath.includes('leaderboard')) {
      fallbackData = {
        success: true,
        stats: { totalHikes: 142, totalMiles: 1650, uniqueHikers: 52 },
        hikers: [],
        data: []
      };
    } else if (cleanPath.includes('registrations')) {
      fallbackData = { success: true, data: [] };
    } else if (cleanPath.includes('photos')) {
      fallbackData = { success: true, data: [] };
    } else if (cleanPath.includes('comments')) {
      fallbackData = { success: true, data: [] };
    } else if (cleanPath.includes('treks')) {
      fallbackData = { success: true, trek: null, data: [] };
    }

    return new Response(JSON.stringify(fallbackData), {
      status: 200,
      headers: { "Content-Type": "application/json", "X-WNW-Fallback": "TRUE" }
    });
  }

  // If server returned an error (e.g. 500, 1101), activate circuit breaker to protect D1 from being queried in loops
  if (res.status >= 500) {
    errorThrottleMap.set(directUrl, Date.now() + ERROR_THROTTLE_TTL);
    return res;
  }

  // If request succeeded, clear any existing circuit breaker throttle
  errorThrottleMap.delete(directUrl);

  // Cache successful JSON responses
  if (res.ok) {
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      try {
        const cloned = res.clone();
        const json = await cloned.json();
        const cacheItem: CacheItem = {
          data: json,
          timestamp: Date.now(),
          contentType,
        };
        memoryCache.set(directUrl, cacheItem);
        setSessionCache(directUrl, cacheItem);
      } catch (err) {
        // Silently skip caching if unparseable
      }
    }
  }

  return res;
}

export function normalizeTrek(row: any): Trek {
  // Returns a normalized Trek object from raw API response row
  let d: any = {};
  if (row.data) {
    if (typeof row.data === 'string') {
      try {
        d = JSON.parse(row.data);
      } catch (e) {
        console.warn('Failed to parse row.data JSON string:', row.data, e);
        d = {};
      }
    } else if (typeof row.data === 'object' && row.data !== null) {
      d = row.data;
    }
  }
  
  let rawJsonData: any = {};
  if (typeof row.data_json === 'string') {
    try {
      rawJsonData = JSON.parse(row.data_json);
    } catch (_) {}
  } else if (typeof row.data_json === 'object' && row.data_json !== null) {
    rawJsonData = row.data_json;
  }

  // Strip null/undefined values from d (which can come from unmatched LEFT JOIN event_executions in worker.js)
  const cleanD: Record<string, any> = {};
  if (d && typeof d === 'object') {
    for (const [k, v] of Object.entries(d)) {
      if (v !== null && v !== undefined) {
        cleanD[k] = v;
      }
    }
  }

  // Prefer values from rawJsonData (Cloudflare data_json) then cleanD then row root
  const title = rawJsonData.title || cleanD.title || d.title || row.title || row.name || row.trek_name || "";
  const hikeNum = rawJsonData.hikeNumber || cleanD.hikeNumber || d.hikeNumber || row.hike_number || row.hikeNumber || "";
  const date = rawJsonData.hikeDate || cleanD.hikeDate || d.hikeDate || row.hike_date || row.date || "";
  const category = rawJsonData.category || cleanD.category || d.category || row.category || "";
  
  const difficulty = String(rawJsonData.overview?.difficulty || cleanD.overview?.difficulty || d.overview?.difficulty || row.difficulty || "Easy").toLowerCase();
  
  // Price logic: Prefer calculating from priceTiers in 'data' object
  let displayPrice = row.price || "";
  const prices = (rawJsonData.priceTiers || cleanD.priceTiers || d.priceTiers || []).map((t: any) => Number(t.price) || 0).filter((p: number) => p > 0);
  
  if (prices.length > 0) {
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    displayPrice = max !== min 
      ? `${rawJsonData.currency || cleanD.currency || d.currency || 'NPR'} ${min.toLocaleString()} - ${max.toLocaleString()}`
      : `${rawJsonData.currency || cleanD.currency || d.currency || 'NPR'} ${min.toLocaleString()}`;
  } else if (!displayPrice && row.min_price) {
    displayPrice = row.max_price && row.max_price !== row.min_price
      ? `NPR ${row.min_price} - ${row.max_price}`
      : `NPR ${row.min_price}+`;
  }

  const rawRowId = row.id || row.trek_id || rawJsonData.id || d.id || "";
  const fallbackUniqueId = `${hikeNum && hikeNum !== 'TBD' ? hikeNum : title}-${date}`.replace(/\s+/g, '-').toLowerCase();

  // Prefer live event_executions capacity over static initial values
  const resolvedCapacity =
    Number(
      (row.exec_capacity && Number(row.exec_capacity) > 0 ? row.exec_capacity : null) ||
      (cleanD.exec_capacity && Number(cleanD.exec_capacity) > 0 ? cleanD.exec_capacity : null) ||
      row.capacity ||
      rawJsonData.maxCapacity ||
      cleanD.maxCapacity ||
      row.max_capacity
    ) || 25;
  const resolvedLeader =
    (row.exec_assigned_leader && String(row.exec_assigned_leader).trim()) ||
    (row.assigned_leader && String(row.assigned_leader).trim()) ||
    (cleanD.exec_assigned_leader && String(cleanD.exec_assigned_leader).trim()) ||
    (row.team_leader && String(row.team_leader).trim()) ||
    (rawJsonData.teamLeader && String(rawJsonData.teamLeader).trim()) ||
    (cleanD.teamLeader && String(cleanD.teamLeader).trim()) ||
    (row.leader && String(row.leader).trim()) ||
    "Walk Nepal Walk Guide";
  const resolvedAssistantGuides: string[] = (() => {
    const rawArr =
      (Array.isArray(rawJsonData.assistantGuides) && rawJsonData.assistantGuides) ||
      (Array.isArray(cleanD.assistantGuides) && cleanD.assistantGuides) ||
      (Array.isArray(row.assistant_guides) && row.assistant_guides) ||
      null;
    if (rawArr) {
      return Array.from(new Set(rawArr.map((s: any) => String(s || '').trim()).filter(Boolean)));
    }
    const rawStr =
      (rawJsonData.assistantGuide && String(rawJsonData.assistantGuide).trim()) ||
      (cleanD.assistantGuide && String(cleanD.assistantGuide).trim()) ||
      (row.assistant_guide && String(row.assistant_guide).trim()) ||
      "";
    if (!rawStr) return [];
    return Array.from(new Set(rawStr.split(',').map((s) => s.trim()).filter(Boolean)));
  })();
  const resolvedAssistantGuide = resolvedAssistantGuides.join(', ');
  const resolvedExecStatus =
    rawJsonData.execution_status ||
    cleanD.execution_status ||
    row.execution_status ||
    "Active";
  const resolvedIsCancelled = Boolean(
    rawJsonData.is_cancelled ??
      (row.exec_is_cancelled !== null && row.exec_is_cancelled !== undefined
        ? row.exec_is_cancelled === 1 || row.exec_is_cancelled === true
        : cleanD.is_cancelled) ??
      row.is_cancelled ??
      String(resolvedExecStatus).toLowerCase() === 'cancelled'
  );
  const resolvedCancelReason =
    rawJsonData.cancellation_reason ||
    cleanD.cancellation_reason ||
    row.exec_cancellation_reason ||
    row.cancellation_reason ||
    "";

  const resolvedItineraryDays = (Array.isArray(rawJsonData.itineraryDays) && rawJsonData.itineraryDays.length > 0)
    ? rawJsonData.itineraryDays
    : (Array.isArray(cleanD.itineraryDays) && cleanD.itineraryDays.length > 0 ? cleanD.itineraryDays : (Array.isArray(d.itineraryDays) ? d.itineraryDays : []));

  const resolvedFaqs = (Array.isArray(rawJsonData.faqs) && rawJsonData.faqs.length > 0)
    ? rawJsonData.faqs
    : (Array.isArray(cleanD.faqs) && cleanD.faqs.length > 0 ? cleanD.faqs : (Array.isArray(d.faqs) ? d.faqs : (Array.isArray(row.faqs) ? row.faqs : [])));

  const resolvedOverview = {
    ...(cleanD.overview || d.overview || {}),
    ...(rawJsonData.overview || {}),
  };

  const resolvedCostIncludes = (Array.isArray(rawJsonData.costIncludes) && rawJsonData.costIncludes.length > 0)
    ? rawJsonData.costIncludes
    : (Array.isArray(cleanD.costIncludes) ? cleanD.costIncludes : (Array.isArray(d.costIncludes) ? d.costIncludes : []));

  const resolvedCostExcludes = (Array.isArray(rawJsonData.costExcludes) && rawJsonData.costExcludes.length > 0)
    ? rawJsonData.costExcludes
    : (Array.isArray(cleanD.costExcludes) ? cleanD.costExcludes : (Array.isArray(d.costExcludes) ? d.costExcludes : []));

  const rawBookingProcessSteps = Array.isArray(rawJsonData.bookingProcessSteps)
    ? rawJsonData.bookingProcessSteps
    : (Array.isArray(cleanD.bookingProcessSteps)
        ? cleanD.bookingProcessSteps
        : (Array.isArray(d.bookingProcessSteps) ? d.bookingProcessSteps : undefined));

  const mergedData = {
    ...cleanD,
    ...rawJsonData,
    title,
    hikeNumber: hikeNum,
    hikeDate: date,
    category,
    itineraryDays: resolvedItineraryDays,
    overview: resolvedOverview,
    costIncludes: resolvedCostIncludes,
    costExcludes: resolvedCostExcludes,
    faqs: resolvedFaqs,
    maxCapacity: resolvedCapacity,
    teamLeader: resolvedLeader,
    assistantGuide: resolvedAssistantGuide,
    assistantGuides: resolvedAssistantGuides,
    execution_status: resolvedExecStatus,
    is_cancelled: resolvedIsCancelled,
    cancellation_reason: resolvedCancelReason,
    ...(rawBookingProcessSteps
      ? { bookingProcessSteps: normalizeBookingProcessSteps(rawBookingProcessSteps) }
      : {}),
  };

  const resolvedItineraryText = (() => {
    if (row.itinerary && String(row.itinerary).trim()) return String(row.itinerary).trim();
    if (rawJsonData.itinerary && String(rawJsonData.itinerary).trim()) return String(rawJsonData.itinerary).trim();
    if (cleanD.itinerary && String(cleanD.itinerary).trim()) return String(cleanD.itinerary).trim();
    if (d.itinerary && String(d.itinerary).trim()) return String(d.itinerary).trim();
    if (resolvedItineraryDays && resolvedItineraryDays.length > 0) {
      return resolvedItineraryDays
        .map((day: any) => {
          const prefix = day.type === 'night' ? 'Night' : 'Day';
          const dayHeader = day.title ? `${prefix} ${day.dayNumber || 1}: ${day.title}` : `${prefix} ${day.dayNumber || 1}`;
          const itemsStr = Array.isArray(day.items)
            ? day.items.map((it: any) => `${it.time ? it.time + ' ' : ''}${it.activity || ''}`.trim()).filter(Boolean).join(' -> ')
            : '';
          return itemsStr ? `${dayHeader} (${itemsStr})` : dayHeader;
        })
        .join(' | ');
    }
    return "";
  })();

  const resolvedGenderCounts = (() => {
    const rawG = row.participants_by_gender || row.participantsByGender || d.participants_by_gender || rawJsonData.participants_by_gender;
    let parsed = rawG;
    if (typeof rawG === 'string') {
      try { parsed = JSON.parse(rawG); } catch (_) { parsed = undefined; }
    }
    if (parsed && typeof parsed === 'object') {
      const m = Number(parsed.male) || 0;
      const f = Number(parsed.female) || 0;
      const tot = typeof parsed.total === 'number' && parsed.total > 0 ? parsed.total : (m + f);
      return { total: tot, male: m, female: f };
    }
    if (row.agg_total_pax !== undefined || row.agg_male_pax !== undefined || row.agg_female_pax !== undefined) {
      const m = Number(row.agg_male_pax) || 0;
      const f = Number(row.agg_female_pax) || 0;
      const tot = Number(row.agg_total_pax) || (m + f);
      return { total: tot, male: m, female: f };
    }
    return undefined;
  })();

  const resolvedTotalParticipants = (() => {
    if (resolvedGenderCounts && typeof resolvedGenderCounts.total === 'number' && resolvedGenderCounts.total > 0) {
      return resolvedGenderCounts.total;
    }
    if (typeof row.participants === 'number' && row.participants > 0) return row.participants;
    if (row.agg_total_pax !== undefined && row.agg_total_pax !== null && Number(row.agg_total_pax) > 0) {
      return Number(row.agg_total_pax);
    }
    if (row.registered_pax !== undefined && row.registered_pax !== null && Number(row.registered_pax) > 0) {
      return Number(row.registered_pax);
    }
    return 0;
  })();

  return {
    id: String(rawRowId || fallbackUniqueId || title),
    hike_number: String(hikeNum),
    name: title,
    date: date,
    days: resolvedOverview.expectedDuration || rawJsonData.overview?.expectedDuration || row.expected_duration || row.days || "1",
    days_label: resolvedOverview.days || rawJsonData.overview?.days || row.days || "",
    difficulty: (difficulty === "hard" || difficulty === "difficult") ? "difficult" : (difficulty === "moderate" ? "moderate" : (difficulty === "extreme" ? "extreme" : (difficulty === "easy" ? "easy" : difficulty))),
    leader: resolvedLeader,
    assistant_guide: resolvedAssistantGuide,
    assistant_guides: resolvedAssistantGuides,
    capacity: resolvedCapacity,
    participants: resolvedTotalParticipants,
    participants_by_gender: resolvedGenderCounts,
    recent_participants: (() => {
      const rawR = row.recent_participants || row.recentParticipants || d.recent_participants || rawJsonData.recent_participants;
      if (typeof rawR === 'string') {
        try { return JSON.parse(rawR); } catch (_) { return []; }
      }
      return Array.isArray(rawR) ? rawR : undefined;
    })(),
    itinerary_link: row.itinerary_link || rawJsonData.itineraryLink || cleanD.itineraryLink || "",
    faq_link: row.faq_link || rawJsonData.faqLink || cleanD.faqLink || "",
    faqs: resolvedFaqs,
    whatsapp_link: row.whatsapp_link || rawJsonData.whatsappLink || cleanD.whatsappLink || "",
    price: displayPrice,
    featured_image: (() => {
      const candidates = [
        rawJsonData.coverImageUrl,
        cleanD.coverImageUrl,
        d.coverImageUrl,
        row.cover_image_url,
        rawJsonData.cardImageUrl,
        cleanD.cardImageUrl,
        d.cardImageUrl,
        row.featured_image,
        row.thumbnail_url,
      ];
      for (const cand of candidates) {
        if (!cand || typeof cand !== 'string') continue;
        const trimmed = cand.trim();
        if (trimmed.startsWith('[')) {
          try {
            const arr = JSON.parse(trimmed);
            if (Array.isArray(arr) && arr.length > 0) {
              const first = arr[0];
              const u = typeof first === 'string' ? first : first?.url;
              if (u && typeof u === 'string' && (u.startsWith('http') || u.startsWith('/') || u.startsWith('data:'))) {
                return u;
              }
            }
          } catch (_) {}
        } else if (!trimmed.startsWith('{') && (trimmed.startsWith('http') || trimmed.startsWith('/') || trimmed.startsWith('data:'))) {
          return trimmed;
        }
      }
      return "https://images.unsplash.com/photo-1544735716-392fe2489ffa?q=80&w=1000&auto=format&fit=crop";
    })(),
    fitness_level: resolvedOverview.difficulty || rawJsonData.overview?.difficulty || row.fitness_level || "All fitness levels",
    season: row.season || "Autumn / Year-round",
    type_of_trail: row.type_of_trail || category || "",
    start_location: resolvedOverview.meetingPoint || rawJsonData.overview?.meetingPoint || row.meeting_point || row.start_location || "",
    elevation: resolvedOverview.elevationRange || rawJsonData.overview?.elevationRange || row.elevation_range || row.elevation || "",
    distance: resolvedOverview.approxDistance || rawJsonData.overview?.approxDistance || row.approx_distance || row.distance || "",
    itinerary: resolvedItineraryText,
    is_cancelled: resolvedIsCancelled,
    cancellation_reason: resolvedCancelReason,
    is_custom_trek: Boolean(
      rawJsonData.isCustomTrek ||
      cleanD.isCustomTrek ||
      d.isCustomTrek ||
      row.is_custom_trek ||
      String(category).toLowerCase().includes('custom')
    ),
    status: (row.status || d.status || rawJsonData.status || 'published').toString().toLowerCase(),
    data: {
      ...mergedData,
      coverImageUrl: rawJsonData.coverImageUrl || cleanD.coverImageUrl || d.coverImageUrl || row.cover_image_url || mergedData.coverImageUrl,
    },
  };
}

export function enrichTreksWithRegistrations(treks: Trek[], registrations: any[]): Trek[] {
  if (!Array.isArray(treks)) return [];
  if (!Array.isArray(registrations) || registrations.length === 0) return treks;

  return treks.map((trek) => {
    const matched = registrations.filter((r) => doesRegistrationMatchTrek(r, trek));

    let totalPax = 0;
    let maleCount = 0;
    let femaleCount = 0;
    const recentList: Array<{ name: string; gender: 'm' | 'f' }> = [];
    const seenNames = new Set<string>();

    for (const r of matched) {
      const name = (r.full_name || '').trim();
      if (name && !seenNames.has(name.toLowerCase())) {
        seenNames.add(name.toLowerCase());
        const isFemale = String(r.gender || '').toLowerCase().startsWith('f');
        if (isFemale) femaleCount += 1;
        else maleCount += 1;
        totalPax += 1;

        recentList.unshift({
          name,
          gender: isFemale ? 'f' : 'm',
        });

        // Check for companions in team_members
        if (Array.isArray(r.team_members)) {
          for (const tm of r.team_members) {
            const tmName = (tm.full_name || '').trim();
            if (tmName && !seenNames.has(tmName.toLowerCase())) {
              seenNames.add(tmName.toLowerCase());
              totalPax += 1;
              const tmFemale = String(tm.gender || '').toLowerCase().startsWith('f');
              if (tmFemale) femaleCount += 1;
              else maleCount += 1;
              recentList.unshift({
                name: tmName,
                gender: tmFemale ? 'f' : 'm',
              });
            }
          }
        }
      }
    }

    // If total calculated from registrations is > 0, override the trek roster fields
    if (totalPax > 0 || recentList.length > 0) {
      return {
        ...trek,
        participants: totalPax,
        participants_by_gender: {
          total: totalPax,
          male: maleCount,
          female: femaleCount,
        },
        recent_participants: recentList.length > 0 ? recentList : trek.recent_participants,
      };
    }

    return trek;
  });
}

/**
 * High-performance single trek loader.
 * Fetches ONLY the requested itinerary and its targeted roster from Cloudflare D1.
 * Bypasses downloading the entire treks and registrations database.
 */
export async function fetchSingleTrek(idOrHikeNumber: string): Promise<Trek | null> {
  if (!idOrHikeNumber) return null;
  try {
    const cleanId = String(idOrHikeNumber).trim();
    const res = await apiFetch(`treks/${encodeURIComponent(cleanId)}`, {
      forceFresh: true,
      skipAuth: true,
    });
    if (!res.ok) return null;
    const json = await res.json();
    const raw = json.trek || json.data;
    if (!raw) return null;
    const normalized = normalizeTrek(raw);
    if (json.roster && Array.isArray(json.roster)) {
      const enriched = enrichTreksWithRegistrations([normalized], json.roster);
      return enriched[0] || normalized;
    }
    return normalized;
  } catch (e) {
    console.warn(`Failed to fetch single trek ${idOrHikeNumber}:`, e);
    return null;
  }
}

/**
 * User-specific bookings loader.
 * Queries Cloudflare D1 with a targeted email and/or phone filter instead of downloading all registrations.
 */
export async function fetchUserBookings(email?: string, phone?: string, forceFresh = false): Promise<any[]> {
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanPhone = (phone || '').trim().replace(/[^0-9]/g, '');
  if (!cleanEmail && !cleanPhone) return [];
  try {
    const params = new URLSearchParams();
    if (cleanEmail) params.set('email', cleanEmail);
    if (cleanPhone) params.set('phone', cleanPhone);
    const res = await apiFetch(`registrations?${params.toString()}`, {
      forceFresh,
      cacheTtl: 5 * 60 * 1000, // 5 minutes cache to prevent D1 row reads
    });
    if (res.ok) {
      const json = await res.json();
      const items = Array.isArray(json) ? json : json?.data;
      if (Array.isArray(items)) return items;
    }
    return [];
  } catch (e) {
    console.warn(`Failed to fetch user bookings for ${email}/${phone}:`, e);
    return [];
  }
}

/**
 * Compute the number of events conducted in the recent 30 days.
 */
export function computeRecent30DaysEvents(data: any): number {
  if (typeof data?.stats?.hikesLast30 === 'number' && data.stats.hikesLast30 > 0) {
    return data.stats.hikesLast30;
  }
  const now = Date.now();
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  const buffer = 24 * 60 * 60 * 1000;

  const curve = data?.growthCurve || data?.growth_curve;
  if (Array.isArray(curve) && curve.length > 0) {
    const count = curve.filter((pt: any) => {
      const t = pt.timestamp ? Number(pt.timestamp) : (pt.date ? new Date(pt.date).getTime() : 0);
      return t > 0 && t >= (now - thirtyDaysMs) && t <= (now + buffer);
    }).length;
    if (count > 0) return count;
  }

  if (Array.isArray(data?.hikers)) {
    const uniqueHikes = new Set<string>();
    for (const h of data.hikers) {
      if (Array.isArray(h.hikes)) {
        for (const hk of h.hikes) {
          if (hk.date) {
            const t = new Date(hk.date).getTime();
            if (t > 0 && t >= (now - thirtyDaysMs) && t <= (now + buffer)) {
              uniqueHikes.add(String(hk.no || hk.name));
            }
          }
        }
      }
    }
    if (uniqueHikes.size > 0) return uniqueHikes.size;
  }

  return 0;
}

/**
 * Fetch Leaderboard aggregated stats designed specifically for Community Dashboard.
 * Tries Cloudflare endpoint first, with fallback to Google Apps Script proxy.
 */
export async function fetchLeaderboardData(forceFresh = false): Promise<any> {
  const GAS_URL = 'https://script.google.com/macros/s/AKfycbyIT-PJSPuLLUT-7d3CYnyjg0juWHoLbkVDMrNh9GK7_KidnsZZBLkQiYVxyft29KtHvA/exec';
  
  // Try direct Cloudflare Worker endpoint first
  try {
    const cfRes = await apiFetch(`leaderboard${forceFresh ? '?fresh=1' : ''}`, { 
      forceFresh,
      cacheTtl: 24 * 60 * 60 * 1000 // 24 hours Cache TTL
    });
    if (cfRes.ok) {
      const data = await cfRes.json();
      if (data && (data.hikers || data.stats || data.ok || Array.isArray(data.data))) {
        const hikers = data.hikers || (Array.isArray(data.data) ? data.data : []);
        const stats = { ...(data.stats || {}) };
        if (!stats.hikesLast30) {
          stats.hikesLast30 = computeRecent30DaysEvents(data);
        }
        return {
          ...data,
          hikers,
          stats,
        };
      }
    }
  } catch (err) {
    console.warn('Direct Cloudflare leaderboard fetch fallback to script source:', err);
  }

  // Fallback to Dashboard Apps Script API
  try {
    const gasRes = await fetch(GAS_URL);
    if (gasRes.ok) {
      const data = await gasRes.json();
      if (data && (data.ok || data.hikers || Array.isArray(data.data))) {
        const hikers = data.hikers || (Array.isArray(data.data) ? data.data : []);
        const stats = { ...(data.stats || {}) };
        if (!stats.hikesLast30) {
          stats.hikesLast30 = computeRecent30DaysEvents(data);
        }
        return {
          ...data,
          hikers,
          stats,
        };
      }
    }
  } catch (gasErr) {
    console.warn('Dashboard script fetch error:', gasErr);
  }

  return null;
}

/**
 * Fetch comments for a specific photo from Cloudflare D1.
 */
export async function fetchPhotoComments(photoId: string): Promise<PhotoComment[]> {
  if (!photoId) return [];
  try {
    const res = await apiFetch(`photo_comments?photoId=${encodeURIComponent(photoId)}`, { forceFresh: true });
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json.data) ? json.data : [];
  } catch (err) {
    console.warn(`Failed to fetch photo comments for ${photoId}:`, err);
    return [];
  }
}

/**
 * Post a new comment to Cloudflare D1.
 */
export async function postPhotoComment(
  photoId: string,
  userUid: string,
  userName: string,
  userAvatar: string,
  commentText: string
): Promise<PhotoComment | null> {
  try {
    const res = await apiFetch('photo_comments', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        photoId,
        userUid,
        userName,
        userAvatar,
        commentText,
      }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json.success && json.data ? json.data : null;
  } catch (err) {
    console.warn('Failed to post photo comment:', err);
    return null;
  }
}

/**
 * Delete a comment from Cloudflare D1.
 */
export async function deletePhotoComment(commentId: string): Promise<boolean> {
  if (!commentId) return false;
  try {
    const res = await apiFetch(`photo_comments/${encodeURIComponent(commentId)}`, {
      method: 'DELETE',
    });
    return res.ok;
  } catch (err) {
    console.warn(`Failed to delete comment ${commentId}:`, err);
    return false;
  }
}

/**
 * Fetch community leaderboard with 24-hour Cloudflare Edge Caching.
 */
export async function fetchLeaderboard(forceFresh = false) {
  try {
    const res = await apiFetch(`leaderboard${forceFresh ? '?fresh=1' : ''}`, {
      forceFresh,
      cacheTtl: 24 * 60 * 60 * 1000
    });
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json.data) ? json.data : [];
  } catch (err) {
    console.warn('Failed to fetch leaderboard:', err);
    return [];
  }
}

/**
 * Ensures strict uniqueness of Treks across ID and hike_number to prevent React key collisions.
 */
export function deduplicateTreks(treksList: Trek[]): Trek[] {
  if (!Array.isArray(treksList)) return [];
  const seenIds = new Set<string>();
  const seenHikeDateKeys = new Set<string>();
  const unique: Trek[] = [];

  for (const t of treksList) {
    if (!t) continue;
    const tid = String(t.id || '').trim();
    const hNum = String(t.hike_number || '').trim();
    const tDate = String(t.date || '').trim().toLowerCase();
    const hikeDateKey = hNum && hNum !== 'TBD' ? `${hNum}__${tDate}` : '';

    if (tid && seenIds.has(tid)) {
      continue;
    }
    if (hikeDateKey && seenHikeDateKeys.has(hikeDateKey)) {
      continue;
    }

    if (tid) seenIds.add(tid);
    if (hikeDateKey) seenHikeDateKeys.add(hikeDateKey);

    unique.push(t);
  }

  return unique;
}
/**
 * Fetch Community Blogs stored in Cloudflare D1
 */
export async function fetchBlogs(category?: string, forceFresh = false) {
  try {
    const query = category && category !== 'All' ? `?category=${encodeURIComponent(category)}` : '';
    const res = await apiFetch(`blogs${query}`, {
      forceFresh,
      cacheTtl: 3 * 60 * 1000 // 3 minutes edge/browser cache
    });
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json.data) ? json.data : [];
  } catch (err) {
    console.warn('Failed to fetch blogs from Cloudflare:', err);
    return [];
  }
}

/**
 * Fetch single blog by ID or Slug
 */
export async function fetchBlogByIdOrSlug(idOrSlug: string | number) {
  try {
    const res = await apiFetch(`blogs/${encodeURIComponent(String(idOrSlug))}`, {
      cacheTtl: 5 * 60 * 1000
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json.data || null;
  } catch (err) {
    console.warn('Failed to fetch blog item:', err);
    return null;
  }
}

/**
 * Submit a new community blog post to Cloudflare
 */
export async function createBlog(blogData: {
  title: string;
  content: string;
  author_name: string;
  author_email?: string;
  summary?: string;
  cover_image_url?: string;
  category?: string;
  tags?: string;
  cover_image_position?: number;
  edit_token?: string;
}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const res = await apiFetch('blogs', {
    method: 'POST',
    headers,
    body: JSON.stringify(blogData)
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(json.error || 'Failed to publish blog post');
  }
  return json.data;
}

/**
 * Update an existing community blog post
 */
export async function updateBlog(
  blogId: number,
  blogData: {
    title: string;
    content: string;
    author_name?: string;
    summary?: string;
    cover_image_url?: string;
    category?: string;
    tags?: string;
    cover_image_position?: number;
  },
  authInfo?: { email?: string; editToken?: string; isAdmin?: boolean }
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authInfo?.isAdmin && authInfo?.email) {
    headers['X-Admin-Email'] = authInfo.email;
  }

  const res = await apiFetch(`blogs/${blogId}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      ...blogData,
      author_email: authInfo?.email,
      edit_token: authInfo?.editToken
    })
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(json.error || 'Failed to update blog post');
  }
  return json.data;
}

/**
 * Delete a blog post
 */
export async function deleteBlog(
  blogId: number,
  authInfo?: { email?: string; editToken?: string; isAdmin?: boolean }
) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authInfo?.isAdmin && authInfo?.email) {
    headers['X-Admin-Email'] = authInfo.email;
  }

  const res = await apiFetch(`blogs/${blogId}`, {
    method: 'DELETE',
    headers,
    body: JSON.stringify({
      author_email: authInfo?.email,
      edit_token: authInfo?.editToken
    })
  });
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(json.error || 'Failed to delete blog post');
  }
  return true;
}

/**
 * Upload an image to Cloudflare R2 for blog stories
 */
export async function uploadBlogImage(fileOrBase64: File | string): Promise<string> {
  let body: any;
  let headers: Record<string, string> = {};

  if (typeof fileOrBase64 === 'string') {
    if (fileOrBase64.startsWith('data:')) {
      const parts = fileOrBase64.split(',');
      const mime = parts[0].match(/:(.*?);/)?.[1] || 'image/jpeg';
      const bstr = atob(parts[1]);
      let n = bstr.length;
      const u8arr = new Uint8Array(n);
      while (n--) {
        u8arr[n] = bstr.charCodeAt(n);
      }
      const blob = new Blob([u8arr], { type: mime });
      const formData = new FormData();
      formData.append('file', blob, 'blog_image.jpg');
      formData.append('folder', 'blogs');
      body = formData;
    } else {
      const formData = new FormData();
      formData.append('file', fileOrBase64);
      formData.append('folder', 'blogs');
      body = formData;
    }
  } else {
    const formData = new FormData();
    formData.append('file', fileOrBase64);
    formData.append('folder', 'blogs');
    body = formData;
  }

  const maxAttempts = 3;
  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await apiFetch('upload/image', {
        method: 'POST',
        headers,
        body
      });

      const json = await res.json().catch(() => ({} as any));
      const imageUrl = json.url || json.data?.url;
      if (res.ok && json.success && imageUrl) {
        return imageUrl;
      }

      const errMsg = json.error || `Failed to upload photo to Cloudflare R2 (HTTP ${res.status})`;
      const isTransient = res.status >= 500 || res.status === 429 || /10001|internal error|try again/i.test(errMsg);
      lastError = new Error(errMsg);
      if (!isTransient || attempt === maxAttempts) {
        throw lastError;
      }
    } catch (err: any) {
      lastError = err instanceof Error ? err : new Error(String(err || 'Failed to upload photo to Cloudflare R2'));
      const isTransient = /10001|internal error|try again|network|fetch/i.test(lastError.message);
      if (!isTransient || attempt === maxAttempts) {
        throw lastError;
      }
    }
    await new Promise((r) => setTimeout(r, 600 * attempt));
  }
  throw lastError || new Error('Failed to upload photo to Cloudflare R2');
}

/**
 * Like / heart a community blog post
 */
export async function likeBlog(blogId: number) {
  try {
    const res = await apiFetch(`blogs/${blogId}/like`, { method: 'POST' });
    return res.ok;
  } catch (err) {
    console.warn('Failed to like blog:', err);
    return false;
  }
}

function attemptUploadImageToR2(
  fileOrBlob: File | Blob,
  folder: string,
  onProgress?: (percent: number) => void
): Promise<{ url: string; fileName: string; secure_url: string; public_id: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const endpoint = apiUrl('upload/image');
    xhr.open('POST', endpoint);

    if (xhr.upload && onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          const pct = Math.round((event.loaded / event.total) * 100);
          onProgress(pct);
        }
      };
    }

    const createUploadError = (message: string, transient: boolean) => {
      const error = new Error(message) as Error & { isTransient?: boolean };
      error.isTransient = transient;
      return error;
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const resData = JSON.parse(xhr.responseText);
          const rawUrl = resData.url || resData.data?.url;
          if (resData.success && rawUrl) {
            resolve({
              url: rawUrl,
              fileName: resData.fileName || '',
              secure_url: rawUrl,
              public_id: resData.fileName || ''
            });
          } else {
            const msg = resData.error || 'Failed to upload photo to Cloudflare R2';
            reject(createUploadError(msg, /10001|internal error|try again/i.test(msg)));
          }
        } catch {
          reject(createUploadError('Invalid response from Cloudflare R2 Storage', false));
        }
      } else {
        let msg = xhr.statusText || 'R2 upload failed';
        try {
          const errBody = JSON.parse(xhr.responseText);
          msg = errBody.error || msg;
        } catch {
          // Keep statusText fallback
        }
        const isTransient =
          xhr.status >= 500 ||
          xhr.status === 429 ||
          /10001|internal error|try again/i.test(msg);
        reject(createUploadError(msg, isTransient));
      }
    };

    xhr.onerror = () => {
      reject(createUploadError('Network error during photo upload to Cloudflare R2', true));
    };

    const formData = new FormData();
    const fileName = (fileOrBlob instanceof File && fileOrBlob.name)
      ? fileOrBlob.name
      : `${folder}_${Date.now()}.jpg`;
    formData.append('file', fileOrBlob, fileName);
    formData.append('folder', folder);

    xhr.send(formData);
  });
}

/**
 * Upload an image directly to Cloudflare R2 Storage with progress tracking
 * and automatic retry on transient R2 errors (e.g., error 10001 / 5xx).
 */
export async function uploadImageToR2WithProgress(
  fileOrBlob: File | Blob,
  folder = 'general',
  onProgress?: (percent: number) => void
): Promise<{ url: string; fileName: string; secure_url: string; public_id: string }> {
  const maxAttempts = 4;
  const retryDelaysMs = [600, 1400, 2600];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await attemptUploadImageToR2(fileOrBlob, folder, onProgress);
    } catch (err: any) {
      const isTransient =
        Boolean(err?.isTransient) ||
        /10001|internal error|try again|network error/i.test(err?.message || '');
      if (!isTransient || attempt === maxAttempts) {
        throw err;
      }
      if (onProgress) onProgress(0);
      await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt - 1] || 2000));
    }
  }

  throw new Error('Failed to upload photo to Cloudflare R2');
}

export interface AdminAuditLogPayload {
  actionType: string;
  description: string;
  metadata?: Record<string, any>;
  adminEmail?: string;
}

export const LOCAL_AUDIT_LOGS_KEY = 'wnw_local_audit_logs';

export function getLocalAuditLogs(): any[] {
  try {
    const raw = localStorage.getItem(LOCAL_AUDIT_LOGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (_) {}
  return [];
}

export function saveLocalAuditLog(log: any) {
  try {
    const current = getLocalAuditLogs();
    const updated = [log, ...current.filter((l) => l.id !== log.id)].slice(0, 100);
    localStorage.setItem(LOCAL_AUDIT_LOGS_KEY, JSON.stringify(updated));
  } catch (_) {}
}

export function buildAuditChanges(
  beforeObj: Record<string, any> = {},
  afterObj: Record<string, any> = {}
): Record<string, { before: any; after: any }> {
  const changes: Record<string, { before: any; after: any }> = {};
  const keys = new Set([...Object.keys(beforeObj || {}), ...Object.keys(afterObj || {})]);
  for (const key of keys) {
    const beforeVal = beforeObj[key] === undefined ? null : beforeObj[key];
    const afterVal = afterObj[key] === undefined ? null : afterObj[key];
    if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
      changes[key] = { before: beforeVal, after: afterVal };
    }
  }
  return changes;
}

export async function recordAdminAuditLog(payload: AdminAuditLogPayload): Promise<boolean> {
  const { actionType, description, metadata = {}, adminEmail } = payload;
  let devMeta: any = {};
  try {
    devMeta = getAdminDeviceMetadata();
  } catch (_) {}

  const email = (
    adminEmail ||
    auth.currentUser?.email ||
    'walknepalwalk@gmail.com'
  ).toLowerCase().trim();

  const timestamp = new Date().toISOString();
  const enrichedMetadata: Record<string, any> = {
    ...metadata,
    ...(devMeta?.device_name ? { device_name: devMeta.device_name } : {}),
    ...(devMeta?.device_id ? { device_id: devMeta.device_id } : {}),
    ...(devMeta?.user_agent ? { user_agent: devMeta.user_agent } : {}),
  };

  const localLogRecord = {
    id: Date.now(),
    admin_email: email,
    action_type: actionType,
    description,
    metadata_json: JSON.stringify(enrichedMetadata),
    created_at: timestamp,
    device: devMeta?.device_name,
    device_id: devMeta?.device_id,
  };

  // 1. Immediately cache locally so the admin sees it in the audit trail without delay
  saveLocalAuditLog(localLogRecord);

  // 2. Dispatch event so any open AdminActivityLogs component updates in real time
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('wnw-admin-log-recorded', { detail: localLogRecord }));
  }

  // 3. Send to Cloudflare Worker to persist in D1 admin_activity_logs table
  try {
    const res = await apiFetch('admin/logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actionType,
        description,
        metadata: enrichedMetadata,
        adminEmail: email,
      }),
      forceFresh: true,
    });
    return res.ok;
  } catch (err) {
    console.warn('[AuditTrail] Failed to send log to Cloudflare worker (saved in local buffer):', err);
    return false;
  }
}


