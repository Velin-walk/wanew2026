/**
 * Walk Nepal Walk API - Cloudflare Worker
 * Direct D1 & R2 Backend for Walk Nepal Walk Application
 * 
 * Bindings required in Cloudflare Worker configuration:
 * - D1 Database Binding: DB (bound to your D1 database, e.g., walk-nepal-walk-db)
 * - R2 Bucket Binding: BUCKET (bound to your R2 bucket, e.g., walk-nepal-walk-storage)
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Admin-Email, X-User-Email, X-Edit-Token, *',
};

function jsonResponse(data, status = 200, customHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...customHeaders,
    },
  });
}

function errorResponse(errorMsg, status = 500) {
  return jsonResponse({ success: false, error: errorMsg }, status);
}

const bg = (ctx, p) => (ctx && ctx.waitUntil ? ctx.waitUntil(p) : p.catch(() => {}));

const ADMIN_EMAILS = [
  'velinrai.vr@gmail.com',
  'thingbiraj77@gmail.com',
  'business.seekscape@gmail.com',
  'salinatmg.npl@gmail.com',
  'wanewasalina@gmail.com',
  'sundargurung110@gmail.com',
  'walknepalwalk@gmail.com',
];

const COORDINATOR_EMAILS = [
  'raihochhali@gmail.com',
  'saraswotitamang2004@gmail.com',
  'themusafir29@gmail.com',
  'chiranjibisinghsaud484@gmail.com',
  'sujankhadka6492@gmail.com',
];

let cachedDynamicRoles = null;
let lastDynamicRolesCheck = 0;

async function isAuthorizedAdminOrCoordinator(email, env = null) {
  if (!email || typeof email !== 'string') return false;
  const cleanEmail = email.trim().toLowerCase();
  if (ADMIN_EMAILS.includes(cleanEmail) || COORDINATOR_EMAILS.includes(cleanEmail)) {
    return true;
  }
  const now = Date.now();
  if (cachedDynamicRoles && (now - lastDynamicRolesCheck < 15 * 60 * 1000)) {
    return cachedDynamicRoles.has(cleanEmail);
  }
  if (env && env.DB) {
    try {
      const snap = await env.DB.prepare("SELECT data_json FROM system_snapshots WHERE key = 'admin_roles'").first();
      lastDynamicRolesCheck = now;
      if (snap && snap.data_json) {
        const parsed = typeof snap.data_json === 'string' ? JSON.parse(snap.data_json) : snap.data_json;
        const set = new Set();
        (parsed.fullAdmins || []).forEach(e => set.add(String(e).toLowerCase().trim()));
        (parsed.coordinators || []).forEach(e => set.add(String(e).toLowerCase().trim()));
        cachedDynamicRoles = set;
        return cachedDynamicRoles.has(cleanEmail);
      }
    } catch (_) {}
  }
  return false;
}

let cachedGoogleJwks = null;
let googleJwksExpiresAt = 0;

function base64UrlToBytes(str) {
  let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function getGoogleJwks() {
  const now = Date.now();
  if (cachedGoogleJwks && now < googleJwksExpiresAt) {
    return cachedGoogleJwks;
  }
  try {
    const res = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.keys) && data.keys.length > 0) {
        cachedGoogleJwks = data.keys;
        googleJwksExpiresAt = now + 6 * 60 * 60 * 1000; // Cache keys for 6 hours
        return cachedGoogleJwks;
      }
    }
  } catch (err) {
    console.warn('Failed to fetch Google JWKS:', err);
  }
  return cachedGoogleJwks || [];
}

async function verifyFirebaseToken(token, request = null) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;

  try {
    const [headerB64, payloadB64, sigB64] = parts;
    const headerStr = new TextDecoder().decode(base64UrlToBytes(headerB64));
    const payloadStr = new TextDecoder().decode(base64UrlToBytes(payloadB64));
    const header = JSON.parse(headerStr);
    const payload = JSON.parse(payloadStr);

    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp < nowSec) {
      return null;
    }
    const expectedProjectId = 'walk-nepal-walk';
    if (payload.aud !== expectedProjectId) {
      return null;
    }
    if (payload.iss !== `https://securetoken.google.com/${expectedProjectId}`) {
      return null;
    }

    const jwks = await getGoogleJwks();
    const matchingKey = jwks.find((k) => k.kid === header.kid);
    if (!matchingKey) {
      return null;
    }

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      matchingKey,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );

    const signedData = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const sigBytes = base64UrlToBytes(sigB64);
    const isValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      sigBytes,
      signedData
    );

    if (!isValid) {
      return null;
    }

    const email = (payload.email || '').trim().toLowerCase();
    const isAdmin = Boolean(email && ADMIN_EMAILS.includes(email));
    const isCoordinator = Boolean(email && COORDINATOR_EMAILS.includes(email));

    return {
      valid: true,
      email,
      emailVerified: payload.email_verified === true,
      phone: payload.phone_number || null,
      name: payload.name || null,
      uid: payload.user_id || payload.sub,
      isAdmin,
      isCoordinator,
    };
  } catch (err) {
    console.warn('Error verifying Firebase token in worker:', err);
    return null;
  }
}

async function getAuthUser(request) {
  if (!request) return null;
  const authHeader = request.headers.get('Authorization') || request.headers.get('authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (bearerToken) {
    const verified = await verifyFirebaseToken(bearerToken, request);
    if (verified) return verified;
  }
  return null;
}

const USER_RESOLVE_TTL_MS = 5 * 60 * 1000;
const userResolveCache = new Map(); // uid -> { id, at, sig }

function normalizePhoneE164(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (!cleaned) return null;
  if (cleaned.startsWith('00')) cleaned = '+' + cleaned.slice(2);
  if (/^\+[1-9]\d{6,14}$/.test(cleaned)) return cleaned;
  if (/^9\d{9}$/.test(cleaned)) return '+977' + cleaned;
  if (/^09\d{9}$/.test(cleaned)) return '+977' + cleaned.slice(1);
  if (/^9779\d{9}$/.test(cleaned)) return '+' + cleaned;
  return null;
}

async function resolveUser(env, fb) {
  if (!env || !env.DB || !fb || !fb.uid) return null;

  const contacts = [['uid', String(fb.uid)]];
  const cleanEmail = fb.emailVerified && fb.email ? String(fb.email).trim().toLowerCase() : '';
  if (cleanEmail) contacts.push(['email', cleanEmail]);
  const normPhone = fb.phone ? normalizePhoneE164(String(fb.phone)) : null;
  if (normPhone) contacts.push(['phone', normPhone]);

  const sig = `${fb.uid}|${cleanEmail}|${normPhone || ''}`;
  const now = Date.now();
  const cached = userResolveCache.get(fb.uid);
  if (cached && (now - cached.at < USER_RESOLVE_TTL_MS) && cached.sig === sig) {
    return cached.id;
  }

  const whereClauses = contacts.map(() => '(type = ? AND value = ?)').join(' OR ');
  const whereParams = contacts.flat();
  const { results: existingRows } = await env.DB.prepare(
    `SELECT user_id, type, value FROM user_contacts WHERE ${whereClauses}`
  ).bind(...whereParams).all();

  const matched = existingRows || [];
  const uidMatch = matched.find((r) => r.type === 'uid');
  const emailMatch = matched.find((r) => r.type === 'email');
  const phoneMatch = matched.find((r) => r.type === 'phone');
  let userId = (uidMatch || emailMatch || phoneMatch)?.user_id || null;
  const isNewUser = !userId;

  if (isNewUser) {
    userId = crypto.randomUUID();
  }

  const existingSet = new Set(matched.map((r) => `${r.type}\0${r.value}`));
  const missingContacts = contacts.filter(([t, v]) => !existingSet.has(`${t}\0${v}`));

  if (isNewUser || missingContacts.length > 0) {
    const stmts = [];
    if (isNewUser) {
      const seedName = fb.name ? String(fb.name).trim().slice(0, 100) : null;
      stmts.push(
        env.DB.prepare(
          'INSERT OR IGNORE INTO users (id, display_name) VALUES (?, ?)'
        ).bind(userId, seedName)
      );
    }
    for (const [type, value] of missingContacts) {
      stmts.push(
        env.DB.prepare(
          'INSERT OR IGNORE INTO user_contacts (user_id, type, value) VALUES (?, ?, ?)'
        ).bind(userId, type, value)
      );
    }
    const batchResults = await env.DB.batch(stmts);

    // Handle parallel first-login race: if a concurrent request inserted the contact first, adopt its user_id
    if (isNewUser && batchResults.slice(1).every((r) => (r?.meta?.changes ?? 0) === 0)) {
      const { results: winnerRows } = await env.DB.prepare(
        `SELECT user_id, type FROM user_contacts WHERE ${whereClauses}`
      ).bind(...whereParams).all();
      const winner = (winnerRows || []).find((r) => r.type === 'uid') || (winnerRows || [])[0];
      if (winner?.user_id && winner.user_id !== userId) {
        await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId).run().catch(() => {});
        userId = winner.user_id;
      }
    }
  }

  if (userResolveCache.size > 2000) userResolveCache.clear();
  userResolveCache.set(fb.uid, { id: userId, at: now, sig });
  return userId;
}

function cleanLightweightData(parsedObj, isListView = true, depth = 0) {
  if (!parsedObj || typeof parsedObj !== 'object' || depth > 8) return parsedObj;
  
  for (const key in parsedObj) {
    if (Object.prototype.hasOwnProperty.call(parsedObj, key)) {
      if (typeof parsedObj[key] === 'string') {
        // Strip duplicate heavy base64 strings (such as cover images or day-by-day images)
        if (parsedObj[key].startsWith('data:image') || (isListView && parsedObj[key].startsWith('data:'))) {
          parsedObj[key] = '';
        }
        // Truncate extremely long texts/coordinates in list view to keep payload under 100KB
        else if (isListView && parsedObj[key].length > 500) {
          parsedObj[key] = parsedObj[key].substring(0, 200) + '... (truncated for list performance)';
        }
        else if (parsedObj[key].length > 10000) {
          parsedObj[key] = parsedObj[key].substring(0, 100) + '... (truncated for performance)';
        }
      } else if (typeof parsedObj[key] === 'object' && parsedObj[key] !== null) {
        cleanLightweightData(parsedObj[key], isListView, depth + 1);
      }
    }
  }
  return parsedObj;
}

const MAX_BASE64_DEPTH = 8;
const MAX_BASE64_SIZE = 5 * 1024 * 1024; // 5MB guard against Worker RAM limit

async function processBase64Images(obj, env, urlOrigin, prefix = 'img', depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > MAX_BASE64_DEPTH) return obj;

  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const val = obj[key];
      if (typeof val === 'string' && val.startsWith('data:image/') && val.includes(';base64,')) {
        if (val.length > MAX_BASE64_SIZE) {
          console.warn(`[Base64] Skipping oversized base64 image (${Math.round(val.length / 1024)} KB)`);
          continue;
        }
        try {
          const parts = val.split(';base64,');
          const mimePart = parts[0]; // e.g. "data:image/jpeg"
          const base64Data = parts[1];
          const mimeType = mimePart.substring(5); // e.g. "image/jpeg"
          let ext = 'jpg';
          if (mimeType.includes('png')) ext = 'png';
          else if (mimeType.includes('gif')) ext = 'gif';
          else if (mimeType.includes('webp')) ext = 'webp';

          const rand = Math.random().toString(36).substring(2, 7);
          const fileName = `${prefix}_${Date.now()}_${rand}.${ext}`;
          
          // Decode Base64 in Cloudflare Worker environment using native Web API atob
          const binaryString = atob(base64Data);
          const len = binaryString.length;
          const bytes = new Uint8Array(len);
          for (let i = 0; i < len; i++) {
            bytes[i] = binaryString.charCodeAt(i);
          }

          // Trek cover images MUST use Core Worker's BUCKET only, never MapMiners' TRAILS_BUCKET
          const bucket = env.BUCKET;
          if (bucket) {
            await bucket.put(fileName, bytes, {
              httpMetadata: { contentType: mimeType }
            });
            // Update the object key to use the clean, short public R2 URL
            obj[key] = `${urlOrigin}/images/${fileName}`;
            console.log(`Successfully moved Base64 image to R2: ${fileName}`);
          }
        } catch (err) {
          console.error('Error processing and uploading Base64 image to R2:', err);
        }
      } else if (typeof val === 'object' && val !== null) {
        await processBase64Images(val, env, urlOrigin, prefix, depth + 1);
      }
    }
  }
  return obj;
}

// Native Cloudflare Edge Cache API Helpers (Zero-Cost RAM Caching at the Edge)
async function matchEdgeCache(request) {
  try {
    if (typeof caches !== 'undefined' && caches.default) {
      return await caches.default.match(request);
    }
  } catch (_) {}
  return null;
}

async function putEdgeCache(request, response, ctx, ttlSeconds = 300) {
  try {
    if (typeof caches !== 'undefined' && caches.default && response && response.ok) {
      const cloned = response.clone();
      const cachedResponse = new Response(cloned.body, {
        status: cloned.status,
        statusText: cloned.statusText,
        headers: new Headers(cloned.headers)
      });
      cachedResponse.headers.set('Cache-Control', `public, max-age=${ttlSeconds}, s-maxage=${ttlSeconds}`);
      cachedResponse.headers.set('X-Edge-Cache', 'HIT');
      if (ctx && ctx.waitUntil) {
        ctx.waitUntil(caches.default.put(request, cachedResponse));
      } else {
        await caches.default.put(request, cachedResponse);
      }
    }
  } catch (_) {}
}

async function purgeEdgeCache(urlList, ctx) {
  try {
    if (typeof caches !== 'undefined' && caches.default && Array.isArray(urlList)) {
      for (const u of urlList) {
        const req = new Request(u);
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(caches.default.delete(req));
        } else {
          await caches.default.delete(req);
        }
      }
    }
  } catch (_) {}
}

const memLogsCount = new Map();

function buildAuditChanges(beforeObj = {}, afterObj = {}) {
  const changes = {};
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

async function logAdminActivity(env, request, actionType, description, metadata = {}) {
  if (!env || !env.DB) return;
  try {
    memLogsCount.clear();
    const rawEmail = request.headers.get('X-Admin-Email') || request.headers.get('x-admin-email');
    const adminEmail = (rawEmail || 'walknepalwalk@gmail.com').trim().toLowerCase();
    
    // Capture real physical device identification headers passed by admin client
    const devName = request.headers.get('X-Admin-Device-Name') || request.headers.get('x-admin-device-name');
    const devId = request.headers.get('X-Admin-Device-Id') || request.headers.get('x-admin-device-id');
    const devUa = request.headers.get('User-Agent') || request.headers.get('user-agent');
    const enrichedMetadata = {
      ...(metadata || {}),
      ...(devName && !metadata?.device_name ? { device_name: devName } : {}),
      ...(devId && !metadata?.device_id ? { device_id: devId } : {}),
      ...(devUa && !metadata?.user_agent ? { user_agent: devUa } : {}),
    };

    await env.DB.prepare(`
      INSERT INTO admin_activity_logs (admin_email, action_type, description, metadata_json)
      VALUES (?, ?, ?, ?)
    `).bind(
      adminEmail,
      actionType,
      description,
      JSON.stringify(enrichedMetadata)
    ).run();
  } catch (err) {
    console.error('Failed to log admin activity:', err);
  }
}

/**
 * Recomputes the unified Leaderboard Master Snapshot from D1 registration data and treks.
 * Stored in system_snapshots table for O(1) single-read and Edge-cached delivery.
 */
async function recomputeLeaderboardSnapshot(env, force = false) {
  if (!env || !env.DB) return null;

  try {
    // Check if we can bypass recomputation (throttle for 30 minutes unless forced)
    if (!force) {
      try {
        const lastSnap = await env.DB.prepare(`
          SELECT data_json, updated_at 
          FROM system_snapshots 
          WHERE key = 'leaderboard_master'
        `).first();
        if (lastSnap && lastSnap.updated_at && lastSnap.data_json) {
          const lastUpdated = new Date(lastSnap.updated_at.replace(' ', 'T') + 'Z').getTime();
          const ageMs = Date.now() - lastUpdated;
          if (ageMs < 30 * 60 * 1000) { // 30 minutes throttle
            console.log(`[Leaderboard] Serving throttled snapshot (age: ${Math.round(ageMs/1000)}s)`);
            return typeof lastSnap.data_json === 'string' ? JSON.parse(lastSnap.data_json) : lastSnap.data_json;
          }
        }
      } catch (throttleErr) {
        console.warn('Leaderboard throttle check error:', throttleErr);
      }
    }

    // 2. Fetch completed treks for community timeline and duration classifications
    let completedTreks = [];
    try {
      const { results } = await env.DB.prepare(`
        SELECT hike_number, title, category, hike_date, approx_distance, expected_duration, max_capacity, status
        FROM treks
        WHERE status IS NULL OR status != 'draft'
        ORDER BY hike_date ASC, hike_number ASC
        LIMIT 1000
      `).all();
      completedTreks = results || [];
    } catch (tErr) {
      console.warn('Notice querying treks for leaderboard snapshot:', tErr);
    }

    const trekLookup = new Map();
    let totalCommunityKm = 0;
    let totalHikeKm = 0;
    let totalTrekKm = 0;
    let hikeEventsCount = 0;
    let trekEventsCount = 0;
    let hikesLast30 = 0;
    let longestHike = { name: 'Longest Expedition', dist: 0 };

    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const growthCurve = [];
    const milestones = [];
    const milestoneThresholds = [500, 1000, 2000, 5000, 10000, 20000, 30000, 50000, 75000, 100000];
    let nextMilestoneIdx = 0;

    for (const trek of completedTreks) {
      const hn = String(trek.hike_number || '').trim();
      const distMatch = String(trek.approx_distance || '').match(/(\d+(\.\d+)?)/);
      const dist = distMatch ? parseFloat(distMatch[1]) : 15;

      const durStr = String(trek.expected_duration || '').toLowerCase();
      const durDays = durStr.match(/(\d+)\s*day/);
      const isMultiDayTrek =
        (durDays && parseInt(durDays[1]) > 2) ||
        String(trek.category || '').toLowerCase().includes('trek');

      if (dist > longestHike.dist) {
        longestHike = { name: trek.title || `Hike #${hn}`, dist: Math.round(dist) };
      }

      const participants = Math.max(Number(trek.max_capacity) || 20, 15);
      const communityEventKm = Math.round(dist * participants);

      if (isMultiDayTrek) {
        totalTrekKm += communityEventKm;
        trekEventsCount++;
      } else {
        totalHikeKm += communityEventKm;
        hikeEventsCount++;
      }
      totalCommunityKm = totalHikeKm + totalTrekKm;

      if (trek.hike_date) {
        const tDate = new Date(trek.hike_date);
        if (tDate >= thirtyDaysAgo && tDate <= now) {
          hikesLast30++;
        }
      }

      while (nextMilestoneIdx < milestoneThresholds.length && totalCommunityKm >= milestoneThresholds[nextMilestoneIdx]) {
        milestones.push({
          km: milestoneThresholds[nextMilestoneIdx],
          trek: trek.title || `Hike #${hn}`
        });
        nextMilestoneIdx++;
      }

      if (hn) {
        trekLookup.set(hn, {
          dist,
          isMultiDayTrek,
          date: trek.hike_date || ''
        });
      }

      growthCurve.push({
        event_no: hn || growthCurve.length + 1,
        title: trek.title,
        date: trek.hike_date || '',
        hike_km: totalHikeKm,
        trek_km: totalTrekKm,
        total_km: totalCommunityKm
      });
    }

    // 3. Leaderboard Stats aggregation
    const totalEvents = hikeEventsCount + trekEventsCount;
    const avgDist = totalEvents > 0 ? Math.round(totalCommunityKm / totalEvents) : 25;

    // Use existing snapshot as a base for hikers and stats if available
    // Since the user stated the leaderboard is entirely served from Google Sheet GAS,
    // we preserve the 'stats', 'hikers', 'growthCurve' and 'milestones' fields from the existing snapshot if they exist.
    let existingHikers = [];
    let existingStats = null;
    let existingGrowthCurve = null;
    let existingMilestones = null;
    try {
      const lastSnap = await env.DB.prepare(`
        SELECT data_json FROM system_snapshots WHERE key = 'leaderboard_master'
      `).first();
      if (lastSnap && lastSnap.data_json) {
        const snap = typeof lastSnap.data_json === 'string' ? JSON.parse(lastSnap.data_json) : lastSnap.data_json;
        existingHikers = snap.hikers || [];
        existingStats = snap.stats || null;
        existingGrowthCurve = snap.growthCurve || snap.growth_curve || null;
        existingMilestones = snap.milestones || null;
      }
    } catch (_) {}

    const stats = existingStats || {
      totalHikers: existingHikers.length,
      totalEvents: totalEvents || completedTreks.length,
      totalDistance: totalCommunityKm,
      hikesLast30,
      uniqueHikeParticip: Math.round(existingHikers.length * 0.94),
      hikeEvents: hikeEventsCount || completedTreks.length,
      totalHikeDist: totalHikeKm,
      uniqueTrekParticip: Math.round(existingHikers.length * 0.08),
      trekEvents: trekEventsCount || 16,
      totalTrekDist: totalTrekKm,
      avgDistPerEvent: avgDist,
      longestHike: longestHike.dist > 0 ? longestHike : { name: 'Langtang Valley Circuit', dist: 58 }
    };

    const snapshotPayload = {
      ok: true,
      ts: Date.now(),
      updated_at: new Date().toISOString(),
      stats,
      hikers: existingHikers,
      growthCurve: existingGrowthCurve || growthCurve,
      growth_curve: existingGrowthCurve || growthCurve, // Alias for backward compatibility
      milestones: existingMilestones || milestones
    };

    // 4. Save directly into system_snapshots
    await env.DB.prepare(`
      INSERT INTO system_snapshots (key, data_json, updated_at)
      VALUES ('leaderboard_master', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET
        data_json = excluded.data_json,
        updated_at = CURRENT_TIMESTAMP
    `).bind(JSON.stringify(snapshotPayload)).run();

    return snapshotPayload;
  } catch (err) {
    console.error('Critical error in recomputeLeaderboardSnapshot:', err);
    return null;
  }
}

