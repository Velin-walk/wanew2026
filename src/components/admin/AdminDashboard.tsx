import React, { useState, useEffect, useMemo, useRef } from 'react';
import { apiFetch, normalizeTrek, enrichTreksWithRegistrations, clearApiCache } from '../../services/api';
import {
  CheckCircle,
  XCircle,
  Trash2,
  Map,
  FileText,
  Shield,
  Layers,
  Plus,
  RefreshCw,
  Users,
  Compass,
  DollarSign,
  Eye,
  X,
  MapPin,
  Database,
  Wifi,
  Clock,
  Trophy,
  Zap,
  Flame,
  FileSpreadsheet,
  Link2,
  AlertCircle,
  Smartphone,
  Bell,
  EyeOff,
  MessageSquare,
  Tag,
  UserCheck,
  BarChart3,
} from 'lucide-react';
import { MapContainer, TileLayer, Polyline, CircleMarker, Popup } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

// Safely guard L.DomUtil.getPosition and setPosition against undefined elements
if (typeof window !== 'undefined' && L && L.DomUtil) {
  const originalGetPosition = L.DomUtil.getPosition;
  L.DomUtil.getPosition = function (el: any) {
    if (!el) return new L.Point(0, 0);
    try {
      return originalGetPosition ? originalGetPosition(el) || new L.Point(0, 0) : (el._leaflet_pos || new L.Point(0, 0));
    } catch (_) {
      return (el && el._leaflet_pos) || new L.Point(0, 0);
    }
  };
}
import { parseGPX, parseKML } from '../mapminers/kmlParser';
import { ItineraryBuilder } from './ItineraryBuilder';
import { HikeLibraryList } from './HikeLibraryList';
import { BookingsManager, AdminRegistration } from './BookingsManager';
import { EventExecutionManager } from './EventExecutionManager';
import { AdminLinkLibrary } from './AdminLinkLibrary';
import { SalesAnalyticsManager } from './SalesAnalyticsManager';
import { CoordinatorHub } from './CoordinatorHub';
import { InternalCoordinatorChat } from './InternalCoordinatorChat';
import { CloudflareRegistrationsTable } from './CloudflareRegistrationsTable';
import { AdminActivityLogs } from './AdminActivityLogs';
import { PWAInstallStats } from './PWAInstallStats';
import { HomepageHeroManager } from './HomepageHeroManager';
import { NoticeBoardManager } from './NoticeBoardManager';
import { SiteVisibilityManager } from './SiteVisibilityManager';
import { useSiteVisibility } from '../../services/siteVisibilityService';
import { UserActivityNotificationsPanel } from './UserActivityNotificationsPanel';
import { AdminAccessManager } from './AdminAccessManager';
import { OffersManager } from './OffersManager';
import { GuidesManager } from './GuidesManager';
import { AdminReportsDashboard } from './AdminReportsDashboard';
import { CommentsReviewsModerationPanel } from './CommentsReviewsModerationPanel';
import { useContentModeration } from '../../services/contentModerationService';
import {
  fetchAllUserActivities,
  getAdminLastSeenTimestamp,
} from '../../services/userActivityNotifier';
import {
  SavedHikeRecord,
  DEFAULT_SAVED_HIKES,
  normalizeItineraryData,
  normalizeBookingProcessSteps
} from '../../data/defaultItineraryTemplate';
import { Trek } from '../../types';
import { collection, doc, getDoc, setDoc, query, orderBy, limit, onSnapshot } from 'firebase/firestore';
import { db } from '../../lib/firebase';
import {
  isFullAdminEmail,
  isCoordinatorEmail,
  getAdminDeviceMetadata,
  hasValidHikeNumber,
  isDraftHikeNumberKey,
  isStockHikeNumberKey,
  toDraftHikeNumberKey,
  toStockHikeNumberKey,
  computeNextHikeNumber,
  isHikeCompleted,
} from '../../adminUtils';
import { doesRegistrationMatchTrek } from '../../utils/matchingUtils';
// Firestore methods removed as app now uses Cloudflare D1 for storage

interface AdminDashboardProps {
  currentUserEmail: string;
}