/**
 * Syncs aggregated participant statistics into the precomputed trek_participant_summary table.
 * Keeps total_pax, male_pax, female_pax, and recent_participants immediately fresh and fast.
 * Optimized with set-based batch operations and sargable queries.
 */
async function updateTrekParticipantSummary(env, hikeNumber) {
  if (!env || !env.DB) return;
  memTreksSnap = null;
  try {
    if (hikeNumber) {
      const cleanH = String(hikeNumber).replace(/^#/, '').trim();
      const hashH = '#' + cleanH;

      let regList = [];
      try {
        const { results } = await env.DB.prepare(`
          SELECT 
            b.id, b.registration_id, b.hike_number, b.full_name,
            COALESCE(NULLIF(TRIM(b.gender), ''), NULLIF(TRIM(r.gender), ''), '') as gender,
            COALESCE(b.age_group, '') as age_group,
            COALESCE(r.pax, 1) as pax,
            b.registration_status,
            COALESCE(b.created_at, b.updated_at, '') as timestamp
          FROM bookings_roster b
          LEFT JOIN registrations r ON r.id = CAST(b.registration_id AS INTEGER)
          WHERE (b.hike_number = ? OR b.hike_number = ?)
            AND LOWER(TRIM(COALESCE(b.registration_status, 'Confirmed'))) = 'confirmed'
            AND LOWER(COALESCE(b.registration_status, '')) NOT LIKE '%cancel%'
            AND LOWER(COALESCE(b.registration_status, '')) NOT LIKE '%waitlist%'
          ORDER BY b.id ASC
        `).bind(cleanH, hashH).all();
        regList = results || [];
      } catch (_) {
        try {
          const { results } = await env.DB.prepare(`
            SELECT 
              b.id, b.registration_id, b.hike_number, b.full_name,
              COALESCE(r.gender, '') as gender,
              COALESCE(r.age_group, '') as age_group,
              COALESCE(r.pax, 1) as pax,
              b.registration_status,
              COALESCE(b.created_at, b.updated_at, '') as timestamp
            FROM bookings_roster b
            LEFT JOIN registrations r ON r.id = CAST(b.registration_id AS INTEGER)
            WHERE (b.hike_number = ? OR b.hike_number = ?)
              AND LOWER(TRIM(COALESCE(b.registration_status, 'Confirmed'))) = 'confirmed'
              AND LOWER(COALESCE(b.registration_status, '')) NOT LIKE '%cancel%'
              AND LOWER(COALESCE(b.registration_status, '')) NOT LIKE '%waitlist%'
            ORDER BY b.id ASC
          `).bind(cleanH, hashH).all();
          regList = results || [];
        } catch (e) {
          regList = [];
        }
      }

      let totalPax = 0;
      let malePax = 0;
      let femalePax = 0;
      const recentParticipants = [];
      const seenIds = new Set();
      const seenNames = new Set();

      for (const reg of regList) {
        const status = String(reg.registration_status || reg.active_status || 'Confirmed').toLowerCase().trim();
        if (status !== 'confirmed' || status.includes('cancel') || status.includes('waitlist') || status === 'rejected') {
          continue;
        }

        const regIdKey = reg.id !== undefined && reg.id !== null ? String(reg.id) : null;
        if (regIdKey && seenIds.has(regIdKey)) continue;
        if (regIdKey) seenIds.add(regIdKey);

        const rawName = (reg.full_name || '').trim();
        const lowerName = rawName.toLowerCase();
        if (!rawName) continue;
        if (!regIdKey && seenNames.has(lowerName)) continue;
        seenNames.add(lowerName);

        const regPax = Number(reg.pax || 1);
        totalPax += regPax;

        const g = String(reg.gender || '').trim().toLowerCase();
        if (g.startsWith('f')) {
          femalePax += regPax;
        } else {
          malePax += regPax;
        }

        const parts = rawName.split(/\s+/).filter(Boolean);
        const anonymized = parts.length > 1
          ? `${parts[0]} ${parts[1].charAt(0)}.`
          : (parts[0] || 'Hiker');
        recentParticipants.push({
          name: anonymized,
          gender: g.startsWith('f') ? 'f' : 'm',
          pax: regPax,
          timestamp: reg.timestamp || ''
        });
      }

      const recentJson = JSON.stringify(recentParticipants);
      for (const keyToSave of [cleanH, hashH]) {
        if (!keyToSave) continue;
        await env.DB.prepare(`
          INSERT INTO trek_participant_summary (hike_number, total_pax, male_pax, female_pax, recent_participants, updated_at)
          VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(hike_number) DO UPDATE SET
            total_pax = excluded.total_pax,
            male_pax = excluded.male_pax,
            female_pax = excluded.female_pax,
            recent_participants = excluded.recent_participants,
            updated_at = CURRENT_TIMESTAMP
        `).bind(
          keyToSave,
          totalPax,
          malePax,
          femalePax,
          recentJson
        ).run();
      }
    } else {
      // Bulk aggregation across all hikes in a single set-based query
      let summaryRows = [];
      try {
        const { results } = await env.DB.prepare(`
          SELECT 
            REPLACE(TRIM(b.hike_number), '#', '') AS clean_hike,
            SUM(COALESCE(r.pax, 1)) AS total_pax,
            SUM(CASE WHEN LOWER(TRIM(COALESCE(r.gender, b.gender, ''))) LIKE 'f%' THEN COALESCE(r.pax, 1) ELSE 0 END) AS female_pax,
            SUM(CASE WHEN LOWER(TRIM(COALESCE(r.gender, b.gender, ''))) LIKE 'f%' THEN 0 ELSE COALESCE(r.pax, 1) END) AS male_pax
          FROM bookings_roster b
          LEFT JOIN registrations r ON r.id = CAST(b.registration_id AS INTEGER)
          WHERE LOWER(TRIM(COALESCE(b.registration_status, 'Confirmed'))) = 'confirmed'
            AND LOWER(COALESCE(b.registration_status, '')) NOT LIKE '%cancel%'
            AND LOWER(COALESCE(b.registration_status, '')) NOT LIKE '%waitlist%'
            AND b.full_name IS NOT NULL AND TRIM(b.full_name) != ''
            AND b.hike_number IS NOT NULL AND TRIM(b.hike_number) != ''
          GROUP BY clean_hike
        `).all();
        summaryRows = results || [];
      } catch (_) {
        const { results } = await env.DB.prepare(`
          SELECT 
            REPLACE(TRIM(b.hike_number), '#', '') AS clean_hike,
            SUM(COALESCE(r.pax, 1)) AS total_pax,
            SUM(CASE WHEN LOWER(TRIM(COALESCE(r.gender, b.gender, ''))) LIKE 'f%' THEN COALESCE(r.pax, 1) ELSE 0 END) AS female_pax,
            SUM(CASE WHEN LOWER(TRIM(COALESCE(r.gender, b.gender, ''))) LIKE 'f%' THEN 0 ELSE COALESCE(r.pax, 1) END) AS male_pax
          FROM bookings_roster b
          LEFT JOIN registrations r ON r.id = CAST(b.registration_id AS INTEGER)
          WHERE LOWER(TRIM(COALESCE(b.registration_status, 'Confirmed'))) = 'confirmed'
            AND LOWER(COALESCE(b.registration_status, '')) NOT LIKE '%cancel%'
            AND LOWER(COALESCE(b.registration_status, '')) NOT LIKE '%waitlist%'
            AND b.full_name IS NOT NULL AND TRIM(b.full_name) != ''
            AND b.hike_number IS NOT NULL AND TRIM(b.hike_number) != ''
          GROUP BY clean_hike
        `).all();
        summaryRows = results || [];
      }

      if (summaryRows.length > 0) {
        const stmts = [];
        for (const row of summaryRows) {
          const cHike = row.clean_hike;
          if (!cHike) continue;
          const total = Number(row.total_pax) || 0;
          const female = Number(row.female_pax) || 0;
          const male = Number(row.male_pax) || 0;
          for (const k of [cHike, '#' + cHike]) {
            stmts.push(
              env.DB.prepare(`
                INSERT INTO trek_participant_summary (hike_number, total_pax, male_pax, female_pax, updated_at)
                VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(hike_number) DO UPDATE SET
                  total_pax = excluded.total_pax,
                  male_pax = excluded.male_pax,
                  female_pax = excluded.female_pax,
                  updated_at = CURRENT_TIMESTAMP
              `).bind(k, total, male, female)
            );
          }
        }
        for (let i = 0; i < stmts.length; i += 50) {
          await env.DB.batch(stmts.slice(i, i + 50));
        }
      }
    }
  } catch (err) {
    console.warn('Notice updating trek_participant_summary table:', err);
  }
}

const TREKS_SNAP_KEY = 'snapshots/treks_list.json';
let memTreksSnap = null;
let memTreksSnapAt = 0;

async function rebuildTreksSnapshot(env) {
  if (!env || !env.DB) return null;
  let results = [];
  try {
    const { results: joined } = await env.DB.prepare(`
      SELECT 
        t.hike_number, t.id, t.title, t.category, t.status, t.cover_image_url,
        t.hike_date, t.min_price, t.max_price, t.currency, t.meeting_point,
        t.meeting_time, t.expected_duration, t.difficulty, t.approx_distance,
        t.elevation_range, t.elevation_gross, t.ending_point, t.team_leader,
        t.whatsapp_link, t.itinerary_link, t.faq_link, t.max_capacity,
        t.author_email, t.created_at, t.updated_at, t.data_json,
        e.execution_status,
        e.is_cancelled as exec_is_cancelled,
        e.cancellation_reason as exec_cancellation_reason,
        e.capacity as exec_capacity,
        e.assigned_leader as exec_assigned_leader,
        COALESCE(s.total_pax, 0) as agg_total_pax,
        COALESCE(s.male_pax, 0) as agg_male_pax,
        COALESCE(s.female_pax, 0) as agg_female_pax,
        s.recent_participants as agg_recent_json
      FROM treks t
      LEFT JOIN event_executions e ON (
        t.hike_number = e.hike_number
      )
      LEFT JOIN trek_participant_summary s
        ON s.hike_number = t.hike_number
      ORDER BY t.created_at DESC
    `).all();
    results = joined || [];
  } catch (joinErr) {
    try {
      const { results: rawTreks } = await env.DB.prepare(
        'SELECT * FROM treks ORDER BY created_at DESC'
      ).all();
      results = rawTreks || [];
    } catch (rawErr) {
      results = [];
    }
  }

  const data = (results || []).map((row) => {
    let parsedData = {};
    try {
      const rawData = row.data_json || row.data || '{}';
      parsedData = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
      cleanLightweightData(parsedData);
    } catch (e) {}

    const execCapacity = (row.exec_capacity !== null && row.exec_capacity !== undefined && Number(row.exec_capacity) > 0)
      ? Number(row.exec_capacity)
      : (Number(row.max_capacity) || 25);
    const execLeader = (row.exec_assigned_leader && String(row.exec_assigned_leader).trim())
      ? String(row.exec_assigned_leader).trim()
      : (row.team_leader || 'Walk Nepal Walk Guide');

    if (row.exec_is_cancelled !== undefined) {
      parsedData.is_cancelled = row.exec_is_cancelled === 1;
    }
    if (row.exec_cancellation_reason !== undefined) {
      parsedData.cancellation_reason = row.exec_cancellation_reason;
    }
    if (row.execution_status !== undefined) {
      parsedData.execution_status = row.execution_status;
    }
    parsedData.maxCapacity = execCapacity;
    parsedData.teamLeader = execLeader;

    let recentParticipants = [];
    try {
      if (row.agg_recent_json) {
        recentParticipants = typeof row.agg_recent_json === 'string'
          ? JSON.parse(row.agg_recent_json)
          : row.agg_recent_json;
      }
    } catch (_) {}

    const totalPax = Number(row.agg_total_pax) || 0;
    const malePax = Number(row.agg_male_pax) || 0;
    const femalePax = Number(row.agg_female_pax) || 0;

    return {
      ...row,
      max_capacity: execCapacity,
      capacity: execCapacity,
      team_leader: execLeader,
      leader: execLeader,
      hikeNumber: row.hike_number,
      hike_number: row.hike_number,
      participants: totalPax,
      registered_pax: totalPax,
      participants_by_gender: {
        total: totalPax,
        male: malePax,
        female: femalePax,
      },
      recent_participants: recentParticipants,
      data: parsedData,
    };
  });

  const payload = JSON.stringify({ success: true, data });
  memTreksSnap = payload;
  memTreksSnapAt = Date.now();

  if (env.BUCKET) {
    try {
      await env.BUCKET.put(TREKS_SNAP_KEY, payload, {
        httpMetadata: { contentType: 'application/json' }
      });
    } catch (r2Err) {
      console.warn('Could not store treks snapshot in R2:', r2Err);
    }
  }

  return payload;
}

async function getTreksSnapshot(env, forceFresh = false) {
  const now = Date.now();
  if (!forceFresh && memTreksSnap && (now - memTreksSnapAt < 30000)) {
    return memTreksSnap;
  }

  if (!forceFresh && env.BUCKET) {
    try {
      const obj = await env.BUCKET.get(TREKS_SNAP_KEY);
      if (obj) {
        const text = await obj.text();
        if (text) {
          memTreksSnap = text;
          memTreksSnapAt = now;
          return text;
        }
      }
    } catch (_) {}
  }

  // Only rebuild if none exists yet in R2 or if forceFresh is requested
  return await rebuildTreksSnapshot(env);
}

let indexesEnsured = false;
function ensureDbIndexes(env, ctx) {
  if (indexesEnsured || !env || !env.DB) return;
  indexesEnsured = true;
  const p = env.DB.batch([
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_executions_hike_number ON event_executions (hike_number)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_treks_created_at ON treks (created_at DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_treks_hike_number ON treks (hike_number)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_community_trails_uploaded_at ON community_trails (uploaded_at DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_trek_photos_uploaded_at ON trek_photos (uploaded_at DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_trek_photos_trek_id ON trek_photos (trek_id)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_logs_created ON admin_activity_logs (created_at DESC, id DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_logs_action ON admin_activity_logs (action_type, created_at DESC, id DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_logs_email ON admin_activity_logs (admin_email, created_at DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_reg_hike ON registrations (hike_number)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_reg_email ON registrations (email_address)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_reg_ts ON registrations (timestamp DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_roster_regid ON bookings_roster (registration_id)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_roster_hike ON bookings_roster (hike_number)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_roster_hike_status ON bookings_roster (hike_number, registration_status)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_behavior_created ON user_behavior_events (created_at DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback (submitted_at DESC)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_feedback_hike ON feedback (hike_number)'),
  ]).catch(() => {});
  if (ctx && ctx.waitUntil) {
    ctx.waitUntil(p);
  }
}

let regGuideColsEnsured = false;
function isMissingGuideColumnError(err) {
  const msg = String(err && err.message ? err.message : err || '');
  return /no such column.*(lead_guide|assistant_guides|phone_call|whatsapp_group)|has no column named (lead_guide|assistant_guides|phone_call|whatsapp_group)/i.test(msg);
}
async function ensureRegistrationGuideColumns(env) {
  if (regGuideColsEnsured || !env || !env.DB) return;
  try {
    await Promise.all([
      env.DB.prepare('ALTER TABLE registrations ADD COLUMN lead_guide TEXT').run().catch(() => {}),
      env.DB.prepare('ALTER TABLE registrations ADD COLUMN assistant_guides TEXT').run().catch(() => {}),
      env.DB.prepare('ALTER TABLE bookings_roster ADD COLUMN lead_guide TEXT').run().catch(() => {}),
      env.DB.prepare('ALTER TABLE bookings_roster ADD COLUMN assistant_guides TEXT').run().catch(() => {}),
      env.DB.prepare('ALTER TABLE bookings_roster ADD COLUMN phone_call INTEGER DEFAULT 0').run().catch(() => {}),
      env.DB.prepare('ALTER TABLE bookings_roster ADD COLUMN whatsapp_group INTEGER DEFAULT 0').run().catch(() => {}),
    ]);
    regGuideColsEnsured = true;
  } catch (_) {}
}

function normalizeAssistantGuidesList(val) {
  if (Array.isArray(val)) {
    return Array.from(new Set(val.map((s) => String(s || '').trim()).filter(Boolean)));
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return Array.from(new Set(parsed.map((s) => String(s || '').trim()).filter(Boolean)));
        }
      } catch (_) {}
    }
    return Array.from(new Set(trimmed.split(',').map((s) => s.trim()).filter(Boolean)));
  }
  return [];
}

async function syncTrekAssistantGuidesToRegistrations(env, hikeNumber, assistantGuides) {
  if (!env || !env.DB || !hikeNumber) return;
  const cleanNum = String(hikeNumber).replace(/^#/, '').trim();
  if (!cleanNum || cleanNum.toUpperCase() === 'TBD' || cleanNum.toUpperCase() === 'PRIVATE') return;
  const hashNum = '#' + cleanNum;
  const asstJson = JSON.stringify(normalizeAssistantGuidesList(assistantGuides));
  try {
    await env.DB.prepare(
      "UPDATE registrations SET assistant_guides = ? WHERE hike_number = ? OR hike_number = ? OR REPLACE(TRIM(hike_number), '#', '') = ?"
    ).bind(asstJson, cleanNum, hashNum, cleanNum).run();
  } catch (_) {}
  try {
    await env.DB.prepare(
      "UPDATE bookings_roster SET assistant_guides = ? WHERE hike_number = ? OR hike_number = ? OR REPLACE(TRIM(hike_number), '#', '') = ?"
    ).bind(asstJson, cleanNum, hashNum, cleanNum).run();
  } catch (_) {}
}

let blogsTableEnsured = false;
async function ensureBlogsTable(env) {
  if (blogsTableEnsured || !env || !env.DB) return;
  try {
    await env.DB.prepare(`
      CREATE TABLE IF NOT EXISTS blogs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT UNIQUE,
        title TEXT NOT NULL,
        summary TEXT,
        content TEXT NOT NULL,
        cover_image_url TEXT,
        author_name TEXT NOT NULL,
        author_email TEXT,
        category TEXT DEFAULT 'Trail Stories',
        tags TEXT,
        reading_time_mins INTEGER DEFAULT 3,
        likes_count INTEGER DEFAULT 0,
        views_count INTEGER DEFAULT 0,
        edit_token TEXT,
        status TEXT DEFAULT 'published',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `).run();
    await env.DB.prepare('ALTER TABLE blogs ADD COLUMN edit_token TEXT').run().catch(() => {});
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_blogs_status_created ON blogs(status, created_at DESC)').run().catch(() => {});
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS idx_blogs_slug ON blogs(slug)').run().catch(() => {});
    blogsTableEnsured = true;
  } catch (err) {
    console.warn('ensureBlogsTable warning:', err && err.message);
  }
}

const edgeTtl = (p) => {
  if (p === '/blogs' || p === '/api/blogs') return 120;
  if (p === '/notice' || p === '/trek-leaders') return 120;
  if (p === '/feedback' || p === '/photo_comments') return 120;
  return 0;
};

const worker = {
  async fetch(request, env, ctx) {
    if (request.method !== 'GET') return worker.handle(request, env, ctx);
    const u = new URL(request.url);
    const ttl = edgeTtl(u.pathname.replace(/\/+$/, ''));
    if (!ttl || u.searchParams.has('fresh')) return worker.handle(request, env, ctx);

    const hit = await matchEdgeCache(request);
    if (hit) return hit;
    const resp = await worker.handle(request, env, ctx);
    await putEdgeCache(request, resp, ctx, ttl); // only caches 2xx
    return resp;
  },

  async handle(request, env, ctx) {
    ensureDbIndexes(env, ctx);

    // Handle CORS preflight
    if (request.method === 'OPTIONS') {
      const reqHeaders = request.headers.get('Access-Control-Request-Headers') || '*';
      return new Response(null, {
        headers: {
          ...corsHeaders,
          'Access-Control-Allow-Headers': reqHeaders,
        }
      });
    }

    const url = new URL(request.url);
    const urlOrigin = url.origin;
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    const ADMIN_ONLY = [
      '/admin/sync-all', '/admin/recompute-leaderboard',
      '/admin/recompute-participant-summary', '/admin/recompute-summaries',
      '/admin/clear-trek-photos', '/admin/clear_trek_photos',
      '/admin/sync-leaderboard-sheet', '/leaderboard/sync',
      '/admin/logs', '/admin/behavior_events/summary',
    ];
    const isAdminWrite = method !== 'GET' && (
      path.includes('/admin/') ||
      path === '/treks' || path === '/treks/sync' || path === '/treks/batch' ||
      (path.startsWith('/treks/') && method !== 'POST') ||
      path === '/registrations/batch' ||
      (method === 'DELETE' && path.startsWith('/registrations/')) ||
      path === '/notice'
    );
    if (ADMIN_ONLY.includes(path) || isAdminWrite) {
      const u = await getAuthUser(request);
      if (!u || !u.isAdmin) return errorResponse('Admin authentication required', 401);
    }
    try {
      // ===== HEALTH CHECK =====
      if (path === '' || path === '/' || path === '/health') {
        return jsonResponse({
          success: true,
          status: 'ok',
          service: 'Walk Nepal Walk Cloudflare API',
          timestamp: new Date().toISOString(),
        });
      }

      // ===== VISITOR GEOLOCATION (CLOUDFLARE EDGE) =====
      if (method === 'GET' && (path === '/geo' || path === '/api/geo')) {
        const country = request.cf?.country || request.headers.get('cf-ipcountry') || 'NP';
        return jsonResponse({
          success: true,
          country: String(country).toUpperCase(),
          isNepal: String(country).toUpperCase() === 'NP'
        });
      }

      // ===== USER IDENTITY & PROFILE (/me) =====
      if ((method === 'GET' || method === 'PATCH') && path === '/me') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        const authUser = await getAuthUser(request);
        if (!authUser) return errorResponse('Authentication required', 401);

        const userId = await resolveUser(env, authUser);
        if (!userId) return errorResponse('Could not resolve user', 500);

        const privateHeaders = { 'Cache-Control': 'private, no-store' };

        if (method === 'GET') {
          const [userRes, contactsRes] = await env.DB.batch([
            env.DB.prepare('SELECT id, display_name, profile_json, created_at FROM users WHERE id = ?').bind(userId),
            env.DB.prepare('SELECT type, value FROM user_contacts WHERE user_id = ? ORDER BY type, value').bind(userId),
          ]);
          const userRow = userRes?.results?.[0];
          let profile = {};
          try {
            profile = userRow?.profile_json ? JSON.parse(userRow.profile_json) : {};
          } catch (_) {
            profile = {};
          }

          return jsonResponse({
            success: true,
            data: {
              id: userId,
              display_name: userRow?.display_name || null,
              profile,
              contacts: contactsRes?.results || [],
              created_at: userRow?.created_at || null,
            },
          }, 200, privateHeaders);
        }

        let body = {};
        try {
          body = await request.json();
        } catch (_) {
          return errorResponse('Invalid JSON body', 400);
        }

        const PROFILE_KEYS = new Set([
          'gender',
          'age_group',
          'emergency_contact',
          'emergency_backup_contact',
          'whatsapp_number',
          'profession',
          'fitness',
          'preferences',
          'trekking_experience',
          'dietary',
        ]);

        const existingRow = await env.DB.prepare(
          'SELECT display_name, profile_json FROM users WHERE id = ?'
        ).bind(userId).first();

        let mergedProfile = {};
        try {
          mergedProfile = existingRow?.profile_json ? JSON.parse(existingRow.profile_json) : {};
        } catch (_) {
          mergedProfile = {};
        }

        if (body.profile !== undefined) {
          if (!body.profile || typeof body.profile !== 'object' || Array.isArray(body.profile)) {
            return errorResponse('profile must be an object', 400);
          }
          for (const [k, v] of Object.entries(body.profile)) {
            if (!PROFILE_KEYS.has(k)) continue;
            if (v === null) {
              delete mergedProfile[k];
            } else {
              mergedProfile[k] = v;
            }
          }
        }

        const profileStr = JSON.stringify(mergedProfile);
        if (new TextEncoder().encode(profileStr).length >= 10240) {
          return errorResponse('Profile payload exceeds 10 KB limit', 400);
        }

        const nextDisplayName = body.display_name !== undefined
          ? (body.display_name === null ? null : String(body.display_name).trim().slice(0, 100))
          : (existingRow?.display_name ?? null);

        await env.DB.prepare(
          'UPDATE users SET display_name = ?, profile_json = ? WHERE id = ?'
        ).bind(nextDisplayName, profileStr, userId).run();

        const { results: contacts } = await env.DB.prepare(
          'SELECT type, value FROM user_contacts WHERE user_id = ? ORDER BY type, value'
        ).bind(userId).all();

        return jsonResponse({
          success: true,
          data: {
            id: userId,
            display_name: nextDisplayName,
            profile: mergedProfile,
            contacts: contacts || [],
          },
        }, 200, privateHeaders);
      }

      // GET /admin/user-identity - Read-only lookup of unified user + user_contacts for Admin/Coordinator profile view
      if (method === 'GET' && path === '/admin/user-identity') {
        if (!env.DB) return jsonResponse({ success: true, data: null });
        const authUser = await getAuthUser(request);
        if (!authUser) return errorResponse('Authentication required', 401);
        const isStaff = Boolean(authUser.isAdmin || authUser.isCoordinator || (await isAuthorizedAdminOrCoordinator(authUser.email, env)));
        if (!isStaff) return errorResponse('Forbidden', 403);

        const privateHeaders = { 'Cache-Control': 'private, no-store' };
        const qUserId = (url.searchParams.get('user_id') || '').trim();
        const qEmail = (url.searchParams.get('email') || '').trim().toLowerCase();
        const qPhoneRaw = (url.searchParams.get('phone') || '').trim();
        const qPhoneE164 = qPhoneRaw ? normalizePhoneE164(qPhoneRaw) : null;
        const qPhoneDigits = qPhoneRaw.replace(/\D/g, '');

        try {
          let resolvedId = qUserId || null;
          if (!resolvedId && qEmail) {
            const row = await env.DB.prepare(
              "SELECT user_id FROM user_contacts WHERE type = 'email' AND value = ? LIMIT 1"
            ).bind(qEmail).first();
            if (row?.user_id) resolvedId = row.user_id;
          }
          if (!resolvedId && qPhoneE164) {
            const row = await env.DB.prepare(
              "SELECT user_id FROM user_contacts WHERE type = 'phone' AND value = ? LIMIT 1"
            ).bind(qPhoneE164).first();
            if (row?.user_id) resolvedId = row.user_id;
          }
          if (!resolvedId && qPhoneDigits.length >= 7) {
            const row = await env.DB.prepare(
              "SELECT user_id FROM user_contacts WHERE type = 'phone' AND value LIKE ? LIMIT 1"
            ).bind(`%${qPhoneDigits.slice(-7)}`).first();
            if (row?.user_id) resolvedId = row.user_id;
          }

          if (!resolvedId) {
            return jsonResponse({ success: true, data: null }, 200, privateHeaders);
          }

          const [userRes, contactsRes] = await env.DB.batch([
            env.DB.prepare('SELECT id, display_name, profile_json, created_at FROM users WHERE id = ?').bind(resolvedId),
            env.DB.prepare('SELECT type, value FROM user_contacts WHERE user_id = ? ORDER BY type, value').bind(resolvedId),
          ]);
          const userRow = userRes?.results?.[0];
          if (!userRow) {
            return jsonResponse({ success: true, data: null }, 200, privateHeaders);
          }

          let profile = {};
          try {
            profile = userRow.profile_json ? JSON.parse(userRow.profile_json) : {};
          } catch (_) {
            profile = {};
          }

          return jsonResponse({
            success: true,
            data: {
              id: userRow.id,
              display_name: userRow.display_name || null,
              profile,
              contacts: contactsRes?.results || [],
              created_at: userRow.created_at || null,
            },
          }, 200, privateHeaders);
        } catch (_) {
          return jsonResponse({ success: true, data: null }, 200, privateHeaders);
        }
      }

      // GET /images/:fileName - Serve R2 uploaded trek cover images
      if (method === 'GET' && path.startsWith('/images/')) {
        const fileName = decodeURIComponent(path.replace('/images/', ''));
        const bucket = env.BUCKET;
        if (!bucket) return errorResponse('R2 Storage binding BUCKET missing', 500);

        const object = await bucket.get(fileName);
        if (!object) {
          return errorResponse('Image not found in R2 storage', 404);
        }

        const headers = new Headers();
        object.writeHttpMetadata(headers);
        headers.set('etag', object.httpEtag);
        
        let contentType = 'image/jpeg';
        if (fileName.endsWith('.png')) contentType = 'image/png';
        else if (fileName.endsWith('.webp')) contentType = 'image/webp';
        else if (fileName.endsWith('.gif')) contentType = 'image/gif';
        
        headers.set('Content-Type', contentType);
        headers.set('Cache-Control', 'public, max-age=2592000'); // Cache for 30 days
        
        return new Response(object.body, {
          headers: {
            ...Object.fromEntries(headers),
            ...corsHeaders
          }
        });
      }

      // POST /upload/image or POST /api/upload/image or POST /images/upload - Direct R2 Image Upload for Covers, Hero, & Gallery
      if (method === 'POST' && (path === '/upload/image' || path === '/api/upload/image' || path === '/images/upload' || path === '/api/images/upload')) {
        const bucket = env.BUCKET;
        if (!bucket) return errorResponse('R2 Storage binding BUCKET missing', 500);

        try {
          const contentTypeHeader = request.headers.get('content-type') || '';
          let fileData = null;
          let originalName = 'image.jpg';
          let mimeType = 'image/jpeg';
          let folder = url.searchParams.get('folder') || 'covers';

          if (contentTypeHeader.includes('multipart/form-data')) {
            const formData = await request.formData();
            const file = formData.get('file') || formData.get('image');
            if (!file) {
              return errorResponse('No file found in multipart form data (field: "file" or "image")', 400);
            }
            folder = formData.get('folder') || folder;
            originalName = file.name || originalName;
            mimeType = file.type || mimeType;
            fileData = await file.arrayBuffer();
          } else {
            // Direct binary upload
            fileData = await request.arrayBuffer();
            mimeType = contentTypeHeader.split(';')[0] || mimeType;
            const paramName = url.searchParams.get('name') || url.searchParams.get('filename');
            if (paramName) originalName = paramName;
          }

          if (!fileData || fileData.byteLength === 0) {
            return errorResponse('Empty file payload received', 400);
          }

          // Generate clean unique filename
          const cleanBase = originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
          const extMatch = cleanBase.match(/\.([a-zA-Z0-9]+)$/);
          let ext = extMatch ? extMatch[1].toLowerCase() : 'jpg';
          if (mimeType.includes('png')) ext = 'png';
          else if (mimeType.includes('webp')) ext = 'webp';
          else if (mimeType.includes('gif')) ext = 'gif';

          const rand = Math.random().toString(36).substring(2, 7);
          const sanitizedFolder = String(folder).replace(/[^a-zA-Z0-9_-]/g, '');
          const fileName = `${sanitizedFolder ? sanitizedFolder + '_' : ''}${Date.now()}_${rand}.${ext}`;

          await bucket.put(fileName, fileData, {
            httpMetadata: { contentType: mimeType }
          });

          const imageUrl = `${urlOrigin}/images/${fileName}`;
          return jsonResponse({
            success: true,
            url: imageUrl,
            fileName,
            size: fileData.byteLength,
            contentType: mimeType,
            message: 'Image uploaded successfully to Cloudflare R2'
          }, 201);
        } catch (uploadErr) {
          console.error('Error handling direct R2 image upload:', uploadErr);
          return errorResponse(`Image upload to R2 failed: ${uploadErr.message}`, 500);
        }
      }

      // ===== TREKS & ADMIN ITINERARIES ENDPOINTS =====
      
      // GET /treks or GET /admin/itineraries - List all treks from precomputed snapshot (0 D1 row reads per request)
      if (method === 'GET' && (path === '/treks' || path === '/admin/itineraries')) {
        if (!env.DB) return jsonResponse({ success: true, data: [] });

        // Only allow forceFresh if admin authentication is provided
        let isForceFresh = false;
        if (url.searchParams.has('forceFresh') || url.searchParams.has('fresh')) {
          const authUser = await getAuthUser(request);
          if (authUser && authUser.isAdmin) {
            isForceFresh = true;
          }
        }

        if (!isForceFresh) {
          const cached = await matchEdgeCache(request);
          if (cached) return cached;
        }

        const snap = await getTreksSnapshot(env, isForceFresh);

        const resp = new Response(snap, {
          headers: {
            ...corsHeaders,
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=60, s-maxage=60'
          }
        });

        if (!isForceFresh) {
          await putEdgeCache(request, resp, ctx, 60);
        }

        return resp;
      }

      // GET /treks/:id or GET /admin/itineraries/:id - Get single trek
      if (method === 'GET' && (path.startsWith('/treks/') || path.startsWith('/admin/itineraries/'))) {
        const idOrNum = decodeURIComponent(path.replace(/^\/(treks|admin\/itineraries)\//, ''));
        if (!env.DB) return errorResponse('Database not bound', 500);

        const isFresh = url.searchParams.has('fresh') || url.searchParams.has('forceFresh');
        if (!isFresh) {
          const cached = await matchEdgeCache(request);
          if (cached) return cached;
        }

        const cleanHikeNum = String(idOrNum || '').replace(/^#/, '').trim();
        const hashHikeNum = '#' + cleanHikeNum;

        let row;
        try {
          row = await env.DB.prepare(`
            SELECT t.*, 
              e.capacity as exec_capacity, 
              e.assigned_leader as exec_assigned_leader,
              e.execution_status, 
              e.is_cancelled as exec_is_cancelled, 
              e.cancellation_reason as exec_cancellation_reason
            FROM treks t
            LEFT JOIN event_executions e ON e.hike_number = t.hike_number
            WHERE t.id = ? OR t.hike_number = ? OR t.hike_number = ?
          `).bind(idOrNum, cleanHikeNum, hashHikeNum).first();
        } catch (_) {
          row = await env.DB.prepare(
            'SELECT * FROM treks WHERE id = ? OR hike_number = ? OR hike_number = ?'
          ).bind(idOrNum, cleanHikeNum, hashHikeNum).first();
        }

        if (!row) {
          return errorResponse('Trek not found', 404);
        }

        const trekHikeClean = String(row.hike_number || cleanHikeNum).replace(/^#/, '').trim();

        let sum = null;
        try {
          sum = await env.DB.prepare(
            'SELECT total_pax, male_pax, female_pax, recent_participants FROM trek_participant_summary WHERE hike_number = ?'
          ).bind(trekHikeClean).first();
        } catch (_) {}

        const total_pax = Number(sum?.total_pax) || 0;
        const male_count = Number(sum?.male_pax) || 0;
        const female_count = Number(sum?.female_pax) || 0;
        let recent_participants = [];
        try {
          recent_participants = sum?.recent_participants ? JSON.parse(sum.recent_participants) : [];
        } catch (_) {}
        const sanitizedRoster = recent_participants.map((p) => ({
          full_name: p.name,
          gender: p.gender,
          pax: p.pax || 1,
          hike_number: trekHikeClean,
          timestamp: p.timestamp || '',
        }));

        let parsedData = {};
        try {
          const rawData = row.data_json || row.data || '{}';
          parsedData = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
        } catch (e) {}

        const execCap = (row.exec_capacity !== undefined && row.exec_capacity !== null && Number(row.exec_capacity) > 0)
          ? Number(row.exec_capacity)
          : null;
        const resolvedMaxCap = execCap || (Number(row.max_capacity) || 25);
        const execLeader = (row.exec_assigned_leader && String(row.exec_assigned_leader).trim())
          ? String(row.exec_assigned_leader).trim()
          : null;
        const resolvedLeader =
          execLeader ||
          (row.team_leader && String(row.team_leader).trim()) ||
          'Walk Nepal Walk Guide';
        const resolvedAssistantGuides = normalizeAssistantGuidesList(
          parsedData.assistantGuides ?? parsedData.assistantGuide
        );

        if (parsedData && typeof parsedData === 'object') {
          parsedData.maxCapacity = resolvedMaxCap;
          if (execLeader) parsedData.teamLeader = execLeader;
          if (resolvedAssistantGuides.length > 0 && (!Array.isArray(parsedData.assistantGuides) || parsedData.assistantGuides.length === 0)) {
            parsedData.assistantGuides = resolvedAssistantGuides;
            parsedData.assistantGuide = resolvedAssistantGuides.join(', ');
          }
          if (row.exec_is_cancelled !== null && row.exec_is_cancelled !== undefined) {
            parsedData.is_cancelled = row.exec_is_cancelled === 1;
          }
          if (row.exec_cancellation_reason !== null && row.exec_cancellation_reason !== undefined) {
            parsedData.cancellation_reason = row.exec_cancellation_reason;
          }
          if (row.execution_status !== null && row.execution_status !== undefined) {
            parsedData.execution_status = row.execution_status;
          }
        }

        const trekObj = {
          ...row,
          max_capacity: resolvedMaxCap,
          capacity: resolvedMaxCap,
          team_leader: resolvedLeader,
          leader: resolvedLeader,
          lead_guide: resolvedLeader,
          assistant_guides: resolvedAssistantGuides,
          assistant_guide: resolvedAssistantGuides.join(', '),
          hikeNumber: row.hike_number,
          hike_number: row.hike_number,
          participants: total_pax,
          registered_pax: total_pax,
          participants_by_gender: {
            total: total_pax,
            male: male_count,
            female: female_count,
          },
          recent_participants,
          data: parsedData,
        };

        const resp = jsonResponse({
          success: true,
          data: trekObj,
          trek: trekObj,
          roster: sanitizedRoster,
          lead_guide: resolvedLeader,
          assistant_guides: resolvedAssistantGuides,
          total_pax,
        }, 200, {
          'Cache-Control': 'public, max-age=300, s-maxage=300',
          'X-Edge-Cache': 'MISS'
        });

        await putEdgeCache(request, resp, ctx, 300);
        return resp;
      }

      // POST /admin/sync-all - Trigger community leaderboard recomputation and participant summary sync
      if (method === 'POST' && path === '/admin/sync-all') {
        await recomputeLeaderboardSnapshot(env);
        await updateTrekParticipantSummary(env);

        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(rebuildTreksSnapshot(env));
          ctx.waitUntil(logAdminActivity(env, request, 'SYNC_LEADERBOARD', 'Recomputed community stats, leaderboard, and participant summaries from D1 tables'));
        } else {
          rebuildTreksSnapshot(env).catch(() => {});
          await logAdminActivity(env, request, 'SYNC_LEADERBOARD', 'Recomputed community stats, leaderboard, and participant summaries from D1 tables');
        }

        return jsonResponse({
          success: true,
          message: '🎉 Successfully updated community stats, recomputed leaderboard, and synchronized participant summaries.'
        });
      }

      // POST /admin/itineraries/:id/status - Update status
      if (method === 'POST' && path.match(/^\/admin\/itineraries\/[^\/]+\/status$/)) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        const parts = path.split('/');
        const idOrNum = decodeURIComponent(parts[3]);
        const body = await request.json();
        const newStatus = body.status || 'published';

        let prevStatus = null;
        try {
          const prevRow = await env.DB.prepare(
            'SELECT status FROM treks WHERE id = ? OR hike_number = ?'
          ).bind(idOrNum, idOrNum).first();
          if (prevRow) prevStatus = prevRow.status ?? null;
        } catch (_) {}

        await env.DB.prepare(
          'UPDATE treks SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? OR hike_number = ?'
        ).bind(newStatus, idOrNum, idOrNum).run();

        const statusChanges = buildAuditChanges({ status: prevStatus }, { status: newStatus });
        await logAdminActivity(env, request, 'UPDATE_TREK_STATUS', `Updated trek ${idOrNum} status to '${newStatus}'`, {
          trekId: idOrNum,
          status: newStatus,
          ...(Object.keys(statusChanges).length > 0 ? { changes: statusChanges } : {}),
        });

        // Invalidate edge cache and rebuild snapshot so status updates instantly
        await purgeEdgeCache([
          `${url.origin}/treks`,
          `${url.origin}/admin/itineraries`,
          `${url.origin}/treks/${idOrNum}`,
          `${url.origin}/admin/itineraries/${idOrNum}`
        ], ctx);

        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(rebuildTreksSnapshot(env));
        } else {
          rebuildTreksSnapshot(env).catch(() => {});
        }

        return jsonResponse({ success: true, message: `Status updated to ${newStatus}` });
      }

      // POST /admin/itineraries/:id/clone - Clone trek
      if (method === 'POST' && path.match(/^\/admin\/itineraries\/[^\/]+\/clone$/)) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        const parts = path.split('/');
        const idOrNum = decodeURIComponent(parts[3]);

        const row = await env.DB.prepare(
          'SELECT * FROM treks WHERE id = ? OR hike_number = ?'
        ).bind(idOrNum, idOrNum).first();

        if (!row) {
          return errorResponse('Trek not found to clone', 404);
        }

        const newId = `hike-clone-${Date.now()}`;
        const newTitle = `${row.title || 'Trek'} (Copy)`;

        await env.DB.prepare(`
          INSERT INTO treks (
            id, hike_number, title, category, status, cover_image_url, hike_date,
            min_price, max_price, currency, meeting_point, meeting_time, expected_duration,
            difficulty, approx_distance, elevation_range, elevation_gross, ending_point,
            team_leader, whatsapp_link, itinerary_link, faq_link, max_capacity, data_json, author_email
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          newId,
          'TBD',
          newTitle,
          row.category || 'Overnight Bus Hikes',
          'draft',
          row.cover_image_url || '',
          row.hike_date || '',
          row.min_price || 0,
          row.max_price || 0,
          row.currency || 'NPR',
          row.meeting_point || '',
          row.meeting_time || '',
          row.expected_duration || '',
          row.difficulty || 'Moderate',
          row.approx_distance || '',
          row.elevation_range || '',
          row.elevation_gross || '',
          row.ending_point || '',
          row.team_leader || '',
          row.whatsapp_link || '',
          row.itinerary_link || '',
          row.faq_link || '',
          row.max_capacity || 25,
          row.data_json || '{}',
          row.author_email || 'walknepalwalk@gmail.com'
        ).run();

        await logAdminActivity(env, request, 'CLONE_TREK', `Cloned trek '${row.title || 'Trek'}' as '${newTitle}'`, { originalId: idOrNum, clonedId: newId });

        return jsonResponse({
          success: true,
          message: 'Trek cloned successfully',
          data: { id: newId, title: newTitle },
        });
      }

      // PATCH /admin/itineraries/:id/status or PATCH /treks/:id/status - Update Status Toggle (Draft / Published / Archived)
      if (
        method === 'PATCH' &&
        path.includes('/status') &&
        (path.startsWith('/admin/itineraries/') || path.startsWith('/treks/'))
      ) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        const rawId = path.replace(/^\/(admin\/itineraries|treks)\//, '').replace(/\/status$/, '');
        const idOrNum = decodeURIComponent(rawId);
        const body = await request.json();
        const newStatus = body.status || (body.data && body.data.status) || 'published';

        const row = await env.DB.prepare(
          'SELECT * FROM treks WHERE id = ? OR hike_number = ?'
        ).bind(idOrNum, idOrNum).first();

        if (!row) {
          return errorResponse('Trek not found to update status', 404);
        }

        let parsedData = {};
        try {
          const rawData = row.data_json || row.data || '{}';
          parsedData = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
        } catch (e) {}
        const prevStatus = row.status || parsedData.status || null;
        parsedData.status = newStatus;

        await env.DB.prepare(`
          UPDATE treks SET
            status = ?,
            data_json = ?,
            updated_at = CURRENT_TIMESTAMP
          WHERE id = ? OR hike_number = ?
        `).bind(
          newStatus,
          JSON.stringify(parsedData),
          row.id,
          row.hike_number
        ).run();

        const patchStatusChanges = buildAuditChanges({ status: prevStatus }, { status: newStatus });
        await logAdminActivity(env, request, 'UPDATE_TREK_STATUS', `Changed status of '${row.title || 'Trek'}' (#${row.hike_number || idOrNum}) to ${newStatus}`, {
          hike_number: row.hike_number || idOrNum,
          newStatus,
          ...(Object.keys(patchStatusChanges).length > 0 ? { changes: patchStatusChanges } : {}),
        });

        // Invalidate Cloudflare Edge Cache immediately
        await purgeEdgeCache([
          `${url.origin}/treks`,
          `${url.origin}/admin/itineraries`,
          `${url.origin}/treks/${idOrNum}`,
          `${url.origin}/admin/itineraries/${idOrNum}`,
          `${url.origin}/treks/${row.id}`,
          `${url.origin}/admin/itineraries/${row.id}`,
          `${url.origin}/treks/${row.hike_number}`,
          `${url.origin}/admin/itineraries/${row.hike_number}`
        ], ctx);

        // Rebuild treks snapshot in background
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(rebuildTreksSnapshot(env));
        } else {
          rebuildTreksSnapshot(env).catch(() => {});
        }

        return jsonResponse({
          success: true,
          message: `Trek status updated to ${newStatus}`,
          data: {
            id: row.id,
            hike_number: row.hike_number,
            status: newStatus
          }
        });
      }

      // PATCH /admin/itineraries/:id - Event Execution Details
      if (method === 'PATCH' && path.startsWith('/admin/itineraries/')) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        const idOrNum = decodeURIComponent(path.replace('/admin/itineraries/', ''));
        const body = await request.json();

        // 1. Fetch current trek record
        let row = await env.DB.prepare(
          'SELECT * FROM treks WHERE id = ? OR hike_number = ?'
        ).bind(idOrNum, idOrNum).first();

        const cleanHikeNum = String(idOrNum).match(/\d+/)?.[0] || '';
        if (!row && cleanHikeNum) {
          row = await env.DB.prepare(
            'SELECT * FROM treks WHERE hike_number = ? OR id = ?'
          ).bind(cleanHikeNum, `hike-${cleanHikeNum}`).first();
        }

        if (!row) {
          // If not in treks table yet, create it so execution changes persist cleanly
          const newId = idOrNum.startsWith('v-') ? `hike-${cleanHikeNum || idOrNum}` : idOrNum;
          const initialTitle = body.name || body.title || (cleanHikeNum ? `Hike #${cleanHikeNum}` : 'Himalayan Hike');
          const initialData = {
            title: initialTitle,
            hikeNumber: cleanHikeNum || idOrNum,
            maxCapacity: body.capacity !== undefined ? Number(body.capacity) : 25,
            teamLeader: body.leader || 'Walk Nepal Walk Guide',
            is_cancelled: !!body.data?.is_cancelled,
            cancellation_reason: body.data?.cancellation_reason || '',
            execution_status: body.data?.execution_status || (body.data?.is_cancelled ? 'Cancelled' : 'Active'),
            ...(body.data || {}),
          };

          await env.DB.prepare(`
            INSERT INTO treks (id, hike_number, title, category, max_capacity, team_leader, status, data_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          `).bind(
            newId,
            cleanHikeNum || idOrNum,
            initialTitle,
            'Overnight Bus Hikes',
            initialData.maxCapacity,
            initialData.teamLeader,
            'published',
            JSON.stringify(initialData)
          ).run();

          row = {
            id: newId,
            hike_number: cleanHikeNum || idOrNum,
            title: initialTitle,
            max_capacity: initialData.maxCapacity,
            team_leader: initialData.teamLeader,
            status: 'published',
            data_json: JSON.stringify(initialData)
          };
        }

        let parsedData = {};
        try {
          const rawData = row.data_json || row.data || '{}';
          parsedData = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
        } catch (e) {}

        const prevExecSnapshot = {
          execution_status: parsedData.execution_status || (parsedData.is_cancelled ? 'Cancelled' : 'Active'),
          is_cancelled: Boolean(parsedData.is_cancelled),
          cancellation_reason: parsedData.cancellation_reason || '',
          assigned_leader: row.team_leader || parsedData.teamLeader || '',
          capacity: Number(row.max_capacity ?? parsedData.maxCapacity ?? 0) || null,
          status: row.status || 'published',
        };

        // Merge incoming Event Execution updates strictly
        const maxCapacity = body.capacity !== undefined ? Number(body.capacity) : row.max_capacity;
        const teamLeader = body.leader !== undefined ? body.leader : row.team_leader;
        
        if (body.data) {
          const existingCover = row.cover_image_url || parsedData.coverImageUrl || parsedData.cover_image_url;
          const incomingCover = body.data.coverImageUrl || body.data.cover_image_url;
          const safeCover = (typeof incomingCover === 'string' && incomingCover.startsWith('data:image'))
            ? (existingCover || incomingCover)
            : (incomingCover || existingCover);

          parsedData = {
            ...parsedData,
            ...body.data,
            coverImageUrl: safeCover || parsedData.coverImageUrl || '',
            maxCapacity: body.capacity !== undefined ? Number(body.capacity) : parsedData.maxCapacity,
            teamLeader: body.leader !== undefined ? body.leader : parsedData.teamLeader,
          };
        }

        const dataJson = JSON.stringify(parsedData);

        // Map status based on execution status
        let newStatus = row.status;
        if (body.status) {
          newStatus = body.status;
        }
        // Note: We preserve 'published' status so the public schedule displays the event with the CANCELLED badge and reason instead of hiding it into drafts.

        if (row.id) {
          await env.DB.prepare(`
            UPDATE treks SET
              max_capacity = ?,
              team_leader = ?,
              status = ?,
              data_json = ?,
              updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
          `).bind(
            maxCapacity,
            teamLeader,
            newStatus,
            dataJson,
            row.id
          ).run();
        } else if (row.hike_number && row.hike_number !== 'TBD') {
          await env.DB.prepare(`
            UPDATE treks SET
              max_capacity = ?,
              team_leader = ?,
              status = ?,
              data_json = ?,
              updated_at = CURRENT_TIMESTAMP
            WHERE hike_number = ?
          `).bind(
            maxCapacity,
            teamLeader,
            newStatus,
            dataJson,
            row.hike_number
          ).run();
        }

        // 2. Upsert into event_executions table
        try {
          const hikeNum = row.hike_number || idOrNum;
          const trekName = row.title || '';
          const eventDate = row.hike_date || '';
          
          const cleanHikeNum = String(hikeNum).replace(/^#/, '').trim();
          const existingExec = await env.DB.prepare(`
            SELECT id FROM event_executions 
            WHERE hike_number = ? OR hike_number = ? OR REPLACE(hike_number, '#', '') = ?
          `).bind(hikeNum, '#' + cleanHikeNum, cleanHikeNum).first();

          const resolvedExecStatus = body.data?.execution_status || (body.data?.is_cancelled ? 'Cancelled' : 'Active');

          if (existingExec) {
            await env.DB.prepare(`
              UPDATE event_executions SET
                execution_status = ?,
                is_cancelled = ?,
                cancellation_reason = ?,
                capacity = ?,
                assigned_leader = ?,
                updated_at = CURRENT_TIMESTAMP
              WHERE id = ?
            `).bind(
              resolvedExecStatus,
              body.data?.is_cancelled ? 1 : 0,
              body.data?.cancellation_reason || '',
              maxCapacity,
              teamLeader,
              existingExec.id
            ).run();
          } else {
            await env.DB.prepare(`
              INSERT INTO event_executions (
                hike_number, trek_name, event_date, execution_status, is_cancelled,
                cancellation_reason, capacity, assigned_leader, leader_phone, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `).bind(
              hikeNum,
              trekName,
              eventDate,
              resolvedExecStatus,
              body.data?.is_cancelled ? 1 : 0,
              body.data?.cancellation_reason || '',
              maxCapacity,
              teamLeader,
              body.data?.leader_phone || '',
            ).run();
          }
        } catch (execErr) {
          console.warn('Error syncing event_executions table, proceeding:', execErr);
        }

        if (
          body.assistant_guides !== undefined ||
          body.assistant_guide !== undefined ||
          body.data?.assistantGuides !== undefined ||
          body.data?.assistantGuide !== undefined
        ) {
          await syncTrekAssistantGuidesToRegistrations(
            env,
            row.hike_number || cleanHikeNum,
            body.assistant_guides ??
              body.data?.assistantGuides ??
              body.assistant_guide ??
              body.data?.assistantGuide
          );
        }

        const nextExecSnapshot = {
          execution_status: body.data?.execution_status || (body.data?.is_cancelled ? 'Cancelled' : 'Active'),
          is_cancelled: Boolean(body.data?.is_cancelled),
          cancellation_reason: body.data?.cancellation_reason || '',
          assigned_leader: teamLeader || '',
          capacity: Number(maxCapacity) || null,
          status: newStatus || 'published',
        };
        const execChanges = buildAuditChanges(prevExecSnapshot, nextExecSnapshot);

        await logAdminActivity(env, request, 'UPDATE_EVENT_EXECUTION', `Updated event execution for trek '${row.title}' (#${row.hike_number || idOrNum})`, {
          hike_number: row.hike_number || idOrNum,
          execution_status: nextExecSnapshot.execution_status,
          assigned_leader: teamLeader,
          capacity: maxCapacity,
          ...(Object.keys(execChanges).length > 0 ? { changes: execChanges } : {}),
        });

        // Purge edge cache and rebuild treks snapshot synchronously so immediate refreshes reflect the update
        const hikeNumToSync = row.hike_number || idOrNum;
        await purgeEdgeCache([
          `${url.origin}/treks`,
          `${url.origin}/admin/itineraries`,
          `${url.origin}/treks/${idOrNum}`,
          `${url.origin}/admin/itineraries/${idOrNum}`,
          `${url.origin}/treks/${row.id}`,
          `${url.origin}/admin/itineraries/${row.id}`,
          `${url.origin}/treks/${hikeNumToSync}`,
          `${url.origin}/admin/itineraries/${hikeNumToSync}`
        ], ctx);
        await updateTrekParticipantSummary(env, hikeNumToSync);
        await rebuildTreksSnapshot(env);

        return jsonResponse({
          success: true,
          message: 'Event Execution updated in D1 successfully',
          data: {
            id: row.id,
            hike_number: row.hike_number,
            max_capacity: maxCapacity,
            team_leader: teamLeader
          }
        });
      }

      // POST /treks/batch - Bulk upsert historical and sheet treks in a single atomic D1 transaction
      if (method === 'POST' && path === '/treks/batch') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        const body = await request.json();
        const records = Array.isArray(body) ? body : (body.records || body.treks || []);
        if (!Array.isArray(records) || records.length === 0) {
          return errorResponse('records array required', 400);
        }

        // Optional: Save copy of imported dataset to R2 as historical backup in 1 PUT request
        const bucket = env.TRAILS_BUCKET || env.BUCKET;
        if (bucket && body.backupToR2) {
          try {
            const backupKey = `backups/historical_treks_${Date.now()}.json`;
            await bucket.put(backupKey, JSON.stringify(records, null, 2), {
              httpMetadata: { contentType: 'application/json' }
            });
          } catch (r2Err) {
            console.warn('Backup to R2 failed (non-blocking):', r2Err);
          }
        }

        const stmts = [];
        for (const t of records) {
          const hikeNum = String(t.hike_number || t.hikeNumber || '').trim();
          if (!hikeNum) continue;

          const title = String(t.title || t.name || t.trek_name || `Hike #${hikeNum}`).trim();
          const category = String(t.category || 'Day Hike').trim();
          const approxDistance = String(t.approx_distance || (t.distance ? `${t.distance} km` : '') || '').trim();
          const hikeDate = String(t.hike_date || t.date || '').trim();
          const expectedDuration = String(t.expected_duration || t.days || '1 Day').trim();
          const difficulty = String(t.difficulty || 'Moderate').trim();
          const teamLeader = String(t.team_leader || t.leader || '').trim();
          const status = String(t.status || 'published').trim();
          const trekId = String(t.id || `hike-${hikeNum.toLowerCase().replace(/\s+/g, '-')}`).trim();

          const dataJson = typeof t.data_json === 'string'
            ? t.data_json
            : JSON.stringify(t.data || {
                hikeNumber: hikeNum,
                title,
                category,
                hikeDate,
                teamLeader,
                overview: {
                  approxDistance,
                  expectedDuration,
                  difficulty
                }
              });

          stmts.push(
            env.DB.prepare(`
              INSERT INTO treks (
                id, hike_number, title, category, status, cover_image_url, hike_date,
                min_price, max_price, currency, expected_duration,
                difficulty, approx_distance, team_leader, data_json, author_email, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
              ON CONFLICT(hike_number) DO UPDATE SET
                title = CASE WHEN treks.title IS NULL OR treks.title = '' OR treks.title LIKE 'Hike #%' THEN EXCLUDED.title ELSE treks.title END,
                approx_distance = CASE WHEN treks.approx_distance IS NULL OR treks.approx_distance = '' THEN EXCLUDED.approx_distance ELSE treks.approx_distance END,
                team_leader = CASE WHEN treks.team_leader IS NULL OR treks.team_leader = '' THEN EXCLUDED.team_leader ELSE treks.team_leader END,
                difficulty = CASE WHEN treks.difficulty IS NULL OR treks.difficulty = '' THEN EXCLUDED.difficulty ELSE treks.difficulty END,
                expected_duration = CASE WHEN treks.expected_duration IS NULL OR treks.expected_duration = '' THEN EXCLUDED.expected_duration ELSE treks.expected_duration END,
                hike_date = CASE WHEN treks.hike_date IS NULL OR treks.hike_date = '' THEN EXCLUDED.hike_date ELSE treks.hike_date END,
                category = CASE WHEN treks.category IS NULL OR treks.category = '' THEN EXCLUDED.category ELSE treks.category END,
                updated_at = CURRENT_TIMESTAMP
            `).bind(
              trekId,
              hikeNum,
              title,
              category,
              status,
              t.cover_image_url || '',
              hikeDate,
              Number(t.min_price) || 0,
              Number(t.max_price) || 0,
              t.currency || 'NPR',
              expectedDuration,
              difficulty,
              approxDistance,
              teamLeader,
              dataJson,
              'walknepalwalk@gmail.com'
            )
          );
        }

        if (stmts.length === 0) {
          return errorResponse('No valid trek records found to insert', 400);
        }

        // Execute batch in chunks of 50 to stay well under D1 batch limits
        const chunkSize = 50;
        let totalInserted = 0;
        for (let i = 0; i < stmts.length; i += chunkSize) {
          const chunk = stmts.slice(i, i + chunkSize);
          await env.DB.batch(chunk);
          totalInserted += chunk.length;
        }

        // Rebuild treks snapshot in background
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(rebuildTreksSnapshot(env));
        } else {
          rebuildTreksSnapshot(env).catch(() => {});
        }

        return jsonResponse({
          success: true,
          message: `Successfully processed ${totalInserted} treks into Cloudflare D1`,
          processedCount: totalInserted
        });
      }

      // POST /treks/sync, POST /treks, POST /admin/itineraries, PUT /admin/itineraries/:id - Upsert trek
      if (
        (method === 'POST' || method === 'PUT') &&
        (path === '/treks/sync' || path === '/treks' || path === '/admin/itineraries' || path.startsWith('/admin/itineraries/'))
      ) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        const body = await request.json();
        const url = new URL(request.url);
        const urlOrigin = url.origin;

        // If body.data is present as a string, let's parse it first so we can traverse it
        if (body.data && typeof body.data === 'string') {
          try {
            body.data = JSON.parse(body.data);
          } catch (e) {}
        }
        // If data_json is a string and body.data is not present, parse data_json into body.data
        if (!body.data && body.data_json && typeof body.data_json === 'string') {
          try {
            body.data = JSON.parse(body.data_json);
          } catch (e) {}
        }

        const dataObj = body.data || body;
        const hikeNum = String(body.hike_number || body.hikeNumber || dataObj.hikeNumber || dataObj.hike_number || 'TBD').trim();

        // Process any Base64 images recursively in-memory, upload to R2, and replace with clean public URLs
        await processBase64Images(body, env, urlOrigin, `trek_${hikeNum !== 'TBD' ? hikeNum : 'draft'}`);

        let pathId = '';
        if (path.startsWith('/admin/itineraries/')) {
          pathId = decodeURIComponent(path.replace('/admin/itineraries/', ''));
        }

        const trekId = body.id || pathId || (hikeNum !== 'TBD' ? `hike-${hikeNum}` : `hike-${Date.now()}`);
        const title = body.title || dataObj.title || body.trek_name || 'Walk Nepal Walk Hike';
        const dataJson = typeof body.data === 'object' ? JSON.stringify(body.data) : (body.data_json || '{}');

        // Check if existing record exists safely by ID or unique hike_number
        let existing = null;
        if (trekId) {
          existing = await env.DB.prepare(
            'SELECT id, hike_number, title, category, status, hike_date, min_price, max_price, meeting_point, expected_duration, difficulty, team_leader, max_capacity FROM treks WHERE id = ?'
          ).bind(trekId).first();
        }
        if (!existing && hikeNum && hikeNum !== 'TBD') {
          existing = await env.DB.prepare(
            'SELECT id, hike_number, title, category, status, hike_date, min_price, max_price, meeting_point, expected_duration, difficulty, team_leader, max_capacity FROM treks WHERE hike_number = ?'
          ).bind(hikeNum).first();
        }

        const priceTiers = dataObj.priceTiers || [];
        const calculatedMinPrice = priceTiers.length > 0 ? Math.min(...priceTiers.map((t) => Number(t.price) || 0)) : 0;
        const calculatedMaxPrice = priceTiers.length > 0 ? Math.max(...priceTiers.map((t) => Number(t.price) || 0)) : 0;

        if (existing) {
          // If hike_number has changed on an existing hike, cascade update registrations, roster, and executions
          if (existing.hike_number && existing.hike_number !== 'TBD' && hikeNum && hikeNum !== 'TBD' && existing.hike_number !== hikeNum) {
            try {
              await env.DB.prepare('UPDATE registrations SET hike_number = ? WHERE hike_number = ?').bind(hikeNum, existing.hike_number).run();
            } catch (_) {}
            try {
              await env.DB.prepare('UPDATE bookings_roster SET hike_number = ? WHERE hike_number = ?').bind(hikeNum, existing.hike_number).run();
            } catch (_) {}
            try {
              await env.DB.prepare('UPDATE event_executions SET hike_number = ? WHERE hike_number = ?').bind(hikeNum, existing.hike_number).run();
            } catch (_) {}
          }

          // Update existing trek including hike_number
          await env.DB.prepare(`
            UPDATE treks SET
              hike_number = ?,
              title = ?, category = ?, status = ?, cover_image_url = ?, hike_date = ?,
              min_price = ?, max_price = ?, currency = ?, meeting_point = ?, meeting_time = ?,
              expected_duration = ?, difficulty = ?, approx_distance = ?, elevation_range = ?,
              elevation_gross = ?, ending_point = ?, team_leader = ?, whatsapp_link = ?,
              itinerary_link = ?, faq_link = ?, max_capacity = ?, data_json = ?,
              author_email = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? OR (id IS NULL AND hike_number = ? AND hike_number != 'TBD')
          `).bind(
            hikeNum,
            title,
            body.category || dataObj.category || 'Overnight Bus Hikes',
            body.status || dataObj.status || 'published',
            body.cover_image_url || body.featured_image || dataObj.coverImageUrl || dataObj.cover_image_url || '',
            body.hike_date || body.date || dataObj.hikeDate || dataObj.hike_date || '',
            Number(body.min_price) || calculatedMinPrice,
            Number(body.max_price) || calculatedMaxPrice,
            body.currency || dataObj.currency || 'NPR',
            body.meeting_point || body.start_location || dataObj.overview?.meetingPoint || dataObj.meetingPoint || '',
            body.meeting_time || dataObj.overview?.meetingTime || dataObj.meetingTime || '',
            body.expected_duration || body.days || dataObj.overview?.expectedDuration || '',
            body.difficulty || dataObj.overview?.difficulty || 'Moderate',
            body.approx_distance || dataObj.overview?.approxDistance || '',
            body.elevation_range || body.elevation || dataObj.overview?.elevationRange || '',
            body.elevation_gross || dataObj.overview?.elevationGross || '',
            body.ending_point || dataObj.overview?.endingPoint || '',
            body.team_leader || body.leader || dataObj.teamLeader || '',
            body.whatsapp_link || dataObj.whatsappLink || '',
            body.itinerary_link || dataObj.itineraryLink || '',
            body.faq_link || dataObj.faqLink || '',
            Number(body.max_capacity || body.capacity || dataObj.maxCapacity) || 25,
            dataJson,
            body.author_email || body.authorEmail || 'walknepalwalk@gmail.com',
            existing.id || trekId,
            existing.hike_number || hikeNum
          ).run();

          if (
            body.assistant_guides !== undefined ||
            body.assistant_guide !== undefined ||
            dataObj.assistantGuides !== undefined ||
            dataObj.assistantGuide !== undefined
          ) {
            await syncTrekAssistantGuidesToRegistrations(
              env,
              hikeNum,
              body.assistant_guides ??
                dataObj.assistantGuides ??
                body.assistant_guide ??
                dataObj.assistantGuide
            );
          }
        } else {
          // Insert new trek
          await env.DB.prepare(`
            INSERT INTO treks (
              id, hike_number, title, category, status, cover_image_url, hike_date,
              min_price, max_price, currency, meeting_point, meeting_time, expected_duration,
              difficulty, approx_distance, elevation_range, elevation_gross, ending_point,
              team_leader, whatsapp_link, itinerary_link, faq_link, max_capacity, data_json, author_email
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).bind(
            trekId,
            hikeNum,
            title,
            body.category || dataObj.category || 'Overnight Bus Hikes',
            body.status || dataObj.status || 'published',
            body.cover_image_url || body.featured_image || dataObj.coverImageUrl || dataObj.cover_image_url || '',
            body.hike_date || body.date || dataObj.hikeDate || dataObj.hike_date || '',
            Number(body.min_price) || calculatedMinPrice,
            Number(body.max_price) || calculatedMaxPrice,
            body.currency || dataObj.currency || 'NPR',
            body.meeting_point || body.start_location || dataObj.overview?.meetingPoint || dataObj.meetingPoint || '',
            body.meeting_time || dataObj.overview?.meetingTime || dataObj.meetingTime || '',
            body.expected_duration || body.days || dataObj.overview?.expectedDuration || '',
            body.difficulty || dataObj.overview?.difficulty || 'Moderate',
            body.approx_distance || dataObj.overview?.approxDistance || '',
            body.elevation_range || body.elevation || dataObj.overview?.elevationRange || '',
            body.elevation_gross || dataObj.overview?.elevationGross || '',
            body.ending_point || dataObj.overview?.endingPoint || '',
            body.team_leader || body.leader || dataObj.teamLeader || '',
            body.whatsapp_link || dataObj.whatsappLink || '',
            body.itinerary_link || dataObj.itineraryLink || '',
            body.faq_link || dataObj.faqLink || '',
            Number(body.max_capacity || body.capacity || dataObj.maxCapacity) || 25,
            dataJson,
            body.author_email || body.authorEmail || 'walknepalwalk@gmail.com'
          ).run();
        }

        const nextTrekSnapshot = {
          hike_number: hikeNum,
          title,
          category: body.category || dataObj.category || 'Overnight Bus Hikes',
          status: body.status || dataObj.status || 'published',
          hike_date: body.hike_date || body.date || dataObj.hikeDate || dataObj.hike_date || '',
          min_price: Number(body.min_price) || calculatedMinPrice,
          max_price: Number(body.max_price) || calculatedMaxPrice,
          meeting_point: body.meeting_point || body.start_location || dataObj.overview?.meetingPoint || dataObj.meetingPoint || '',
          expected_duration: body.expected_duration || body.days || dataObj.overview?.expectedDuration || '',
          difficulty: body.difficulty || dataObj.overview?.difficulty || 'Moderate',
          team_leader: body.team_leader || body.leader || dataObj.teamLeader || '',
          max_capacity: Number(body.max_capacity || body.capacity || dataObj.maxCapacity) || 25,
        };
        const prevTrekSnapshot = existing
          ? {
              hike_number: existing.hike_number ?? '',
              title: existing.title ?? '',
              category: existing.category ?? '',
              status: existing.status ?? '',
              hike_date: existing.hike_date ?? '',
              min_price: Number(existing.min_price) || 0,
              max_price: Number(existing.max_price) || 0,
              meeting_point: existing.meeting_point ?? '',
              expected_duration: existing.expected_duration ?? '',
              difficulty: existing.difficulty ?? '',
              team_leader: existing.team_leader ?? '',
              max_capacity: Number(existing.max_capacity) || 25,
            }
          : {};
        const trekChanges = buildAuditChanges(prevTrekSnapshot, nextTrekSnapshot);

        await logAdminActivity(env, request, 'UPSERT_TREK', `Upserted trek '${title || 'Trek'}' (#${hikeNum})`, {
          trekId,
          hike_number: hikeNum,
          title,
          ...(Object.keys(trekChanges).length > 0 ? { changes: trekChanges } : {}),
        });

        // Invalidate Cloudflare Edge Cache immediately
        await purgeEdgeCache([
          `${url.origin}/treks`,
          `${url.origin}/admin/itineraries`,
          `${url.origin}/treks/${trekId}`,
          `${url.origin}/admin/itineraries/${trekId}`,
          `${url.origin}/treks/${hikeNum}`,
          `${url.origin}/admin/itineraries/${hikeNum}`
        ], ctx);

        // Rebuild treks snapshot in background
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(rebuildTreksSnapshot(env));
        } else {
          rebuildTreksSnapshot(env).catch(() => {});
        }

        return jsonResponse({
          success: true,
          message: 'Trek synced to Cloudflare D1 successfully',
          data: {
            id: trekId,
            hike_number: hikeNum,
            status: body.status || dataObj.status || 'published',
          },
        });
      }

      // DELETE /treks/:id or DELETE /admin/itineraries/:id - Delete trek
      if (method === 'DELETE' && (path.startsWith('/treks/') || path.startsWith('/admin/itineraries/'))) {
        const idOrNum = decodeURIComponent(path.replace(/^\/(treks|admin\/itineraries)\//, ''));
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        let prevDeletedTrek = null;
        try {
          prevDeletedTrek = await env.DB.prepare(
            'SELECT id, hike_number, title, status FROM treks WHERE hike_number = ? OR id = ?'
          ).bind(idOrNum, idOrNum).first();
        } catch (_) {}

        await env.DB.prepare(
          'DELETE FROM treks WHERE hike_number = ? OR id = ?'
        ).bind(idOrNum, idOrNum).run();

        const deleteTrekChanges = prevDeletedTrek
          ? buildAuditChanges(
              {
                title: prevDeletedTrek.title || idOrNum,
                hike_number: prevDeletedTrek.hike_number || '',
                status: prevDeletedTrek.status || '',
              },
              { title: null, hike_number: null, status: null }
            )
          : {};

        await logAdminActivity(env, request, 'DELETE_TREK', `Deleted trek '${idOrNum}'`, {
          trekId: idOrNum,
          ...(Object.keys(deleteTrekChanges).length > 0 ? { changes: deleteTrekChanges } : {}),
        });

        // Invalidate Cloudflare Edge Cache immediately
        await purgeEdgeCache([
          `${url.origin}/treks`,
          `${url.origin}/admin/itineraries`,
          `${url.origin}/treks/${idOrNum}`,
          `${url.origin}/admin/itineraries/${idOrNum}`
        ], ctx);

        // Rebuild treks snapshot in background
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(rebuildTreksSnapshot(env));
        } else {
          rebuildTreksSnapshot(env).catch(() => {});
        }

        return jsonResponse({ success: true, message: `Deleted trek ${idOrNum}` });
      }

      // ===== REGISTRATIONS ENDPOINTS =====

      // GET /registrations - List registrations (Protected against IDOR & Unauthenticated Access)
      if (method === 'GET' && path === '/registrations') {
        if (!env.DB) return jsonResponse({ success: true, data: [] });

        // Authenticate request via Firebase Bearer token
        const authHeader = request.headers.get('Authorization') || request.headers.get('authorization') || '';
        const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

        const verifiedAuth = bearerToken ? await verifyFirebaseToken(bearerToken, request) : null;

        // Security check: Unauthenticated callers cannot read registrations
        if (!verifiedAuth) {
          return errorResponse('Authentication required. Please sign in to view bookings.', 401);
        }

        const isAdmin = Boolean(verifiedAuth.isAdmin);
        const isCoordinator = Boolean(verifiedAuth.isCoordinator);
        const authEmail = verifiedAuth.email;
        const isAuthorizedStaff = isAdmin || isCoordinator || (await isAuthorizedAdminOrCoordinator(authEmail, env));

        const email = url.searchParams.get('email');
        const phone = url.searchParams.get('phone');
        const hikeNum = url.searchParams.get('hike_number');
        const limitParam = url.searchParams.get('limit');
        const offsetParam = url.searchParams.get('offset');
        const limit = limitParam ? parseInt(limitParam, 10) : 0;
        const offset = offsetParam ? parseInt(offsetParam, 10) : 0;

        // Security check for regular hikers:
        // Resolve unified user_id and ensure any explicit ?email= belongs to this user
        let hikerUserId = null;
        if (!isAuthorizedStaff) {
          hikerUserId = await resolveUser(env, verifiedAuth);
          if (!hikerUserId) {
            return errorResponse('Unable to resolve user account.', 401);
          }
          const requestedEmail = (email || '').trim().toLowerCase();
          if (requestedEmail && !(verifiedAuth.emailVerified && requestedEmail === authEmail)) {
            const ownsEmail = await env.DB.prepare(
              "SELECT 1 FROM user_contacts WHERE user_id = ? AND type = 'email' AND value = ?"
            ).bind(hikerUserId, requestedEmail).first();
            if (!ownsEmail) {
              return errorResponse('Forbidden: Hikers can only access their own registrations.', 403);
            }
          }
        }

        let regSql = `
          SELECT 
            r.*,
            b.registration_status AS roster_registration_status,
            b.payment_status AS roster_payment_status,
            b.paid_amount AS roster_paid_amount,
            b.due_amount AS roster_due_amount,
            b.admin_notes AS roster_admin_notes,
            b.pickup_point AS roster_pickup_point,
            b.trek_date AS roster_trek_date,
            b.full_name AS roster_full_name,
            b.phone AS roster_phone,
            b.email AS roster_email,
            b.whatsapp AS roster_whatsapp,
            b.trek_name AS roster_trek_name,
            b.hike_number AS roster_hike_number,
            b.lead_guide AS roster_lead_guide,
            b.assistant_guides AS roster_assistant_guides,
            b.phone_call AS roster_phone_call,
            b.whatsapp_group AS roster_whatsapp_group
          FROM registrations r
          LEFT JOIN bookings_roster b ON b.registration_id = CAST(r.id AS TEXT)
        `;
        let regParams = [];

        if (!isAuthorizedStaff) {
          // Lock regular hikers to their user_id or any verified email contact
          regSql += ` WHERE r.user_id = ? OR LOWER(r.email_address) IN (SELECT value FROM user_contacts WHERE user_id = ? AND type = 'email')`;
          regParams.push(hikerUserId, hikerUserId);
        } else {
          // Staff (Admin & Coordinator) access: support all administrative filters
          if (email && phone) {
            const cleanEmail = email.trim().toLowerCase();
            const cleanPhone = phone.trim().replace(/[^0-9]/g, '');
            regSql += ' WHERE LOWER(r.email_address) = ? OR (r.phone LIKE ? OR r.whatsapp_number LIKE ?)';
            regParams.push(cleanEmail, `%${cleanPhone}%`, `%${cleanPhone}%`);
          } else if (email) {
            const cleanEmail = email.trim().toLowerCase();
            regSql += ' WHERE r.email_address = ?';
            regParams.push(cleanEmail);
          } else if (phone) {
            const cleanPhone = phone.trim().replace(/[^0-9]/g, '');
            regSql += ' WHERE (r.phone LIKE ? OR r.whatsapp_number LIKE ?)';
            regParams.push(`%${cleanPhone}%`, `%${cleanPhone}%`);
          } else if (hikeNum) {
            regSql += ' WHERE r.hike_number = ?';
            regParams.push(hikeNum.trim());
          }
        }
        regSql += ' ORDER BY r.timestamp DESC';

        const effectiveLimit = limit > 0 ? limit : (email || hikeNum ? 500 : 120);
        regSql += ' LIMIT ? OFFSET ?';
        regParams.push(effectiveLimit, offset);

        let rawRows = [];
        try {
          const stmt = env.DB.prepare(regSql);
          const { results } = regParams.length > 0 ? await stmt.bind(...regParams).all() : await stmt.all();
          rawRows = results || [];
        } catch (err) {
          if (isMissingGuideColumnError(err)) {
            await ensureRegistrationGuideColumns(env);
            try {
              const retryStmt = env.DB.prepare(regSql);
              const { results } = regParams.length > 0 ? await retryStmt.bind(...regParams).all() : await retryStmt.all();
              rawRows = results || [];
            } catch (retryErr) {
              console.error('Error fetching registrations with LEFT JOIN from D1:', retryErr);
              return errorResponse('Failed to fetch registrations', 500);
            }
          } else {
            console.error('Error fetching registrations with LEFT JOIN from D1:', err);
            return errorResponse('Failed to fetch registrations', 500);
          }
        }

        const mapped = rawRows.map((r) => ({
          ...r,
          full_name: r.roster_full_name || r.full_name,
          phone: r.roster_phone || r.phone,
          email_address: r.roster_email || r.email_address,
          whatsapp_number: r.roster_whatsapp || r.whatsapp_number,
          trek_name: r.roster_trek_name || r.trek_name,
          hike_number: r.roster_hike_number || r.hike_number,
          trek_date: r.roster_trek_date || r.trek_date,
          person_remarks: r.list_name || '', // Backward-compatibility mapping for companion parsing
          registration_status: r.roster_registration_status || r.registration_status || 'Confirmed',
          status: r.roster_registration_status || r.registration_status || r.status || 'Confirmed',
          payment_status: r.roster_payment_status || r.payment_status || 'Unpaid',
          paid_amount: r.roster_paid_amount !== undefined ? Number(r.roster_paid_amount) : 0,
          due_amount: r.roster_due_amount !== undefined ? Number(r.roster_due_amount) : 0,
          admin_notes: r.roster_admin_notes || r.admin_notes || '',
          pickup_point: r.roster_pickup_point || r.pickup_point || '',
          lead_guide: r.roster_lead_guide || r.lead_guide || '',
          assistant_guides: normalizeAssistantGuidesList(r.roster_assistant_guides || r.assistant_guides),
          phone_call: Boolean(r.roster_phone_call === true || r.roster_phone_call === 1 || r.roster_phone_call === '1' || r.roster_phone_call === 'true'),
          whatsapp_group: Boolean(r.roster_whatsapp_group === true || r.roster_whatsapp_group === 1 || r.roster_whatsapp_group === '1' || r.roster_whatsapp_group === 'true'),
        }));

        const responseHeaders = {
          'Cache-Control': 'private, no-cache, no-store, must-revalidate',
        };

        return jsonResponse({ success: true, data: mapped }, 200, responseHeaders);
      }

      // PATCH /registrations/:id - Update Bookings & Roster details in Cloudflare D1
      if ((method === 'PATCH' || method === 'PUT') && path.startsWith('/registrations/')) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        const id = decodeURIComponent(path.replace('/registrations/', ''));
        const body = await request.json();

        // 1. Fetch the original registration record for pre-populating bookings_roster if needed
        let regRow = null;
        try {
          regRow = await env.DB.prepare('SELECT * FROM registrations WHERE id = ?').bind(id).first();
          if (!regRow) {
            regRow = await env.DB.prepare('SELECT * FROM registrations WHERE id = ?').bind(Number(id) || id).first();
          }
        } catch (regErr) {
          console.warn('Could not query registrations table:', regErr);
        }

        // 2. Fetch existing bookings_roster record to preserve unmodified fields
        let existingRoster = null;
        try {
          existingRoster = await env.DB.prepare(
            'SELECT * FROM bookings_roster WHERE registration_id = ?'
          ).bind(String(id)).first();
        } catch (_) {}

        // Strict target field mapping: preserve existing field values when omitted in partial requests
        const status = body.status !== undefined ? body.status : (existingRoster?.registration_status ?? (regRow?.status || 'Confirmed'));
        const payment_status = body.payment_status !== undefined ? body.payment_status : (existingRoster?.payment_status ?? 'Unpaid');
        const paid = body.paid_amount !== undefined ? Number(body.paid_amount) : (existingRoster?.paid_amount !== undefined ? Number(existingRoster.paid_amount) : 0);
        const due = body.due_amount !== undefined ? Number(body.due_amount) : (existingRoster?.due_amount !== undefined ? Number(existingRoster.due_amount) : 0);
        const updates = body.admin_notes !== undefined ? body.admin_notes : (existingRoster?.admin_notes ?? '');
        const pickup_point = body.pickup_point !== undefined ? body.pickup_point : (existingRoster?.pickup_point ?? (regRow?.pickup_point || ''));
        const toRosterFlag = (val) => (val === true || val === 1 || val === '1' || String(val).toLowerCase() === 'true' ? 1 : 0);
        const phone_call = body.phone_call !== undefined ? toRosterFlag(body.phone_call) : toRosterFlag(existingRoster?.phone_call);
        const whatsapp_group = body.whatsapp_group !== undefined ? toRosterFlag(body.whatsapp_group) : toRosterFlag(existingRoster?.whatsapp_group);

        const cleanRegId = String(id).trim();
        const numericRegId = parseInt(cleanRegId, 10);
        const resolvedRegId = !isNaN(numericRegId) ? numericRegId : cleanRegId;
        const targetRowId = regRow && regRow.id !== undefined ? regRow.id : resolvedRegId;

        // Update active registrations table with all modified fields
        const runRegUpdate = () => env.DB.prepare(`
          UPDATE registrations SET
            full_name = COALESCE(?, full_name),
            email_address = COALESCE(?, email_address),
            phone = COALESCE(?, phone),
            whatsapp_number = COALESCE(?, whatsapp_number),
            emergency_backup_contact = COALESCE(?, emergency_backup_contact),
            profession = COALESCE(?, profession),
            part_of_group = COALESCE(?, part_of_group),
            pax = COALESCE(?, pax),
            age_group = COALESCE(?, age_group),
            gender = COALESCE(?, gender),
            fitness = COALESCE(?, fitness),
            medical_condition = COALESCE(?, medical_condition),
            recent_hikes = COALESCE(?, recent_hikes),
            guide_mode = COALESCE(?, guide_mode),
            transport_mode = COALESCE(?, transport_mode),
            suggestions = COALESCE(?, suggestions),
            list_name = COALESCE(?, list_name),
            trek_name = COALESCE(?, trek_name),
            hike_number = COALESCE(?, hike_number),
            lead_guide = COALESCE(?, lead_guide),
            assistant_guides = COALESCE(?, assistant_guides),
            status = COALESCE(?, status)
          WHERE id = ? OR id = ? OR id = ?
        `).bind(
          body.full_name !== undefined ? body.full_name : null,
          body.email_address !== undefined ? body.email_address : (body.email !== undefined ? body.email : null),
          body.phone !== undefined ? body.phone : null,
          body.whatsapp_number !== undefined ? body.whatsapp_number : (body.whatsapp !== undefined ? body.whatsapp : null),
          body.emergency_backup_contact !== undefined ? body.emergency_backup_contact : (body.emergency_contact !== undefined ? body.emergency_contact : null),
          body.profession !== undefined ? body.profession : null,
          body.part_of_group !== undefined ? body.part_of_group : (body.is_group !== undefined ? body.is_group : null),
          body.pax !== undefined ? Number(body.pax) : (body.paxCount !== undefined ? Number(body.paxCount) : null),
          body.age_group !== undefined ? body.age_group : null,
          body.gender !== undefined ? body.gender : null,
          body.fitness !== undefined ? body.fitness : null,
          body.medical_condition !== undefined ? body.medical_condition : (body.specify_medical !== undefined ? body.specify_medical : null),
          body.recent_hikes !== undefined ? body.recent_hikes : null,
          body.guide_mode !== undefined ? body.guide_mode : (body.guide_preference !== undefined ? body.guide_preference : null),
          body.transport_mode !== undefined ? body.transport_mode : (body.transport_preference !== undefined ? body.transport_preference : null),
          body.suggestions !== undefined ? body.suggestions : null,
          body.list_name !== undefined ? body.list_name : (body.person_remarks !== undefined ? body.person_remarks : null),
          body.trek_name !== undefined ? body.trek_name : null,
          body.hike_number !== undefined ? String(body.hike_number).replace(/^#/, '').trim() : null,
          body.lead_guide !== undefined ? String(body.lead_guide || '').trim() : null,
          body.assistant_guides !== undefined ? JSON.stringify(normalizeAssistantGuidesList(body.assistant_guides)) : null,
          body.status !== undefined ? body.status : null,
          targetRowId,
          resolvedRegId,
          cleanRegId
        ).run();

        const hasRegFields = [
          'full_name', 'email_address', 'email', 'phone', 'whatsapp_number', 'whatsapp',
          'emergency_backup_contact', 'emergency_contact', 'profession', 'part_of_group',
          'is_group', 'pax', 'paxCount', 'age_group', 'gender', 'fitness',
          'medical_condition', 'specify_medical', 'recent_hikes', 'guide_mode',
          'guide_preference', 'transport_mode', 'transport_preference', 'suggestions',
          'list_name', 'person_remarks', 'trek_name', 'hike_number', 'lead_guide',
          'assistant_guides', 'status'
        ].some((k) => body[k] !== undefined);

        if (hasRegFields) {
          try {
            await runRegUpdate();
          } catch (regUpdateErr) {
            if (isMissingGuideColumnError(regUpdateErr)) {
              await ensureRegistrationGuideColumns(env);
              try {
                await runRegUpdate();
              } catch (retryErr) {
                console.warn('Could not update active registrations table:', retryErr);
              }
            } else {
              console.warn('Could not update active registrations table:', regUpdateErr);
            }
          }
        }

        // Persist payment_voucher_url and payment_voucher_submitted_at on registrations when provided
        if (body.payment_voucher_url !== undefined) {
          try {
            await env.DB.prepare(
              'UPDATE registrations SET payment_voucher_url = ?, payment_voucher_submitted_at = ? WHERE id = ?'
            ).bind(
              body.payment_voucher_url,
              body.payment_voucher_submitted_at || new Date().toISOString(),
              regRow?.id !== undefined ? regRow.id : id
            ).run();
          } catch (vErr) {
            console.warn('Could not update payment_voucher_url on registrations:', vErr);
          }
        }

        // 3. Upsert into bookings_roster table
        const runRosterUpsert = async () => {
          if (existingRoster) {
            await env.DB.prepare(`
              UPDATE bookings_roster SET
                full_name = COALESCE(?, full_name),
                phone = COALESCE(?, phone),
                email = COALESCE(?, email),
                whatsapp = COALESCE(?, whatsapp),
                trek_name = COALESCE(?, trek_name),
                trek_date = COALESCE(?, trek_date),
                hike_number = COALESCE(?, hike_number),
                registration_status = ?,
                payment_status = ?,
                paid_amount = ?,
                due_amount = ?,
                admin_notes = ?,
                pickup_point = ?,
                gender = COALESCE(?, gender),
                age_group = COALESCE(?, age_group),
                lead_guide = COALESCE(?, lead_guide),
                assistant_guides = COALESCE(?, assistant_guides),
                phone_call = ?,
                whatsapp_group = ?,
                updated_at = CURRENT_TIMESTAMP
              WHERE registration_id = ? OR registration_id = ? OR registration_id = ?
            `).bind(
              body.full_name !== undefined ? body.full_name : null,
              body.phone !== undefined ? body.phone : null,
              body.email_address !== undefined ? body.email_address : (body.email !== undefined ? body.email : null),
              body.whatsapp_number !== undefined ? body.whatsapp_number : (body.whatsapp !== undefined ? body.whatsapp : null),
              body.trek_name !== undefined ? body.trek_name : null,
              body.trek_date !== undefined ? body.trek_date : null,
              body.hike_number !== undefined ? String(body.hike_number).replace(/^#/, '').trim() : null,
              status,
              payment_status,
              paid,
              due,
              updates,
              pickup_point,
              body.gender !== undefined ? body.gender : null,
              body.age_group !== undefined ? body.age_group : null,
              body.lead_guide !== undefined ? String(body.lead_guide || '').trim() : null,
              body.assistant_guides !== undefined ? JSON.stringify(normalizeAssistantGuidesList(body.assistant_guides)) : null,
              phone_call,
              whatsapp_group,
              cleanRegId,
              String(resolvedRegId),
              String(targetRowId)
            ).run();
          } else {
            await env.DB.prepare(`
              INSERT INTO bookings_roster (
                registration_id, hike_number, trek_name, trek_date, full_name, phone, email, whatsapp,
                registration_status, payment_status, paid_amount, due_amount, admin_notes, pickup_point,
                gender, age_group, lead_guide, assistant_guides, phone_call, whatsapp_group, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            `).bind(
              cleanRegId,
              body.hike_number ? String(body.hike_number).replace(/^#/, '').trim() : (regRow ? String(regRow.hike_number || '').replace(/^#/, '').trim() : ''),
              body.trek_name || (regRow ? String(regRow.trek_name || '') : ''),
              body.trek_date || (regRow ? String(regRow.trek_date || regRow.timestamp || '') : ''),
              body.full_name || (regRow ? String(regRow.full_name || '') : ''),
              body.phone || (regRow ? String(regRow.phone || '') : ''),
              body.email_address || body.email || (regRow ? String(regRow.email_address || '') : ''),
              body.whatsapp_number || body.whatsapp || (regRow ? String(regRow.whatsapp || regRow.whatsapp_number || '') : ''),
              status,
              payment_status,
              paid,
              due,
              updates,
              pickup_point,
              body.gender || regRow?.gender || '',
              body.age_group || regRow?.age_group || '',
              body.lead_guide !== undefined ? String(body.lead_guide || '').trim() : (regRow?.lead_guide || ''),
              body.assistant_guides !== undefined ? JSON.stringify(normalizeAssistantGuidesList(body.assistant_guides)) : (regRow?.assistant_guides || '[]'),
              phone_call,
              whatsapp_group
            ).run();
          }
        };

        try {
          await runRosterUpsert();
        } catch (rosterErr) {
          if (isMissingGuideColumnError(rosterErr)) {
            await ensureRegistrationGuideColumns(env);
            try {
              await runRosterUpsert();
            } catch (retryErr) {
              console.error('Error syncing bookings_roster table:', retryErr);
              return errorResponse(`D1 Bookings update error: ${retryErr.message}`, 500);
            }
          } else {
            console.error('Error syncing bookings_roster table:', rosterErr);
            return errorResponse(`D1 Bookings update error: ${rosterErr.message}`, 500);
          }
        }

        // Only status/pax/gender/hike changes affect public counts
        const affectsCounts = ['status', 'pax', 'paxCount', 'gender', 'hike_number'].some((k) => body[k] !== undefined);
        const targetHikeNum = body.hike_number || regRow?.hike_number || existingRoster?.hike_number;
        if (affectsCounts && targetHikeNum) {
          await updateTrekParticipantSummary(env, targetHikeNum);
          bg(ctx, rebuildTreksSnapshot(env));
        }

        const prevBookingSnapshot = {
          status: existingRoster?.registration_status ?? regRow?.status ?? null,
          payment_status: existingRoster?.payment_status ?? null,
          paid_amount: existingRoster?.paid_amount !== undefined ? Number(existingRoster.paid_amount) : null,
          due_amount: existingRoster?.due_amount !== undefined ? Number(existingRoster.due_amount) : null,
          admin_notes: existingRoster?.admin_notes ?? '',
          pickup_point: existingRoster?.pickup_point ?? regRow?.pickup_point ?? '',
          lead_guide: existingRoster?.lead_guide ?? regRow?.lead_guide ?? '',
          hike_number: existingRoster?.hike_number ?? regRow?.hike_number ?? '',
          full_name: existingRoster?.full_name ?? regRow?.full_name ?? '',
          phone: existingRoster?.phone ?? regRow?.phone ?? '',
          phone_call: Boolean(existingRoster?.phone_call),
          whatsapp_group: Boolean(existingRoster?.whatsapp_group),
        };
        const nextBookingSnapshot = {
          status,
          payment_status,
          paid_amount: paid,
          due_amount: due,
          admin_notes: updates,
          pickup_point,
          lead_guide: body.lead_guide !== undefined ? String(body.lead_guide || '').trim() : prevBookingSnapshot.lead_guide,
          hike_number: body.hike_number ? String(body.hike_number).replace(/^#/, '').trim() : prevBookingSnapshot.hike_number,
          full_name: body.full_name || prevBookingSnapshot.full_name,
          phone: body.phone || prevBookingSnapshot.phone,
          phone_call: Boolean(phone_call),
          whatsapp_group: Boolean(whatsapp_group),
        };
        const bookingChanges = buildAuditChanges(prevBookingSnapshot, nextBookingSnapshot);

        await logAdminActivity(env, request, 'UPDATE_BOOKING', `Updated booking/roster for '${regRow?.full_name || 'Hiker'}' (#${regRow?.hike_number || ''})`, {
          registration_id: id,
          status,
          payment_status,
          paid_amount: paid,
          due_amount: due,
          admin_notes: updates,
          pickup_point,
          phone_call: Boolean(phone_call),
          whatsapp_group: Boolean(whatsapp_group),
          ...(Object.keys(bookingChanges).length > 0 ? { changes: bookingChanges } : {}),
        });

        return jsonResponse({
          success: true,
          message: 'Bookings & Roster details updated in D1 successfully'
        });
      }

      // DELETE /registrations/:id - Delete registration from Cloudflare D1
      if (method === 'DELETE' && path.startsWith('/registrations/')) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        const id = decodeURIComponent(path.replace('/registrations/', ''));

        let regHikeNum = null;
        let prevRegSnapshot = null;
        try {
          const rRow = await env.DB.prepare('SELECT hike_number, full_name, status, trek_name FROM registrations WHERE id = ?').bind(id).first();
          if (rRow) {
            if (rRow.hike_number) regHikeNum = rRow.hike_number;
            prevRegSnapshot = {
              full_name: rRow.full_name || null,
              trek_name: rRow.trek_name || null,
              hike_number: rRow.hike_number || null,
              status: rRow.status || null,
            };
          }
        } catch (_) {}

        const deleteRegChanges = prevRegSnapshot
          ? buildAuditChanges(prevRegSnapshot, { full_name: null, trek_name: null, hike_number: null, status: null })
          : {};

        try {
          await env.DB.prepare('DELETE FROM registrations WHERE id = ?').bind(id).run();
          await env.DB.prepare('DELETE FROM bookings_roster WHERE registration_id = ?').bind(String(id)).run();
          if (regHikeNum) await updateTrekParticipantSummary(env, regHikeNum);
          if (ctx && ctx.waitUntil) {
            ctx.waitUntil(rebuildTreksSnapshot(env));
          } else {
            rebuildTreksSnapshot(env).catch(() => {});
          }
          await logAdminActivity(env, request, 'DELETE_REGISTRATION', `Deleted registration ID ${id}`, {
            registration_id: id,
            ...(Object.keys(deleteRegChanges).length > 0 ? { changes: deleteRegChanges } : {}),
          });
          return jsonResponse({ success: true, message: 'Registration deleted from D1 successfully' });
        } catch (dbErr) {
          console.error('Failed to delete registration from D1:', dbErr);
          try {
            await env.DB.prepare('DELETE FROM registrations WHERE id = ?').bind(Number(id) || id).run();
            await env.DB.prepare('DELETE FROM bookings_roster WHERE registration_id = ?').bind(String(id)).run();
            if (regHikeNum) await updateTrekParticipantSummary(env, regHikeNum);
            if (ctx && ctx.waitUntil) {
              ctx.waitUntil(rebuildTreksSnapshot(env));
            } else {
              rebuildTreksSnapshot(env).catch(() => {});
            }
            await logAdminActivity(env, request, 'DELETE_REGISTRATION', `Deleted registration ID ${id}`, {
              registration_id: id,
              ...(Object.keys(deleteRegChanges).length > 0 ? { changes: deleteRegChanges } : {}),
            });
            return jsonResponse({ success: true, message: 'Registration deleted from D1 successfully (fallback ID type)' });
          } catch (fallbackErr) {
            return errorResponse(`D1 delete error: ${fallbackErr.message}`, 500);
          }
        }
      }

async function sendRegistrationEmail(env, body) {
  if (!body || (!body.email_address && !body.email)) return;
  // If this is an auto-generated companion record, skip to avoid duplicate emails to the primary user
  if (body.person_remarks && typeof body.person_remarks === 'string' && body.person_remarks.includes('• Companion of')) {
    return;
  }
  const emailTo = (body.email_address || body.email || '').trim();
  if (!emailTo) return;

  const GAS_EMAIL_URL =
    env.GAS_EMAIL_URL ||
    'https://script.google.com/macros/s/AKfycbxyE3af_8R8NXQ4typfEouRELh13I0k2J03ecgPhwoCvPbYk_0uAVkthwd-aqhbhmI-4Q/exec';

  const payload = {
    email_address: emailTo,
    email: emailTo,
    full_name: body.full_name || 'Hiker',
    trek_name: body.trek_name || 'Himalayan Trek',
    hike_number: body.hike_number || 'TBD',
    trek_date: body.trek_date || 'Upcoming',
    pickup_point: body.pickup_point || body.meeting_point || 'Kathmandu (Check app for exact logistics)',
    part_of_group: body.part_of_group || 'Solo',
    pax: Number(body.pax) || 1,
    team_members: Array.isArray(body.team_members) ? body.team_members : []
  };

  try {
    const res = await fetch(GAS_EMAIL_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      redirect: 'follow'
    });
    if (!res.ok) {
      console.warn('[sendRegistrationEmail] GAS response status:', res.status);
    }
  } catch (err) {
    console.warn('[sendRegistrationEmail] GAS email delivery error:', err);
  }
}

      // POST /registrations - Create registration
      if (method === 'POST' && path === '/registrations') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        const body = await request.json();
        const cleanHikeNum = String(body.hike_number || '').replace(/^#/, '').trim();
        const whatsappVal = body.whatsapp_number || body.whatsapp || '';
        const emailVal = String(body.email_address || body.email || '').trim().toLowerCase();
        const currentTimestamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const leadGuideVal = String(body.lead_guide || body.leader || body.team_leader || '').trim();
        const assistantGuidesArr = normalizeAssistantGuidesList(body.assistant_guides ?? body.assistant_guide);
        const assistantGuidesJson = JSON.stringify(assistantGuidesArr);

        // Map list_name value dynamically as requested
        const finalListName = body.person_remarks || body.list_name || 'Solo registration';
        const authUser = await getAuthUser(request);
        const userId = authUser ? await resolveUser(env, authUser) : null;

        const runInsertRegistration = () => env.DB.prepare(`
          INSERT INTO registrations (
            hike_number, trek_name, full_name, email_address, phone, whatsapp_number,
            emergency_backup_contact, profession, part_of_group, pax, age_group, gender,
            fitness, medical_condition, recent_hikes, agreement, suggestions, guide_mode,
            transport_mode, list_name, timestamp, user_id, lead_guide, assistant_guides
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          cleanHikeNum,
          body.trek_name || '',
          body.full_name || 'Anonymous Hiker',
          emailVal,
          body.phone || '',
          whatsappVal,
          body.emergency_backup_contact || '',
          body.profession || '',
          body.part_of_group || 'Solo',
          Number(body.pax) || 1,
          body.age_group || '',
          body.gender || '',
          body.fitness || '',
          body.medical_condition || 'No',
          body.recent_hikes || '',
          body.agreement || 'Yes',
          body.suggestions || '',
          body.guide_mode || 'Guided',
          body.transport_mode || 'Bus',
          finalListName,
          body.timestamp || currentTimestamp,
          userId,
          leadGuideVal,
          assistantGuidesJson
        ).run();

        let regResult;
        try {
          regResult = await runInsertRegistration();
        } catch (regErr) {
          if (isMissingGuideColumnError(regErr)) {
            await ensureRegistrationGuideColumns(env);
            regResult = await runInsertRegistration();
          } else {
            throw regErr;
          }
        }

        const insertedId = regResult?.meta?.last_row_id || regResult?.lastRowId;
        if (insertedId) {
          if (body.payment_voucher_url) {
            try {
              await env.DB.prepare(
                'UPDATE registrations SET payment_voucher_url = ?, payment_voucher_submitted_at = ? WHERE id = ?'
              ).bind(body.payment_voucher_url, body.payment_voucher_submitted_at || new Date().toISOString(), insertedId).run();
            } catch (_) {}
          }

          const paid = Number(body.paid_amount) || 0;
          const due = Number(body.due_amount) || 0;
          let payStatus = body.payment_status;
          if (!payStatus) {
            if (paid > 0 && due === 0) payStatus = 'Paid';
            else if (paid > 0 && due > 0) payStatus = 'Partial';
            else if (due > 0 && paid === 0) payStatus = 'Due';
            else payStatus = 'Unpaid';
          }

          const runInsertRoster = () => env.DB.prepare(`
            INSERT INTO bookings_roster (
              registration_id, hike_number, trek_name, trek_date, full_name, phone, email, whatsapp,
              registration_status, payment_status, paid_amount, due_amount, admin_notes, pickup_point,
              gender, age_group, lead_guide, assistant_guides, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          `).bind(
            String(insertedId),
            cleanHikeNum,
            body.trek_name || '',
            body.trek_date || body.timestamp || currentTimestamp,
            body.full_name || 'Anonymous Hiker',
            body.phone || '',
            emailVal,
            whatsappVal,
            body.registration_status || 'Confirmed',
            payStatus,
            paid,
            due,
            body.admin_notes || '',
            body.pickup_point || body.pickupPoint || body.pickup || '',
            body.gender || '',
            body.age_group || '',
            leadGuideVal,
            assistantGuidesJson
          ).run();

          try {
            await runInsertRoster();
          } catch (rErr) {
            if (isMissingGuideColumnError(rErr)) {
              await ensureRegistrationGuideColumns(env);
              try {
                await runInsertRoster();
              } catch (retryErr) {
                console.warn('Error auto-populating bookings_roster from registration:', retryErr);
              }
            } else {
              console.warn('Error auto-populating bookings_roster from registration:', rErr);
            }
          }
        }

        if (cleanHikeNum) {
          await updateTrekParticipantSummary(env, cleanHikeNum);
        }

        // Send confirmation email in background using walknepalwalk@gmail.com
        bg(ctx, sendRegistrationEmail(env, body));

        // Rebuild treks snapshot in background
        bg(ctx, rebuildTreksSnapshot(env));

        return jsonResponse({
          success: true,
          message: 'Registration saved successfully',
          id: insertedId,
          lead_guide: leadGuideVal,
          assistant_guides: assistantGuidesArr,
        });
      }

      // POST /registrations/batch - Bulk create registrations & roster entries efficiently in D1 batch transactions
      if (method === 'POST' && path === '/registrations/batch') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        const body = await request.json();
        const records = Array.isArray(body) ? body : (body.records || body.registrations || []);
        if (!Array.isArray(records) || records.length === 0) {
          return errorResponse('records array required', 400);
        }

        const currentTimestamp = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const affectedEmails = new Set();
        const affectedHikeNumbers = new Set();
        const chunkSize = 25;

        for (let i = 0; i < records.length; i += chunkSize) {
          const chunk = records.slice(i, i + chunkSize);
          const stmts = [];

          for (const item of chunk) {
            const hikeNum = String(item.hike_number || item.hikeNumber || '').replace(/^#/, '').trim();
            if (hikeNum) affectedHikeNumbers.add(hikeNum);
            const trekName = String(item.trek_name || item.trekName || item.which_hike || '').trim();
            const fullName = String(item.full_name || item.name || 'Anonymous Hiker').trim();
            const email = String(item.email_address || item.email || '').trim().toLowerCase();
            const phone = String(item.phone || '').trim();
            const whatsapp = String(item.whatsapp_number || item.whatsapp || phone || '').trim();
            const backupContact = String(item.emergency_backup_contact || '').trim();
            const profession = String(item.profession || '').trim();
            const partOfGroup = String(item.part_of_group || (item.pax && Number(item.pax) > 1 ? 'Group' : 'Solo')).trim();
            const pax = Number(item.pax) || (item.pax_desc ? (parseInt(item.pax_desc, 10) || 1) : 1);
            const ageGroup = String(item.age_group || '').trim();
            const gender = String(item.gender || '').trim();
            const fitness = String(item.fitness || item.fitness_level || '').trim();
            const medicalCondition = String(item.medical_condition || 'No').trim();
            const recentHikes = String(item.recent_hikes || '').trim();
            const agreement = String(item.agreement || 'Yes').trim();
            const suggestions = String(item.suggestions || '').trim();
            const guideMode = String(item.guide_mode || 'Guided').trim();
            const transportMode = String(item.transport_mode || 'Bus').trim();
            const listName = String(item.list_name || item.person_remarks || (pax > 1 ? `${pax} pax` : 'Solo')).trim();
            const regTimestamp = String(item.timestamp || currentTimestamp).trim();
            const paid = Number(item.paid_amount !== undefined ? item.paid_amount : item.paid) || 0;
            const due = Number(item.due_amount !== undefined ? item.due_amount : item.due) || 0;
            const pickupPoint = String(item.pickup_point || item.pickupPoint || '').trim();

            let payStatus = item.payment_status;
            if (!payStatus) {
              if (paid > 0 && due === 0) payStatus = 'Paid';
              else if (paid > 0 && due > 0) payStatus = 'Partial';
              else if (due > 0 && paid === 0) payStatus = 'Due';
              else payStatus = 'Unpaid';
            }

            if (email) affectedEmails.add(email);

            const insertedRegId = item.id || 0; // Simple fix to capture ID
            const leadGuide = String(item.lead_guide || item.leader || item.team_leader || '').trim();
            const assistantGuidesJson = JSON.stringify(normalizeAssistantGuidesList(item.assistant_guides ?? item.assistant_guide));

            stmts.push(
              env.DB.prepare(`
                INSERT INTO registrations (
                  hike_number, trek_name, full_name, email_address, phone, whatsapp_number,
                  emergency_backup_contact, profession, part_of_group, pax, age_group, gender,
                  fitness, medical_condition, recent_hikes, agreement, suggestions, guide_mode,
                  transport_mode, list_name, timestamp, lead_guide, assistant_guides
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `).bind(
                hikeNum, trekName, fullName, email, phone, whatsapp,
                backupContact, profession, partOfGroup, pax, ageGroup, gender,
                fitness, medicalCondition, recentHikes, agreement, suggestions, guideMode,
                transportMode, listName, regTimestamp, leadGuide, assistantGuidesJson
              )
            );

            stmts.push(
              env.DB.prepare(`
                INSERT INTO bookings_roster (
                  registration_id, hike_number, trek_name, trek_date, full_name, phone, email, whatsapp,
                  registration_status, payment_status, paid_amount, due_amount, pickup_point,
                  gender, age_group, lead_guide, assistant_guides, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Confirmed', ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
              `).bind(
                insertedRegId, hikeNum, trekName, regTimestamp, fullName, phone, email, whatsapp,
                payStatus, paid, due, pickupPoint, gender, ageGroup, leadGuide, assistantGuidesJson
              )
            );
          }

          if (stmts.length > 0) {
            try {
              await env.DB.batch(stmts);
            } catch (batchErr) {
              if (isMissingGuideColumnError(batchErr)) {
                await ensureRegistrationGuideColumns(env);
                await env.DB.batch(stmts);
              } else {
                throw batchErr;
              }
            }
          }
        }

        // Synchronize precomputed trek participant summaries for all affected hikes
        for (const hn of affectedHikeNumbers) {
          await updateTrekParticipantSummary(env, hn);
        }

        // Rebuild treks snapshot ONCE in background after batch completes
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(rebuildTreksSnapshot(env));
        } else {
          rebuildTreksSnapshot(env).catch(() => {});
        }

        return jsonResponse({
          success: true,
          message: `Successfully batch inserted ${records.length} registrations and bookings`,
          count: records.length,
          uniqueHikers: affectedEmails.size
        });
      }

      // ===== HIKER PROFILE & LEADERBOARD ENDPOINTS =====

      // GET /hiker/profile - REMOVED

      // POST or PUT /hiker/profile - REMOVED

      // GET /hiker/history - REMOVED

      // POST /hiker/history - REMOVED

      // GET /leaderboard or GET /leaderboard/master - Returns the single pre-computed snapshot
      if (method === 'GET' && (path === '/leaderboard' || path === '/leaderboard/master')) {
        if (!env.DB) return jsonResponse({ ok: true, success: true, stats: {}, hikers: [] });

        const isFresh = url.searchParams.has('fresh');
        if (!isFresh) {
          const cached = await matchEdgeCache(request);
          if (cached) return cached;
        }

        let snapshot = null;
        try {
          const row = await env.DB.prepare(
            "SELECT data_json FROM system_snapshots WHERE key = 'leaderboard_master'"
          ).first();
          if (row && row.data_json) {
            snapshot = typeof row.data_json === 'string' ? JSON.parse(row.data_json) : row.data_json;
          }
        } catch (_) {}

        if (!snapshot) {
          // If no snapshot exists and we can't build one, return defaults.
          // Note: recomputeLeaderboardSnapshot is now primarily for merging D1 milestones/growth curve
          // into existing Sheet data, not for bootstrapping a full leaderboard.
          snapshot = { ok: true, stats: {}, hikers: [] };
        }

        const resp = jsonResponse({
          ok: true,
          success: true,
          ...snapshot,
          data: snapshot.hikers || []
        }, 200, {
          'Cache-Control': 'public, max-age=300, s-maxage=300',
          'X-Edge-Cache': 'MISS'
        });

        await putEdgeCache(request, resp, ctx, 300);
        return resp;
      }

      // POST /admin/recompute-leaderboard - Trigger manual snapshot calculation
      if (method === 'POST' && path === '/admin/recompute-leaderboard') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        const snapshot = await recomputeLeaderboardSnapshot(env, true);
        return jsonResponse({
          success: true,
          message: 'Leaderboard master snapshot recomputed and stored in system_snapshots',
          stats: snapshot?.stats,
          hikersCount: snapshot?.hikers?.length || 0
        });
      }

      // POST /admin/clear-trek-photos - Remove only old Cloudinary photo links from trek_photos
      if (method === 'POST' && (path === '/admin/clear-trek-photos' || path === '/admin/clear_trek_photos')) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        try {
          const res = await env.DB.prepare("DELETE FROM trek_photos WHERE url LIKE '%cloudinary%'").run();
          return jsonResponse({
            success: true,
            message: 'All old Cloudinary photo links successfully removed from trek_photos',
            meta: res.meta
          });
        } catch (err) {
          return errorResponse('Failed to clear Cloudinary photo links: ' + err.message, 500);
        }
      }

      // POST /admin/recompute-participant-summary - Trigger participant summary recalculation
      if (method === 'POST' && (path === '/admin/recompute-participant-summary' || path === '/admin/recompute-summaries')) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        await updateTrekParticipantSummary(env);
        return jsonResponse({
          success: true,
          message: 'Trek participant summary table refreshed and synchronized successfully.'
        });
      }

      // POST /admin/sync-leaderboard-sheet or POST /leaderboard/sync - Ingest leaderboard data from Google Sheet GAS URL
      if (method === 'POST' && (path === '/admin/sync-leaderboard-sheet' || path === '/leaderboard/sync')) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        
        const body = await request.json();
        const gasUrl = body.gasUrl;
        
        if (!gasUrl) return errorResponse('Missing gasUrl in request body', 400);

        try {
          const res = await fetch(gasUrl);
          if (!res.ok) throw new Error(`Google Sheets API returned ${res.status}`);
          
          const sheetData = await res.json();
          if (!sheetData || (sheetData.ok === false) || !Array.isArray(sheetData.hikers)) {
            throw new Error(sheetData.error || 'Invalid data format from Google Sheets');
          }

          // Force update the system snapshot
          await env.DB.prepare(
            "INSERT OR REPLACE INTO system_snapshots (key, data_json, updated_at) VALUES (?, ?, ?)"
          ).bind('leaderboard_master', JSON.stringify(sheetData), new Date().toISOString()).run();

          // Log the action
          await env.DB.prepare(
            "INSERT INTO admin_activity_logs (admin_email, action_type, description, created_at) VALUES (?, ?, ?, ?)"
          ).bind(
            body.adminEmail || 'admin@walknepalwalk.com', 
            'SYNC_LEADERBOARD', 
            `Leaderboard synced from Google Sheets. ${sheetData.hikers.length} hikers, ${sheetData.growthCurve?.length || 0} events updated.`,
            new Date().toISOString()
          ).run();

          return jsonResponse({
            success: true,
            message: `Successfully synced ${sheetData.hikers.length} hikers from Google Sheets.`,
            count: sheetData.hikers.length,
            stats: sheetData.stats
          });
        } catch (err) {
          return errorResponse('Failed to sync from Google Sheets: ' + err.message, 500);
        }
      }

      // GET /admin/logs - Query activity logs with pagination and filters
      if (method === 'GET' && path === '/admin/logs') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50'), 1), 200);
        const offset = Math.max(parseInt(url.searchParams.get('offset') || '0'), 0);
        const action = url.searchParams.get('action');
        const searchEmail = url.searchParams.get('email');

        let query = 'SELECT id, admin_email, action_type, description, metadata_json, created_at FROM admin_activity_logs';
        let countQuery = 'SELECT COUNT(*) as total FROM admin_activity_logs';
        let conditions = [];
        let params = [];

        if (action) {
          conditions.push('action_type = ?');
          params.push(action);
        }
        if (searchEmail) {
          conditions.push('admin_email = ?');
          params.push(searchEmail.trim().toLowerCase());
        }

        if (conditions.length > 0) {
          const condStr = ' WHERE ' + conditions.join(' AND ');
          query += condStr;
          countQuery += condStr;
        }

        query += ' ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?';
        
        const countParams = [...params];
        const selectParams = [...params, limit, offset];

        try {
          const countCacheKey = `${action || ''}:${searchEmail || ''}`;
          const cachedCount = memLogsCount.get(countCacheKey);
          let total = 0;
          let logs = [];

          if (cachedCount && (Date.now() - cachedCount.timestamp < 60000)) {
            total = cachedCount.total;
            const { results } = await env.DB.prepare(query).bind(...selectParams).all();
            logs = results || [];
          } else {
            const batchResults = await env.DB.batch([
              env.DB.prepare(countQuery).bind(...countParams),
              env.DB.prepare(query).bind(...selectParams)
            ]);
            total = batchResults[0]?.results?.[0]?.total || 0;
            logs = batchResults[1]?.results || [];
            memLogsCount.set(countCacheKey, { total, timestamp: Date.now() });
          }

          return jsonResponse({
            success: true,
            total,
            limit,
            offset,
            data: logs
          });
        } catch (err) {
          return errorResponse('Failed to fetch activity logs: ' + err.message, 500);
        }
      }

      // POST /admin/logs - Record admin activity log in Cloudflare D1
      if (method === 'POST' && path === '/admin/logs') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        try {
          const body = await request.json();
          const actionType = body.actionType || body.action_type || 'SYSTEM_UPDATE';
          const description = body.description || '';
          const metadata = body.metadata || body.metadata_json || {};

          await logAdminActivity(env, request, actionType, description, metadata);
          return jsonResponse({
            success: true,
            message: 'Admin activity logged successfully'
          });
        } catch (err) {
          return errorResponse('Failed to record activity log: ' + err.message, 500);
        }
      }

      // ===== FEEDBACK ENDPOINTS =====

      // GET /feedback
      if (method === 'GET' && path === '/feedback') {
        if (!env.DB) return jsonResponse({ success: true, data: [] });
        const hikeNum = url.searchParams.get('hike_number');

        let stmt = env.DB.prepare('SELECT * FROM feedback ORDER BY submitted_at DESC LIMIT 200');
        if (hikeNum) {
          stmt = env.DB.prepare('SELECT * FROM feedback WHERE hike_number = ? ORDER BY submitted_at DESC LIMIT 200').bind(hikeNum);
        }

        const { results } = await stmt.all();
        return jsonResponse({ success: true, data: results || [] });
      }

      // POST /feedback
      if (method === 'POST' && path === '/feedback') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        const body = await request.json();
        const userUid = body.uid || body.user_id || `user_${Date.now()}`;
        const currentTimestamp = new Date().toISOString().slice(0, 19).replace('T', ' ');

        await env.DB.prepare(`
          INSERT INTO feedback (
            uid, hike_number, trek_name, full_name, email_address,
            team_rating, team_feedback, overall_rating, overall_feedback, submitted_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          userUid,
          String(body.hike_number || ''),
          body.trek_name || '',
          body.full_name || body.name || 'Anonymous',
          body.email_address || body.email || '',
          Number(body.team_rating || body.teamRating) || 5,
          body.team_feedback || body.teamFeedback || '',
          Number(body.overall_rating || body.overallRating) || 5,
          body.overall_feedback || body.overallFeedback || '',
          currentTimestamp
        ).run();

        return jsonResponse({ success: true, message: 'Feedback submitted successfully' });
      }

      // ===== NOTICE BOARD ENDPOINTS (system_snapshots Backend) =====

      // GET /notice or GET /admin/notice - Fetch current site notice board
      if (method === 'GET' && (path === '/notice' || path === '/admin/notice')) {
        if (!env.DB) return jsonResponse({ success: true, data: null });
        try {
          const row = await env.DB.prepare(
            "SELECT data_json, updated_at FROM system_snapshots WHERE key = 'site_notice_board'"
          ).first();
          if (!row || !row.data_json) {
            return jsonResponse({ success: true, data: null });
          }
          const parsed = typeof row.data_json === 'string' ? JSON.parse(row.data_json) : row.data_json;
          return jsonResponse({ success: true, data: parsed, updated_at: row.updated_at });
        } catch (err) {
          return errorResponse('Failed to fetch notice: ' + err.message, 500);
        }
      }

      // POST /admin/notice or POST /notice - Update site notice board
      if (method === 'POST' && (path === '/notice' || path === '/admin/notice')) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        try {
          const body = await request.json();
          const nowIso = new Date().toISOString();
          const noticeData = {
            ...body,
            updatedAt: nowIso,
          };
          const jsonStr = JSON.stringify(noticeData);

          await env.DB.prepare(
            "INSERT OR REPLACE INTO system_snapshots (key, data_json, updated_at) VALUES ('site_notice_board', ?, ?)"
          ).bind(jsonStr, nowIso).run();

          await purgeEdgeCache([`${url.origin}/notice`], ctx);
          return jsonResponse({ success: true, data: noticeData });
        } catch (err) {
          return errorResponse('Failed to update notice: ' + err.message, 500);
        }
      }

      // ===== TREK LEADERS CONFIG ENDPOINTS (system_snapshots Backend - Option 2) =====

      // GET /trek-leaders or GET /admin/trek-leaders - Fetch leader display toggles, custom intros & manual additions
      if (method === 'GET' && (path === '/trek-leaders' || path === '/admin/trek-leaders')) {
        if (!env.DB) return jsonResponse({ success: true, data: null });
        try {
          const row = await env.DB.prepare(
            "SELECT data_json, updated_at FROM system_snapshots WHERE key = 'trek_leader_config'"
          ).first();
          if (!row || !row.data_json) {
            return jsonResponse({ success: true, data: null });
          }
          const parsed = typeof row.data_json === 'string' ? JSON.parse(row.data_json) : row.data_json;
          return jsonResponse({ success: true, data: parsed, updated_at: row.updated_at }, 200, {
            'Cache-Control': 'public, max-age=60, s-maxage=300',
          });
        } catch (err) {
          return errorResponse('Failed to fetch trek leaders config: ' + err.message, 500);
        }
      }

      // POST /admin/trek-leaders or POST /trek-leaders - Save leader display toggles, intros & manual additions
      if (method === 'POST' && (path === '/trek-leaders' || path === '/admin/trek-leaders')) {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);
        try {
          const body = await request.json();
          const nowIso = new Date().toISOString();
          const configData = {
            ...body,
            updated_at: nowIso,
          };
          const jsonStr = JSON.stringify(configData);

          await env.DB.prepare(
            "INSERT OR REPLACE INTO system_snapshots (key, data_json, updated_at) VALUES ('trek_leader_config', ?, ?)"
          ).bind(jsonStr, nowIso).run();

          await purgeEdgeCache([`${url.origin}/trek-leaders`], ctx);
          return jsonResponse({ success: true, data: configData });
        } catch (err) {
          return errorResponse('Failed to update trek leaders config: ' + err.message, 500);
        }
      }

      // ===== TREK PHOTOS ENDPOINTS (Cloudflare D1 Backend) =====

      // GET /trek_photos - List photos for a trek or all photos
      if (method === 'GET' && path === '/trek_photos') {
        const trekId = url.searchParams.get('trekId') || url.searchParams.get('trek_id');
        if (!env.DB) {
          return jsonResponse({ success: true, data: [] });
        }

        const isFresh = url.searchParams.has('fresh');
        if (!isFresh) {
          const cached = await matchEdgeCache(request);
          if (cached) return cached;
        }

        try {
          let stmt = env.DB.prepare('SELECT * FROM trek_photos ORDER BY uploaded_at DESC LIMIT 100');
          if (trekId) {
            stmt = env.DB.prepare('SELECT * FROM trek_photos WHERE trek_id = ? ORDER BY uploaded_at DESC LIMIT 100').bind(trekId);
          }
          const { results } = await stmt.all();
          const mapped = (results || []).map((r) => ({
            id: r.id,
            trekId: r.trek_id,
            hikeNumber: r.hike_number,
            trekName: r.trek_name,
            url: r.url,
            publicId: r.public_id,
            uploadedBy: r.uploaded_by,
            userUid: r.user_uid,
            uploadedAt: r.uploaded_at,
            caption: r.caption || '',
          }));

          const resp = jsonResponse({ success: true, data: mapped }, 200, {
            'Cache-Control': 'public, max-age=300, s-maxage=300',
            'X-Edge-Cache': 'MISS'
          });
          await putEdgeCache(request, resp, ctx, 300);
          return resp;
        } catch (err) {
          console.warn('Error querying trek_photos in Cloudflare D1:', err);
          return jsonResponse({ success: true, data: [] });
        }
      }

      // POST /trek_photos - Save photo record to Cloudflare D1
      if (method === 'POST' && path === '/trek_photos') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        const body = await request.json();
        const photoId = body.id || `photo_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const currentTimestamp = body.uploadedAt || new Date().toISOString();

        try {
          await env.DB.prepare(`
            INSERT INTO trek_photos (
              id, trek_id, hike_number, trek_name, url, public_id, uploaded_by, user_uid, uploaded_at, caption
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).bind(
            photoId,
            body.trekId || body.trek_id || '',
            body.hikeNumber || body.hike_number || '',
            body.trekName || body.trek_name || '',
            body.url || '',
            body.publicId || body.public_id || '',
            body.uploadedBy || body.uploaded_by || 'Nepal Hiker',
            body.userUid || body.user_uid || '',
            currentTimestamp,
            body.caption || ''
          ).run();

          return jsonResponse({
            success: true,
            message: 'Photo index saved to Cloudflare D1 successfully',
            photo: { id: photoId, ...body },
          });
        } catch (err) {
          console.error('Error saving trek_photo to Cloudflare D1:', err);
          return errorResponse(`Cloudflare D1 save error: ${err.message}`, 500);
        }
      }

      // DELETE /trek_photos/:id - Delete photo record from Cloudflare D1
      if (method === 'DELETE' && path.startsWith('/trek_photos/')) {
        const photoId = decodeURIComponent(path.replace('/trek_photos/', ''));
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        try {
          await env.DB.prepare('DELETE FROM trek_photos WHERE id = ?').bind(photoId).run();
          return jsonResponse({ success: true, message: 'Photo deleted from Cloudflare D1 successfully' });
        } catch (err) {
          return errorResponse(`Cloudflare D1 delete error: ${err.message}`, 500);
        }
      }

      // ===== PHOTO COMMENTS ENDPOINTS (Cloudflare D1) =====

      // GET /photo_comments - List comments for a photo
      if (method === 'GET' && path === '/photo_comments') {
        const photoId = url.searchParams.get('photoId') || url.searchParams.get('photo_id');
        if (!env.DB) {
          return jsonResponse({ success: true, data: [] });
        }

        try {
          let results = [];
          if (photoId) {
            const res = await env.DB.prepare(
              'SELECT * FROM photo_comments WHERE photo_id = ? ORDER BY created_at ASC'
            ).bind(photoId).all();
            results = res.results || [];
          } else {
            const res = await env.DB.prepare(
              'SELECT * FROM photo_comments ORDER BY created_at ASC LIMIT 100'
            ).all();
            results = res.results || [];
          }

          const mapped = results.map(r => ({
            id: r.id,
            photoId: r.photo_id,
            userUid: r.user_uid,
            userName: r.user_name,
            userAvatar: r.user_avatar || '',
            commentText: r.comment_text || '',
            createdAt: r.created_at,
          }));

          return jsonResponse({ success: true, data: mapped });
        } catch (err) {
          console.warn('Error querying photo_comments in D1:', err);
          return jsonResponse({ success: true, data: [] });
        }
      }

      // POST /photo_comments - Create comment in Cloudflare D1
      if (method === 'POST' && path === '/photo_comments') {
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        const body = await request.json();
        const commentId = body.id || `comment_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
        const currentTimestamp = body.createdAt || new Date().toISOString();

        try {
          await env.DB.prepare(`
            INSERT INTO photo_comments (
              id, photo_id, user_uid, user_name, user_avatar, comment_text, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
          `).bind(
            commentId,
            body.photoId || body.photo_id || '',
            body.userUid || body.user_uid || '',
            body.userName || body.user_name || 'Nepal Hiker',
            body.userAvatar || body.user_avatar || '',
            body.commentText || body.comment_text || '',
            currentTimestamp
          ).run();

          return jsonResponse({
            success: true,
            message: 'Comment saved to Cloudflare D1 successfully',
            data: {
              id: commentId,
              photoId: body.photoId || body.photo_id || '',
              userUid: body.userUid || body.user_uid || '',
              userName: body.userName || body.user_name || 'Nepal Hiker',
              userAvatar: body.userAvatar || body.user_avatar || '',
              commentText: body.commentText || body.comment_text || '',
              createdAt: currentTimestamp,
            }
          });
        } catch (err) {
          console.error('Error saving photo comment to Cloudflare D1:', err);
          return errorResponse(`Cloudflare D1 comment save error: ${err.message}`, 500);
        }
      }

      // DELETE /photo_comments/:id - Delete comment from Cloudflare D1
      if (method === 'DELETE' && path.startsWith('/photo_comments/')) {
        const commentId = decodeURIComponent(path.replace('/photo_comments/', ''));
        if (!env.DB) return errorResponse('Database binding DB missing', 500);

        try {
          await env.DB.prepare('DELETE FROM photo_comments WHERE id = ?').bind(commentId).run();
          return jsonResponse({ success: true, message: 'Comment deleted successfully' });
        } catch (err) {
          return errorResponse(`Cloudflare D1 comment delete error: ${err.message}`, 500);
        }
      }

      // ===== USER BEHAVIOR ANALYTICS ENDPOINTS =====
      // POST /behavior_events - Record anonymous interaction telemetry in Cloudflare D1
      if (method === 'POST' && path === '/behavior_events') {
        if (!env.DB) return jsonResponse({ success: true, count: 0, note: 'Database binding DB missing' });

        try {
          const body = await request.json().catch(() => ({}));
          const rawEvents = Array.isArray(body.events) ? body.events : (body.eventType ? [body] : []);
          if (rawEvents.length === 0) {
            return jsonResponse({ success: true, count: 0 });
          }
          if (Math.random() > 0.5) { // keep ~50% of batches; adjust to taste
            return jsonResponse({ success: true, count: 0, sampled: true });
          }

          // Insert batch of up to 50 events atomically
          const statements = rawEvents.slice(0, 20).map((evt) => {
            const id = evt.id || `evt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            const sessionId = String(evt.sessionId || evt.session_id || 'anonymous').substring(0, 100);
            const userEmail = evt.userEmail || evt.user_email ? String(evt.userEmail || evt.user_email).substring(0, 150) : null;
            const eventType = String(evt.eventType || evt.event_type || 'unknown').substring(0, 60);
            const category = String(evt.category || 'general').substring(0, 60);
            const targetId = evt.targetId || evt.target_id ? String(evt.targetId || evt.target_id).substring(0, 100) : null;
            const metadataStr = typeof evt.metadata === 'object' ? JSON.stringify(evt.metadata) : (typeof evt.metadata === 'string' ? evt.metadata : '{}');
            const createdAt = evt.createdAt || evt.created_at || new Date().toISOString();

            return env.DB.prepare(`
              INSERT INTO user_behavior_events (
                id, session_id, user_email, event_type, category, target_id, metadata, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(id, sessionId, userEmail, eventType, category, targetId, metadataStr, createdAt);
          });

          await env.DB.batch(statements);
          return jsonResponse({ success: true, count: statements.length });
        } catch (err) {
          console.error('Error logging user behavior event:', err);
          return jsonResponse({ success: false, error: err.message }, 500);
        }
      }

      // GET /admin/behavior_events/summary - Simple aggregate statistics (Admin overview)
      if (method === 'GET' && path === '/admin/behavior_events/summary') {
        if (!env.DB) return jsonResponse({ success: true, total: 0 });
        try {
          // 1. Serve cached summary if younger than 15 minutes (1 row read)
          try {
            const snap = await env.DB.prepare(
              "SELECT data_json, updated_at FROM system_snapshots WHERE key = 'behavior_summary'"
            ).first();
            if (snap && snap.data_json && snap.updated_at) {
              const updatedAtStr = String(snap.updated_at);
              const formattedDateStr = updatedAtStr.endsWith('Z')
                ? updatedAtStr
                : (updatedAtStr.includes('T') ? updatedAtStr + 'Z' : updatedAtStr.replace(' ', 'T') + 'Z');
              const ageMs = Date.now() - new Date(formattedDateStr).getTime();
              if (ageMs < 15 * 60 * 1000) {
                try {
                  const cachedData = typeof snap.data_json === 'string' ? JSON.parse(snap.data_json) : snap.data_json;
                  return jsonResponse(cachedData, 200, {
                    'Cache-Control': 'private, max-age=60',
                  });
                } catch (_) { /* invalid json, fall through to recompute */ }
              }
            }
          } catch (_) {
            // If system_snapshots read fails, fall through to recompute
          }

          // 2. Recompute windowed to last 30 days, single batch (3 queries in 1 roundtrip)
          const sinceIso = new Date(Date.now() - 30 * 864e5).toISOString();
          const [countRes, topEventsRes, topTreksRes] = await env.DB.batch([
            env.DB.prepare('SELECT COUNT(*) as total FROM user_behavior_events WHERE created_at >= ?').bind(sinceIso),
            env.DB.prepare('SELECT event_type, COUNT(*) as count FROM user_behavior_events WHERE created_at >= ? GROUP BY event_type ORDER BY count DESC LIMIT 10').bind(sinceIso),
            env.DB.prepare("SELECT target_id, COUNT(*) as count FROM user_behavior_events WHERE created_at >= ? AND event_type IN ('trek_card_click', 'itinerary_view') AND target_id IS NOT NULL GROUP BY target_id ORDER BY count DESC LIMIT 10").bind(sinceIso),
          ]);

          const payload = {
            success: true,
            windowDays: 30,
            total: countRes?.results?.[0]?.total || 0,
            topEvents: topEventsRes?.results || [],
            topTreks: topTreksRes?.results || [],
          };

          // 3. Cache result in background for next 15 minutes
          const cachePromise = env.DB.prepare(
            "INSERT INTO system_snapshots (key, data_json, updated_at) VALUES ('behavior_summary', ?, CURRENT_TIMESTAMP) " +
            "ON CONFLICT(key) DO UPDATE SET data_json = excluded.data_json, updated_at = CURRENT_TIMESTAMP"
          ).bind(JSON.stringify(payload)).run().catch(e => console.warn('behavior_summary cache fail:', e.message));

          if (ctx && ctx.waitUntil) {
            ctx.waitUntil(cachePromise);
          }

          return jsonResponse(payload);
        } catch (err) {
          return jsonResponse({ success: true, total: 0, note: err.message });
        }
      }

      // --------------------------------------------------------------------------
      // COMMUNITY BLOGS & STORIES (Stored in Cloudflare D1 & R2)
      // --------------------------------------------------------------------------
      // Explicit endpoint to initialize / verify blogs table in D1
      if ((method === 'POST' || method === 'GET') && (path === '/admin/init-blogs-table' || path === '/api/admin/init-blogs-table' || path === '/admin/migrate-blogs')) {
        if (!env.DB) return errorResponse('Database not configured', 503);
        blogsTableEnsured = false;
        await ensureBlogsTable(env);
        return jsonResponse({ success: true, message: 'blogs table created and verified in D1 successfully' });
      }

      // GET /blogs - list recent blogs (lean projection, excludes heavy content for D1 read efficiency)
      if (method === 'GET' && (path === '/blogs' || path === '/api/blogs')) {
        if (!env.DB) return jsonResponse({ success: true, data: [] });
        try {
          const category = url.searchParams.get('category');
          let query = `
            SELECT id, slug, title, summary, cover_image_url, author_name, author_email, category, tags, reading_time_mins, likes_count, views_count, status, created_at
            FROM blogs
            WHERE (status IS NULL OR status = '' OR status = 'published')
          `;
          const params = [];
          if (category && category !== 'All') {
            query += ' AND category = ?';
            params.push(category);
          }
          query += ' ORDER BY created_at DESC LIMIT 50';

          const stmt = env.DB.prepare(query);
          const { results } = params.length > 0 ? await stmt.bind(...params).all() : await stmt.all();

          return jsonResponse({
            success: true,
            data: results || []
          }, 200, {
            'Cache-Control': 'public, max-age=60, s-maxage=120'
          });
        } catch (err) {
          const errStr = String(err && (err.message || err));
          if (errStr.includes('no such table') || errStr.includes('SQLITE_ERROR')) {
            blogsTableEnsured = false;
            await ensureBlogsTable(env);
          }
          return jsonResponse({ success: true, data: [] });
        }
      }

      // GET /blogs/:idOrSlug - full blog details including content
      if (method === 'GET' && (path.startsWith('/blogs/') || path.startsWith('/api/blogs/'))) {
        if (!env.DB) return errorResponse('Database not configured', 503);
        const param = decodeURIComponent(path.replace(/^\/(?:api\/)?blogs\//, '').split('?')[0]);
        if (!param) return errorResponse('Missing blog identifier', 400);

        try {
          const isNumeric = /^\d+$/.test(param);
          const blog = isNumeric
            ? await env.DB.prepare('SELECT * FROM blogs WHERE id = ?').bind(parseInt(param, 10)).first()
            : await env.DB.prepare('SELECT * FROM blogs WHERE slug = ?').bind(param).first();

          if (!blog) {
            return errorResponse('Blog not found', 404);
          }

          // Sampled: ~10% of views write +10 (cuts view writes by ~90%, count stays approximate)
          if (Math.random() < 0.1) {
            bg(ctx, env.DB.prepare('UPDATE blogs SET views_count = views_count + 10 WHERE id = ?').bind(blog.id).run());
          }

          return jsonResponse({ success: true, data: blog });
        } catch (err) {
          const errStr = String(err && (err.message || err));
          if (errStr.includes('no such table') || errStr.includes('SQLITE_ERROR')) {
            blogsTableEnsured = false;
            await ensureBlogsTable(env);
            return errorResponse('Blog not found', 404);
          }
          return errorResponse(err.message, 500);
        }
      }

      // POST /blogs - create a new blog post
      if (method === 'POST' && (path === '/blogs' || path === '/api/blogs')) {
        if (!env.DB) return errorResponse('Database not configured', 503);
        try {
          const body = await request.json();
          const title = (body.title || '').trim();
          const content = (body.content || '').trim();
          const authorName = (body.author_name || body.authorName || 'Himalayan Explorer').trim();
          const authorEmail = (body.author_email || body.authorEmail || '').trim().toLowerCase();
          const plainText = content.replace(/<[^>]*>|[#*_~`>[\]()!-]/g, ' ').replace(/\s+/g, ' ').trim();
          const summary = (body.summary || plainText.slice(0, 180)).trim();
          const coverImageUrl = (body.cover_image_url || body.coverImageUrl || '').trim();
          const category = (body.category || 'Trail Stories').trim();
          const tags = (body.tags || '').trim();
          const coverImagePosition = parseInt(body.cover_image_position || body.coverImagePosition || '50', 10);
          const editToken = (body.edit_token || body.editToken || '').trim() || null;

          if (!title || !content) {
            return errorResponse('Title and content are required', 400);
          }

          // Calculate estimated reading time by stripping formatting tags
          const cleanText = content.replace(/<[^>]*>|[#*_~`>[\]()!-]/g, ' ');
          const words = cleanText.split(/\s+/).filter(Boolean).length;
          const readingTimeMins = Math.max(1, Math.ceil(words / 200));

          // Generate URL-friendly slug
          const baseSlug = title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/(^-|-$)/g, '')
            .substring(0, 60);
          const randomSuffix = Math.floor(1000 + Math.random() * 9000);
          const slug = `${baseSlug || 'story'}-${randomSuffix}`;

          const now = new Date().toISOString();
          let result;
          try {
            result = await env.DB.prepare(`
              INSERT INTO blogs (
                slug, title, summary, content, cover_image_url,
                author_name, author_email, category, tags,
                reading_time_mins, edit_token, status, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)
            `).bind(
              slug, title, summary, content, coverImageUrl || null,
              authorName, authorEmail || null, category, tags || null,
              readingTimeMins, editToken, now, now
            ).run();
          } catch (insertErr) {
            const errStr = String(insertErr && (insertErr.message || insertErr));
            if (errStr.includes('no such table') || errStr.includes('SQLITE_ERROR') || errStr.includes('column')) {
              blogsTableEnsured = false;
              await ensureBlogsTable(env);
              result = await env.DB.prepare(`
                INSERT INTO blogs (
                  slug, title, summary, content, cover_image_url,
                  author_name, author_email, category, tags,
                  reading_time_mins, edit_token, status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)
              `).bind(
                slug, title, summary, content, coverImageUrl || null,
                authorName, authorEmail || null, category, tags || null,
                readingTimeMins, editToken, now, now
              ).run();
            } else {
              throw insertErr;
            }
          }

          return jsonResponse({
            success: true,
            data: {
              id: result?.meta?.last_row_id,
              slug,
              title,
              edit_token: editToken,
              created_at: now
            }
          }, 201);
        } catch (err) {
          return errorResponse(err.message, 500);
        }
      }

      // POST /blogs/images - Direct photo upload to R2 for blog stories
      if (method === 'POST' && (path === '/blogs/images' || path === '/api/blogs/images')) {
        const bucket = env.BUCKET;
        if (!bucket) return errorResponse('R2 Storage binding BUCKET missing', 500);

        try {
          const contentType = request.headers.get('content-type') || '';
          let fileBytes;
          let mimeType = 'image/jpeg';
          let ext = 'jpg';

          if (contentType.includes('multipart/form-data')) {
            const formData = await request.formData();
            const file = formData.get('file') || formData.get('image');
            if (!file) {
              return errorResponse('No image file provided in form data', 400);
            }
            mimeType = file.type || 'image/jpeg';
            if (mimeType.includes('png')) ext = 'png';
            else if (mimeType.includes('webp')) ext = 'webp';
            else if (mimeType.includes('gif')) ext = 'gif';
            fileBytes = await file.arrayBuffer();
          } else {
            const body = await request.json();
            const base64Data = body.image || body.data || body.file;
            if (!base64Data) {
              return errorResponse('No image data provided', 400);
            }
            const match = base64Data.match(/^data:(image\/[a-zA-Z0-9.+_-]+);base64,(.+)$/);
            let rawBase64 = base64Data;
            if (match) {
              mimeType = match[1];
              rawBase64 = match[2];
              if (mimeType.includes('png')) ext = 'png';
              else if (mimeType.includes('webp')) ext = 'webp';
              else if (mimeType.includes('gif')) ext = 'gif';
            }
            const binaryString = atob(rawBase64);
            const len = binaryString.length;
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }
            fileBytes = bytes.buffer;
          }

          if (!fileBytes || fileBytes.byteLength === 0) {
            return errorResponse('Invalid image file', 400);
          }

          if (fileBytes.byteLength > 10 * 1024 * 1024) {
            return errorResponse('Image file size exceeds 10MB limit', 400);
          }

          const uniqueId = `blog_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
          const fileName = `${uniqueId}.${ext}`;

          await bucket.put(fileName, fileBytes, {
            httpMetadata: { contentType: mimeType }
          });

          const imageUrl = `${urlOrigin}/images/${fileName}`;

          return jsonResponse({
            success: true,
            data: {
              url: imageUrl,
              fileName,
              mimeType,
              size: fileBytes.byteLength
            }
          }, 201);
        } catch (err) {
          return errorResponse(err.message || 'Image upload failed', 500);
        }
      }

      // PUT /blogs/:id - edit/update an existing blog post
      if (method === 'PUT' && path.match(/^\/(?:api\/)?blogs\/\d+$/)) {
        if (!env.DB) return errorResponse('Database not configured', 503);
        try {
          const match = path.match(/\/blogs\/(\d+)/);
          const blogId = parseInt(match[1], 10);

          const existing = await env.DB.prepare('SELECT * FROM blogs WHERE id = ?').bind(blogId).first();
          if (!existing) {
            return errorResponse('Blog not found', 404);
          }

          const authUser = await getAuthUser(request);
          const headerUserEmail = (request.headers.get('X-User-Email') || '').trim().toLowerCase();
          const headerAdminEmail = (request.headers.get('X-Admin-Email') || '').trim().toLowerCase();
          const headerEditToken = (request.headers.get('X-Edit-Token') || '').trim();

          let body = {};
          try {
            body = await request.json();
          } catch (_) {}

          const bodyEmail = (body.author_email || body.authorEmail || body.email || '').trim().toLowerCase();
          const bodyEditToken = (body.edit_token || body.editToken || '').trim();

          const effectiveUserEmail = (authUser?.email || headerUserEmail || bodyEmail || '').toLowerCase();
          const effectiveEditToken = headerEditToken || bodyEditToken || '';

          const isAdmin = Boolean(authUser?.isAdmin);

          const isAuthorEmail = Boolean(
            existing.author_email &&
            effectiveUserEmail &&
            existing.author_email.toLowerCase() === effectiveUserEmail
          );

          const isEditTokenMatch = Boolean(
            existing.edit_token &&
            effectiveEditToken &&
            existing.edit_token === effectiveEditToken
          );

          if (!isAdmin && !isAuthorEmail && !isEditTokenMatch) {
            return errorResponse('You are not authorized to edit this blog post', 403);
          }

          const title = (body.title || existing.title || '').trim();
          const content = (body.content || existing.content || '').trim();
          const authorName = (body.author_name || body.authorName || existing.author_name || '').trim();
          const plainText = content.replace(/<[^>]*>|[#*_~`>[\]()!-]/g, ' ').replace(/\s+/g, ' ').trim();
          const summary = (body.summary || (plainText ? plainText.slice(0, 180) : existing.summary || '')).trim();
          const coverImageUrl = body.cover_image_url !== undefined ? body.cover_image_url.trim() : (existing.cover_image_url || '');
          const category = (body.category || existing.category || 'Trail Stories').trim();
          const tags = body.tags !== undefined ? body.tags.trim() : (existing.tags || '');
          const coverImagePosition = body.cover_image_position !== undefined 
            ? parseInt(body.cover_image_position, 10) 
            : (existing.cover_image_position || 50);

          if (!title || !content) {
            return errorResponse('Title and content are required', 400);
          }

          const cleanText = content.replace(/<[^>]*>|[#*_~`>[\]()!-]/g, ' ');
          const words = cleanText.split(/\s+/).filter(Boolean).length;
          const readingTimeMins = Math.max(1, Math.ceil(words / 200));
          const now = new Date().toISOString();

          await env.DB.prepare(`
            UPDATE blogs SET
              title = ?,
              content = ?,
              summary = ?,
              author_name = ?,
              cover_image_url = ?,
              category = ?,
              tags = ?,
              reading_time_mins = ?,
              updated_at = ?
            WHERE id = ?
          `).bind(
            title, content, summary, authorName,
            coverImageUrl || null, category, tags || null,
            readingTimeMins, now, blogId
          ).run();

          return jsonResponse({
            success: true,
            message: 'Blog updated successfully',
            data: {
              id: blogId,
              title,
              summary,
              content,
              cover_image_url: coverImageUrl || null,
              author_name: authorName,
              category,
              tags,
              reading_time_mins: readingTimeMins,
              updated_at: now
            }
          });
        } catch (err) {
          return errorResponse(err.message, 500);
        }
      }

      // DELETE /blogs/:id - delete a blog post
      if (method === 'DELETE' && path.match(/^\/(?:api\/)?blogs\/\d+$/)) {
        if (!env.DB) return errorResponse('Database not configured', 503);
        try {
          const match = path.match(/\/blogs\/(\d+)/);
          const blogId = parseInt(match[1], 10);

          const existing = await env.DB.prepare('SELECT * FROM blogs WHERE id = ?').bind(blogId).first();
          if (!existing) {
            return errorResponse('Blog not found', 404);
          }

          const authUser = await getAuthUser(request);
          const headerUserEmail = (request.headers.get('X-User-Email') || '').trim().toLowerCase();
          const headerAdminEmail = (request.headers.get('X-Admin-Email') || '').trim().toLowerCase();
          const headerEditToken = (request.headers.get('X-Edit-Token') || '').trim();

          let body = {};
          try {
            body = await request.json();
          } catch (_) {}

          const bodyEmail = (body.author_email || body.authorEmail || body.email || '').trim().toLowerCase();
          const bodyEditToken = (body.edit_token || body.editToken || '').trim();

          const effectiveUserEmail = (authUser?.email || headerUserEmail || bodyEmail || '').toLowerCase();
          const effectiveEditToken = headerEditToken || bodyEditToken || '';

          const isAdmin = Boolean(authUser?.isAdmin);

          const isAuthorEmail = Boolean(
            existing.author_email &&
            effectiveUserEmail &&
            existing.author_email.toLowerCase() === effectiveUserEmail
          );

          const isEditTokenMatch = Boolean(
            existing.edit_token &&
            effectiveEditToken &&
            existing.edit_token === effectiveEditToken
          );

          if (!isAdmin && !isAuthorEmail && !isEditTokenMatch) {
            return errorResponse('You are not authorized to delete this blog post', 403);
          }

          await env.DB.prepare('DELETE FROM blogs WHERE id = ?').bind(blogId).run();

          return jsonResponse({
            success: true,
            message: 'Blog deleted successfully',
            data: { id: blogId }
          });
        } catch (err) {
          return errorResponse(err.message, 500);
        }
      }

      // POST /blogs/:id/like - increment heart/like count
      if (method === 'POST' && (path.match(/^\/(?:api\/)?blogs\/\d+\/like$/))) {
        if (!env.DB) return errorResponse('Database not configured', 503);
        try {
          const match = path.match(/\/blogs\/(\d+)\/like/);
          const blogId = parseInt(match[1], 10);
          try {
            await env.DB.prepare('UPDATE blogs SET likes_count = likes_count + 1 WHERE id = ?').bind(blogId).run();
          } catch (likeErr) {
            const errStr = String(likeErr && (likeErr.message || likeErr));
            if (errStr.includes('no such table') || errStr.includes('SQLITE_ERROR')) {
              blogsTableEnsured = false;
              await ensureBlogsTable(env);
            } else {
              throw likeErr;
            }
          }
          return jsonResponse({ success: true, blogId });
        } catch (err) {
          return errorResponse(err.message, 500);
        }
      }

      return errorResponse(`Route ${method} ${path} not found`, 404);
    } catch (err) {
      return errorResponse(err.message || 'Server error', 500);
    }
  },

  async scheduled(event, env, ctx) {
    if (ctx && ctx.waitUntil) {
      ctx.waitUntil(rebuildTreksSnapshot(env));
      ctx.waitUntil(
        env.DB.prepare('DELETE FROM user_behavior_events WHERE created_at < ?')
          .bind(new Date(Date.now() - 30 * 864e5).toISOString()).run().catch(() => {})
      );
    } else {
      await rebuildTreksSnapshot(env);
    }
  },
};

export default worker;