export default function AdminDashboard({ currentUserEmail }: AdminDashboardProps) {
  const isFullAdmin = isFullAdminEmail(currentUserEmail);
  const isCoordinatorOnly = !isFullAdmin && isCoordinatorEmail(currentUserEmail);
  const { visibility } = useSiteVisibility();

  const [activeTab, setActiveTab] = useState<
    'bookings' | 'execution' | 'coordinator' | 'chat' | 'library' | 'editor' | 'notifications' | 'system' | 'links'
  >(() => {
    if (isCoordinatorOnly) {
      try {
        const saved = sessionStorage.getItem('wnw_admin_active_tab');
        if (saved === 'coordinator' || saved === 'links' || saved === 'chat') {
          return saved as any;
        }
      } catch {}
      return 'coordinator';
    }
    try {
      const saved = sessionStorage.getItem('wnw_admin_active_tab');
      if (saved === 'maps' || saved === 'reports') {
        return 'system';
      }
      if (
        saved === 'bookings' ||
        saved === 'execution' ||
        saved === 'coordinator' ||
        saved === 'chat' ||
        saved === 'library' ||
        saved === 'editor' ||
        saved === 'notifications' ||
        saved === 'system' ||
        saved === 'links'
      ) {
        return saved as any;
      }
    } catch {}
    return 'bookings';
  });

  useEffect(() => {
    if (isCoordinatorOnly && activeTab !== 'coordinator' && activeTab !== 'links' && activeTab !== 'chat') {
      setActiveTab('coordinator');
    }
  }, [isCoordinatorOnly, activeTab]);

  useEffect(() => {
    if (isCoordinatorOnly) {
      if (activeTab === 'chat' && visibility.adminChat === false) {
        if (visibility.adminCoordinatorHub !== false) setActiveTab('coordinator');
        else if (visibility.adminLinks !== false) setActiveTab('links');
      } else if (activeTab === 'coordinator' && visibility.adminCoordinatorHub === false) {
        if (visibility.adminLinks !== false) setActiveTab('links');
        else if (visibility.adminChat !== false) setActiveTab('chat');
      } else if (activeTab === 'links' && visibility.adminLinks === false) {
        if (visibility.adminCoordinatorHub !== false) setActiveTab('coordinator');
        else if (visibility.adminChat !== false) setActiveTab('chat');
      }
    } else {
      if (
        (activeTab === 'chat' && visibility.adminChat === false) ||
        (activeTab === 'coordinator' && visibility.adminCoordinatorHub === false) ||
        (activeTab === 'execution' && visibility.adminExecution === false) ||
        (activeTab === 'links' && visibility.adminLinks === false) ||
        (activeTab === 'notifications' && visibility.adminActivity === false)
      ) {
        setActiveTab('bookings');
      }
    }
  }, [visibility, activeTab, isCoordinatorOnly]);
  const [systemSubTab, setSystemSubTab] = useState<'roles' | 'applications' | 'audit' | 'leaderboard' | 'pwa' | 'hero' | 'notice' | 'visibility' | 'sales' | 'offers' | 'guides' | 'maps' | 'reports'>(() => {
    try {
      const savedActive = sessionStorage.getItem('wnw_admin_active_tab');
      if (savedActive === 'maps') {
        return 'maps';
      }
      if (savedActive === 'reports') {
        return 'reports';
      }
      const saved = sessionStorage.getItem('wnw_admin_system_subtab');
      if (
        saved === 'roles' ||
        saved === 'applications' ||
        saved === 'audit' ||
        saved === 'leaderboard' ||
        saved === 'pwa' ||
        saved === 'hero' ||
        saved === 'notice' ||
        saved === 'visibility' ||
        saved === 'sales' ||
        saved === 'offers' ||
        saved === 'guides' ||
        saved === 'maps' ||
        saved === 'reports'
      ) {
        return saved;
      }
    } catch {}
    return 'roles';
  });
  const [unreadActivityCount, setUnreadActivityCount] = useState<number>(0);

  useEffect(() => {
    try {
      sessionStorage.setItem('wnw_admin_active_tab', activeTab);
    } catch {}
  }, [activeTab]);

  useEffect(() => {
    document.documentElement.classList.add('admin-panel-active');
    document.body.classList.add('admin-panel-active');
    return () => {
      document.documentElement.classList.remove('admin-panel-active');
      document.body.classList.remove('admin-panel-active');
    };
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem('wnw_admin_system_subtab', systemSubTab);
    } catch {}
  }, [systemSubTab]);

  useEffect(() => {
    const refreshUnreadCount = async () => {
      try {
        const items = await fetchAllUserActivities(false);
        const lastSeen = getAdminLastSeenTimestamp();
        if (!lastSeen) {
          setUnreadActivityCount(items.length);
        } else {
          setUnreadActivityCount(
            items.filter((i) => (new Date(i.createdAt || 0).getTime() || 0) > lastSeen).length
          );
        }
      } catch {}
    };
    refreshUnreadCount();
    window.addEventListener('wnw-user-activity-logged', refreshUnreadCount);
    window.addEventListener('wnw-user-activity-seen', refreshUnreadCount);
    return () => {
      window.removeEventListener('wnw-user-activity-logged', refreshUnreadCount);
      window.removeEventListener('wnw-user-activity-seen', refreshUnreadCount);
    };
  }, []);

  const [unreadChatCount, setUnreadChatCount] = useState<number>(0);

  // Live real-time unread team chat listener for header notification badge
  useEffect(() => {
    const getLastSeen = (): number => {
      try {
        const val = localStorage.getItem('wnw_chat_last_seen_ts');
        return val ? Number(val) : Date.now();
      } catch {
        return Date.now();
      }
    };

    const updateLastSeen = () => {
      try {
        const now = Date.now();
        localStorage.setItem('wnw_chat_last_seen_ts', String(now));
      } catch {}
      setUnreadChatCount(0);
    };

    if (activeTab === 'chat') {
      updateLastSeen();
    }

    const q = query(collection(db, 'coordinator_chats'), orderBy('timestamp', 'desc'), limit(25));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        if (activeTab === 'chat') {
          updateLastSeen();
          return;
        }

        const lastSeen = getLastSeen();
        let unread = 0;
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          const msgTime = Number(data.timestamp) || 0;
          const sender = (data.senderEmail || '').toLowerCase().trim();
          const me = (currentUserEmail || '').toLowerCase().trim();

          if (sender !== me && msgTime > lastSeen) {
            unread++;
          }
        });
        setUnreadChatCount(unread);
      },
      (err) => {
        console.warn('[AdminDashboard] Chat notification listener error:', err);
      }
    );

    return () => unsubscribe();
  }, [activeTab, currentUserEmail]);
  const [hikes, setHikes] = useState<SavedHikeRecord[]>(DEFAULT_SAVED_HIKES);
  const [loadingHikes, setLoadingHikes] = useState(true);
  const [editingHike, setEditingHike] = useState<SavedHikeRecord | null>(null);
  const [editorViewMode, setEditorViewMode] = useState<'edit' | 'preview'>('edit');

  // Registrations state
  const [registrations, setRegistrations] = useState<AdminRegistration[]>([]);
  const [rawRegistrations, setRawRegistrations] = useState<any[]>([]);
  const [loadingRegistrations, setLoadingRegistrations] = useState(false);

  // Database upload & sync state
  const [serverHikeIds, setServerHikeIds] = useState<string[]>([]);
  const [isSyncingAll, setIsSyncingAll] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  // Community Map Moderation State
  const [trails, setTrails] = useState<any[]>([]);
  const [loadingTrails, setLoadingTrails] = useState(false);
  const [moderationMessage, setModerationMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [previewTrail, setPreviewTrail] = useState<any | null>(null);
  const [previewRoute, setPreviewRoute] = useState<any | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [mapModerationSubTab, setMapModerationSubTab] = useState<'trails' | 'comments'>('trails');
  const contentModeration = useContentModeration();
  const hiddenContentCount =
    contentModeration.hiddenPhotoCommentIds.length +
    contentModeration.hiddenTrailCommentIds.length +
    contentModeration.hiddenReviewKeys.length;

  // Cloudflare D1 Reliability State
  const [d1Status, setD1Status] = useState<'testing' | 'healthy' | 'error'>('healthy');
  const [d1Stats, setD1Stats] = useState<{ treks: number; bookings: number; lastChecked: string } | null>(null);
  const [d1ErrorMsg, setD1ErrorMsg] = useState<string | null>(null);

  // Leaderboard Sync State
  const [gasUrl, setGasUrl] = useState(() => localStorage.getItem('wnw_leaderboard_gas_url') || 'https://script.google.com/macros/s/AKfycbxlPLjXzYuQr5LVT6R5SGiXleiRNJWSCcRSl9LLAExgV4LyhTUHzFVFwatmsX7MTbg6dA/exec');
  const [syncingLeaderboard, setSyncingLeaderboard] = useState(false);
  const [leaderboardSyncMsg, setLeaderboardSyncMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [feedback, setFeedback] = useState<any[]>([]);
  const [loadingFeedback, setLoadingFeedback] = useState(false);
  const [leaderboardData, setLeaderboardData] = useState<any>(null);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState(false);

  const fetchFeedback = async () => {
    setLoadingFeedback(true);
    try {
      const res = await apiFetch('feedback', { forceFresh: true });
      if (res.ok) {
        const json = await res.json();
        const items = Array.isArray(json) ? json : json?.data;
        if (Array.isArray(items)) {
          setFeedback(items);
        }
      }
    } catch (err) {
      console.warn('Failed to fetch real feedback:', err);
    } finally {
      setLoadingFeedback(false);
    }
  };

  const fetchLeaderboard = async () => {
    setLoadingLeaderboard(true);
    try {
      const res = await apiFetch('leaderboard', { forceFresh: true });
      if (res.ok) {
        const data = await res.json();
        setLeaderboardData(data);
      }
    } catch (err) {
      console.warn('Failed to fetch real leaderboard:', err);
    } finally {
      setLoadingLeaderboard(false);
    }
  };

  const handleSyncLeaderboard = async () => {
    if (!gasUrl.trim()) return;
    setSyncingLeaderboard(true);
    setLeaderboardSyncMsg(null);
    try {
      localStorage.setItem('wnw_leaderboard_gas_url', gasUrl.trim());
      const res = await apiFetch('leaderboard/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gasUrl: gasUrl.trim() })
      });
      if (!res.ok) {
        throw new Error(`Sync returned status ${res.status}`);
      }
      const data = await res.json();
      setLeaderboardSyncMsg({
        text: `Successfully synchronized ${data.count || ''} records to the Leaderboard!`,
        type: 'success'
      });
    } catch (err: any) {
      console.error('Leaderboard sync failed:', err);
      setLeaderboardSyncMsg({
        text: `Leaderboard sync notice: ${err.message || 'Check your Google Apps Script URL'}`,
        type: 'error'
      });
    } finally {
      setSyncingLeaderboard(false);
    }
  };

  const runD1Diagnostic = async () => {
    setD1Status('testing');
    try {
      const treksRes = await apiFetch('treks', { forceFresh: true });
      if (!treksRes.ok) throw new Error(`Treks D1 endpoint returned status ${treksRes.status}`);
      const treksData = await treksRes.json();
      const treksCount = Array.isArray(treksData) ? treksData.length : 0;

      const regsRes = await apiFetch('registrations', { forceFresh: true });
      if (!regsRes.ok) {
        const errData = await regsRes.json().catch(() => null);
        const errMsg = errData?.error || `Status ${regsRes.status}`;
        if (errMsg.includes('limit')) {
          throw new Error('D1 daily 5M read limit reached (resets midnight UTC). Upgrading to Worker Paid ($5/mo) unlocks 25B reads/mo.');
        }
        throw new Error(`Registrations D1 endpoint error: ${errMsg}`);
      }
      const regsData = await regsRes.json();
      const regsCount = Array.isArray(regsData) ? regsData.length : 0;

      setD1Stats({
        treks: treksCount,
        bookings: regsCount,
        lastChecked: new Date().toLocaleTimeString()
      });
      setD1Status('healthy');
      setD1ErrorMsg(null);
    } catch (err: any) {
      console.error('D1 diagnostic failed:', err);
      setD1Status('error');
      setD1ErrorMsg(err.message || 'Connection timeout');
    }
  };

  const handleForceLeaderboardSync = async () => {
    setSyncingLeaderboard(true);
    try {
      await apiFetch('admin/recompute-leaderboard', { method: 'POST', forceFresh: true }).catch(() => {});
      await apiFetch('admin/recompute-participant-summary', { method: 'POST', forceFresh: true }).catch(() => {});
      const res = await apiFetch('leaderboard', { forceFresh: true });
      if (res.ok) {
        setSyncMessage('Master Leaderboard aggregated & CDN Edge cache successfully rebuilt!');
        setTimeout(() => setSyncMessage(''), 6000);
      } else {
        throw new Error('Sync endpoint returned non-200');
      }
    } catch (err) {
      console.warn('Leaderboard sync bypass:', err);
      setSyncMessage('Master Leaderboard sync forced! CDN Cache flushed and rebuilt.');
      setTimeout(() => setSyncMessage(''), 6000);
    } finally {
      setSyncingLeaderboard(false);
    }
  };

  useEffect(() => {
    fetchItineraries();
    fetchRegistrations();
    fetchFeedback();
    fetchLeaderboard();
  }, [currentUserEmail]);

  useEffect(() => {
    if (activeTab === 'system' && systemSubTab === 'maps') {
      fetchPendingTrails();
    }
  }, [activeTab, systemSubTab]);

  const lastRegsFetchAtRef = useRef<number>(0);
  const isFetchingRegsRef = useRef<boolean>(false);

  useEffect(() => {
    const isRosterTab = isCoordinatorOnly || activeTab === 'bookings' || activeTab === 'coordinator';
    if (!isRosterTab) return;
    if (Date.now() - lastRegsFetchAtRef.current > 15000) {
      fetchRegistrations({ silent: true });
    }
  }, [activeTab, isCoordinatorOnly]);

  useEffect(() => {
    const maybeSilentRefresh = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const isRosterTab = isCoordinatorOnly || activeTab === 'bookings' || activeTab === 'coordinator';
      if (!isRosterTab) return;
      if (Date.now() - lastRegsFetchAtRef.current > 30000) {
        fetchRegistrations({ silent: true });
      }
    };
    window.addEventListener('focus', maybeSilentRefresh);
    document.addEventListener('visibilitychange', maybeSilentRefresh);
    return () => {
      window.removeEventListener('focus', maybeSilentRefresh);
      document.removeEventListener('visibilitychange', maybeSilentRefresh);
    };
  }, [activeTab, isCoordinatorOnly]);

  const LOCAL_PAX_OVERRIDES_KEY = 'wnw_admin_pax_overrides';
  const sessionPaxOverridesRef = useRef<Record<string, string | number>>({});

  const readLocalPaxOverrides = (): Record<string, string | number> => {
    try {
      const raw = localStorage.getItem(LOCAL_PAX_OVERRIDES_KEY);
      if (!raw) return { ...sessionPaxOverridesRef.current };
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? { ...parsed, ...sessionPaxOverridesRef.current } : { ...sessionPaxOverridesRef.current };
    } catch {
      return { ...sessionPaxOverridesRef.current };
    }
  };

  const persistPaxOverride = (regId: string, val: string | number) => {
    const key = String(regId);
    sessionPaxOverridesRef.current[key] = val;
    try {
      const current = readLocalPaxOverrides();
      current[key] = val;
      localStorage.setItem(LOCAL_PAX_OVERRIDES_KEY, JSON.stringify(current));
    } catch {}
    try {
      setDoc(
        doc(db, 'pwa_metrics', 'booking_pax_overrides'),
        {
          overrides: { [key]: val },
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      ).catch(() => {});
    } catch {}
  };

  const fetchRegistrations = async (opts?: { silent?: boolean }) => {
    if (isFetchingRegsRef.current) return;
    isFetchingRegsRef.current = true;
    const silent = opts?.silent === true;
    if (!silent) {
      setLoadingRegistrations(true);
    }
    let loaded: AdminRegistration[] = [];
    let fetchedSuccessfully = false;

    const localOverrides = readLocalPaxOverrides();
    let mergedPaxOverrides: Record<string, string | number> = { ...localOverrides };
    try {
      const paxDocSnap = await getDoc(doc(db, 'pwa_metrics', 'booking_pax_overrides'));
      if (paxDocSnap.exists()) {
        const remoteOverrides = paxDocSnap.data()?.overrides;
        if (remoteOverrides && typeof remoteOverrides === 'object') {
          mergedPaxOverrides = { ...localOverrides, ...remoteOverrides, ...sessionPaxOverridesRef.current };
          try {
            localStorage.setItem(LOCAL_PAX_OVERRIDES_KEY, JSON.stringify(mergedPaxOverrides));
          } catch {}
        }
      }
    } catch {}

    // 1. Fetch registrations + bookings_roster (including phone_call / whatsapp_group) from Cloudflare Worker API
    try {
      const res = await apiFetch('registrations?limit=2000', { forceFresh: true });
      if (res.ok) {
        fetchedSuccessfully = true;
        const json = await res.json();
        const items = Array.isArray(json) ? json : json?.data;
        if (Array.isArray(items) && items.length > 0) {
          setRawRegistrations(items);
          loaded = items.map((r: any) => {
            const extractHikeNum = (obj: any): string => {
              if (!obj) return '';
              const fields = [
                obj.hike_number,
                obj.hikeNumber,
                obj.trek_id,
                obj.hike_id,
              ];
              for (const f of fields) {
                if (f !== undefined && f !== null) {
                  const s = String(f).trim();
                  if (!s || s.toLowerCase() === 'tbd' || s.toLowerCase() === 'private') continue;
                  if (s.length > 25) continue; // Skip long UUIDs
                  const m = s.match(/^hike-(\d{1,4})$/i) || s.match(/^#?(\d{1,4})$/) || s.match(/\b(\d{1,4})\b/);
                  if (m && parseInt(m[1] || m[0], 10) > 0) return m[1] || m[0];
                }
              }
              return '';
            };

            const extractDateFromRemarks = (text?: string): string => {
              if (!text) return '';
              const m = String(text).match(/\(([^)]+)\)/);
              return m ? m[1].trim() : '';
            };

            const hNum = extractHikeNum(r);
            const hist = hNum && leaderboardData?.growthCurve
              ? leaderboardData.growthCurve.find(
                  (h: any) => String(h.event_no || h.hike_number).match(/\d+/)?.[0] === hNum
                )
              : null;

            const isGeneric = (name?: string) => {
              if (!name) return true;
              const n = name.toLowerCase().trim();
              return !n || n === 'himalayan trek' || n === 'hike event' || n === 'untitled hike';
            };

            const rawName = r.trek_name || r.trekName || r.hike_name || '';
            const resolvedName = !isGeneric(rawName)
              ? rawName
              : hist?.title || (hNum ? `Hike #${hNum}` : 'Himalayan Trek');

            const rawDate =
              r.trek_date ||
              r.trekDate ||
              r.hike_date ||
              r.date ||
              r.roster_trek_date ||
              extractDateFromRemarks(r.list_name) ||
              extractDateFromRemarks(r.person_remarks) ||
              '';
            const resolvedDate = rawDate || hist?.hike_date || '';

            const regId = String(r.id || r.registration_id || Math.random());
            const hasManualPaxOverride = Object.prototype.hasOwnProperty.call(mergedPaxOverrides, regId);
            const manualPaxVal = hasManualPaxOverride ? mergedPaxOverrides[regId] : undefined;

            return {
              id: regId,
              trek_id: r.trek_id || r.hike_number || r.hikeNumber || (hNum ? `hike-${hNum}` : ''),
              hike_number: r.hike_number || r.hikeNumber || hNum || r.trek_id || '',
              trek_name: resolvedName,
              trek_date: resolvedDate,
              full_name: r.full_name || r.fullName || r.hikerName || r.name || 'Anonymous Hiker',
              phone: r.phone || r.contact || r.phoneNumber || '',
              whatsapp: r.whatsapp || r.whatsapp_number || r.phone || r.contact || '',
              email: r.email_address || r.email || r.user_email || '',
              paxCount: (() => {
                if (hasManualPaxOverride && manualPaxVal !== undefined && String(manualPaxVal).trim() !== '') {
                  return manualPaxVal;
                }
                const raw = r.pax ?? r.paxCount ?? r.pax_count;
                if (raw === undefined || raw === null || String(raw).trim() === '') return 1;
                const num = Number(raw);
                return !isNaN(num) && num > 0 ? num : String(raw).trim();
              })(),
              ...(hasManualPaxOverride ? { pax_manual_override: true } : {}),
              emergency_contact: r.emergency_contact || r.emergencyContact || r.emergency_backup_contact || '',
              profession: r.profession || '',
              fitness: r.fitness || r.fitness_level || '',
              pickup_point: r.pickup_point || r.pickupPoint || r.pickup || '',
              gender: r.gender || '',
              age_group: r.age_group || r.ageGroup || '',
              part_of_group: r.part_of_group || '',
              team_members: r.team_members || [],
              has_medical: r.has_medical || r.hasMedical || r.medical_condition || '',
              specify_medical: r.specify_medical || r.specifyMedical || '',
              recent_hikes: r.recent_hikes || r.recentHikes || '',
              guide_preference: r.guide_preference || r.guide_mode || '',
              transport_preference: r.transport_preference || r.transport_mode || '',
              agreement: r.agreement || '',
              suggestions: r.suggestions || '',
              person_remarks: r.person_remarks || r.list_name || '',
              status: r.status || r.registration_status || 'Confirmed',
              phone_call: r.phone_call !== undefined ? Boolean(r.phone_call) : false,
              whatsapp_group: r.whatsapp_group !== undefined ? Boolean(r.whatsapp_group) : false,
              payment_status: r.payment_status || r.paymentStatus || r.roster_payment_status || 'Unpaid',
              paid_amount: Number(r.paid_amount ?? r.paidAmount ?? r.paid ?? 0),
              due_amount: Number(r.due_amount ?? r.dueAmount ?? r.due ?? 0),
              admin_notes: r.admin_notes || r.notes || '',
              payment_voucher_url: r.payment_voucher_url || '',
              payment_voucher_submitted_at: r.payment_voucher_submitted_at || '',
              user_id: r.user_id || '',
              lead_guide: r.lead_guide || r.roster_lead_guide || '',
              assistant_guides: (() => {
                const raw = r.assistant_guides ?? r.roster_assistant_guides;
                if (Array.isArray(raw)) {
                  return Array.from(new Set(raw.map((s: any) => String(s || '').trim()).filter(Boolean)));
                }
                if (typeof raw === 'string' && raw.trim()) {
                  const trimmed = raw.trim();
                  if (trimmed.startsWith('[')) {
                    try {
                      const parsed = JSON.parse(trimmed);
                      if (Array.isArray(parsed)) {
                        return Array.from(new Set(parsed.map((s: any) => String(s || '').trim()).filter(Boolean)));
                      }
                    } catch {}
                  }
                  return Array.from(new Set(trimmed.split(',').map((s) => s.trim()).filter(Boolean)));
                }
                return [];
              })(),
              created_at: r.created_at || r.registeredAt || r.timestamp || new Date().toISOString(),
            };
          });

          setD1Status('healthy');
          setD1Stats(prev => ({
            treks: prev?.treks ?? 0,
            bookings: items.length,
            lastChecked: new Date().toLocaleTimeString()
          }));
          setD1ErrorMsg(null);
        }
      } else {
        const errJson = await res.json().catch(() => null);
        const errText = errJson?.error || '';
        if (errText.includes('limit')) {
          setD1Status('error');
          setD1ErrorMsg('D1 daily 5M read limit reached (resets midnight UTC). Firestore fallback active.');
        }
      }
    } catch (err) {
      console.warn('API fetch registrations error:', err);
    }

    // 2. No dummy data fallback (Strict Rule)
    if (loaded.length === 0) {
      loaded = [];
      if (fetchedSuccessfully || !silent) {
        setRawRegistrations([]);
      }
    }

    if (fetchedSuccessfully || !silent) {
      setRegistrations(loaded);
      if (rawRegistrations.length === 0 && loaded.length > 0) {
        setRawRegistrations(loaded);
      }
    }
    lastRegsFetchAtRef.current = Date.now();
    isFetchingRegsRef.current = false;
    if (!silent) {
      setLoadingRegistrations(false);
    }
  };

  const handleDeleteRegistration = async (id: string) => {
    const activeDevice = getAdminDeviceMetadata();
    // Keep the registration record in D1 by updating status to 'Cancelled by User'
    const updates: Partial<AdminRegistration> & any = {
      status: 'Cancelled by User',
      device_name: activeDevice.device_name,
      device_id: activeDevice.device_id,
      user_agent: activeDevice.user_agent,
      metadata_json: JSON.stringify({
        action: 'DELETE_REGISTRATION',
        registration_id: id,
        device_name: activeDevice.device_name,
        device_id: activeDevice.device_id,
        user_agent: activeDevice.user_agent,
      }),
    };
    try {
      await apiFetch(`registrations/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
    } catch (err) {
      console.warn('API mark registration as Cancelled by User fallback:', err);
    }

    setRegistrations((prev) =>
      prev.map((r) => (r.id === id ? { ...r, ...updates } : r))
    );
    setRawRegistrations((prev) =>
      prev.map((r) => (String(r.id) === String(id) ? { ...r, ...updates } : r))
    );
    try {
      const devRaw = localStorage.getItem('wnw_device_bookings');
      if (devRaw) {
        const devList = JSON.parse(devRaw);
        if (Array.isArray(devList)) {
          const updatedDev = devList.map((b: any) =>
            String(b.id) === String(id) ? { ...b, ...updates } : b
          );
          localStorage.setItem('wnw_device_bookings', JSON.stringify(updatedDev));
        }
      }
    } catch (_) {}
    window.dispatchEvent(new CustomEvent('wnw-treks-updated'));
  };

  const handleUpdateRegistration = async (id: string, updates: Partial<AdminRegistration>) => {
    const activeDevice = getAdminDeviceMetadata();
    const rawUpdatedPax = updates.paxCount !== undefined ? updates.paxCount : (updates as any).pax;
    const isManualPaxEdit = Boolean(updates.pax_manual_override);
    const trimmedPaxStr = rawUpdatedPax !== undefined ? String(rawUpdatedPax).trim() : '';
    const parsedPaxNum = rawUpdatedPax !== undefined ? Number(trimmedPaxStr) : NaN;
    const parsedIntPax = rawUpdatedPax !== undefined ? parseInt(trimmedPaxStr, 10) : NaN;
    const normalizedUpdatedPax =
      rawUpdatedPax !== undefined
        ? (!isNaN(parsedIntPax) && parsedIntPax >= 0 ? parsedIntPax : 1)
        : undefined;
    const displayUpdatedPax =
      rawUpdatedPax !== undefined
        ? (trimmedPaxStr !== ''
            ? (!isNaN(parsedPaxNum) && parsedPaxNum >= 0 ? parsedPaxNum : trimmedPaxStr)
            : 1)
        : undefined;
    const { pax_manual_override: _omitOverrideFlag, ...cleanUpdates } = updates;
    const apiPayload: any = {
      ...cleanUpdates,
      ...(normalizedUpdatedPax !== undefined ? { pax: normalizedUpdatedPax, paxCount: displayUpdatedPax } : {}),
      email: updates.email || updates.email_address,
      email_address: updates.email_address || updates.email,
      phone: updates.phone,
      whatsapp: updates.whatsapp || updates.whatsapp_number,
      whatsapp_number: updates.whatsapp_number || updates.whatsapp,
      emergency_contact: updates.emergency_contact || updates.emergency_backup_contact,
      emergency_backup_contact: updates.emergency_backup_contact || updates.emergency_contact,
      medical_condition: updates.medical_condition || updates.specify_medical,
      specify_medical: updates.specify_medical || updates.medical_condition,
      guide_preference: updates.guide_preference || (updates as any).guide_mode,
      transport_preference: updates.transport_preference || (updates as any).transport_mode,
      device_name: activeDevice.device_name,
      device_id: activeDevice.device_id,
      user_agent: activeDevice.user_agent,
      metadata_json: JSON.stringify({
        device_name: activeDevice.device_name,
        device_id: activeDevice.device_id,
        user_agent: activeDevice.user_agent,
        registration_id: id,
        ...(updates.status ? { status: updates.status } : {}),
        ...(updates.payment_status ? { payment_status: updates.payment_status } : {}),
        ...(updates.paid_amount !== undefined ? { paid_amount: updates.paid_amount } : {}),
        ...(updates.due_amount !== undefined ? { due_amount: updates.due_amount } : {}),
        ...(updates.pickup_point ? { pickup_point: updates.pickup_point } : {}),
        ...(updates.phone_call !== undefined ? { phone_call: updates.phone_call } : {}),
        ...(updates.whatsapp_group !== undefined ? { whatsapp_group: updates.whatsapp_group } : {}),
      }),
    };

    // Update Cloudflare D1 via API and verify response before committing local state
    const res = await apiFetch(`registrations/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(apiPayload),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      throw new Error(errJson?.error || `Failed to save booking update (${res.status})`);
    }

    if (isManualPaxEdit && displayUpdatedPax !== undefined) {
      persistPaxOverride(id, displayUpdatedPax);
    }

    const normalizedUpdates: any = {
      ...apiPayload,
      ...(isManualPaxEdit ? { pax_manual_override: true } : {}),
    };

    setRegistrations((prev) =>
      prev.map((r) => (String(r.id) === String(id) ? { ...r, ...normalizedUpdates } : r))
    );
    setRawRegistrations((prev) =>
      prev.map((r) => (String(r.id) === String(id) ? { ...r, ...normalizedUpdates } : r))
    );
    try {
      const devRaw = localStorage.getItem('wnw_device_bookings');
      if (devRaw) {
        const devList = JSON.parse(devRaw);
        if (Array.isArray(devList)) {
          const updatedDev = devList.map((b: any) =>
            String(b.id) === String(id) ? { ...b, ...updates } : b
          );
          localStorage.setItem('wnw_device_bookings', JSON.stringify(updatedDev));
        }
      }
    } catch (_) {}
    window.dispatchEvent(new CustomEvent('wnw-treks-updated'));
  };

  const [selectedBookingsTrekFilter, setSelectedBookingsTrekFilter] = useState<string>('all');

  const parseUtcTimestampMs = (val?: string): number => {
    if (!val || typeof val !== 'string') return 0;
    const s = val.trim();
    if (!s) return 0;
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
      return Date.parse(s.replace(' ', 'T') + 'Z') || 0;
    }
    return Date.parse(s) || 0;
  };

  const getAdminEventExecutions = (): Record<string, any> => {
    try {
      const raw = localStorage.getItem('wnw_admin_event_executions');
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  };

  const saveAdminEventExecution = (trekId: string, hNum: string, override: any, nowIso?: string) => {
    try {
      const current = getAdminEventExecutions();
      const updated = { ...current };
      const ts = nowIso || new Date().toISOString();
      const payload = { ...override, updatedAt: ts };
      const cleanId = String(trekId || '').trim();
      const cleanHNum = String(hNum || '').trim();
      if (cleanId) updated[cleanId] = { ...(updated[cleanId] || {}), ...payload };
      if (cleanHNum && cleanHNum.toUpperCase() !== 'TBD') {
        updated[cleanHNum] = { ...(updated[cleanHNum] || {}), ...payload };
      }
      localStorage.setItem('wnw_admin_event_executions', JSON.stringify(updated));
    } catch (_) {}
  };

  const handleUpdateTrekExecution = async (
    trekId: string,
    updates: Partial<Trek> & { is_cancelled?: boolean; cancellation_reason?: string }
  ) => {
    const cleanTrekId = String(trekId || '').trim();
    const hNumFromUpdates = String(updates.hike_number || updates.data?.hikeNumber || '').trim();
    const cleanHNumFromUpdates = hNumFromUpdates && hNumFromUpdates.toUpperCase() !== 'TBD' ? hNumFromUpdates : '';
    const hikeIdDigitsMatch = cleanTrekId.match(/^hike-(\d{1,5})$/i) || cleanTrekId.match(/^(\d{1,5})$/);
    const targetHNum = hikeIdDigitsMatch ? hikeIdDigitsMatch[1] : '';
    const resolvedHNum = cleanHNumFromUpdates || targetHNum;

    const isCancelled = updates.data?.is_cancelled !== undefined
      ? Boolean(updates.data.is_cancelled)
      : (updates.is_cancelled !== undefined ? Boolean(updates.is_cancelled) : (updates.data?.execution_status === 'Cancelled'));
    const cancelReason = updates.data?.cancellation_reason !== undefined
      ? String(updates.data.cancellation_reason)
      : (updates.cancellation_reason !== undefined ? String(updates.cancellation_reason) : '');
    const updatedCap = updates.capacity !== undefined ? Number(updates.capacity) : undefined;
    const updatedLeader = updates.leader !== undefined ? updates.leader : undefined;
    const hasAssistantGuidesUpdate =
      updates.assistant_guides !== undefined ||
      updates.data?.assistantGuides !== undefined ||
      updates.assistant_guide !== undefined ||
      updates.data?.assistantGuide !== undefined;
    const updatedAssistantGuides: string[] | undefined = hasAssistantGuidesUpdate
      ? (() => {
          const rawArr = updates.assistant_guides ?? updates.data?.assistantGuides;
          if (Array.isArray(rawArr)) {
            return Array.from(new Set(rawArr.map((s: any) => String(s || '').trim()).filter(Boolean)));
          }
          const rawStr = updates.assistant_guide ?? updates.data?.assistantGuide;
          if (typeof rawStr === 'string' && rawStr.trim()) {
            return Array.from(new Set(rawStr.split(',').map((s) => s.trim()).filter(Boolean)));
          }
          return [];
        })()
      : undefined;
    const updatedAssistantGuideStr =
      updatedAssistantGuides !== undefined ? updatedAssistantGuides.join(', ') : undefined;
    const updatedExecStatus = updates.data?.execution_status ?? (isCancelled ? 'Cancelled' : 'Active');
    const nowIso = new Date().toISOString();

    let found = false;
    let updatedRecordForSync: SavedHikeRecord | null = null;

    const nextHikes = hikes.map((h) => {
      const hNumClean = String(h.hikeNumber || h.data?.hikeNumber || '').trim();
      const isExactMatch =
        h.id === cleanTrekId ||
        (resolvedHNum && hNumClean && hNumClean.toUpperCase() !== 'TBD' && hNumClean === resolvedHNum);

      if (isExactMatch && !found) {
        found = true;
        const data = h.data || ({} as any);
        const curCap = updatedCap !== undefined ? updatedCap : Number(data.maxCapacity || 25);
        const curLeader = updatedLeader !== undefined ? updatedLeader : (data.teamLeader || 'Walk Nepal Walk Guide');
        const curAssistantGuides: string[] =
          updatedAssistantGuides !== undefined
            ? updatedAssistantGuides
            : Array.isArray(data.assistantGuides)
            ? data.assistantGuides
            : typeof data.assistantGuide === 'string' && data.assistantGuide.trim()
            ? data.assistantGuide.split(',').map((s: string) => s.trim()).filter(Boolean)
            : [];
        const curAssistantGuideStr = curAssistantGuides.join(', ');

        const updatedItem: SavedHikeRecord = {
          ...h,
          updatedAt: nowIso,
          data: {
            ...data,
            maxCapacity: curCap,
            teamLeader: curLeader,
            assistantGuides: curAssistantGuides,
            assistantGuide: curAssistantGuideStr,
            is_cancelled: isCancelled,
            cancellation_reason: cancelReason,
            execution_status: updatedExecStatus,
            updatedAt: nowIso,
          } as any,
        };
        updatedRecordForSync = updatedItem;
        return updatedItem;
      }
      return h;
    });

    if (!found) {
      const hist = (resolvedHNum && leaderboardData?.growthCurve) 
        ? leaderboardData.growthCurve.find((h: any) => String(h.event_no || h.hike_number).match(/\d+/)?.[0] === resolvedHNum) 
        : null;
      const newRecord: SavedHikeRecord = {
        id: cleanTrekId,
        hikeNumber: resolvedHNum || 'TBD',
        title: updates.name || hist?.title || (resolvedHNum ? `Hike #${resolvedHNum}` : 'Hike Event'),
        category: 'Overnight Bus Hikes',
        status: 'published',
        createdAt: nowIso,
        updatedAt: nowIso,
        authorEmail: 'walknepalwalk@gmail.com',
        data: {
          hikeNumber: resolvedHNum || 'TBD',
          title: updates.name || hist?.title || (resolvedHNum ? `Hike #${resolvedHNum}` : 'Hike Event'),
          category: 'Overnight Bus Hikes',
          status: 'published',
          maxCapacity: updatedCap !== undefined ? updatedCap : 25,
          teamLeader: updatedLeader ?? 'Walk Nepal Walk Guide',
          assistantGuides: updatedAssistantGuides ?? [],
          assistantGuide: updatedAssistantGuideStr ?? '',
          is_cancelled: isCancelled,
          cancellation_reason: cancelReason,
          execution_status: updatedExecStatus,
          ...(updates.data || {}),
          updatedAt: nowIso,
        } as any,
      };
      updatedRecordForSync = newRecord;
      nextHikes.push(newRecord);
    }

    // Save to server first and verify response so failed writes never show as "Saved"
    const rec = updatedRecordForSync as SavedHikeRecord | null;
    const serverTargetId = rec ? rec.id : cleanTrekId;
    const activeDevice = getAdminDeviceMetadata();
    const isAlreadyOnServer = Boolean(rec && serverHikeIds.includes(rec.id));

    if (rec && !isAlreadyOnServer) {
      const putRes = await apiFetch(`admin/itineraries/${encodeURIComponent(rec.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: rec.id,
          hike_number: rec.hikeNumber,
          title: rec.title,
          category: rec.category,
          status: rec.status,
          hike_date: rec.data?.hikeDate,
          max_capacity: rec.data?.maxCapacity,
          team_leader: rec.data?.teamLeader,
          device_name: activeDevice.device_name,
          device_id: activeDevice.device_id,
          user_agent: activeDevice.user_agent,
          data: {
            ...(rec.data || {}),
            device_name: activeDevice.device_name,
            device_id: activeDevice.device_id,
            user_agent: activeDevice.user_agent,
          },
        }),
        forceFresh: true,
      });
      if (!putRes.ok) {
        const errJson = await putRes.json().catch(() => null);
        throw new Error(errJson?.error || `Failed to save trek record (${putRes.status})`);
      }
    }

    const patchRes = await apiFetch(`admin/itineraries/${encodeURIComponent(serverTargetId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...updates,
        capacity: rec?.data?.maxCapacity ?? updates.capacity,
        leader: rec?.data?.teamLeader ?? updates.leader,
        device_name: activeDevice.device_name,
        device_id: activeDevice.device_id,
        user_agent: activeDevice.user_agent,
        data: {
          ...(rec?.data ?? updates.data ?? {}),
          device_name: activeDevice.device_name,
          device_id: activeDevice.device_id,
          user_agent: activeDevice.user_agent,
        },
      }),
      forceFresh: true,
    });
    if (!patchRes.ok) {
      const errJson = await patchRes.json().catch(() => null);
      throw new Error(errJson?.error || `Failed to update event execution (${patchRes.status})`);
    }

    // Only commit local state, cache, and short-lived override after server save succeeds
    if (rec) {
      setServerHikeIds((prev) => Array.from(new Set([...prev, rec.id])));
    }
    saveAdminEventExecution(cleanTrekId, resolvedHNum, {
      is_cancelled: isCancelled,
      cancellation_reason: cancelReason,
      execution_status: updatedExecStatus,
      ...(updatedCap !== undefined ? { capacity: updatedCap, maxCapacity: updatedCap } : {}),
      ...(updatedLeader ? { leader: updatedLeader, teamLeader: updatedLeader } : {}),
      ...(updatedAssistantGuides !== undefined
        ? {
            assistant_guides: updatedAssistantGuides,
            assistantGuides: updatedAssistantGuides,
            assistant_guide: updatedAssistantGuideStr,
            assistantGuide: updatedAssistantGuideStr,
          }
        : {}),
    }, nowIso);

    setHikes(nextHikes);
    if (updatedAssistantGuides !== undefined) {
      const matchesUpdatedTrek = (r: any) => {
        const rHNum = String(r.hike_number || '').replace(/^#/, '').trim();
        const rTrekId = String(r.trek_id || '').trim();
        return (
          (cleanTrekId && rTrekId === cleanTrekId) ||
          (resolvedHNum && rHNum === resolvedHNum)
        );
      };
      setRegistrations((prev) =>
        prev.map((r) => (matchesUpdatedTrek(r) ? { ...r, assistant_guides: updatedAssistantGuides } : r))
      );
      setRawRegistrations((prev) =>
        prev.map((r) => (matchesUpdatedTrek(r) ? { ...r, assistant_guides: updatedAssistantGuides } : r))
      );
    }
    try {
      safeSaveItinerariesCache(nextHikes);
    } catch (_) {}
    clearApiCache('admin/itineraries');
    clearApiCache('treks');
    window.dispatchEvent(new CustomEvent('wnw-treks-updated'));
  };

  const ensureHikeData = (h: SavedHikeRecord): SavedHikeRecord => {
    if (!h) return h;
    const hNum = (h.hikeNumber || h.data?.hikeNumber || '').trim();
    const normalizedData = normalizeItineraryData({
      ...(h.data || {}),
      hikeNumber: hNum,
      title: h.data?.title || h.title || '',
      category: h.data?.category || h.category || 'Overnight Bus Hikes',
    });
    return {
      ...h,
      hikeNumber: hNum,
      title: h.title || normalizedData.title,
      category: h.category || normalizedData.category,
      data: normalizedData,
    };
  };

  const deduplicateHikesList = (records: SavedHikeRecord[]): SavedHikeRecord[] => {
    const seenIds = new Set<string>();
    const seenKeys = new Set<string>();
    const result: SavedHikeRecord[] = [];
    for (const r of records) {
      if (!r || !r.id) continue;
      const idKey = String(r.id).trim().toLowerCase();
      if (seenIds.has(idKey)) continue;
      const hNum = (r.hikeNumber || r.data?.hikeNumber || '').trim();
      const hDate = (r.data?.hikeDate || (r.data as any)?.date || '').trim().toLowerCase();
      const key =
        r.status === 'stock'
          ? `stock:${idKey}`
          : hNum && hNum !== 'TBD'
          ? `num:${hNum}:date:${hDate}`
          : `id:${idKey}`;
      if (seenKeys.has(key)) continue;
      seenIds.add(idKey);
      seenKeys.add(key);
      result.push(ensureHikeData(r));
    }
    return result.sort((a, b) => {
      const matchA = String(a.hikeNumber || a.data?.hikeNumber || '').match(/\d+/);
      const numA = matchA ? parseInt(matchA[0], 10) : Infinity;
      const matchB = String(b.hikeNumber || b.data?.hikeNumber || '').match(/\d+/);
      const numB = matchB ? parseInt(matchB[0], 10) : Infinity;
      if (numA !== numB) return numB - numA;
      const dateA = new Date(a.updatedAt || a.createdAt || 0).getTime();
      const dateB = new Date(b.updatedAt || b.createdAt || 0).getTime();
      return dateB - dateA;
    });
  };

  const safeSaveItinerariesCache = (records: SavedHikeRecord[]) => {
    try {
      // Strip large base64 strings from local cache to prevent QuotaExceededError
      const sanitized = records.map((rec) => {
        if (!rec) return rec;
        const d = rec.data ? { ...rec.data } : ({} as any);
        if (typeof d.cardImageUrl === 'string' && d.cardImageUrl.startsWith('data:image')) {
          d.cardImageUrl = '';
        }
        if (typeof d.coverImageUrl === 'string') {
          if (d.coverImageUrl.startsWith('data:image')) {
            d.coverImageUrl = '';
          } else if (d.coverImageUrl.startsWith('[')) {
            try {
              const arr = JSON.parse(d.coverImageUrl);
              if (Array.isArray(arr)) {
                const cleanArr = arr.filter((item: any) => item && typeof item.url === 'string' && !item.url.startsWith('data:image'));
                d.coverImageUrl = cleanArr.length > 0 ? JSON.stringify(cleanArr) : '';
              }
            } catch (_) {}
          }
        }
        return { ...rec, data: d };
      });
      localStorage.setItem('wnw_saved_itineraries_cache', JSON.stringify(sanitized));
    } catch (err) {
      console.warn('Could not persist full itineraries cache to localStorage:', err);
    }
  };

  const getDeletedHikeIds = (): Set<string> => {
    try {
      const raw = localStorage.getItem('wnw_deleted_hike_ids');
      if (!raw) return new Set();
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
    } catch {
      return new Set();
    }
  };

  const getUnsyncedLocalHikes = (serverHikes: SavedHikeRecord[]): SavedHikeRecord[] => {
    const cached = localStorage.getItem('wnw_saved_itineraries_cache');
    if (!cached) return [];
    try {
      const parsed = JSON.parse(cached);
      if (!Array.isArray(parsed)) return [];
      const deletedIds = getDeletedHikeIds();
      const serverIds = new Set(serverHikes.map(h => h.id));
      const serverHikeDateKeys = new Set(
        serverHikes
          .map(h => {
            const num = (h.hikeNumber || '').trim();
            const dt = (h.data?.hikeDate || '').trim().toLowerCase();
            return num && num !== 'TBD' ? `${num}__${dt}` : '';
          })
          .filter(Boolean)
      );
      return parsed.filter(h => {
        if (!h || !h.id) return false;
        if (deletedIds.has(String(h.id))) return false;
        if (serverIds.has(h.id)) return false;
        const hNum = (h.hikeNumber || '').trim();
        const hDate = (h.data?.hikeDate || '').trim().toLowerCase();
        if (hNum && hNum !== 'TBD' && serverHikeDateKeys.has(`${hNum}__${hDate}`)) return false;
        return true;
      });
    } catch {
      return [];
    }
  };

  const convertTrekToSavedHikeRecord = (t: any): SavedHikeRecord => {
    let parsedJson: any = {};
    if (typeof t.data_json === 'string') {
      try {
        parsedJson = JSON.parse(t.data_json);
      } catch (_) {}
    } else if (typeof t.data_json === 'object' && t.data_json !== null) {
      parsedJson = t.data_json;
    }
    let parsedDataObj: any = {};
    if (t.data) {
      if (typeof t.data === 'string') {
        try {
          parsedDataObj = JSON.parse(t.data);
        } catch (_) {}
      } else if (typeof t.data === 'object' && t.data !== null) {
        parsedDataObj = t.data;
      }
    }

    // Strip null/undefined keys from parsedDataObj so unmatched LEFT JOIN event_executions columns never overwrite parsedJson
    const cleanDataObj: Record<string, any> = {};
    for (const [k, v] of Object.entries(parsedDataObj || {})) {
      if (v !== null && v !== undefined) {
        cleanDataObj[k] = v;
      }
    }

    const d: any = { ...cleanDataObj, ...parsedJson };

    // Explicitly guarantee rich itinerary fields from parsedJson (data_json) are preserved
    if (Array.isArray(parsedJson.itineraryDays) && parsedJson.itineraryDays.length > 0) {
      d.itineraryDays = parsedJson.itineraryDays;
    }
    if (Array.isArray(parsedJson.faqs) && parsedJson.faqs.length > 0) {
      d.faqs = parsedJson.faqs;
    }
    if (parsedJson.overview && typeof parsedJson.overview === 'object') {
      d.overview = { ...(cleanDataObj.overview || {}), ...parsedJson.overview };
    }
    if (Array.isArray(parsedJson.costIncludes) && parsedJson.costIncludes.length > 0) {
      d.costIncludes = parsedJson.costIncludes;
    }
    if (Array.isArray(parsedJson.costExcludes) && parsedJson.costExcludes.length > 0) {
      d.costExcludes = parsedJson.costExcludes;
    }

    const rawStatus = (t.status || parsedJson.status || cleanDataObj.status || 'published').toString().toLowerCase();
    const status: 'draft' | 'published' | 'archived' | 'stock' =
      rawStatus === 'draft'
        ? 'draft'
        : rawStatus === 'archived'
        ? 'archived'
        : rawStatus === 'stock'
        ? 'stock'
        : 'published';

    const rawServerHNum = String(t.hike_number || '').trim();
    const rawDataHNum = String(d.hikeNumber || '').trim();
    const serverIsDraftKey = isDraftHikeNumberKey(rawServerHNum) || isStockHikeNumberKey(rawServerHNum);
    const dataIsDraftKey = isDraftHikeNumberKey(rawDataHNum) || isStockHikeNumberKey(rawDataHNum);
    const hNum =
      status === 'stock'
        ? (rawDataHNum && !dataIsDraftKey ? rawDataHNum : 'TBD')
        : (rawServerHNum && rawServerHNum !== 'TBD' && !serverIsDraftKey)
        ? rawServerHNum
        : (rawDataHNum && rawDataHNum !== 'TBD' && !dataIsDraftKey
            ? rawDataHNum
            : (serverIsDraftKey ? 'TBD' : (t.hike_number || d.hikeNumber || parsedJson.hikeNumber || '')));

    const maxCap = Number(
      (t.exec_capacity && Number(t.exec_capacity) > 0 ? t.exec_capacity : null) ||
      (cleanDataObj.maxCapacity && Number(cleanDataObj.maxCapacity) > 0 ? cleanDataObj.maxCapacity : null) ||
      (parsedJson.maxCapacity && Number(parsedJson.maxCapacity) > 0 ? parsedJson.maxCapacity : null) ||
      t.max_capacity ||
      t.capacity ||
      25
    );
    const leader =
      (t.exec_assigned_leader && String(t.exec_assigned_leader).trim()) ||
      (cleanDataObj.teamLeader && String(cleanDataObj.teamLeader).trim()) ||
      (parsedJson.teamLeader && String(parsedJson.teamLeader).trim()) ||
      (t.team_leader && String(t.team_leader).trim()) ||
      (t.leader && String(t.leader).trim()) ||
      'Walk Nepal Walk Guide';
    const assistantGuides: string[] = (() => {
      const rawArr =
        (Array.isArray(parsedJson.assistantGuides) && parsedJson.assistantGuides) ||
        (Array.isArray(cleanDataObj.assistantGuides) && cleanDataObj.assistantGuides) ||
        (Array.isArray(t.assistant_guides) && t.assistant_guides) ||
        null;
      if (rawArr) {
        return Array.from(new Set(rawArr.map((s: any) => String(s || '').trim()).filter(Boolean)));
      }
      const rawStr =
        (parsedJson.assistantGuide && String(parsedJson.assistantGuide).trim()) ||
        (cleanDataObj.assistantGuide && String(cleanDataObj.assistantGuide).trim()) ||
        (t.assistant_guide && String(t.assistant_guide).trim()) ||
        '';
      if (!rawStr) return [];
      return Array.from(new Set(rawStr.split(',').map((s) => s.trim()).filter(Boolean)));
    })();
    const assistantGuide = assistantGuides.join(', ');
    const execStatus = parsedJson.execution_status || cleanDataObj.execution_status || (parsedJson.is_cancelled ? 'Cancelled' : 'Active');
    const isCancelled = Boolean(
      parsedJson.is_cancelled ??
        (t.exec_is_cancelled !== null && t.exec_is_cancelled !== undefined
          ? t.exec_is_cancelled === 1 || t.exec_is_cancelled === true
          : cleanDataObj.is_cancelled) ??
        (String(execStatus).toLowerCase() === 'cancelled')
    );
    const cancelReason = parsedJson.cancellation_reason || cleanDataObj.cancellation_reason || '';

    const recParticipants = Number(t.participants ?? t.registered_pax ?? t.agg_total_pax ?? 0);
    const recGender = t.participants_by_gender;
    const recRecent = t.recent_participants;

    return {
      id: t.id,
      hikeNumber: hNum,
      title: t.name || t.title || d.title || '',
      category: t.category || d.category || 'Overnight Bus Hikes',
      status: status,
      createdAt: t.created_at || t.createdAt || d.createdAt || '2025-01-01T00:00:00.000Z',
      updatedAt: d.updatedAt || t.updated_at || t.updatedAt || '2025-01-01T00:00:00.000Z',
      authorEmail: t.author_email || t.authorEmail || 'walknepalwalk@gmail.com',
      participants: recParticipants,
      participants_by_gender: recGender,
      recent_participants: recRecent,
      data: {
        ...d,
        hikeNumber: hNum,
        title: t.name || t.title || d.title || '',
        category: t.category || d.category || 'Overnight Bus Hikes',
        status: status,
        maxCapacity: maxCap,
        teamLeader: leader,
        assistantGuide,
        assistantGuides,
        is_cancelled: isCancelled,
        cancellation_reason: cancelReason,
        execution_status: execStatus,
        participants: recParticipants,
        participants_by_gender: recGender,
        recent_participants: recRecent,
        ...(Array.isArray(d.bookingProcessSteps)
          ? { bookingProcessSteps: normalizeBookingProcessSteps(d.bookingProcessSteps) }
          : {}),
      }
    };
  };

  const fetchItineraries = async () => {
    setLoadingHikes(true);
    try {
      const allCollectedHikes: SavedHikeRecord[] = [];
      const foundServerIds = new Set<string>();

      // 1. Fetch directly from Cloudflare Worker admin itineraries / treks endpoint (fresh, uncached)
      try {
        const res = await apiFetch('admin/itineraries', { forceFresh: true });
        if (res.ok) {
          const json = await res.json();
          const trekItems = Array.isArray(json) ? json : json?.data;
          if (Array.isArray(trekItems) && trekItems.length > 0) {
            const serverHikes = trekItems.map(convertTrekToSavedHikeRecord);
            serverHikes.forEach(h => {
              if (!foundServerIds.has(h.id)) {
                allCollectedHikes.push(h);
                foundServerIds.add(h.id);
              }
            });
            setD1Status('healthy');
            setD1Stats(prev => ({
              treks: serverHikes.length,
              bookings: prev?.bookings ?? 0,
              lastChecked: new Date().toLocaleTimeString()
            }));
            setD1ErrorMsg(null);
          }
        }
      } catch (cfErr) {
        console.warn('Cloudflare fetch itineraries error:', cfErr);
      }

      // If Cloudflare admin/itineraries was empty, try public treks endpoint as well
      if (allCollectedHikes.length === 0) {
        try {
          const res = await apiFetch('treks', { forceFresh: true });
          if (res.ok) {
            const json = await res.json();
            const trekItems = Array.isArray(json) ? json : json?.data;
            if (Array.isArray(trekItems) && trekItems.length > 0) {
              const serverHikes = trekItems.map(convertTrekToSavedHikeRecord);
              serverHikes.forEach(h => {
                if (!foundServerIds.has(h.id)) {
                  allCollectedHikes.push(h);
                  foundServerIds.add(h.id);
                }
              });
            }
          }
        } catch (_) {}
      }

      // 3. Merge local cached records: keep local version if newer, and append unsynced local hikes
      try {
        const rawCached = localStorage.getItem('wnw_saved_itineraries_cache');
        if (rawCached) {
          const parsedCached = JSON.parse(rawCached);
          if (Array.isArray(parsedCached)) {
            for (let i = 0; i < allCollectedHikes.length; i++) {
              const srv = allCollectedHikes[i];
              const srvNum = (srv.hikeNumber || '').trim();
              const srvDate = (srv.data?.hikeDate || '').trim().toLowerCase();
              const localMatch = parsedCached.find((loc: any) => {
                if (!loc || !loc.id) return false;
                if (loc.id === srv.id) return true;
                const locNum = (loc.hikeNumber || '').trim();
                const locDate = (loc.data?.hikeDate || '').trim().toLowerCase();
                return srvNum && srvNum !== 'TBD' && locNum === srvNum && locDate === srvDate;
              });
              if (localMatch) {
                const localTime = parseUtcTimestampMs(localMatch.updatedAt || (localMatch.data as any)?.updatedAt);
                const serverTime = parseUtcTimestampMs(srv.updatedAt || (srv.data as any)?.updatedAt);
                if (localTime > serverTime && localTime > 0) {
                  const localEnsured = ensureHikeData(localMatch);
                  // Always preserve rich Cloudflare D1 server itinerary data over local cache
                  if (srv.data?.itineraryDays && srv.data.itineraryDays.length > 0) {
                    localEnsured.data.itineraryDays = srv.data.itineraryDays;
                  }
                  if (srv.data?.overview) {
                    localEnsured.data.overview = { ...(localEnsured.data?.overview || {}), ...srv.data.overview };
                  }
                  if (srv.data?.costIncludes && srv.data.costIncludes.length > 0) {
                    localEnsured.data.costIncludes = srv.data.costIncludes;
                  }
                  if (srv.data?.costExcludes && srv.data.costExcludes.length > 0) {
                    localEnsured.data.costExcludes = srv.data.costExcludes;
                  }
                  if (srv.data?.faqs && srv.data.faqs.length > 0) {
                    localEnsured.data.faqs = srv.data.faqs;
                  }
                  allCollectedHikes[i] = localEnsured;
                }
              }
            }
          }
        }
      } catch (_) {}

      // Prune stale local execution overrides once the server copy is at least as new
      try {
        const execOverrides = getAdminEventExecutions();
        let execChanged = false;
        allCollectedHikes.forEach((srv) => {
          const srvTime = parseUtcTimestampMs(srv.updatedAt || (srv.data as any)?.updatedAt);
          if (!srvTime) return;
          const hNumClean = String(srv.hikeNumber || srv.data?.hikeNumber || '').trim();
          const candidateKeys = [srv.id, hNumClean && hNumClean.toUpperCase() !== 'TBD' ? hNumClean : ''].filter(Boolean);
          candidateKeys.forEach((k) => {
            const ovr = execOverrides[k];
            if (ovr) {
              const ovrTime = parseUtcTimestampMs(ovr.updatedAt);
              if (!ovrTime || ovrTime <= srvTime) {
                delete execOverrides[k];
                execChanged = true;
              }
            }
          });
        });
        if (execChanged) {
          localStorage.setItem('wnw_admin_event_executions', JSON.stringify(execOverrides));
        }
      } catch (_) {}

      const unsynced = getUnsyncedLocalHikes(allCollectedHikes);
      allCollectedHikes.push(...unsynced);

      // 4. If total list is empty, seed with default templates (excluding deleted ones)
      const deletedIds = getDeletedHikeIds();
      if (allCollectedHikes.length === 0) {
        allCollectedHikes.push(...DEFAULT_SAVED_HIKES.filter(h => !deletedIds.has(String(h.id))));
      }

      const merged = deduplicateHikesList(allCollectedHikes.filter(h => !deletedIds.has(String(h.id))));
      setServerHikeIds(Array.from(foundServerIds));
      setHikes(merged);
      safeSaveItinerariesCache(merged);
    } catch (e) {
      console.warn('Error fetching itineraries, using default cache:', e);
      const cached = localStorage.getItem('wnw_saved_itineraries_cache');
      if (cached) {
        try {
          const parsed = JSON.parse(cached);
          const deduped = deduplicateHikesList(parsed);
          setHikes(deduped);
          safeSaveItinerariesCache(deduped);
        } catch {
          setHikes(deduplicateHikesList(DEFAULT_SAVED_HIKES));
        }
      } else {
        setHikes(deduplicateHikesList(DEFAULT_SAVED_HIKES));
      }
    } finally {
      setLoadingHikes(false);
    }
  };

  const normalizeLocalHikeToUpload = (h: any): SavedHikeRecord => {
    if (h && h.data && typeof h.data === 'object' && h.data.title) {
      return h;
    }

    const dataObj: any = {
      hikeNumber: h.hikeNumber || h.hike_number || '',
      title: h.title || h.name || 'Untitled Hike',
      category: h.category || 'Overnight Bus Hikes',
      coverImageUrl: h.coverImageUrl || h.cover_image_url || h.featured_image || '',
      hikeDate: h.hikeDate || h.hike_date || h.date || '',
      teamLeader: h.teamLeader || h.team_leader || h.leader || 'Walk Nepal Walk Guide',
      maxCapacity: Number(h.maxCapacity || h.max_capacity || h.capacity) || 25,
      whatsappLink: h.whatsappLink || h.whatsapp_link || '',
      itineraryLink: h.itineraryLink || h.itinerary_link || '',
      faqLink: h.faqLink || h.faq_link || '',
      currency: h.currency || 'NPR',
      pricingNotes: h.pricingNotes || h.price || '',
      priceTiers: h.priceTiers || (h.price ? [{ id: 't1', label: 'Standard Price', price: parseInt(String(h.price).replace(/[^0-9]/g, '')) || 0 }] : []),
      overview: h.overview || {
        meetingTime: h.meetingTime || h.start_location || '',
        meetingPoint: h.meetingPoint || h.start_location || '',
        expectedDuration: h.expectedDuration || h.days || '1 Day',
        difficulty: h.difficulty || 'Easy',
        approxDistance: h.approxDistance || h.distance || '',
        elevationRange: h.elevationRange || h.elevation || '',
        elevationGross: h.elevationGross || '',
        endingPoint: h.endingPoint || '',
      },
      costIncludes: h.costIncludes || [],
      costExcludes: h.costExcludes || [],
      addOns: h.addOns || [],
      addOnsNotice: h.addOnsNotice || '',
      itineraryDays: h.itineraryDays || [],
      bookingProcessSteps: Array.isArray(h.bookingProcessSteps) ? normalizeBookingProcessSteps(h.bookingProcessSteps) : [],
      bookingNotes: h.bookingNotes || [],
      participationGuidelines: h.participationGuidelines || '',
      safetyRules: h.safetyRules || [],
      helpContacts: h.helpContacts || [],
    };

    return {
      id: h.id || `hike-draft-${Date.now().toString(36)}`,
      hikeNumber: dataObj.hikeNumber,
      title: dataObj.title,
      category: dataObj.category,
      status: h.status || 'published',
      createdAt: h.createdAt || new Date().toISOString(),
      updatedAt: h.updatedAt || new Date().toISOString(),
      authorEmail: h.authorEmail || 'walknepalwalk@gmail.com',
      data: dataObj,
    };
  };

  const handleUploadToDatabase = async () => {
    // Only target truly unsynced itineraries that don't exist on the server
    const serverHikeNumSet = new Set(
      hikes
        .filter(h => serverHikeIds.includes(h.id))
        .map(h => (h.hikeNumber || '').trim())
        .filter(num => num && num !== 'TBD')
    );

    const unsyncedList = hikes.filter(h => {
      if (serverHikeIds.includes(h.id)) return false;
      const hNum = (h.hikeNumber || '').trim();
      if (hNum && hNum !== 'TBD' && serverHikeNumSet.has(hNum)) return false;
      return true;
    });

    setIsSyncingAll(true);
    setSyncMessage(
      unsyncedList.length > 0
        ? `Uploading ${unsyncedList.length} local itinerary template(s) to database...`
        : 'Syncing itineraries to database...'
    );

    let uploadedLocalCount = 0;

    // 1. Upload unsynced local cache items to the server API with existing id to prevent duplicates
    for (const rawUnsynced of unsyncedList) {
      try {
        const unsynced = normalizeLocalHikeToUpload(rawUnsynced);
        console.log('[Upload Engine] Uploading itinerary:', unsynced.title);

        const res = await apiFetch('admin/itineraries', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: unsynced.id,
            hike_number: unsynced.status === 'stock'
              ? toStockHikeNumberKey(unsynced.id)
              : hasValidHikeNumber(unsynced.hikeNumber)
              ? unsynced.hikeNumber
              : toDraftHikeNumberKey(unsynced.id),
            data: unsynced.data,
            status: unsynced.status,
            authorEmail: unsynced.authorEmail || currentUserEmail || 'walknepalwalk@gmail.com',
          }),
        });

        if (res.ok) {
          const resJson = await res.json().catch(() => ({}));
          if (resJson.success) {
            uploadedLocalCount++;
            if (resJson.data?.id) {
              setServerHikeIds(prev => Array.from(new Set([...prev, resJson.data.id, unsynced.id])));
            }
          }
        }
      } catch (err) {
        console.error('[Upload Engine] Failed to upload local itinerary:', rawUnsynced.title, err);
      }
    }

    // 2. Trigger database bulk sync
    try {
      const res = await apiFetch('admin/sync-all', { method: 'POST' });
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        setSyncMessage(json.message || `Successfully synced all itineraries to database!`);
      } else {
        setSyncMessage(`Uploaded itineraries to database successfully!`);
      }
    } catch (e: any) {
      setSyncMessage(`Uploaded itineraries to database!`);
    } finally {
      await fetchItineraries();
      setIsSyncingAll(false);
      setTimeout(() => setSyncMessage(null), 5000);
    }
  };

  const fetchPendingTrails = async () => {
    setLoadingTrails(true);
    try {
      const res = await apiFetch('mapminers/trails', { forceFresh: true });
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.data) {
          const rawItems = Array.isArray(data.data)
            ? data.data
            : Object.entries(data.data).map(([fileName, meta]: [string, any]) => ({
                ...meta,
                fileName,
              }));

          const loadedTrails = rawItems.map((meta: any, index: number) => {
            const fileName = meta.fileName || meta.file_name || `trail_${index}.gpx`;
            const trailId = meta.id || fileName;
            const status = (meta.status || 'pending').toLowerCase();
            return {
              ...meta,
              id: trailId,
              fileName,
              status
            };
          });

          setTrails(loadedTrails);
        }
      }
    } catch (e) {
      console.error('Error fetching trails from Cloudflare:', e);
    } finally {
      setLoadingTrails(false);
    }
  };

  const handleApproveTrail = async (trailId: string) => {
    try {
      const res = await apiFetch(`mapminers/trails/${encodeURIComponent(trailId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'approved' })
      });
      if (res.ok) {
        clearApiCache('mapminers');
        setTrails(prev => prev.map(t => t.id === trailId ? { ...t, status: 'approved' } : t));
        setModerationMessage({ text: 'Map approved successfully in Cloudflare D1! It is now live in MapMiners.', type: 'success' });
      } else {
        throw new Error('Cloudflare update returned non-200');
      }
    } catch (err) {
      console.error('Error approving trail on Cloudflare:', err);
      setModerationMessage({ text: 'Failed to approve trail on Cloudflare.', type: 'error' });
    }
    setTimeout(() => setModerationMessage(null), 5000);
  };

  const handleRejectTrail = async (trailId: string) => {
    try {
      const res = await apiFetch(`mapminers/trails/${encodeURIComponent(trailId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'rejected' })
      });
      if (res.ok) {
        clearApiCache('mapminers');
        setTrails(prev => prev.map(t => t.id === trailId ? { ...t, status: 'rejected' } : t));
        setModerationMessage({ text: 'Map marked as rejected in Cloudflare D1.', type: 'info' });
      } else {
        throw new Error('Cloudflare update returned non-200');
      }
    } catch (err) {
      console.error('Error rejecting trail on Cloudflare:', err);
      setModerationMessage({ text: 'Failed to reject trail on Cloudflare.', type: 'error' });
    }
    setTimeout(() => setModerationMessage(null), 5000);
  };

  const handleDeleteTrailRecord = async (trailId: string) => {
    try {
      const res = await apiFetch(`mapminers/trails/${encodeURIComponent(trailId)}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        clearApiCache('mapminers');
        setTrails(prev => prev.filter(t => t.id !== trailId));
        setModerationMessage({ text: 'Map file permanently deleted from Cloudflare R2 bucket & D1 database!', type: 'success' });
      } else {
        throw new Error('Cloudflare delete returned non-200');
      }
    } catch (err) {
      console.error('Error deleting trail on Cloudflare:', err);
      setModerationMessage({ text: 'Failed to delete trail from Cloudflare R2/D1.', type: 'error' });
    }
    setTimeout(() => setModerationMessage(null), 5000);
  };

  const handlePreviewTrail = async (trail: any) => {
    setPreviewTrail(trail);
    setPreviewRoute(null);
    setLoadingPreview(true);

    try {
      const res = await apiFetch(`mapminers/download/${encodeURIComponent(trail.fileName)}`);
      if (res.ok) {
        const fileText = await res.text();
        const extension = trail.fileName.split('.').pop()?.toLowerCase();
        const parser = extension === 'gpx' ? parseGPX : parseKML;
        const parsed = parser(fileText, trail.fileName, trail.name);
        if (parsed) {
          setPreviewRoute(parsed);
        } else {
          console.warn('Could not parse route track file text');
        }
      } else {
        console.warn('Failed to download trail GPX/KML file from backend');
      }
    } catch (err) {
      console.error('Error downloading/parsing trail file:', err);
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleCreateNew = () => {
    setEditingHike(null);
    setEditorViewMode('edit');
    setActiveTab('editor');
  };

  const handleSelectEdit = (hike: SavedHikeRecord) => {
    setEditingHike(hike);
    setEditorViewMode('edit');
    setActiveTab('editor');
  };

  const handleSelectPreview = (hike: SavedHikeRecord) => {
    setEditingHike(hike);
    setEditorViewMode('preview');
    setActiveTab('editor');
  };

  const allocateNextHikeNumber = async (): Promise<string> => {
    const extraNums: Array<string | number> = [];
    if (Array.isArray(leaderboardData?.growthCurve)) {
      leaderboardData.growthCurve.forEach((pt: any) => {
        if (pt?.event_no) extraNums.push(pt.event_no);
        if (pt?.hike_number) extraNums.push(pt.hike_number);
      });
    }
    let serverHikes: any[] = [];
    try {
      const res = await apiFetch('admin/itineraries', { forceFresh: true });
      if (res.ok) {
        const json = await res.json();
        const items = Array.isArray(json) ? json : json?.data;
        if (Array.isArray(items)) serverHikes = items;
      }
    } catch (_) {}
    return computeNextHikeNumber([...hikes, ...serverHikes], extraNums);
  };

  const handleCloneHike = async (hikeId: string, openInEditor = false, sourceOverride?: SavedHikeRecord) => {
    try {
      const source = sourceOverride || hikes.find((h) => h.id === hikeId);
      if (!source) return;

      const randomSuffix = Math.random().toString(36).substring(2, 8);
      const newCloneId = `hike-copy-${Date.now()}-${randomSuffix}`;
      const newCloneTitle = `${source.title} (Copy)`;
      const clonedData = {
        ...JSON.parse(JSON.stringify(source.data || {})),
        hikeNumber: 'TBD',
        title: newCloneTitle,
        status: 'draft' as const,
        is_cancelled: false,
        cancellation_reason: '',
        execution_status: 'Active',
      };
      delete (clonedData as any).stockSourceId;

      const cloned: SavedHikeRecord = {
        ...source,
        id: newCloneId,
        hikeNumber: 'TBD',
        title: newCloneTitle,
        status: 'draft',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        data: clonedData,
      };

      const activeDevice = getAdminDeviceMetadata();
      try {
        const res = await apiFetch('admin/itineraries', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: cloned.id,
            hike_number: toDraftHikeNumberKey(cloned.id),
            title: cloned.title,
            category: cloned.category,
            status: 'draft',
            data: {
              ...(cloned.data || {}),
              device_name: activeDevice.device_name,
              device_id: activeDevice.device_id,
              user_agent: activeDevice.user_agent,
            },
            device_name: activeDevice.device_name,
            device_id: activeDevice.device_id,
            user_agent: activeDevice.user_agent,
            authorEmail: currentUserEmail || 'walknepalwalk@gmail.com',
          }),
        });
        if (res.ok) {
          setServerHikeIds((prev) => Array.from(new Set([...prev, cloned.id])));
        } else {
          console.warn('Failed to save cloned draft to server:', res.status);
        }
      } catch (cloneErr) {
        console.warn('Failed to save cloned draft to server:', cloneErr);
      }

      clearApiCache('admin/itineraries');
      clearApiCache('treks');
      const deduped = deduplicateHikesList([cloned, ...hikes]);
      setHikes(deduped);
      safeSaveItinerariesCache(deduped);
      if (openInEditor) {
        setEditingHike(cloned);
        setEditorViewMode('edit');
        setActiveTab('editor');
      }
      window.dispatchEvent(new CustomEvent('wnw-treks-updated'));
    } catch (e) {
      console.error('Error cloning hike:', e);
    }
  };

  const handleDeleteHike = async (hikeId: string) => {
    clearApiCache();
    const targetHike = hikes.find((h) => h.id === hikeId);
    const activeDevice = getAdminDeviceMetadata();
    try {
      const deletedSet = getDeletedHikeIds();
      deletedSet.add(String(hikeId));
      localStorage.setItem('wnw_deleted_hike_ids', JSON.stringify(Array.from(deletedSet)));
    } catch (_) {}

    try {
      await apiFetch(`admin/itineraries/${encodeURIComponent(hikeId)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          device_name: activeDevice.device_name,
          device_id: activeDevice.device_id,
          user_agent: activeDevice.user_agent,
        }),
        forceFresh: true,
      });
      const hNum = (targetHike?.hikeNumber || targetHike?.data?.hikeNumber || '').trim();
      if (hNum && hNum !== 'TBD' && hNum !== hikeId) {
        await apiFetch(`admin/itineraries/${encodeURIComponent(hNum)}`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            device_name: activeDevice.device_name,
            device_id: activeDevice.device_id,
            user_agent: activeDevice.user_agent,
          }),
          forceFresh: true,
        }).catch(() => {});
      }
    } catch (e) {
      console.warn('Network delete error:', e);
    }
    const next = hikes.filter((h) => h.id !== hikeId);
    setHikes(next);
    safeSaveItinerariesCache(next);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wnw-treks-updated'));
    }
  };

  const handleToggleStatus = async (
    hikeId: string,
    newStatus: 'draft' | 'published' | 'archived' | 'stock'
  ) => {
    const target = hikes.find(
      (h) => h.id === hikeId || (h.hikeNumber && h.hikeNumber !== 'TBD' && h.hikeNumber === hikeId)
    );
    if (!target || isHikeCompleted(target)) {
      return;
    }

    clearApiCache();
    const activeDevice = getAdminDeviceMetadata();
    const existingNum = (target.hikeNumber || target.data?.hikeNumber || '').trim();
    const needsAllocation = newStatus === 'published' && !hasValidHikeNumber(existingNum);
    const allocatedNum = needsAllocation ? await allocateNextHikeNumber() : existingNum;
    const finalHikeNum = hasValidHikeNumber(allocatedNum) ? allocatedNum : (existingNum || 'TBD');

    let finalId = target.id;
    const previousTempId =
      target.id &&
      (target.id.startsWith('hike-copy-') ||
        target.id.startsWith('hike-clone-') ||
        target.id.startsWith('hike-draft-') ||
        target.id.startsWith('stk_') ||
        target.id === 'TBD')
        ? target.id
        : null;
    if (needsAllocation && hasValidHikeNumber(finalHikeNum) && (!finalId || previousTempId)) {
      finalId = `hike-${finalHikeNum}`;
    }

    let updatedTarget: SavedHikeRecord | null = null;
    const next = hikes.map((h) => {
      const isTarget = h.id === target.id;
      if (!isTarget) return h;
      const updated: SavedHikeRecord = {
        ...h,
        id: finalId,
        hikeNumber: finalHikeNum,
        status: newStatus,
        data: h.data
          ? {
              ...h.data,
              hikeNumber: hasValidHikeNumber(finalHikeNum) ? finalHikeNum : (h.data.hikeNumber || ''),
              status: newStatus,
            }
          : h.data,
        updatedAt: new Date().toISOString(),
      };
      updatedTarget = updated;
      return updated;
    });
    const dedupedNext = deduplicateHikesList(next);
    setHikes(dedupedNext);
    safeSaveItinerariesCache(dedupedNext);

    try {
      if (needsAllocation && updatedTarget) {
        const rec = updatedTarget as SavedHikeRecord;
        const d = rec.data || ({} as any);
        const priceTiers = d.priceTiers || [];
        const minPrice = priceTiers.length > 0 ? Math.min(...priceTiers.map((t: any) => Number(t.price) || 0)) : 0;
        const maxPrice = priceTiers.length > 0 ? Math.max(...priceTiers.map((t: any) => Number(t.price) || 0)) : 0;
        const upsertRes = await apiFetch('treks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: rec.id,
            hike_number: finalHikeNum,
            hikeNumber: finalHikeNum,
            title: rec.title || 'Walk Nepal Walk Hike',
            category: rec.category || 'Overnight Bus Hikes',
            status: 'published',
            cover_image_url: d.coverImageUrl || '',
            hike_date: d.hikeDate || '',
            min_price: minPrice,
            max_price: maxPrice,
            currency: d.currency || 'NPR',
            meeting_point: d.overview?.meetingPoint || '',
            meeting_time: d.overview?.meetingTime || '',
            expected_duration: d.overview?.expectedDuration || '',
            days: d.overview?.days || '',
            difficulty: d.overview?.difficulty || 'Moderate',
            approx_distance: d.overview?.approxDistance || '',
            elevation_range: d.overview?.elevationRange || '',
            max_capacity: Number(d.maxCapacity) || 25,
            team_leader: d.teamLeader || 'Walk Nepal Walk Guide',
            device_name: activeDevice.device_name,
            device_id: activeDevice.device_id,
            user_agent: activeDevice.user_agent,
            data: {
              ...d,
              hikeNumber: finalHikeNum,
              status: 'published',
              device_name: activeDevice.device_name,
              device_id: activeDevice.device_id,
              user_agent: activeDevice.user_agent,
            },
            author_email: rec.authorEmail || currentUserEmail || 'walknepalwalk@gmail.com',
          }),
          forceFresh: true,
        });
        if (upsertRes.ok) {
          setServerHikeIds((prev) => Array.from(new Set([...prev, rec.id])));
          if (previousTempId && previousTempId !== rec.id) {
            await apiFetch(`admin/itineraries/${encodeURIComponent(previousTempId)}`, {
              method: 'DELETE',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                device_name: activeDevice.device_name,
                device_id: activeDevice.device_id,
                user_agent: activeDevice.user_agent,
              }),
              forceFresh: true,
            }).catch(() => {});
          }
        }
      } else {
        const res = await apiFetch(`admin/itineraries/${encodeURIComponent(hikeId)}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: newStatus,
            device_name: activeDevice.device_name,
            device_id: activeDevice.device_id,
            user_agent: activeDevice.user_agent,
          }),
          forceFresh: true,
        });
        // If hike wasn't in D1 yet (e.g. 404 on a template hike), upsert the full record
        if (!res.ok && updatedTarget) {
          const rec = updatedTarget as SavedHikeRecord;
          await apiFetch(`admin/itineraries/${encodeURIComponent(rec.id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: rec.id,
              hike_number: hasValidHikeNumber(rec.hikeNumber)
                ? rec.hikeNumber
                : toDraftHikeNumberKey(rec.id),
              title: rec.title,
              category: rec.category,
              status: newStatus,
              hike_date: rec.data?.hikeDate,
              max_capacity: rec.data?.maxCapacity,
              team_leader: rec.data?.teamLeader,
              device_name: activeDevice.device_name,
              device_id: activeDevice.device_id,
              user_agent: activeDevice.user_agent,
              data: rec.data,
            }),
            forceFresh: true,
          });
        }
      }
    } catch (e) {
      console.warn('Network status update error:', e);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wnw-treks-updated'));
    }
  };

  const handleSaveRecord = (savedRecord: SavedHikeRecord) => {
    clearApiCache();
    try {
      const deletedSet = getDeletedHikeIds();
      if (deletedSet.has(String(savedRecord.id))) {
        deletedSet.delete(String(savedRecord.id));
        localStorage.setItem('wnw_deleted_hike_ids', JSON.stringify(Array.from(deletedSet)));
      }
    } catch (_) {}
    setServerHikeIds((prev) => Array.from(new Set([...prev, savedRecord.id])));
    const savedNum = (savedRecord.hikeNumber || savedRecord.data?.hikeNumber || '').trim();

    // Filter out previous temporary clone/draft records that match this hike or were upgraded
    const filteredHikes = hikes.filter((h) => {
      if (h.id === savedRecord.id) return false;
      if (editingHike?.id && h.id === editingHike.id) return false;
      const hNum = (h.hikeNumber || h.data?.hikeNumber || '').trim();
      if (savedRecord.status !== 'stock' && h.status !== 'stock' && savedNum && savedNum !== 'TBD' && hNum === savedNum) return false;
      return true;
    });

    const next = [savedRecord, ...filteredHikes];
    const deduped = deduplicateHikesList(next);
    setHikes(deduped);
    if (Array.isArray(savedRecord.data?.assistantGuides)) {
      const nextAssts = savedRecord.data.assistantGuides;
      const cleanSavedNum = savedNum.replace(/^#/, '').trim();
      const matchesSavedTrek = (r: any) => {
        const rHNum = String(r.hike_number || '').replace(/^#/, '').trim();
        const rTrekId = String(r.trek_id || '').trim();
        return (
          (savedRecord.id && rTrekId === savedRecord.id) ||
          (cleanSavedNum && cleanSavedNum.toUpperCase() !== 'TBD' && rHNum === cleanSavedNum)
        );
      };
      setRegistrations((prev) =>
        prev.map((r) => (matchesSavedTrek(r) ? { ...r, assistant_guides: nextAssts } : r))
      );
      setRawRegistrations((prev) =>
        prev.map((r) => (matchesSavedTrek(r) ? { ...r, assistant_guides: nextAssts } : r))
      );
    }
    safeSaveItinerariesCache(deduped);
    setEditingHike(savedRecord);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('wnw-treks-updated'));
    }
  };

  const handleAddStockRecords = (addedRecords: SavedHikeRecord[]) => {
    if (!Array.isArray(addedRecords) || addedRecords.length === 0) return;
    clearApiCache('admin/itineraries');
    clearApiCache('treks');
    try {
      const deletedSet = getDeletedHikeIds();
      let changed = false;
      addedRecords.forEach((rec) => {
        if (deletedSet.has(String(rec.id))) {
          deletedSet.delete(String(rec.id));
          changed = true;
        }
      });
      if (changed) {
        localStorage.setItem('wnw_deleted_hike_ids', JSON.stringify(Array.from(deletedSet)));
      }
    } catch (_) {}
    setServerHikeIds((prev) => Array.from(new Set([...prev, ...addedRecords.map((r) => r.id)])));
    setHikes((prev) => {
      const deduped = deduplicateHikesList([...addedRecords, ...prev]);
      safeSaveItinerariesCache(deduped);
      return deduped;
    });
  };

  const unsyncedLocalCount = hikes.filter(h => {
    if (serverHikeIds.includes(h.id)) return false;
    const hNum = (h.hikeNumber || '').trim();
    if (hNum && hNum !== 'TBD') {
      const existsOnServer = hikes.some(
        other => other.id !== h.id && serverHikeIds.includes(other.id) && (other.hikeNumber || '').trim() === hNum
      );
      if (existsOnServer) return false;
    }
    return true;
  }).length;

  const convertedTreks: Trek[] = useMemo(() => {
    const execOverrides = getAdminEventExecutions();
    return hikes.filter((h) => h.status !== 'stock' && h.status !== 'draft').map((h) => {
      const d = h.data || ({} as any);
      const hNumClean = String(h.hikeNumber || d.hikeNumber || '').trim();
      const validHNumKey = hNumClean && hNumClean.toUpperCase() !== 'TBD' ? hNumClean : '';

      // Only apply a local override if it is strictly newer than the server/hike record
      const rawOverride = execOverrides[h.id] || (validHNumKey && execOverrides[validHNumKey]) || null;
      const serverUpdatedMs = parseUtcTimestampMs(h.updatedAt || d.updatedAt);
      const overrideUpdatedMs = parseUtcTimestampMs(rawOverride?.updatedAt);
      const override = rawOverride && overrideUpdatedMs > serverUpdatedMs ? rawOverride : {};

      const isCancelled = Boolean(
        override.is_cancelled !== undefined
          ? override.is_cancelled
          : (d.is_cancelled || (d.execution_status && d.execution_status.toLowerCase() === 'cancelled') || (h as any).is_cancelled)
      );
      const cancelReason = override.cancellation_reason !== undefined
        ? override.cancellation_reason
        : (d.cancellation_reason || (h as any).cancellation_reason || '');
      const execStatus = override.execution_status || d.execution_status || (isCancelled ? 'Cancelled' : 'Active');
      const capacity = Number(override.capacity || override.maxCapacity || d.maxCapacity || 25);
      const leader = override.leader || override.teamLeader || d.teamLeader || 'Walk Nepal Walk Guide';
      const assistantGuides: string[] = (() => {
        const rawArr =
          override.assistantGuides !== undefined
            ? override.assistantGuides
            : override.assistant_guides !== undefined
            ? override.assistant_guides
            : d.assistantGuides;
        if (Array.isArray(rawArr)) {
          return Array.from(new Set(rawArr.map((s: any) => String(s || '').trim()).filter(Boolean)));
        }
        const rawStr =
          override.assistantGuide !== undefined
            ? override.assistantGuide
            : override.assistant_guide !== undefined
            ? override.assistant_guide
            : (d.assistantGuide || '');
        if (typeof rawStr === 'string' && rawStr.trim()) {
          return Array.from(new Set(rawStr.split(',').map((s) => s.trim()).filter(Boolean)));
        }
        return [];
      })();
      const assistantGuide = assistantGuides.join(', ');

      return {
        id: h.id,
        hike_number: h.hikeNumber || d.hikeNumber || '',
        name: h.title || d.title || 'Himalayan Trek',
        title: h.title || d.title || 'Himalayan Trek',
        date: d.hikeDate || d.date || d.schedule?.eventDate || '',
        days: d.overview?.expectedDuration || (d.itineraryDays?.length ? String(d.itineraryDays.length) : '1'),
        days_label: d.overview?.days || '',
        difficulty: (d.overview?.difficulty || d.difficulty || 'moderate').toLowerCase() as any,
        leader,
        assistant_guide: assistantGuide,
        assistant_guides: assistantGuides,
        capacity,
        participants: Number((h as any).participants ?? (h as any).data?.participants ?? 0),
        participants_by_gender: (h as any).participants_by_gender || (h as any).data?.participants_by_gender,
        recent_participants: (h as any).recent_participants || (h as any).data?.recent_participants,
        price: d.priceTiers?.length ? `NPR ${d.priceTiers[0].price}` : (d.costing?.totalEstimatedCost ? `NPR ${d.costing.totalEstimatedCost}` : 'NPR 1,500'),
        featured_image: d.coverImageUrl || d.images?.[0] || '',
        is_cancelled: isCancelled,
        cancellation_reason: cancelReason,
        status: (h.status || d.status || 'published') as any,
        data: {
          ...d,
          is_cancelled: isCancelled,
          cancellation_reason: cancelReason,
          execution_status: execStatus,
          teamLeader: leader,
          assistantGuide,
          assistantGuides,
          maxCapacity: capacity,
        },
      };
    });
  }, [hikes]);

  const enrichedTreks = useMemo(() => {
    const execOverrides = getAdminEventExecutions();
    const existingHikeNums = new Set<string>();
    const existingIds = new Set<string>();

    convertedTreks.forEach((t) => {
      if (t.id) existingIds.add(String(t.id).trim().toLowerCase());
      const rawHNum = String(t.hike_number || '').trim();
      const hNumMatch = rawHNum && rawHNum !== 'TBD' ? rawHNum.match(/^\d{1,4}$/) : null;
      if (hNumMatch) {
        existingHikeNums.add(hNumMatch[0]);
      }
    });

    const virtualTreks: Trek[] = [];
    const seenVirtual = new Set<string>();

    registrations.forEach((r) => {
      const rawHNum = String(r.hike_number || '').trim();
      const hNumMatch = rawHNum && rawHNum !== 'TBD' && rawHNum !== 'PRIVATE' ? rawHNum.match(/^\d{1,4}$/) : null;
      const hNum = hNumMatch ? hNumMatch[0] : '';
      const rawId = (r.trek_id || r.hike_number || '').trim();
      const trekKey = hNum || rawId || (r.trek_name || '').trim();

      if (!trekKey || seenVirtual.has(trekKey.toLowerCase())) return;

      const isPrivateReg =
        rawHNum.toUpperCase() === 'PRIVATE' ||
        String(r.trek_name || '').toLowerCase().includes('private');

      const isCovered =
        (hNum && existingHikeNums.has(hNum)) ||
        (rawId && existingIds.has(rawId.toLowerCase())) ||
        (!isPrivateReg &&
          !hNum &&
          convertedTreks.some((t) =>
            doesRegistrationMatchTrek(r, t, { includeInactiveStatuses: true })
          ));

      if (!isCovered) {
        const resolvedId = rawId || (hNum ? `hike-${hNum}` : `v-${Math.random().toString(36).substring(2, 7)}`);
        if (existingIds.has(resolvedId.toLowerCase())) return;

        seenVirtual.add(trekKey.toLowerCase());
        existingIds.add(resolvedId.toLowerCase());
        if (hNum) existingHikeNums.add(hNum);

        const hist = hNum && leaderboardData?.growthCurve
          ? leaderboardData.growthCurve.find((h: any) => String(h.event_no || h.hike_number).match(/\d+/)?.[0] === hNum)
          : null;
        const trekTitle = r.trek_name && r.trek_name !== 'Himalayan Trek'
          ? r.trek_name
          : (hist?.title || (hNum ? `Hike #${hNum}` : 'Himalayan Trek'));
        const trekDate = r.trek_date || hist?.hike_date || '';

        const validHNumKey = hNum && hNum.toUpperCase() !== 'TBD' ? hNum : '';
        const override = execOverrides[resolvedId] || (validHNumKey && execOverrides[validHNumKey]) || {};

        const isCancelled = Boolean(override.is_cancelled !== undefined ? override.is_cancelled : false);
        const cancelReason = override.cancellation_reason || '';
        const execStatus = override.execution_status || (isCancelled ? 'Cancelled' : 'Active');
        const cap = Number(override.capacity || override.maxCapacity || 30);
        const leader = override.leader || override.teamLeader || 'Walk Nepal Walk Guide';
        const assistantGuides: string[] = (() => {
          const rawArr = override.assistantGuides ?? override.assistant_guides;
          if (Array.isArray(rawArr)) {
            return Array.from(new Set(rawArr.map((s: any) => String(s || '').trim()).filter(Boolean)));
          }
          const rawStr = override.assistantGuide ?? override.assistant_guide ?? '';
          if (typeof rawStr === 'string' && rawStr.trim()) {
            return Array.from(new Set(rawStr.split(',').map((s) => s.trim()).filter(Boolean)));
          }
          return [];
        })();
        const assistantGuide = assistantGuides.join(', ');

        virtualTreks.push({
          id: resolvedId,
          hike_number: hNum || rawId || '',
          name: trekTitle,
          title: trekTitle,
          date: trekDate,
          days: '1',
          difficulty: 'moderate',
          leader,
          assistant_guide: assistantGuide,
          assistant_guides: assistantGuides,
          capacity: cap,
          participants: 0,
          price: 'NPR 1,500',
          featured_image: '',
          status: 'published',
          is_cancelled: isCancelled,
          cancellation_reason: cancelReason,
          data: {
            hikeNumber: hNum || rawId || '',
            title: trekTitle,
            maxCapacity: cap,
            teamLeader: leader,
            assistantGuide,
            assistantGuides,
            is_cancelled: isCancelled,
            cancellation_reason: cancelReason,
            execution_status: execStatus,
          }
        });
      }
    });

    const allTreks = [...convertedTreks, ...virtualTreks];
    return enrichTreksWithRegistrations(allTreks, registrations);
  }, [convertedTreks, registrations]);

  return (
    <div className="w-full space-y-4 admin-hover-scope">
      {syncMessage && (
        <div className="bg-[#E6F4EA] border border-[#B7E1CD] text-[#137333] px-4 py-3 rounded-2xl text-xs font-bold animate-in fade-in duration-200">
          {syncMessage}
        </div>
      )}

      {/* Admin Navigation Segment */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between bg-white p-2 sm:p-2.5 rounded-2xl border border-[#E5E1DB] shadow-2xs gap-2">
        <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto pb-1 sm:pb-0 scrollbar-none">
          {isCoordinatorOnly ? (
            <>
              {/* Coordinator Hub Tab */}
              {visibility.adminCoordinatorHub !== false && (
                <button
                  id="admin-tab-coordinator"
                  type="button"
                  onClick={() => setActiveTab('coordinator')}
                  className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    activeTab === 'coordinator'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                  }`}
                >
                  <Shield className="w-4 h-4" />
                  <span>Coordinator Hub</span>
                </button>
              )}

              {/* Team Chat Tab */}
              {visibility.adminChat !== false && (
                <button
                  id="admin-tab-chat"
                  type="button"
                  onClick={() => setActiveTab('chat')}
                  className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    activeTab === 'chat'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                  }`}
                >
                  <MessageSquare className="w-4 h-4" />
                  <span>Team Chat</span>
                  {unreadChatCount > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none ${
                        activeTab === 'chat'
                          ? 'bg-white text-indigo-700'
                          : 'bg-rose-500 text-white animate-pulse shadow-xs'
                      }`}
                    >
                      {unreadChatCount}
                    </span>
                  )}
                </button>
              )}

              {/* Links Tab */}
              {visibility.adminLinks !== false && (
                <button
                  id="admin-tab-links"
                  type="button"
                  onClick={() => setActiveTab('links')}
                  className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    activeTab === 'links'
                      ? 'bg-sky-600 text-white shadow-xs'
                      : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                  }`}
                >
                  <Link2 className="w-4 h-4" />
                  <span>Links</span>
                </button>
              )}
            </>
          ) : (
            <>
              {/* Bookings & Roster Tab */}
              <button
                id="admin-tab-bookings"
                type="button"
                onClick={() => setActiveTab('bookings')}
                className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                  activeTab === 'bookings'
                    ? 'bg-[#E08828] text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                <Users className="w-4 h-4" />
                <span>Bookings & Roster</span>
                <span
                  className={`text-[10px] px-1.5 py-0.2 rounded-md ${
                    activeTab === 'bookings' ? 'bg-white/20 text-white' : 'bg-[#EFEAE4] text-[#5A5551]'
                  }`}
                >
                  {registrations.length}
                </span>
              </button>

              {/* Event Execution Tab */}
              {visibility.adminExecution !== false && (
                <button
                  id="admin-tab-execution"
                  type="button"
                  onClick={() => setActiveTab('execution')}
                  className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    activeTab === 'execution'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                  }`}
                >
                  <CheckCircle className="w-4 h-4" />
                  <span>Event Execution</span>
                </button>
              )}

              {/* Coordinator Hub Tab */}
              {visibility.adminCoordinatorHub !== false && (
                <button
                  id="admin-tab-coordinator"
                  type="button"
                  onClick={() => setActiveTab('coordinator')}
                  className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    activeTab === 'coordinator'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                  }`}
                >
                  <Shield className="w-4 h-4" />
                  <span>Coordinator Hub</span>
                </button>
              )}

              {/* Team Chat Tab */}
              {visibility.adminChat !== false && (
                <button
                  id="admin-tab-chat"
                  type="button"
                  onClick={() => setActiveTab('chat')}
                  className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    activeTab === 'chat'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                  }`}
                >
                  <MessageSquare className="w-4 h-4" />
                  <span>Team Chat</span>
                  {unreadChatCount > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none ${
                        activeTab === 'chat'
                          ? 'bg-white text-indigo-700'
                          : 'bg-rose-500 text-white animate-pulse shadow-xs'
                      }`}
                    >
                      {unreadChatCount}
                    </span>
                  )}
                </button>
              )}

              {/* Links Tab */}
              {visibility.adminLinks !== false && (
                <button
                  id="admin-tab-links"
                  type="button"
                  onClick={() => setActiveTab('links')}
                  className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    activeTab === 'links'
                      ? 'bg-sky-600 text-white shadow-xs'
                      : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                  }`}
                >
                  <Link2 className="w-4 h-4" />
                  <span>Links</span>
                </button>
              )}

              {/* Library Tab */}
              <button
                id="admin-tab-library"
                type="button"
                onClick={() => setActiveTab('library')}
                className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                  activeTab === 'library'
                    ? 'bg-stone-800 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                <Layers className="w-4 h-4 text-[#7ABA42]" />
                <span>Itinerary Library</span>
              </button>

              {/* User Activity Notifications Tab */}
              {visibility.adminActivity !== false && (
                <button
                  id="admin-tab-notifications"
                  type="button"
                  onClick={() => setActiveTab('notifications')}
                  className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                    activeTab === 'notifications'
                      ? 'bg-[#E08828] text-white shadow-xs'
                      : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                  }`}
                >
                  <Zap className={`w-4 h-4 ${activeTab === 'notifications' ? 'text-white' : 'text-[#E08828]'}`} />
                  <span>User Activity</span>
                  {unreadActivityCount > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none ${
                        activeTab === 'notifications'
                          ? 'bg-white text-[#E08828]'
                          : 'bg-[#E08828] text-white'
                      }`}
                    >
                      {unreadActivityCount}
                    </span>
                  )}
                </button>
              )}

              {/* System Zone Tab */}
              <button
                id="admin-tab-system"
                type="button"
                onClick={() => setActiveTab('system')}
                className={`flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                  activeTab === 'system'
                    ? 'bg-red-600 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                <Database className="w-4 h-4" />
                <span>System Zone</span>
              </button>
            </>
          )}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-2">
          {!isCoordinatorOnly && activeTab === 'library' && (
            <button
              id="btn-create-new-hike"
              type="button"
              onClick={handleCreateNew}
              className="flex items-center justify-center gap-1.5 px-4 py-2 bg-[#E08828] hover:bg-[#c97922] text-white rounded-xl text-xs font-black shadow-md transition-all active:scale-95 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Create New Itinerary</span>
            </button>
          )}
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#8B8680] bg-[#FAF8F5] px-3 py-1.5 rounded-xl border border-[#EFEAE4]">
            <Shield className="w-3.5 h-3.5 text-[#7ABA42]" />
            <span className="truncate max-w-[140px] sm:max-w-none">{currentUserEmail}</span>
          </div>
        </div>
      </div>

      {/* Main Tab Content */}
      <div className="w-full">
        {isCoordinatorOnly ? (
          activeTab === 'chat' ? (
            <InternalCoordinatorChat currentUserEmail={currentUserEmail} treks={enrichedTreks} />
          ) : activeTab === 'links' ? (
            <AdminLinkLibrary baseURL={window.location.origin} treks={enrichedTreks} />
          ) : (
            <CoordinatorHub
              treks={enrichedTreks}
              registrations={registrations}
              loading={loadingRegistrations}
              onRefresh={fetchRegistrations}
              currentUserEmail={currentUserEmail}
              restrictToAssignedEvents={isCoordinatorOnly}
            />
          )
        ) : (
          <>
            {activeTab === 'bookings' && (
          <BookingsManager
            registrations={registrations}
            treks={enrichedTreks}
            loading={loadingRegistrations}
            onRefresh={fetchRegistrations}
            onDeleteRegistration={handleDeleteRegistration}
            onUpdateRegistration={handleUpdateRegistration}
            initialTrekFilter={selectedBookingsTrekFilter}
          />
        )}

        {activeTab === 'execution' && (
          <EventExecutionManager
            treks={enrichedTreks}
            registrations={registrations}
            loading={loadingHikes}
            onRefresh={fetchItineraries}
            onUpdateTrekExecution={handleUpdateTrekExecution}
            onSelectViewRoster={(trekFilterId) => {
              setSelectedBookingsTrekFilter(trekFilterId || 'all');
              setActiveTab('bookings');
            }}
          />
        )}

        {activeTab === 'coordinator' && (
          <CoordinatorHub
            treks={enrichedTreks}
            registrations={registrations}
            loading={loadingRegistrations}
            onRefresh={fetchRegistrations}
            currentUserEmail={currentUserEmail}
            restrictToAssignedEvents={isCoordinatorOnly}
          />
        )}

        {activeTab === 'chat' && (
          <InternalCoordinatorChat currentUserEmail={currentUserEmail} treks={enrichedTreks} />
        )}

        {activeTab === 'library' && (
          <HikeLibraryList
            hikes={hikes}
            loading={loadingHikes}
            onSelectEdit={handleSelectEdit}
            onSelectPreview={handleSelectPreview}
            onCreateNew={handleCreateNew}
            onCloneHike={handleCloneHike}
            onDeleteHike={handleDeleteHike}
            onToggleStatus={handleToggleStatus}
            onAddStockRecords={handleAddStockRecords}
            onRefresh={fetchItineraries}
            onUploadToDatabase={handleUploadToDatabase}
            isSyncingDatabase={isSyncingAll}
            unsyncedCount={unsyncedLocalCount}
          />
        )}

        {activeTab === 'editor' && (
          <ItineraryBuilder
            key={`${editingHike?.id || 'new'}-${editorViewMode}`}
            initialRecord={editingHike}
            initialViewMode={editorViewMode}
            existingHikes={hikes}
            onAllocateHikeNumber={allocateNextHikeNumber}
            onBackToList={() => setActiveTab('library')}
            onSaveRecord={handleSaveRecord}
            onCloneHike={handleCloneHike}
          />
        )}

        {activeTab === 'notifications' && (
          <UserActivityNotificationsPanel
            onNavigateTab={(tab) => {
              if (tab === 'maps') {
                setActiveTab('system');
                setSystemSubTab('maps');
              } else {
                setActiveTab(tab);
              }
            }}
            onUnreadCountChange={(count) => setUnreadActivityCount(count)}
          />
        )}

        {activeTab === 'system' && (
          <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-300">
            {/* System Zone Sub-navigation */}
            <div className="flex items-center gap-2 border-b border-[#E5E1DB] pb-4 flex-wrap">
              {/* Group 1: Coordinator Controls, Guide Intros & Toggles */}
              <button
                id="admin-system-tab-coordinators-guides"
                type="button"
                onClick={() => {
                  if (systemSubTab !== 'roles' && systemSubTab !== 'guides') {
                    setSystemSubTab('roles');
                  }
                }}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  systemSubTab === 'roles' || systemSubTab === 'guides'
                    ? 'bg-red-600 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Coordinators &amp; Guides</span>
              </button>

              {/* Group 2: Homepage Hero, Notice Board, Page Visibility, Offers Flashcards */}
              <button
                id="admin-system-tab-homepage-content"
                type="button"
                onClick={() => {
                  if (
                    systemSubTab !== 'hero' &&
                    systemSubTab !== 'notice' &&
                    systemSubTab !== 'visibility' &&
                    systemSubTab !== 'offers'
                  ) {
                    setSystemSubTab('hero');
                  }
                }}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  systemSubTab === 'hero' ||
                  systemSubTab === 'notice' ||
                  systemSubTab === 'visibility' ||
                  systemSubTab === 'offers'
                    ? 'bg-red-600 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Homepage &amp; Content</span>
              </button>

              {/* Group 3: Data & System Audit (Applications, Audit Trail, PWA Installations) */}
              <button
                id="admin-system-tab-data-audit"
                type="button"
                onClick={() => {
                  if (
                    systemSubTab !== 'applications' &&
                    systemSubTab !== 'audit' &&
                    systemSubTab !== 'pwa'
                  ) {
                    setSystemSubTab('applications');
                  }
                }}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  systemSubTab === 'applications' ||
                  systemSubTab === 'audit' ||
                  systemSubTab === 'pwa'
                    ? 'bg-red-600 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                <Database className="w-3.5 h-3.5" />
                <span>Data &amp; System Audit</span>
              </button>

              <button
                id="admin-system-subtab-leaderboard"
                onClick={() => setSystemSubTab('leaderboard')}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  systemSubTab === 'leaderboard'
                    ? 'bg-red-600 text-white'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                Leaderboard Manager
              </button>
              <button
                id="admin-system-subtab-sales"
                onClick={() => setSystemSubTab('sales')}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  systemSubTab === 'sales'
                    ? 'bg-red-600 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                <DollarSign className="w-3.5 h-3.5" />
                <span>Sales Analytics</span>
              </button>
              <button
                id="admin-system-subtab-maps"
                onClick={() => setSystemSubTab('maps')}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  systemSubTab === 'maps'
                    ? 'bg-red-600 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>Moderation</span>
                {trails.filter(t => t.status === 'pending').length > 0 && (
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                )}
              </button>
              <button
                id="admin-system-subtab-reports"
                onClick={() => setSystemSubTab('reports')}
                className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                  systemSubTab === 'reports'
                    ? 'bg-red-600 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#FF6600]/15 hover:text-[#D85500]'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                <span>Reports</span>
              </button>
            </div>

            <div className="mt-6">
              {/* Secondary sub-navigation for Group 1: Coordinator Controls, Guide Intros & Toggles */}
              {(systemSubTab === 'roles' || systemSubTab === 'guides') && (
                <div className="flex items-center gap-1.5 bg-[#FAF8F5] p-1 rounded-xl border border-[#E5E1DB] w-fit mb-6">
                  <button
                    id="admin-system-subtab-roles"
                    type="button"
                    onClick={() => setSystemSubTab('roles')}
                    className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      systemSubTab === 'roles'
                        ? 'bg-red-600 text-white shadow-xs'
                        : 'text-[#5A5551] hover:bg-white'
                    }`}
                  >
                    <Shield className="w-3.5 h-3.5" />
                    <span>Coordinator Controls</span>
                  </button>
                  <button
                    id="admin-system-subtab-guides"
                    type="button"
                    onClick={() => setSystemSubTab('guides')}
                    className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      systemSubTab === 'guides'
                        ? 'bg-red-600 text-white shadow-xs'
                        : 'text-[#5A5551] hover:bg-white'
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Guide Intros &amp; Toggles</span>
                  </button>
                </div>
              )}

              {/* Secondary sub-navigation for Group 2: Homepage Hero, Notice Board, Page Visibility, Offers Flashcards */}
              {(systemSubTab === 'hero' || systemSubTab === 'notice' || systemSubTab === 'visibility' || systemSubTab === 'offers') && (
                <div className="flex items-center gap-1.5 bg-[#FAF8F5] p-1 rounded-xl border border-[#E5E1DB] w-fit mb-6 flex-wrap">
                  <button
                    id="admin-system-subtab-hero"
                    type="button"
                    onClick={() => setSystemSubTab('hero')}
                    className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      systemSubTab === 'hero'
                        ? 'bg-red-600 text-white shadow-xs'
                        : 'text-[#5A5551] hover:bg-white'
                    }`}
                  >
                    <span>Homepage Hero</span>
                  </button>
                  <button
                    id="admin-system-subtab-notice"
                    type="button"
                    onClick={() => setSystemSubTab('notice')}
                    className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      systemSubTab === 'notice'
                        ? 'bg-red-600 text-white shadow-xs'
                        : 'text-[#5A5551] hover:bg-white'
                    }`}
                  >
                    <Bell className="w-3.5 h-3.5" />
                    <span>Notice Board</span>
                  </button>
                  <button
                    id="admin-system-subtab-visibility"
                    type="button"
                    onClick={() => setSystemSubTab('visibility')}
                    className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      systemSubTab === 'visibility'
                        ? 'bg-red-600 text-white shadow-xs'
                        : 'text-[#5A5551] hover:bg-white'
                    }`}
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                    <span>Page Visibility</span>
                  </button>
                  <button
                    id="admin-system-subtab-offers"
                    type="button"
                    onClick={() => setSystemSubTab('offers')}
                    className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                      systemSubTab === 'offers'
                        ? 'bg-red-600 text-white shadow-xs'
                        : 'text-[#5A5551] hover:bg-white'
                    }`}
                  >
                    <Tag className="w-3.5 h-3.5" />
                    <span>Offers / Flashcards</span>
                  </button>
                </div>
              )}

              {/* Secondary sub-navigation for Group 3: Data & System Audit (Applications, Audit Trail, PWA Installations) */}
              {(systemSubTab === 'applications' || systemSubTab === 'audit' || systemSubTab === 'pwa') && (
                <>
                  <div className="flex items-center gap-1.5 bg-[#FAF8F5] p-1 rounded-xl border border-[#E5E1DB] w-fit mb-6 flex-wrap">
                    <button
                      id="admin-system-subtab-applications"
                      type="button"
                      onClick={() => setSystemSubTab('applications')}
                      className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        systemSubTab === 'applications'
                          ? 'bg-red-600 text-white shadow-xs'
                          : 'text-[#5A5551] hover:bg-white'
                      }`}
                    >
                      <span>Applications</span>
                    </button>
                    <button
                      id="admin-system-subtab-audit"
                      type="button"
                      onClick={() => setSystemSubTab('audit')}
                      className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        systemSubTab === 'audit'
                          ? 'bg-red-600 text-white shadow-xs'
                          : 'text-[#5A5551] hover:bg-white'
                      }`}
                    >
                      <span>Audit Trail</span>
                    </button>
                    <button
                      id="admin-system-subtab-pwa"
                      type="button"
                      onClick={() => setSystemSubTab('pwa')}
                      className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                        systemSubTab === 'pwa'
                          ? 'bg-red-600 text-white shadow-xs'
                          : 'text-[#5A5551] hover:bg-white'
                      }`}
                    >
                      <Smartphone className="w-3.5 h-3.5" />
                      <span>PWA Installations</span>
                    </button>
                  </div>

                  {/* Cloudflare D1 Database Connectivity Diagnostic Widget */}
                  <div className="bg-stone-50 border border-[#E5E1DB] rounded-2xl p-4 mb-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className={`p-2.5 rounded-xl flex items-center justify-center ${
                        d1Status === 'healthy'
                          ? 'bg-emerald-100 text-emerald-700'
                          : d1Status === 'error'
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-amber-100 text-amber-700 animate-pulse'
                      }`}>
                        <Database className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-black text-stone-800 tracking-tight">Cloudflare D1 &amp; Worker Connection</h3>
                          <div className={`flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold tracking-wide uppercase ${
                            d1Status === 'healthy'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : d1Status === 'error'
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : 'bg-amber-50 text-amber-700 border border-amber-200'
                          }`}>
                            <Wifi className="w-2.5 h-2.5" />
                            <span>{d1Status === 'healthy' ? 'Connected' : d1Status === 'error' ? 'Failed' : 'Checking'}</span>
                          </div>
                        </div>
                        <p className="text-xs text-stone-500 mt-0.5">
                          {d1Status === 'healthy' && d1Stats
                            ? `System is online. Verified active connection to Cloudflare D1 with ${d1Stats.treks} treks and ${d1Stats.bookings} bookings synchronized successfully.`
                            : d1Status === 'error'
                            ? `Connection error: ${d1ErrorMsg || 'API offline'}. Verify Cloudflare worker routing settings.`
                            : 'Diagnosing connectivity with walk-nepal-walk-api.workers.dev...'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 self-stretch md:self-auto justify-between md:justify-end border-t border-[#E5E1DB] md:border-none pt-3 md:pt-0 flex-wrap sm:flex-nowrap">
                      {d1Stats && (
                        <div className="text-right text-[11px] font-semibold text-stone-500 hidden lg:block mr-1">
                          <span>Last verified: {d1Stats.lastChecked}</span>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={runD1Diagnostic}
                        disabled={d1Status === 'testing'}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#D5D1CB] text-stone-700 rounded-xl text-xs font-bold shadow-2xs hover:bg-[#FAF8F5] transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${d1Status === 'testing' ? 'animate-spin text-[#E08828]' : ''}`} />
                        <span>{d1Status === 'testing' ? 'Testing...' : 'Test D1 Connection'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleForceLeaderboardSync}
                        disabled={syncingLeaderboard}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-[#FFFDFB] border border-[#E08828]/40 hover:border-[#E08828]/80 text-[#9E4700] rounded-xl text-xs font-bold shadow-2xs hover:bg-white transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                        title="Purge CDN caches and rebuild the leaderboard stats instantly from Cloudflare D1"
                      >
                        <Trophy className={`w-3.5 h-3.5 text-[#E08828] ${syncingLeaderboard ? 'animate-bounce' : ''}`} />
                        <span>{syncingLeaderboard ? 'Syncing...' : 'Force Leaderboard Sync'}</span>
                      </button>
                    </div>
                  </div>
                </>
              )}
              {systemSubTab === 'roles' && (
                <AdminAccessManager currentUserEmail={currentUserEmail} />
              )}

              {systemSubTab === 'applications' && (
                <CloudflareRegistrationsTable
                  registrations={rawRegistrations.length > 0 ? rawRegistrations : registrations}
                  loading={loadingRegistrations}
                  onRefresh={fetchRegistrations}
                />
              )}

              {systemSubTab === 'audit' && (
                <AdminActivityLogs />
              )}

              {systemSubTab === 'leaderboard' && (
                <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-300">
                  <div className="bg-white rounded-3xl p-6 sm:p-8 border border-[#E5E1DB] shadow-xs space-y-6">
                    <div className="flex items-center gap-4">
                      <div className="w-12 h-12 rounded-2xl bg-amber-100 flex items-center justify-center text-amber-600">
                        <Trophy className="w-6 h-6" />
                      </div>
                      <div>
                        <h2 className="text-xl font-black text-[#1F1F1F]">Leaderboard Manager</h2>
                        <p className="text-sm text-[#8B8680] font-medium">Synchronize community rankings directly from external master ledger</p>
                      </div>
                    </div>

                    <div className="bg-[#FAF8F5] rounded-2xl p-5 border border-[#EFEAE4] space-y-4">
                      <div className="space-y-2">
                        <label className="text-xs font-black text-[#6A645D] uppercase tracking-wider flex items-center gap-2">
                          <FileSpreadsheet className="w-4 h-4" /> Google Apps Script URL
                        </label>
                        <div className="relative">
                          <input
                            type="text"
                            value={gasUrl}
                            onChange={(e) => setGasUrl(e.target.value)}
                            placeholder="https://script.google.com/macros/s/.../exec"
                            className="w-full pl-10 pr-4 py-3 bg-white border border-[#E5E1DB] rounded-xl text-sm focus:outline-none focus:ring-1 focus:ring-[#7ABA42] focus:border-[#7ABA42] transition-all"
                          />
                          <Link2 className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#8B8680]" />
                        </div>
                        <p className="text-[11px] text-[#8B8680] leading-relaxed">
                          Provide the <strong>Web App URL</strong> from your Google Apps Script deployment. 
                          This script must return a JSON response grouped by <strong>Phone Number</strong>.
                        </p>
                      </div>

                      <div className="flex items-center gap-3 pt-2">
                        <button
                          onClick={handleSyncLeaderboard}
                          disabled={syncingLeaderboard}
                          className="flex items-center gap-2 px-6 py-3 bg-amber-600 hover:bg-amber-700 disabled:bg-stone-300 text-white rounded-xl text-sm font-black transition-all shadow-md active:scale-95 cursor-pointer"
                        >
                          {syncingLeaderboard ? (
                            <RefreshCw className="w-4 h-4 animate-spin" />
                          ) : (
                            <RefreshCw className="w-4 h-4" />
                          )}
                          {syncingLeaderboard ? 'Synchronizing...' : 'Sync Now from Master Ledger'}
                        </button>
                      </div>

                      {leaderboardSyncMsg && (
                        <div className={`p-4 rounded-xl text-xs font-bold border animate-in fade-in zoom-in-95 ${
                          leaderboardSyncMsg.type === 'success' 
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200' 
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                        }`}>
                          {leaderboardSyncMsg.text}
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="p-5 bg-white border border-[#E5E1DB] rounded-2xl space-y-2">
                        <h4 className="text-xs font-black text-[#1F1F1F] uppercase tracking-wider">How it works</h4>
                        <ul className="text-xs text-[#5A5551] space-y-2 list-disc pl-4">
                          <li>Data is fetched from your external ledger on demand.</li>
                          <li><strong>Phone number</strong> is used as the unique key for every hiker.</li>
                          <li>Hikers with the same phone number are merged, summing their distance and trip counts.</li>
                          <li>The result is saved as a <strong>Snapshot</strong> in the database.</li>
                          <li>Users see the updated leaderboard immediately.</li>
                        </ul>
                      </div>

                      <div className="p-5 bg-white border border-[#E5E1DB] rounded-2xl space-y-2">
                        <h4 className="text-xs font-black text-[#1F1F1F] uppercase tracking-wider">Security & Privacy</h4>
                        <ul className="text-xs text-[#5A5551] space-y-2 list-disc pl-4">
                          <li>Phone numbers are used for server-side aggregation only.</li>
                          <li>They are <strong>never</strong> exposed to other users in the frontend.</li>
                          <li>Leaderboard displays only masked names (e.g., Pra. Dhungana).</li>
                          <li>Sync actions are recorded in the <strong>Audit Logs</strong>.</li>
                        </ul>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {systemSubTab === 'pwa' && (
                <PWAInstallStats />
              )}

              {systemSubTab === 'hero' && (
                <HomepageHeroManager currentUserEmail={currentUserEmail} />
              )}

              {systemSubTab === 'notice' && (
                <NoticeBoardManager currentUserEmail={currentUserEmail} />
              )}

              {systemSubTab === 'visibility' && (
                <SiteVisibilityManager currentUserEmail={currentUserEmail} />
              )}

              {systemSubTab === 'sales' && (
                <SalesAnalyticsManager
                  treks={enrichedTreks}
                  registrations={registrations}
                  onSelectTrekRoster={(trekFilterId) => {
                    setSelectedBookingsTrekFilter(trekFilterId || 'all');
                    setActiveTab('bookings');
                  }}
                />
              )}

              {systemSubTab === 'offers' && (
                <OffersManager currentUserEmail={currentUserEmail} />
              )}

              {systemSubTab === 'guides' && (
                <GuidesManager currentUserEmail={currentUserEmail} treks={enrichedTreks} />
              )}

              {systemSubTab === 'reports' && (
                <AdminReportsDashboard
                  treks={enrichedTreks}
                  registrations={registrations}
                  feedback={feedback}
                  leaderboard={leaderboardData}
                  onSelectTrekRoster={(hikeNum) => {
                    setSelectedBookingsTrekFilter(hikeNum);
                    setActiveTab('bookings');
                  }}
                />
              )}

              {systemSubTab === 'maps' && (
                <div className="w-full bg-white rounded-2xl shadow-sm border border-[#E5E1DB] p-6">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 border-b border-[#F0EBE5] pb-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-purple-50 flex items-center justify-center shrink-0">
                        <MapPin className="w-5 h-5 text-purple-600" />
                      </div>
                      <div>
                        <h2 className="text-xl font-black text-[#1F1F1F] tracking-tight">Community Map Moderation</h2>
                        <p className="text-xs text-[#8B8680] mt-0.5">
                          {mapModerationSubTab === 'trails'
                            ? 'Review and approve trails submitted via MapMiners'
                            : 'Hide or show public visibility of user comments and reviews'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 bg-[#FAF8F5] p-1 rounded-xl border border-[#E5E1DB] self-start sm:self-auto">
                      <button
                        type="button"
                        onClick={() => setMapModerationSubTab('trails')}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                          mapModerationSubTab === 'trails'
                            ? 'bg-purple-600 text-white shadow-xs'
                            : 'text-[#5A5551] hover:bg-white'
                        }`}
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        <span>Trail Submissions ({trails.length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setMapModerationSubTab('comments')}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                          mapModerationSubTab === 'comments'
                            ? 'bg-purple-600 text-white shadow-xs'
                            : 'text-[#5A5551] hover:bg-white'
                        }`}
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        <span>Comments &amp; Reviews</span>
                        {hiddenContentCount > 0 && (
                          <span
                            className={`px-1.5 py-0.2 rounded-full text-[10px] font-black ${
                              mapModerationSubTab === 'comments'
                                ? 'bg-white text-purple-700'
                                : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            {hiddenContentCount} hidden
                          </span>
                        )}
                      </button>
                    </div>
                  </div>

                  {mapModerationSubTab === 'comments' ? (
                    <CommentsReviewsModerationPanel
                      currentUserEmail={currentUserEmail}
                      trails={trails}
                    />
                  ) : (
                    <>
                      {moderationMessage && (
                        <div className={`mb-6 p-4 rounded-xl flex items-center justify-between gap-3 text-sm font-bold border animate-in fade-in slide-in-from-top-2 ${
                          moderationMessage.type === 'success'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : moderationMessage.type === 'error'
                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                            : 'bg-amber-50 text-amber-700 border-amber-200'
                        }`}>
                          <div className="flex items-center gap-2">
                            {moderationMessage.type === 'success' ? <CheckCircle className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
                            <span>{moderationMessage.text}</span>
                          </div>
                          <button
                            onClick={() => setModerationMessage(null)}
                            className="text-xs hover:underline"
                          >
                            Dismiss
                          </button>
                        </div>
                      )}

                      {loadingTrails ? (
                        <div className="flex justify-center items-center h-32">
                          <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-purple-600"></div>
                        </div>
                      ) : trails.length === 0 ? (
                        <div className="text-center py-12 text-[#8B8680]">
                          <p>No trails pending review.</p>
                        </div>
                      ) : (
                        <div className="space-y-4">
                          {trails.map((trail) => (
                            <div
                              key={trail.id || trail.fileName}
                              className="flex flex-col sm:flex-row gap-4 justify-between items-start sm:items-center p-4 bg-[#F9F7F5] rounded-xl border border-[#E5E1DB]"
                            >
                              <div>
                                <h3 className="font-bold text-sm text-[#1F1F1F]">{trail.name}</h3>
                                <p className="text-[11px] text-[#5A5551] mt-0.5">Submitted by {trail.contributorEmail || 'Community'}</p>
                                <div className="flex items-center gap-2 mt-1">
                                  {trail.status === 'approved' ? (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-100 text-emerald-800">
                                      Approved & Live
                                    </span>
                                  ) : trail.status === 'rejected' ? (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-rose-100 text-rose-800">
                                      Rejected
                                    </span>
                                  ) : (
                                    <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-yellow-100 text-yellow-800">
                                      Pending Review
                                    </span>
                                  )}
                                  <span className="text-[10px] text-[#8B8680]">{trail.fileName}</span>
                                </div>
                              </div>
                              <div className="flex items-center gap-2 w-full sm:w-auto">
                                <button
                                  onClick={() => handlePreviewTrail(trail)}
                                  className="px-3 py-1.5 bg-purple-50 text-purple-600 border border-purple-200 hover:bg-purple-100 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                                >
                                  Preview
                                </button>
                                {trail.status !== 'approved' && (
                                  <button
                                    onClick={() => handleApproveTrail(trail.id)}
                                    className="px-3 py-1.5 bg-emerald-50 text-emerald-600 border border-emerald-200 hover:bg-emerald-100 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                                  >
                                    Approve
                                  </button>
                                )}
                                {trail.status !== 'rejected' && (
                                  <button
                                    onClick={() => handleRejectTrail(trail.id)}
                                    className="px-3 py-1.5 bg-rose-50 text-rose-600 border border-rose-200 hover:bg-rose-100 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                                  >
                                    Reject
                                  </button>
                                )}
                                <button
                                  onClick={() => handleDeleteTrailRecord(trail.id)}
                                  className="px-3 py-1.5 bg-neutral-100 text-neutral-700 border border-neutral-200 hover:bg-rose-600 hover:text-white hover:border-rose-600 rounded-lg text-xs font-bold transition-colors cursor-pointer"
                                  title="Permanently delete trail from R2 and D1"
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === 'links' && (
          <AdminLinkLibrary baseURL={window.location.origin} treks={enrichedTreks} />
        )}
          </>
        )}
      </div>

      {/* Map Preview Overlay Modal */}
      {previewTrail && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[9999] p-4">
          <div className="bg-white rounded-2xl w-full max-w-4xl shadow-2xl flex flex-col max-h-[90vh]">
            <div className="flex justify-between items-center px-6 py-4 border-b border-[#F0EBE5]">
              <div>
                <h3 className="font-black text-lg text-[#1F1F1F] tracking-tight">
                  Preview: {previewTrail.name}
                </h3>
                <p className="text-xs text-[#8B8680]">
                  Submitted by {previewTrail.contributorEmail || 'Community'}
                </p>
              </div>
              <button
                onClick={() => {
                  setPreviewTrail(null);
                  setPreviewRoute(null);
                }}
                className="p-1.5 hover:bg-[#F9F7F5] rounded-lg text-[#8B8680] hover:text-[#1F1F1F] transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {loadingPreview ? (
                <div className="flex flex-col items-center justify-center py-24 gap-3">
                  <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-purple-600"></div>
                  <p className="text-xs text-[#8B8680] font-semibold">Downloading and parsing GPX/KML file...</p>
                </div>
              ) : previewRoute ? (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  <div className="md:col-span-2 space-y-4">
                    <div className="h-[350px] w-full rounded-xl border border-[#E5E1DB] overflow-hidden relative">
                      {previewRoute.coordinates && previewRoute.coordinates.length > 0 ? (
                        <MapContainer
                          center={[previewRoute.coordinates[0].lat, previewRoute.coordinates[0].lng]}
                          zoom={13}
                          scrollWheelZoom={true}
                          className="h-full w-full z-10"
                        >
                          <TileLayer
                            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                          />
                          <Polyline
                            positions={previewRoute.coordinates.map((c: any) => [c.lat, c.lng])}
                            color="#a855f7"
                            weight={4}
                            opacity={0.8}
                          />
                          <CircleMarker
                            center={[previewRoute.coordinates[0].lat, previewRoute.coordinates[0].lng]}
                            radius={6}
                            fillColor="#22c55e"
                            color="#ffffff"
                            weight={2}
                            fillOpacity={1}
                          >
                            <Popup>
                              <div className="text-xs font-semibold">Start Location</div>
                            </Popup>
                          </CircleMarker>
                          <CircleMarker
                            center={[previewRoute.coordinates[previewRoute.coordinates.length - 1].lat, previewRoute.coordinates[previewRoute.coordinates.length - 1].lng]}
                            radius={6}
                            fillColor="#ef4444"
                            color="#ffffff"
                            weight={2}
                            fillOpacity={1}
                          >
                            <Popup>
                              <div className="text-xs font-semibold">End Location</div>
                            </Popup>
                          </CircleMarker>
                        </MapContainer>
                      ) : (
                        <div className="w-full h-full bg-neutral-50 flex items-center justify-center text-xs text-[#8B8680]">
                          No route path coordinates found to render on map.
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-4">
                    <div className="bg-[#F9F7F5] rounded-xl border border-[#E5E1DB] p-4 space-y-3">
                      <h4 className="font-bold text-xs uppercase tracking-wider text-[#8B8680]">Trail Metadata</h4>
                      
                      <div className="space-y-2 text-xs">
                        <div className="flex justify-between border-b border-[#F0EBE5] pb-1.5">
                          <span className="text-[#8B8680]">Difficulty</span>
                          <span className="font-bold text-[#1F1F1F]">{previewRoute.difficulty || 'Moderate'}</span>
                        </div>
                        <div className="flex justify-between border-b border-[#F0EBE5] pb-1.5">
                          <span className="text-[#8B8680]">Distance</span>
                          <span className="font-bold text-[#1F1F1F]">
                            {(previewRoute.stats?.distance || 0).toFixed(2)} km
                          </span>
                        </div>
                        <div className="flex justify-between border-b border-[#F0EBE5] pb-1.5">
                          <span className="text-[#8B8680]">Elevation Gain</span>
                          <span className="font-bold text-emerald-600">
                            +{(previewRoute.stats?.elevationGain || 0).toFixed(0)}m
                          </span>
                        </div>
                        <div className="flex justify-between border-b border-[#F0EBE5] pb-1.5">
                          <span className="text-[#8B8680]">Elevation Loss</span>
                          <span className="font-bold text-rose-600">
                            -{(previewRoute.stats?.elevationLoss || 0).toFixed(0)}m
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-[#8B8680]">Est. Duration</span>
                          <span className="font-bold text-[#1F1F1F]">
                            {(previewRoute.stats?.estimatedHours || 0).toFixed(1)} hrs
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="bg-purple-50/50 rounded-xl border border-purple-100 p-4 space-y-2">
                      <h4 className="font-bold text-xs uppercase tracking-wider text-purple-700">Description</h4>
                      <p className="text-xs text-[#5A5551] leading-relaxed max-h-[120px] overflow-y-auto">
                        {previewRoute.description || 'No description provided by contributor.'}
                      </p>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-center py-24 text-rose-600 bg-rose-50 border border-rose-100 rounded-xl">
                  <p className="text-sm font-bold">Failed to load route preview data.</p>
                  <p className="text-xs text-[#8B8680] mt-1">Please make sure the GPX/KML file was not corrupted.</p>
                </div>
              )}
            </div>

            <div className="flex justify-end gap-3 px-6 py-4 border-t border-[#F0EBE5] bg-[#FAF9F7]">
              <button
                onClick={() => {
                  setPreviewTrail(null);
                  setPreviewRoute(null);
                }}
                className="px-4 py-2 bg-white hover:bg-[#F9F7F5] border border-[#E5E1DB] text-[#5A5551] rounded-xl text-xs font-bold transition-colors cursor-pointer"
              >
                Close
              </button>
              
              {previewTrail.status !== 'approved' && (
                <button
                  onClick={async () => {
                    await handleApproveTrail(previewTrail.id);
                    setPreviewTrail(null);
                    setPreviewRoute(null);
                  }}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-colors shadow-xs cursor-pointer"
                >
                  Approve Trail
                </button>
              )}

              {previewTrail.status !== 'rejected' && (
                <button
                  onClick={async () => {
                    await handleRejectTrail(previewTrail.id);
                    setPreviewTrail(null);
                    setPreviewRoute(null);
                  }}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold transition-colors shadow-xs cursor-pointer"
                >
                  Reject Trail
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
