import React, { useState, useMemo, useEffect, useLayoutEffect, useRef } from 'react';
import {
  Users,
  Search,
  Filter,
  Trash2,
  Check,
  Phone,
  Mail,
  XCircle,
  CheckCircle,
  CheckCircle2,
  X,
  AlertCircle,
  UserX,
  RefreshCw,
  Calendar,
  DollarSign,
  MessageSquare,
  Save,
  CreditCard,
  Sparkles,
  ChevronDown,
  ChevronUp,
  FileText,
  Clock,
  Compass,
  AlertTriangle,
  Eye,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  UserPlus,
  Pencil,
  Copy,
} from 'lucide-react';
import { Trek, BookingFormData } from '../../types';
import { HikerStats } from '../../types/leaderboard';
import { AdminHikerProfileModal } from './AdminHikerProfileModal';
import { AdminEditApplicationModal } from './AdminEditApplicationModal';
import { RegistrationModal } from '../RegistrationModal';
import { apiFetch, fetchLeaderboardData } from '../../services/api';
import {
  CustomGuideData,
  EVENT_NAME as GUIDES_UPDATED_EVENT,
  getGuidesSettings,
} from '../../services/guidesService';
import { formatAdminGender, getGenderTextColorClass, parseTrekDate } from '../../adminUtils';
import {
  cleanPhoneDigits,
  doesRegistrationMatchTrek,
  extractHikeNumber,
  findLeaderboardHikerByName,
  getRegistrationEventKey,
  guideNamesMatch,
  matchesPhone,
  normalizeGuideCompare,
  normalizePhoneLast10,
  buildLeaderboardHikerLookup,
  resolveHikerTotalHikesCount,
} from '../../utils/matchingUtils';

export { doesRegistrationMatchTrek, normalizeGuideCompare };

export interface AdminRegistration {
  id: string;
  trek_id?: string;
  hike_number?: string;
  trek_name?: string;
  trek_date?: string;
  full_name: string;
  phone: string;
  phone_call?: boolean | string;
  whatsapp_group?: boolean | string;
  whatsapp?: string;
  whatsapp_number?: string;
  email: string;
  paxCount?: number | string;
  pax_manual_override?: boolean;
  emergency_contact?: string;
  emergency_backup_contact?: string;
  profession?: string;
  pickup_point?: string;
  gender?: string;
  age_group?: string;
  is_group?: boolean;
  team_members?: Array<{ full_name: string; gender?: string }>;
  has_medical?: string;
  specify_medical?: string;
  fitness?: string;
  medical_condition?: string;
  recent_hikes?: string;
  guide_preference?: string;
  transport_preference?: string;
  suggestions?: string;
  person_remarks?: string;
  status?: 'Duplicate' | 'Double Registration' | 'Pending' | 'Confirmed' | 'Waitlisted' | 'Cancelled' | 'Cancelled by User' | string;
  payment_status?: 'Unpaid' | 'Deposit Paid' | 'Fully Paid' | 'Refunded' | string;
  paid_amount?: number;
  due_amount?: number;
  admin_notes?: string;
  payment_voucher_url?: string;
  payment_voucher_submitted_at?: string;
  created_at?: string;
  user_email?: string;
  email_address?: string;
  user_id?: string;
  part_of_group?: string;
  agreement?: string;
  guide_mode?: string;
  transport_mode?: string;
  lead_guide?: string;
  assistant_guides?: string[] | string;
}

interface BookingsManagerProps {
  registrations: AdminRegistration[];
  treks: Trek[];
  loading: boolean;
  onRefresh: () => void;
  onDeleteRegistration: (id: string) => Promise<void>;
  onUpdateRegistration: (id: string, updates: Partial<AdminRegistration>) => Promise<void>;
  initialTrekFilter?: string;
}

const normStr = (s?: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const AutoExpandingNotesTextarea: React.FC<{
  value: string;
  onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  placeholder?: string;
  className?: string;
}> = ({ value, onChange, placeholder, className }) => {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastWidthRef = useRef<number>(0);

  const adjustHeight = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const cs = window.getComputedStyle(el);
    const borderY = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    el.style.height = `${el.scrollHeight + borderY}px`;
  };

  useLayoutEffect(() => {
    adjustHeight();
  }, [value]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let rafId = 0;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextWidth = Math.round(entry.contentRect.width);
      if (nextWidth === 0 || nextWidth === lastWidthRef.current) return;
      lastWidthRef.current = nextWidth;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        adjustHeight();
      });
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  return (
    <textarea
      ref={textareaRef}
      rows={1}
      wrap="soft"
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      title={value || undefined}
      className={className}
    />
  );
};

export const buildDefaultPaxDisplayMap = (
  registrations: AdminRegistration[],
  treks: Trek[]
): Map<string, string | number> => {
  const getEventKey = (reg: AdminRegistration): string => {
    const isPriv = reg.hike_number === 'PRIVATE' || reg.trek_name?.toLowerCase().includes('private');
    const matched = !isPriv ? treks.find((t) => doesRegistrationMatchTrek(reg, t)) : undefined;
    const hDigits = extractHikeNumber(
      matched?.hike_number && matched.hike_number !== 'TBD' ? matched.hike_number : reg.hike_number
    );
    return isPriv
      ? `private:${normStr(reg.trek_name)}`
      : hDigits
      ? `hike:${hDigits}`
      : matched?.id
      ? `trek:${matched.id}`
      : `name:${normStr(reg.trek_name)}`;
  };

  const normalizeFullName = (name?: string): string =>
    String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');

  const getFirstName = (name?: string): string => {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    return parts[0] || '';
  };

  const extractCompanionOf = (reg: AdminRegistration): string => {
    const remarks = String(reg.person_remarks || (reg as any).list_name || '').trim();
    const match = remarks.match(/Companion of\s+(.+)$/i);
    return match ? match[1].trim() : '';
  };

  const primaryCandidatesByEventName = new Map<string, AdminRegistration[]>();
  const companionCountsByEventPrimary = new Map<string, number>();

  registrations.forEach((r) => {
    const eventKey = getEventKey(r);
    const companionOf = extractCompanionOf(r);
    if (companionOf) {
      const key = `${eventKey}|${normalizeFullName(companionOf)}`;
      companionCountsByEventPrimary.set(key, (companionCountsByEventPrimary.get(key) || 0) + 1);
    } else {
      const key = `${eventKey}|${normalizeFullName(r.full_name)}`;
      const arr = primaryCandidatesByEventName.get(key) || [];
      arr.push(r);
      primaryCandidatesByEventName.set(key, arr);
    }
  });

  const result = new Map<string, string | number>();

  registrations.forEach((r) => {
    if (r.pax_manual_override && r.paxCount !== undefined && String(r.paxCount).trim() !== '') {
      result.set(r.id, r.paxCount);
      return;
    }

    const raw = r.paxCount !== undefined ? r.paxCount : (r as any).pax ?? 1;
    if (typeof raw === 'string' && raw.trim() !== '' && isNaN(Number(raw))) {
      result.set(r.id, raw);
      return;
    }

    const numericPax = Math.max(1, Number(raw) || 1);
    const eventKey = getEventKey(r);
    const companionOf = extractCompanionOf(r);

    if (companionOf && numericPax === 1) {
      const lookupKey = `${eventKey}|${normalizeFullName(companionOf)}`;
      const candidates = primaryCandidatesByEventName.get(lookupKey) || [];
      const compEmail = String(r.email || r.email_address || r.user_email || '').trim().toLowerCase();
      const compEmergency = cleanPhoneDigits(r.emergency_contact || r.emergency_backup_contact || '');

      const matchedPrimary =
        candidates.find((c) => {
          const cEmail = String(c.email || c.email_address || c.user_email || '').trim().toLowerCase();
          const cPhone = cleanPhoneDigits(c.phone || c.whatsapp || c.whatsapp_number || '');
          return (compEmail && cEmail && compEmail === cEmail) || (compEmergency && cPhone && compEmergency === cPhone);
        }) || candidates[0];

      const primaryRawPax = matchedPrimary
        ? Number(matchedPrimary.paxCount ?? (matchedPrimary as any).pax ?? 1)
        : 1;
      const linkedCompanionCount = companionCountsByEventPrimary.get(lookupKey) || 1;
      const groupSize =
        !isNaN(primaryRawPax) && primaryRawPax > 1
          ? primaryRawPax
          : 1 + linkedCompanionCount;
      const primaryFirstName = getFirstName(matchedPrimary?.full_name || companionOf);

      result.set(r.id, primaryFirstName ? `${groupSize} ${primaryFirstName}` : groupSize);
      return;
    }

    const primaryKey = `${eventKey}|${normalizeFullName(r.full_name)}`;
    const linkedCompanionCount = companionCountsByEventPrimary.get(primaryKey) || 0;
    const teamMembersCount = Array.isArray(r.team_members) ? r.team_members.length : 0;
    const groupSize =
      numericPax > 1
        ? numericPax
        : teamMembersCount > 0
        ? 1 + teamMembersCount
        : linkedCompanionCount > 0
        ? 1 + linkedCompanionCount
        : 1;

    if (groupSize > 1) {
      const firstName = getFirstName(r.full_name);
      result.set(r.id, firstName ? `${groupSize} ${firstName}` : groupSize);
      return;
    }

    result.set(r.id, numericPax);
  });

  return result;
};

export const resolveTrekGuides = (
  trekObj?: Trek,
  regs?: AdminRegistration[]
): { leadName: string; asstNames: string[] } => {
  const regLead = regs?.find((r) => r.lead_guide && String(r.lead_guide).trim())?.lead_guide;
  const rawLead = String(
    trekObj?.leader ||
      trekObj?.team_leader ||
      trekObj?.data?.teamLeader ||
      regLead ||
      ''
  ).trim();
  const leadLower = rawLead.toLowerCase();
  const leadName =
    rawLead && leadLower !== 'walk nepal walk guide' && leadLower !== 'tbd' ? rawLead : '';

  const parseRawAssts = (rawAsstSource: any): string[] => {
    if (Array.isArray(rawAsstSource)) {
      return rawAsstSource.map((s: any) => String(s || '').trim()).filter(Boolean);
    }
    if (typeof rawAsstSource === 'string' && rawAsstSource.trim()) {
      const trimmed = rawAsstSource.trim();
      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            return parsed.map((s: any) => String(s || '').trim()).filter(Boolean);
          }
        } catch {}
      }
      return trimmed.split(',').map((s) => s.trim()).filter(Boolean);
    }
    return [];
  };

  const hasExplicitTrekAssts = Boolean(
    trekObj &&
      (Array.isArray(trekObj.assistant_guides) ||
        Array.isArray(trekObj.data?.assistantGuides) ||
        trekObj.assistant_guide !== undefined ||
        trekObj.data?.assistantGuide !== undefined)
  );

  let parsedAssts: string[] = [];
  if (Array.isArray(trekObj?.assistant_guides) && trekObj.assistant_guides.length > 0) {
    parsedAssts = parseRawAssts(trekObj.assistant_guides);
  } else if (Array.isArray(trekObj?.data?.assistantGuides) && trekObj.data.assistantGuides.length > 0) {
    parsedAssts = parseRawAssts(trekObj.data.assistantGuides);
  } else if (trekObj?.assistant_guide && String(trekObj.assistant_guide).trim()) {
    parsedAssts = parseRawAssts(trekObj.assistant_guide);
  } else if (trekObj?.data?.assistantGuide && String(trekObj.data.assistantGuide).trim()) {
    parsedAssts = parseRawAssts(trekObj.data.assistantGuide);
  } else if (!hasExplicitTrekAssts && regs && regs.length > 0) {
    for (const r of regs) {
      const fromReg = parseRawAssts(r.assistant_guides);
      if (fromReg.length > 0) {
        parsedAssts.push(...fromReg);
      }
    }
  }

  const seen = new Set<string>();
  if (leadName) seen.add(normalizeGuideCompare(leadName));
  const asstNames: string[] = [];
  for (const a of parsedAssts) {
    const key = normalizeGuideCompare(a);
    if (key && !seen.has(key)) {
      seen.add(key);
      asstNames.push(a);
    }
  }
  return { leadName, asstNames };
};

export interface ResolvedGuideProfile {
  phone: string;
  whatsapp: string;
  email: string;
  gender: string;
  age_group: string;
  user_id: string;
}

export const useResolvedGuideProfiles = (
  guideNames: string[],
  allRegistrations: AdminRegistration[],
  externalLeaderboardHikers?: HikerStats[]
): Map<string, ResolvedGuideProfile> => {
  const [customGuides, setCustomGuides] = useState<CustomGuideData[]>(() => {
    try {
      return getGuidesSettings().custom_guides || [];
    } catch {
      return [];
    }
  });
  const [internalLeaderboard, setInternalLeaderboard] = useState<HikerStats[]>([]);
  const [identityMap, setIdentityMap] = useState<
    Record<string, { phone?: string; email?: string; gender?: string; age_group?: string }>
  >({});
  const queriedKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const handleGuidesUpdated = () => {
      try {
        setCustomGuides(getGuidesSettings().custom_guides || []);
      } catch {}
    };
    window.addEventListener(GUIDES_UPDATED_EVENT, handleGuidesUpdated);
    return () => window.removeEventListener(GUIDES_UPDATED_EVENT, handleGuidesUpdated);
  }, []);

  useEffect(() => {
    if (externalLeaderboardHikers !== undefined) return;
    let isMounted = true;
    fetchLeaderboardData(false)
      .then((res: any) => {
        if (isMounted && res && Array.isArray(res.hikers)) {
          setInternalLeaderboard(res.hikers);
        }
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [externalLeaderboardHikers]);

  const effectiveLeaderboard = externalLeaderboardHikers ?? internalLeaderboard;

  const sortedRegistrationsNewestFirst = useMemo(() => {
    return [...allRegistrations].sort((a, b) => {
      const ta = new Date(a.created_at || a.trek_date || 0).getTime() || 0;
      const tb = new Date(b.created_at || b.trek_date || 0).getTime() || 0;
      return tb - ta;
    });
  }, [allRegistrations]);

  const baseProfiles = useMemo(() => {
    const map = new Map<
      string,
      ResolvedGuideProfile & { regGender: string; guideGender: string }
    >();
    const uniqueNames = Array.from(
      new Set(guideNames.map((n) => String(n || '').trim()).filter(Boolean))
    );

    for (const name of uniqueNames) {
      const key = normalizeGuideCompare(name);
      if (!key || map.has(key)) continue;

      const guideSetting =
        customGuides.find((g) => guideNamesMatch(g.name, name)) ||
        (() => {
          const singleMatches = customGuides.filter((g) =>
            guideNamesMatch(g.name, name, { allowSingleWordFirstName: true })
          );
          return singleMatches.length === 1 ? singleMatches[0] : undefined;
        })();
      const guidePhone = String(guideSetting?.phone || '').trim();
      const guideGender = guideSetting?.gender || '';

      const lbMatch =
        (guidePhone
          ? effectiveLeaderboard.find((h) => matchesPhone(h.phone || h.p, guidePhone))
          : undefined) || findLeaderboardHikerByName(name, effectiveLeaderboard);
      const lbPhone = String(lbMatch?.phone || lbMatch?.p || '').trim();
      const lbEmail = String(lbMatch?.e || '').trim().toLowerCase();

      let regPhone = '';
      let regWhatsapp = '';
      let regEmail = '';
      let regGender = '';
      let regAgeGroup = '';
      let regUserId = '';

      for (const r of sortedRegistrationsNewestFirst) {
        const candidatePhone = String(r.phone || r.whatsapp || r.whatsapp_number || '').trim();
        const candidateEmail = String(r.email || r.email_address || r.user_email || '').trim().toLowerCase();
        const isMatch =
          (guidePhone && matchesPhone(candidatePhone, guidePhone)) ||
          (lbPhone && matchesPhone(candidatePhone, lbPhone)) ||
          (lbEmail && candidateEmail && candidateEmail === lbEmail) ||
          guideNamesMatch(r.full_name, name);

        if (isMatch) {
          if (!regPhone && r.phone) regPhone = String(r.phone).trim();
          if (!regWhatsapp && (r.whatsapp || r.whatsapp_number)) {
            regWhatsapp = String(r.whatsapp || r.whatsapp_number).trim();
          }
          if (!regEmail && candidateEmail) {
            regEmail = String(r.email || r.email_address || r.user_email).trim();
          }
          if (!regGender && r.gender) regGender = String(r.gender).trim();
          if (!regAgeGroup && r.age_group) regAgeGroup = String(r.age_group).trim();
          if (!regUserId && r.user_id) regUserId = String(r.user_id).trim();
        } else if (Array.isArray(r.team_members) && r.team_members.length > 0) {
          for (const tm of r.team_members) {
            const tmPhone = String((tm as any).phone || '').trim();
            const tmMatch =
              (guidePhone && matchesPhone(tmPhone, guidePhone)) ||
              (lbPhone && matchesPhone(tmPhone, lbPhone)) ||
              guideNamesMatch(tm.full_name, name);
            if (tmMatch) {
              if (!regPhone && tmPhone) regPhone = tmPhone;
              if (!regGender && tm.gender) regGender = String(tm.gender).trim();
              if (!regAgeGroup && (tm as any).age_group) {
                regAgeGroup = String((tm as any).age_group).trim();
              }
            }
          }
        }

        if (regPhone && regGender && regAgeGroup && regEmail && regUserId) break;
      }

      const resolvedPhone = guidePhone || regPhone || regWhatsapp || lbPhone || '';
      const resolvedWhatsapp = regWhatsapp || resolvedPhone || '';
      const resolvedEmail = regEmail || String(lbMatch?.e || '').trim() || '';

      map.set(key, {
        phone: resolvedPhone,
        whatsapp: resolvedWhatsapp,
        email: resolvedEmail,
        gender: regGender || guideGender || '',
        age_group: regAgeGroup || '',
        user_id: regUserId || '',
        regGender,
        guideGender,
      });
    }

    return map;
  }, [guideNames, customGuides, sortedRegistrationsNewestFirst, effectiveLeaderboard]);

  useEffect(() => {
    let cancelled = false;
    const toFetch: Array<{ key: string; queryKey: string; params: URLSearchParams }> = [];

    baseProfiles.forEach((base, key) => {
      if (!base.phone && !base.email && !base.user_id) return;
      if (base.phone && base.regGender && base.age_group && base.email) return;

      const queryKey = `${key}|${base.user_id}|${base.email.toLowerCase()}|${cleanPhoneDigits(base.phone)}`;
      if (queriedKeysRef.current.has(queryKey)) return;
      queriedKeysRef.current.add(queryKey);

      const params = new URLSearchParams();
      if (base.user_id) params.set('user_id', base.user_id);
      if (base.email) params.set('email', base.email.toLowerCase());
      if (base.phone) params.set('phone', base.phone);
      toFetch.push({ key, queryKey, params });
    });

    if (toFetch.length === 0) return;

    Promise.all(
      toFetch.map(async ({ key, params }) => {
        try {
          const res = await apiFetch(`admin/user-identity?${params.toString()}`);
          if (!res.ok) return null;
          const json = await res.json();
          const data = json?.data;
          if (!data) return null;
          const profile = data.profile || {};
          const contacts: Array<{ type: string; value: string }> = Array.isArray(data.contacts)
            ? data.contacts
            : [];
          const contactPhone =
            profile.whatsapp_number ||
            contacts.find((c) => c.type === 'phone' && c.value)?.value ||
            '';
          const contactEmail =
            contacts.find((c) => c.type === 'email' && c.value)?.value ||
            '';
          return {
            key,
            phone: String(contactPhone || '').trim(),
            email: String(contactEmail || '').trim(),
            gender: String(profile.gender || '').trim(),
            age_group: String(profile.age_group || '').trim(),
          };
        } catch {
          return null;
        }
      })
    ).then((results) => {
      if (cancelled) return;
      const updates: Record<string, { phone?: string; email?: string; gender?: string; age_group?: string }> = {};
      for (const item of results) {
        if (item && (item.phone || item.email || item.gender || item.age_group)) {
          updates[item.key] = {
            phone: item.phone || undefined,
            email: item.email || undefined,
            gender: item.gender || undefined,
            age_group: item.age_group || undefined,
          };
        }
      }
      if (Object.keys(updates).length > 0) {
        setIdentityMap((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [baseProfiles]);

  return useMemo(() => {
    const finalMap = new Map<string, ResolvedGuideProfile>();
    baseProfiles.forEach((base, key) => {
      const idData = identityMap[key];
      const phone = base.phone || idData?.phone || '';
      finalMap.set(key, {
        phone,
        whatsapp: base.whatsapp || phone || '',
        email: base.email || idData?.email || '',
        gender: base.regGender || idData?.gender || base.guideGender || '',
        age_group: base.age_group || idData?.age_group || '',
        user_id: base.user_id,
      });
    });
    return finalMap;
  }, [baseProfiles, identityMap]);
};

export const BookingsManager: React.FC<BookingsManagerProps> = ({
  registrations,
  treks,
  loading,
  onRefresh,
  onDeleteRegistration,
  onUpdateRegistration,
  initialTrekFilter,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedTrekFilter, setSelectedTrekFilter] = useState<string>(initialTrekFilter || 'all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<string>('all');
  const [bookingTypeFilter, setBookingTypeFilter] = useState<'all' | 'public' | 'private'>('all');
  const [sortField, setSortField] = useState<'participant' | 'phone_call' | 'whatsapp_group' | 'pax' | 'status' | 'payment_status' | 'paid_amount' | 'due_amount' | 'pickup_point' | 'phone' | 'age_group' | 'gender' | 'total_hikes' | null>(null);
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [showZeroParticipants, setShowZeroParticipants] = useState(false);
  const [extendedView, setExtendedView] = useState(false);
  const [leaderboardHikers, setLeaderboardHikers] = useState<HikerStats[]>([]);

  React.useEffect(() => {
    if (!extendedView || leaderboardHikers.length > 0) return;
    let isMounted = true;
    fetchLeaderboardData(false)
      .then((res) => {
        if (isMounted && res && Array.isArray(res.hikers)) {
          setLeaderboardHikers(res.hikers);
        }
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [extendedView, leaderboardHikers.length]);

  const handleSort = (field: 'participant' | 'phone_call' | 'whatsapp_group' | 'pax' | 'status' | 'payment_status' | 'paid_amount' | 'due_amount' | 'pickup_point' | 'phone' | 'age_group' | 'gender' | 'total_hikes') => {
    if (sortField === field) {
      if (sortOrder === 'asc') {
        setSortOrder('desc');
      } else {
        setSortField(null);
        setSortOrder('asc');
      }
    } else {
      setSortField(field);
      setSortOrder('asc');
    }
  };

  const hasAutoSelectedDefaultTrek = useRef(false);

  React.useEffect(() => {
    if (initialTrekFilter && initialTrekFilter !== 'all') {
      hasAutoSelectedDefaultTrek.current = true;
      setSelectedTrekFilter(initialTrekFilter);
      if (initialTrekFilter === 'PRIVATE') {
        setBookingTypeFilter('private');
      } else {
        setBookingTypeFilter('all');
      }
    }
  }, [initialTrekFilter]);
  const [expandedDetailsId, setExpandedDetailsId] = useState<string | null>(null);
  const [copiedWhatsApp, setCopiedWhatsApp] = useState(false);
  const [copiedRowPhoneId, setCopiedRowPhoneId] = useState<string | null>(null);
  const [copiedRowWhatsAppId, setCopiedRowWhatsAppId] = useState<string | null>(null);
  const [viewingAdminVoucherUrl, setViewingAdminVoucherUrl] = useState<string | null>(null);
  const [viewingAdminVoucherReg, setViewingAdminVoucherReg] = useState<AdminRegistration | null>(null);
  const [activeProfileHiker, setActiveProfileHiker] = useState<{ name: string; phone?: string; email?: string } | null>(null);
  const [editingRegistration, setEditingRegistration] = useState<AdminRegistration | null>(null);


  const oneMonthAgoMs = useMemo(() => {
    const oneMonthAgo = new Date();
    oneMonthAgo.setMonth(oneMonthAgo.getMonth() - 1);
    oneMonthAgo.setHours(0, 0, 0, 0);
    return oneMonthAgo.getTime();
  }, []);

  // Filter for upcoming events + last 1 month hikes in Bookings & Roster
  // Ordered with upcoming events first (closest upcoming first), then recent past events (most recent first)
  const upcomingTreks = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayMs = today.getTime();

    const getHikeNum = (t: Trek) => {
      const m = String(t.hike_number || t.id || '').match(/\d+/);
      return m ? parseInt(m[0], 10) : 0;
    };

    return treks
      .filter((t) => {
        const dt = parseTrekDate(t.date);
        return !dt || dt.getTime() >= oneMonthAgoMs;
      })
      .sort((a, b) => {
        const da = parseTrekDate(a.date)?.getTime() ?? null;
        const db = parseTrekDate(b.date)?.getTime() ?? null;

        const aIsUpcoming = da !== null && da >= todayMs;
        const bIsUpcoming = db !== null && db >= todayMs;

        // 1. Upcoming events always appear before past/undated events
        if (aIsUpcoming && !bIsUpcoming) return -1;
        if (!aIsUpcoming && bIsUpcoming) return 1;

        // 2. Both are upcoming: nearest upcoming date first
        if (aIsUpcoming && bIsUpcoming) {
          if (da !== db) return da - db;
          return getHikeNum(b) - getHikeNum(a);
        }

        // 3. Recent past events before undated events, ordered most recent first
        if (da !== null && db === null) return -1;
        if (da === null && db !== null) return 1;
        if (da !== null && db !== null && da !== db) {
          return db - da;
        }

        return getHikeNum(b) - getHikeNum(a);
      });
  }, [treks, oneMonthAgoMs]);

  React.useEffect(() => {
    if (hasAutoSelectedDefaultTrek.current) return;
    if (initialTrekFilter && initialTrekFilter !== 'all') return;
    if (upcomingTreks.length === 0) return;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayMs = today.getTime();

    const defaultTrek =
      upcomingTreks.find((t) => {
        const dt = parseTrekDate(t.date);
        return dt !== null && dt.getTime() >= todayMs && !(t as any).is_cancelled;
      }) ||
      upcomingTreks.find((t) => {
        const dt = parseTrekDate(t.date);
        return dt !== null && dt.getTime() >= todayMs;
      }) ||
      upcomingTreks[0];

    const filterKey = defaultTrek?.id || defaultTrek?.hike_number;
    if (filterKey) {
      hasAutoSelectedDefaultTrek.current = true;
      setSelectedTrekFilter(filterKey);
    }
  }, [upcomingTreks, initialTrekFilter]);

  const isRegistrationInRecentOrUpcoming = React.useCallback(
    (reg: AdminRegistration): boolean => {
      const isPrivate =
        reg.hike_number === 'PRIVATE' || reg.trek_name?.toLowerCase().includes('private');

      if (!isPrivate) {
        if (upcomingTreks.some((t) => doesRegistrationMatchTrek(reg, t))) {
          return true;
        }
        if (treks.some((t) => doesRegistrationMatchTrek(reg, t))) {
          return false;
        }
      }

      const regDate = parseTrekDate(reg.trek_date);
      if (regDate) {
        return regDate.getTime() >= oneMonthAgoMs;
      }

      if (reg.created_at) {
        const createdTs = new Date(reg.created_at).getTime();
        if (!isNaN(createdTs)) {
          return createdTs >= oneMonthAgoMs;
        }
      }

      return false;
    },
    [upcomingTreks, treks, oneMonthAgoMs]
  );

  // Local draft state for inline row edits
  const [rowDrafts, setRowDrafts] = useState<Record<string, Partial<AdminRegistration>>>({});
  const [savingRowIds, setSavingRowIds] = useState<Record<string, boolean>>({});
  const [justSavedRowIds, setJustSavedRowIds] = useState<Record<string, boolean>>({});

  // Pre-calculate participant counts for top strip cards to filter out 0-participant cards by default
  const treksWithParticipantCounts = useMemo(() => {
    return upcomingTreks.map((t) => {
      const matchedActiveRegs = registrations.filter((r) => {
        const effStatus = String(rowDrafts[r.id]?.status ?? r.status ?? 'Confirmed').toLowerCase().trim();
        if (effStatus.includes('cancelled') || effStatus === 'waitlisted') {
          return false;
        }
        return doesRegistrationMatchTrek(r, t);
      });

      let extraGuidesCount = 0;
      if (matchedActiveRegs.length > 0) {
        const { leadName, asstNames } = resolveTrekGuides(t, matchedActiveRegs);
        const existingNames = new Set(
          matchedActiveRegs.map((r) => normalizeGuideCompare(r.full_name)).filter(Boolean)
        );
        if (leadName && !existingNames.has(normalizeGuideCompare(leadName))) {
          extraGuidesCount++;
        }
        asstNames.forEach((a) => {
          if (!existingNames.has(normalizeGuideCompare(a))) {
            extraGuidesCount++;
          }
        });
      }

      const tRegsCount = matchedActiveRegs.length + extraGuidesCount;

      return {
        trek: t,
        regsCount: tRegsCount,
      };
    });
  }, [upcomingTreks, registrations, rowDrafts]);

  const zeroParticipantCount = useMemo(() => {
    return treksWithParticipantCounts.filter((item) => item.regsCount <= 0).length;
  }, [treksWithParticipantCounts]);

  const visibleTreksWithCounts = useMemo(() => {
    if (showZeroParticipants) {
      return treksWithParticipantCounts;
    }
    return treksWithParticipantCounts.filter((item) => {
      if (item.regsCount > 0) return true;
      const filterKey = item.trek.id || item.trek.hike_number;
      const isSelected =
        selectedTrekFilter === filterKey ||
        (item.trek.hike_number &&
          item.trek.hike_number !== 'TBD' &&
          selectedTrekFilter === item.trek.hike_number);
      return isSelected;
    });
  }, [treksWithParticipantCounts, showZeroParticipants, selectedTrekFilter]);

  // Delete Confirmation
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // Safe In-App Confirmation & Notification States
  const [pendingDeleteReg, setPendingDeleteReg] = useState<AdminRegistration | null>(null);
  const [showBulkPurgeModal, setShowBulkPurgeModal] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Batch deletion states
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isPurging, setIsPurging] = useState(false);
  const [purgeProgress, setPurgeProgress] = useState(0);

  const handleBatchDelete = () => {
    if (selectedIds.length === 0) return;
    setShowBulkPurgeModal(true);
  };

  const executeBatchDelete = async () => {
    const total = selectedIds.length;
    if (total === 0) return;

    setShowBulkPurgeModal(false);
    setIsPurging(true);
    setPurgeProgress(0);

    for (let i = 0; i < total; i++) {
      const id = selectedIds[i];
      try {
        await onDeleteRegistration(id);
      } catch (err) {
        console.error(`Failed to delete registration ${id} in batch:`, err);
      }
      setPurgeProgress(i + 1);
    }

    setIsPurging(false);
    setSelectedIds([]);
    onRefresh();
    setToastMessage(`Updated ${total} registration(s) to Cancelled by User.`);
    setTimeout(() => setToastMessage(null), 5000);
  };

  // Add Participant (Admin Quick Entry Modal) state & logic
  const [isAddParticipantOpen, setIsAddParticipantOpen] = useState(false);

  const activeSelectedTrek = useMemo(() => {
    if (selectedTrekFilter && selectedTrekFilter !== 'all') {
      return (
        treks.find(
          (t) =>
            t.id === selectedTrekFilter ||
            t.hike_number === selectedTrekFilter
        ) || null
      );
    }
    return upcomingTreks[0] || treks[0] || null;
  }, [selectedTrekFilter, treks, upcomingTreks]);

  const selectedExecutionSummary = useMemo(() => {
    if (selectedTrekFilter === 'all' || selectedTrekFilter === 'PRIVATE' || bookingTypeFilter === 'private') {
      return null;
    }
    const execTrek = treks.find(
      (t) =>
        t.id === selectedTrekFilter ||
        (t.hike_number && t.hike_number !== 'TBD' && t.hike_number === selectedTrekFilter)
    );
    if (!execTrek) return null;

    const matchedActiveRegs = registrations.filter((r) => {
      const effStatus = String(rowDrafts[r.id]?.status ?? r.status ?? 'Confirmed').toLowerCase().trim();
      if (effStatus.includes('cancelled') || effStatus === 'waitlisted') {
        return false;
      }
      return doesRegistrationMatchTrek(r, execTrek);
    });

    const { leadName, asstNames } = resolveTrekGuides(execTrek, matchedActiveRegs);
    let extraGuidesCount = 0;
    if (matchedActiveRegs.length > 0) {
      const existingNames = new Set(
        matchedActiveRegs.map((r) => normalizeGuideCompare(r.full_name)).filter(Boolean)
      );
      if (leadName && !existingNames.has(normalizeGuideCompare(leadName))) {
        extraGuidesCount++;
      }
      asstNames.forEach((a) => {
        if (!existingNames.has(normalizeGuideCompare(a))) {
          extraGuidesCount++;
        }
      });
    }

    const participantsCount =
      matchedActiveRegs.length > 0 ? matchedActiveRegs.length + extraGuidesCount : Number(execTrek.participants || 0);

    const capacity = Number(execTrek.capacity || 25);
    const savedStatus = execTrek.data?.execution_status;
    let status: 'Active' | 'Registration Closed' | 'Completed' | 'Cancelled' = 'Active';
    if (savedStatus === 'Cancelled' || execTrek.data?.is_cancelled || execTrek.is_cancelled) {
      status = 'Cancelled';
    } else if (savedStatus === 'Completed') {
      status = 'Completed';
    } else if (savedStatus === 'Registration Closed' || participantsCount >= capacity) {
      status = 'Registration Closed';
    }

    const cancellationReason = String(
      execTrek.data?.cancellation_reason || execTrek.cancellation_reason || ''
    ).trim();

    return {
      trek: execTrek,
      participants: participantsCount,
      status,
      capacity,
      leadName: leadName || execTrek.leader || '',
      asstNames,
      cancellationReason,
    };
  }, [selectedTrekFilter, bookingTypeFilter, treks, registrations, rowDrafts]);

  const handleAdminSubmitRegistration = async (formData: BookingFormData) => {
    const targetTrek =
      treks.find(
        (t) =>
          t.id === formData.trek_id ||
          t.hike_number === formData.trek_id ||
          (t.name && formData.trek_name && t.name.toLowerCase() === formData.trek_name.toLowerCase())
      ) ||
      treks.find((t) => t.id === selectedTrekFilter || t.hike_number === selectedTrekFilter) ||
      treks[0];

    const resolvedTrekDate = formData.trek_date || targetTrek?.date || '';
    const resolvedTrekName = targetTrek?.name || formData.trek_name || 'Himalayan Trek';
    const resolvedHikeNumber =
      targetTrek?.hike_number && targetTrek.hike_number.toUpperCase() !== 'TBD'
        ? targetTrek.hike_number
        : targetTrek?.id || 'TBD';
    const trekWithDateLabel = resolvedTrekDate
      ? `${resolvedTrekName} (${resolvedTrekDate})`
      : resolvedTrekName;
    const totalNewPeople = 1 + (Array.isArray(formData.team_members) ? formData.team_members.length : 0);

    const groupRemarks =
      formData.team_members && formData.team_members.length > 0
        ? `${trekWithDateLabel} • Admin manual entry: Primary contact with ${formData.team_members.length} companion(s): ${formData.team_members.map((m) => m.full_name).join(', ')}`
        : `${trekWithDateLabel} • Admin manual entry: Solo participant`;

    const resolvedLeadGuide = String(
      targetTrek?.leader || targetTrek?.team_leader || targetTrek?.data?.teamLeader || ''
    ).trim();
    const resolvedAssistantGuides: string[] = (() => {
      const rawArr = Array.isArray(targetTrek?.assistant_guides)
        ? targetTrek.assistant_guides
        : Array.isArray(targetTrek?.data?.assistantGuides)
        ? targetTrek.data.assistantGuides
        : null;
      if (rawArr) {
        return Array.from(new Set(rawArr.map((s: any) => String(s || '').trim()).filter(Boolean)));
      }
      const rawStr = String(targetTrek?.assistant_guide || targetTrek?.data?.assistantGuide || '').trim();
      if (!rawStr) return [];
      return Array.from(new Set(rawStr.split(',').map((s) => s.trim()).filter(Boolean)));
    })();

    const primaryPayload = {
      trek_id: targetTrek?.id || formData.trek_id,
      hike_number: resolvedHikeNumber,
      trek_name: resolvedTrekName,
      trek_date: resolvedTrekDate,
      date: resolvedTrekDate,
      full_name: formData.full_name,
      pax: totalNewPeople,
      phone: formData.phone,
      whatsapp: formData.whatsapp || formData.phone,
      email_address: formData.email,
      emergency_backup_contact: formData.emergency_contact || '',
      profession: formData.profession || '',
      part_of_group: formData.is_group || (formData.team_members && formData.team_members.length > 0 ? 'Group' : 'Solo'),
      age_group: formData.age_group,
      gender: formData.gender,
      guide_mode: formData.guide_preference || 'Guided',
      transport_mode: formData.transport_preference || 'Bus',
      due: targetTrek?.price ? `NPR ${targetTrek.price}` : '',
      paid: '',
      agreement: formData.agree_rules || 'Yes',
      suggestions: formData.suggestions || '',
      person_remarks: groupRemarks,
      updates: '',
      pickup_point: '',
      list_name: trekWithDateLabel,
      fitness: targetTrek?.fitness_level || '',
      medical_condition: formData.has_medical === 'Yes' ? (formData.specify_medical || 'Yes') : 'No',
      recent_hikes: formData.recent_hikes || '',
      distance: targetTrek?.distance || '',
      difficulty: targetTrek?.difficulty || '',
      season: targetTrek?.season || '',
      type_of_trail: targetTrek?.type_of_trail || '',
      lead_guide: resolvedLeadGuide,
      assistant_guides: resolvedAssistantGuides,
      source: 'admin_manual',
      status: 'Confirmed',
    };

    try {
      await apiFetch('/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(primaryPayload),
      });

      // Submit companions if any
      if (formData.team_members && formData.team_members.length > 0) {
        for (const tm of formData.team_members) {
          if (tm.full_name) {
            const companionPayload = {
              trek_id: targetTrek?.id || formData.trek_id,
              hike_number: resolvedHikeNumber,
              trek_name: resolvedTrekName,
              trek_date: resolvedTrekDate,
              date: resolvedTrekDate,
              full_name: tm.full_name,
              pax: 1,
              phone: tm.phone || '',
              whatsapp: tm.phone || '',
              email_address: formData.email,
              emergency_backup_contact: formData.phone,
              profession: '',
              part_of_group: 'Group',
              age_group: tm.age_group || '20-30',
              gender: tm.gender || 'Female',
              guide_mode: formData.guide_preference || 'Guided',
              transport_mode: formData.transport_preference || 'Bus',
              due: '',
              paid: '',
              agreement: 'Yes',
              suggestions: '',
              person_remarks: `${trekWithDateLabel} • Admin manual entry: Companion of ${formData.full_name}`,
              updates: '',
              pickup_point: '',
              list_name: trekWithDateLabel,
              fitness: targetTrek?.fitness_level || '',
              medical_condition: 'No',
              recent_hikes: '',
              distance: targetTrek?.distance || '',
              difficulty: targetTrek?.difficulty || '',
              season: targetTrek?.season || '',
              type_of_trail: targetTrek?.type_of_trail || '',
              lead_guide: resolvedLeadGuide,
              assistant_guides: resolvedAssistantGuides,
              source: 'admin_manual',
              status: 'Confirmed',
            };
            await apiFetch('/registrations', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(companionPayload),
            }).catch(() => {});
          }
        }
      }

      await onRefresh();
    } catch (err: any) {
      console.error('Failed to save manual admin registration:', err);
      throw err;
    }
  };

  const getDuplicateNamePhoneKey = (reg: AdminRegistration): string => {
    const cleanName = (reg.full_name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const rawDigits = (reg.phone || reg.whatsapp || (reg as any).whatsapp_number || '').replace(/[^0-9]/g, '');
    const cleanPhone = rawDigits.length >= 10 ? rawDigits.slice(-10) : rawDigits;
    if (!cleanName || !cleanPhone) return '';

    const isPriv = reg.hike_number === 'PRIVATE' || reg.trek_name?.toLowerCase().includes('private');
    const matched = !isPriv ? treks.find((t) => doesRegistrationMatchTrek(reg, t)) : undefined;
    const hDigits = extractHikeNumber(
      matched?.hike_number && matched.hike_number !== 'TBD' ? matched.hike_number : reg.hike_number
    );
    const eventKey = isPriv
      ? `private:${normStr(reg.trek_name)}`
      : hDigits
      ? `hike:${hDigits}`
      : matched?.id
      ? `trek:${matched.id}`
      : `name:${normStr(reg.trek_name)}`;

    return `${eventKey}|${cleanName}|${cleanPhone}`;
  };

  const duplicateNamePhoneKeys = useMemo(() => {
    const counts = new Map<string, number>();
    registrations.forEach((r) => {
      const st = String(rowDrafts[r.id]?.status ?? r.status ?? 'Confirmed').toLowerCase().trim();
      if (st.includes('cancel') || st === 'waitlisted' || st === 'duplicate' || st === 'double registration') {
        return;
      }
      const key = getDuplicateNamePhoneKey(r);
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    });
    const dups = new Set<string>();
    counts.forEach((count, key) => {
      if (count > 1) dups.add(key);
    });
    return dups;
  }, [registrations, treks, rowDrafts]);

  const defaultPaxDisplayMap = useMemo(
    () => buildDefaultPaxDisplayMap(registrations, treks),
    [registrations, treks]
  );

  const getDefaultPaxDisplay = (reg: AdminRegistration): string | number => {
    if (defaultPaxDisplayMap.has(reg.id)) {
      return defaultPaxDisplayMap.get(reg.id)!;
    }
    return reg.paxCount !== undefined ? reg.paxCount : (reg as any).pax ?? 1;
  };

  // Private vs Public counts
  const privateCount = registrations.filter(
    (r) => r.hike_number === 'PRIVATE' || r.trek_name?.toLowerCase().includes('private')
  ).length;
  const publicCount = registrations.length - privateCount;

  // Filter logic
  const filteredRegistrations = registrations.filter((reg) => {
    const isPrivate = reg.hike_number === 'PRIVATE' || reg.trek_name?.toLowerCase().includes('private');

    // Filter by category type
    if (bookingTypeFilter === 'public' && isPrivate) return false;
    if (bookingTypeFilter === 'private' && !isPrivate) return false;

    const q = searchTerm.toLowerCase().trim();
    const matchesSearch =
      !q ||
      reg.full_name?.toLowerCase().includes(q) ||
      reg.email?.toLowerCase().includes(q) ||
      reg.phone?.includes(q) ||
      reg.trek_name?.toLowerCase().includes(q) ||
      reg.hike_number?.toLowerCase().includes(q) ||
      reg.person_remarks?.toLowerCase().includes(q);

    const selectedTrekObj =
      selectedTrekFilter !== 'all' && selectedTrekFilter !== 'PRIVATE'
        ? treks.find(
            (t) =>
              t.id === selectedTrekFilter ||
              (t.hike_number && t.hike_number !== 'TBD' && t.hike_number === selectedTrekFilter)
          )
        : undefined;

    const matchesTrek =
      (selectedTrekFilter === 'all' && (bookingTypeFilter === 'private' || isRegistrationInRecentOrUpcoming(reg))) ||
      (selectedTrekFilter === 'PRIVATE' && isPrivate) ||
      (selectedTrekFilter !== 'all' && selectedTrekFilter !== 'PRIVATE' && (selectedTrekObj
        ? doesRegistrationMatchTrek(reg, selectedTrekObj)
        : (reg.trek_id === selectedTrekFilter || (reg.hike_number && reg.hike_number !== 'TBD' && reg.hike_number === selectedTrekFilter))));

    const regStatus = reg.status || 'Confirmed';
    const regStatusLower = regStatus.toLowerCase();
    const filterLower = statusFilter.toLowerCase();
    const matchesStatus =
      statusFilter === 'all' ||
      (filterLower === 'cancelled'
        ? regStatusLower.includes('cancelled')
        : (filterLower === 'duplicate' || filterLower === 'double registration' || filterLower === 'pending')
        ? (regStatusLower === 'duplicate' || regStatusLower === 'double registration' || regStatusLower === 'pending')
        : regStatusLower === filterLower);

    const draft = rowDrafts[reg.id];
    const curPayment = draft?.payment_status !== undefined ? draft.payment_status : (reg.payment_status || 'Unpaid');
    const curPaymentLower = String(curPayment).toLowerCase().trim();
    const payFilterLower = paymentStatusFilter.toLowerCase().trim();
    const matchesPayment =
      paymentStatusFilter === 'all' || curPaymentLower === payFilterLower;

    return matchesSearch && matchesTrek && matchesStatus && matchesPayment;
  });

  const leaderboardPhoneMap = useMemo(
    () => buildLeaderboardHikerLookup(leaderboardHikers),
    [leaderboardHikers]
  );

  const hikerPastHikesMap = useMemo(() => {
    const map = new Map<string, Set<string>>();
    registrations.forEach((r) => {
      const st = String(r.status || (r as any).registration_status || '').trim().toLowerCase();
      if (st.includes('duplicate') || st.includes('double') || st.includes('cancel') || st === 'waitlisted') return;
      const rawPh = r.phone || r.whatsapp || (r as any).whatsapp_number || '';
      const phKey = cleanPhoneDigits(rawPh).length >= 7 ? normalizePhoneLast10(rawPh) : '';
      const nameKey = (r.full_name || '').toLowerCase().trim();
      const eventKey = getRegistrationEventKey(r);
      if (!eventKey) return;
      if (phKey) {
        const existing = map.get(phKey);
        if (existing) existing.add(eventKey);
        else map.set(phKey, new Set([eventKey]));
      }
      if (nameKey) {
        const nKey = `name:${nameKey}`;
        const existing = map.get(nKey);
        if (existing) existing.add(eventKey);
        else map.set(nKey, new Set([eventKey]));
      }
    });
    return map;
  }, [registrations]);

  const getHikerPastCount = React.useCallback(
    (phone: string, name: string): number =>
      resolveHikerTotalHikesCount(phone, name, leaderboardPhoneMap, leaderboardHikers, hikerPastHikesMap),
    [leaderboardPhoneMap, leaderboardHikers, hikerPastHikesMap]
  );

  // Sort registrations according to active column sort
  const sortedRegistrations = useMemo(() => {
    if (!sortField) return filteredRegistrations;

    return [...filteredRegistrations].sort((a, b) => {
      const draftA = rowDrafts[a.id] || {};
      const draftB = rowDrafts[b.id] || {};

      let valA: any = '';
      let valB: any = '';

      if (sortField === 'participant') {
        valA = (a.full_name || '').toLowerCase();
        valB = (b.full_name || '').toLowerCase();
      } else if (sortField === 'phone_call') {
        const boolA = draftA.phone_call !== undefined ? Boolean(draftA.phone_call) : Boolean(a.phone_call);
        const boolB = draftB.phone_call !== undefined ? Boolean(draftB.phone_call) : Boolean(b.phone_call);
        valA = boolA ? 1 : 0;
        valB = boolB ? 1 : 0;
      } else if (sortField === 'whatsapp_group') {
        const boolA = draftA.whatsapp_group !== undefined ? Boolean(draftA.whatsapp_group) : Boolean(a.whatsapp_group);
        const boolB = draftB.whatsapp_group !== undefined ? Boolean(draftB.whatsapp_group) : Boolean(b.whatsapp_group);
        valA = boolA ? 1 : 0;
        valB = boolB ? 1 : 0;
      } else if (sortField === 'pax') {
        valA = draftA.paxCount !== undefined ? draftA.paxCount : getDefaultPaxDisplay(a);
        valB = draftB.paxCount !== undefined ? draftB.paxCount : getDefaultPaxDisplay(b);
      } else if (sortField === 'status') {
        valA = String(draftA.status ?? a.status ?? 'Confirmed').toLowerCase();
        valB = String(draftB.status ?? b.status ?? 'Confirmed').toLowerCase();
      } else if (sortField === 'payment_status') {
        valA = String(draftA.payment_status ?? a.payment_status ?? 'Unpaid').toLowerCase();
        valB = String(draftB.payment_status ?? b.payment_status ?? 'Unpaid').toLowerCase();
      } else if (sortField === 'paid_amount') {
        valA = Number(draftA.paid_amount !== undefined ? draftA.paid_amount : (a.paid_amount ?? 0));
        valB = Number(draftB.paid_amount !== undefined ? draftB.paid_amount : (b.paid_amount ?? 0));
        if (isNaN(valA)) valA = 0;
        if (isNaN(valB)) valB = 0;
      } else if (sortField === 'due_amount') {
        valA = Number(draftA.due_amount !== undefined ? draftA.due_amount : (a.due_amount ?? 0));
        valB = Number(draftB.due_amount !== undefined ? draftB.due_amount : (b.due_amount ?? 0));
        if (isNaN(valA)) valA = 0;
        if (isNaN(valB)) valB = 0;
      } else if (sortField === 'pickup_point') {
        valA = String(draftA.pickup_point !== undefined ? draftA.pickup_point : (a.pickup_point ?? '')).toLowerCase();
        valB = String(draftB.pickup_point !== undefined ? draftB.pickup_point : (b.pickup_point ?? '')).toLowerCase();
      } else if (sortField === 'phone') {
        valA = (a.phone || a.whatsapp || '').toLowerCase();
        valB = (b.phone || b.whatsapp || '').toLowerCase();
      } else if (sortField === 'age_group') {
        valA = (a.age_group || '').toLowerCase();
        valB = (b.age_group || '').toLowerCase();
      } else if (sortField === 'gender') {
        valA = (a.gender || '').toLowerCase();
        valB = (b.gender || '').toLowerCase();
      } else if (sortField === 'total_hikes') {
        valA = getHikerPastCount(a.phone || a.whatsapp || (a as any).whatsapp_number || '', a.full_name);
        valB = getHikerPastCount(b.phone || b.whatsapp || (b as any).whatsapp_number || '', b.full_name);
      }

      if (typeof valA === 'number' && typeof valB === 'number') {
        return sortOrder === 'asc' ? valA - valB : valB - valA;
      }

      const cmp = String(valA).localeCompare(String(valB));
      return sortOrder === 'asc' ? cmp : -cmp;
    });
  }, [filteredRegistrations, sortField, sortOrder, rowDrafts, getHikerPastCount]);

  type RosterRow = AdminRegistration & {
    _guideRole?: 'leader' | 'assistant';
    _isSyntheticGuide?: boolean;
  };

  const activeGuideNamesForLookup = useMemo(() => {
    const names = new Set<string>();
    if (selectedTrekFilter !== 'all' && selectedTrekFilter !== 'PRIVATE' && bookingTypeFilter !== 'private') {
      const selectedTrekObj = treks.find(
        (t) =>
          t.id === selectedTrekFilter ||
          (t.hike_number && t.hike_number !== 'TBD' && t.hike_number === selectedTrekFilter)
      );
      const { leadName, asstNames } = resolveTrekGuides(selectedTrekObj, sortedRegistrations);
      if (leadName) names.add(leadName);
      asstNames.forEach((a) => names.add(a));
    }
    sortedRegistrations.forEach((r) => {
      if (r.lead_guide) names.add(r.lead_guide);
      if (Array.isArray(r.assistant_guides)) {
        r.assistant_guides.forEach((a) => a && names.add(a));
      }
    });
    return Array.from(names);
  }, [selectedTrekFilter, bookingTypeFilter, treks, sortedRegistrations]);

  const resolvedGuideProfiles = useResolvedGuideProfiles(activeGuideNamesForLookup, registrations);

  const displayRegistrations: RosterRow[] = useMemo(() => {
    const applyProfileFallback = (row: RosterRow, guideName: string): RosterRow => {
      const profile = resolvedGuideProfiles.get(normalizeGuideCompare(guideName));
      if (!profile) return row;
      return {
        ...row,
        phone: row.phone || profile.phone || '',
        whatsapp: row.whatsapp || profile.whatsapp || profile.phone || '',
        email: row.email || profile.email || '',
        gender: row.gender || profile.gender || '',
        age_group: row.age_group || profile.age_group || '',
      };
    };

    const flaggedRows: RosterRow[] = sortedRegistrations.map((reg) => {
      const isPriv = reg.hike_number === 'PRIVATE' || reg.trek_name?.toLowerCase().includes('private');
      const mTrek = !isPriv ? treks.find((t) => doesRegistrationMatchTrek(reg, t)) : undefined;
      const { leadName, asstNames } = resolveTrekGuides(mTrek, [reg]);
      const regNameKey = normalizeGuideCompare(reg.full_name);
      if (regNameKey && leadName && regNameKey === normalizeGuideCompare(leadName)) {
        return applyProfileFallback({ ...reg, _guideRole: 'leader' }, reg.full_name);
      }
      if (regNameKey && asstNames.some((a) => normalizeGuideCompare(a) === regNameKey)) {
        return applyProfileFallback({ ...reg, _guideRole: 'assistant' }, reg.full_name);
      }
      return reg;
    });

    if (selectedTrekFilter === 'all' || selectedTrekFilter === 'PRIVATE' || bookingTypeFilter === 'private') {
      return flaggedRows;
    }

    const statusLower = statusFilter.toLowerCase();
    const allowGuideByStatus = statusFilter === 'all' || statusLower === 'confirmed';
    const allowGuideByPayment = paymentStatusFilter === 'all';
    if (!allowGuideByStatus || !allowGuideByPayment) {
      return flaggedRows;
    }

    const selectedTrekObj = treks.find(
      (t) =>
        t.id === selectedTrekFilter ||
        (t.hike_number && t.hike_number !== 'TBD' && t.hike_number === selectedTrekFilter)
    );
    const { leadName, asstNames } = resolveTrekGuides(selectedTrekObj, sortedRegistrations);
    if (!leadName && asstNames.length === 0) {
      return flaggedRows;
    }

    const sampleReg = sortedRegistrations[0];
    const existingNames = new Set(flaggedRows.map((r) => normalizeGuideCompare(r.full_name)).filter(Boolean));
    const q = searchTerm.toLowerCase().trim();
    const trekId = selectedTrekObj?.id || sampleReg?.trek_id || selectedTrekFilter;
    const hikeNumber =
      (selectedTrekObj?.hike_number && selectedTrekObj.hike_number !== 'TBD'
        ? selectedTrekObj.hike_number
        : sampleReg?.hike_number) || '';
    const trekName = selectedTrekObj?.name || sampleReg?.trek_name || 'Himalayan Trek';
    const trekDate = selectedTrekObj?.date || sampleReg?.trek_date || '';

    const guideRows: RosterRow[] = [];
    const buildGuideRow = (name: string, role: 'leader' | 'assistant', idx: number): RosterRow => {
      const profile = resolvedGuideProfiles.get(normalizeGuideCompare(name));
      return {
        id: `__guide_${role}_${hikeNumber || trekId}_${idx}`,
        trek_id: trekId,
        hike_number: hikeNumber,
        trek_name: trekName,
        trek_date: trekDate,
        full_name: name,
        phone: profile?.phone || '',
        whatsapp: profile?.whatsapp || profile?.phone || '',
        email: profile?.email || '',
        gender: profile?.gender || '',
        age_group: profile?.age_group || '',
        paxCount: 1,
        status: 'Confirmed',
        payment_status: 'Fully Paid',
        paid_amount: 0,
        due_amount: 0,
        _guideRole: role,
        _isSyntheticGuide: true,
      };
    };

    if (leadName && !existingNames.has(normalizeGuideCompare(leadName))) {
      if (!q || leadName.toLowerCase().includes(q) || trekName.toLowerCase().includes(q) || hikeNumber.toLowerCase().includes(q)) {
        guideRows.push(buildGuideRow(leadName, 'leader', 0));
      }
    }

    asstNames.forEach((asstName, idx) => {
      if (!existingNames.has(normalizeGuideCompare(asstName))) {
        if (!q || asstName.toLowerCase().includes(q) || trekName.toLowerCase().includes(q) || hikeNumber.toLowerCase().includes(q)) {
          guideRows.push(buildGuideRow(asstName, 'assistant', idx + 1));
        }
      }
    });

    return [...guideRows, ...flaggedRows];
  }, [sortedRegistrations, treks, selectedTrekFilter, bookingTypeFilter, statusFilter, paymentStatusFilter, searchTerm, resolvedGuideProfiles]);

  const syntheticGuideCount = useMemo(
    () => displayRegistrations.filter((r) => r._isSyntheticGuide).length,
    [displayRegistrations]
  );

  // Calculate totals
  const totalPax = filteredRegistrations.length + syntheticGuideCount;

  const confirmedCount =
    filteredRegistrations.filter((r) => (r.status || 'Confirmed') === 'Confirmed').length +
    syntheticGuideCount;

  // Status counts across current search/trek selection
  const statusCounts = useMemo(() => {
    let confirmed = 0;
    let doubleRegistration = 0;
    let waitlisted = 0;
    let cancelled = 0;

    const selectedTrekObj =
      selectedTrekFilter !== 'all' && selectedTrekFilter !== 'PRIVATE'
        ? treks.find(
            (t) =>
              t.id === selectedTrekFilter ||
              (t.hike_number && t.hike_number !== 'TBD' && t.hike_number === selectedTrekFilter)
          )
        : undefined;

    const q = searchTerm.toLowerCase().trim();

    registrations.forEach((reg) => {
      const isPrivate = reg.hike_number === 'PRIVATE' || reg.trek_name?.toLowerCase().includes('private');
      if (bookingTypeFilter === 'public' && isPrivate) return;
      if (bookingTypeFilter === 'private' && !isPrivate) return;

      const matchesSearch =
        !q ||
        reg.full_name?.toLowerCase().includes(q) ||
        reg.phone?.toLowerCase().includes(q) ||
        reg.whatsapp?.toLowerCase().includes(q) ||
        reg.hike_number?.toLowerCase().includes(q) ||
        reg.trek_name?.toLowerCase().includes(q);

      const matchesTrek =
        (selectedTrekFilter === 'all' && (bookingTypeFilter === 'private' || isRegistrationInRecentOrUpcoming(reg))) ||
        (selectedTrekFilter === 'PRIVATE' && isPrivate) ||
        (selectedTrekFilter !== 'all' && selectedTrekFilter !== 'PRIVATE' && (selectedTrekObj
          ? doesRegistrationMatchTrek(reg, selectedTrekObj)
          : (reg.trek_id === selectedTrekFilter || (reg.hike_number && reg.hike_number !== 'TBD' && reg.hike_number === selectedTrekFilter))));

      if (!matchesSearch || !matchesTrek) return;

      const st = String(reg.status || 'Confirmed').toLowerCase();
      if (st === 'confirmed') confirmed++;
      else if (st === 'duplicate' || st === 'double registration' || st === 'pending') doubleRegistration++;
      else if (st === 'waitlisted') waitlisted++;
      else if (st.includes('cancel')) cancelled++;
    });

    if (selectedTrekFilter !== 'all' && selectedTrekFilter !== 'PRIVATE' && bookingTypeFilter !== 'private') {
      const matchedForTrek = registrations.filter((reg) =>
        selectedTrekObj
          ? doesRegistrationMatchTrek(reg, selectedTrekObj)
          : (reg.trek_id === selectedTrekFilter || (reg.hike_number && reg.hike_number !== 'TBD' && reg.hike_number === selectedTrekFilter))
      );
      const { leadName, asstNames } = resolveTrekGuides(selectedTrekObj, matchedForTrek);
      const existingNames = new Set(matchedForTrek.map((r) => normalizeGuideCompare(r.full_name)).filter(Boolean));
      const tName = selectedTrekObj?.name || matchedForTrek[0]?.trek_name || '';
      const hNum = selectedTrekObj?.hike_number || matchedForTrek[0]?.hike_number || '';
      if (leadName && !existingNames.has(normalizeGuideCompare(leadName))) {
        if (!q || leadName.toLowerCase().includes(q) || tName.toLowerCase().includes(q) || hNum.toLowerCase().includes(q)) {
          confirmed++;
        }
      }
      asstNames.forEach((asstName) => {
        if (!existingNames.has(normalizeGuideCompare(asstName))) {
          if (!q || asstName.toLowerCase().includes(q) || tName.toLowerCase().includes(q) || hNum.toLowerCase().includes(q)) {
            confirmed++;
          }
        }
      });
    }

    return { confirmed, doubleRegistration, pending: doubleRegistration, waitlisted, cancelled };
  }, [registrations, selectedTrekFilter, bookingTypeFilter, searchTerm, treks]);

  // Payment status counts across current search/trek selection
  const paymentCounts = useMemo(() => {
    let unpaid = 0;
    let depositPaid = 0;
    let fullyPaid = 0;
    let refunded = 0;

    const selectedTrekObj =
      selectedTrekFilter !== 'all' && selectedTrekFilter !== 'PRIVATE'
        ? treks.find(
            (t) =>
              t.id === selectedTrekFilter ||
              (t.hike_number && t.hike_number !== 'TBD' && t.hike_number === selectedTrekFilter)
          )
        : undefined;

    const q = searchTerm.toLowerCase().trim();

    registrations.forEach((reg) => {
      const isPrivate = reg.hike_number === 'PRIVATE' || reg.trek_name?.toLowerCase().includes('private');
      if (bookingTypeFilter === 'public' && isPrivate) return;
      if (bookingTypeFilter === 'private' && !isPrivate) return;

      const matchesSearch =
        !q ||
        reg.full_name?.toLowerCase().includes(q) ||
        reg.phone?.toLowerCase().includes(q) ||
        reg.whatsapp?.toLowerCase().includes(q) ||
        reg.hike_number?.toLowerCase().includes(q) ||
        reg.trek_name?.toLowerCase().includes(q);

      const matchesTrek =
        (selectedTrekFilter === 'all' && (bookingTypeFilter === 'private' || isRegistrationInRecentOrUpcoming(reg))) ||
        (selectedTrekFilter === 'PRIVATE' && isPrivate) ||
        (selectedTrekFilter !== 'all' && selectedTrekFilter !== 'PRIVATE' && (selectedTrekObj
          ? doesRegistrationMatchTrek(reg, selectedTrekObj)
          : (reg.trek_id === selectedTrekFilter || (reg.hike_number && reg.hike_number !== 'TBD' && reg.hike_number === selectedTrekFilter))));

      if (!matchesSearch || !matchesTrek) return;

      const draft = rowDrafts[reg.id];
      const curPayment = String(draft?.payment_status !== undefined ? draft.payment_status : (reg.payment_status || 'Unpaid')).toLowerCase().trim();
      if (curPayment === 'unpaid') unpaid++;
      else if (curPayment === 'deposit paid') depositPaid++;
      else if (curPayment === 'fully paid') fullyPaid++;
      else if (curPayment === 'refunded') refunded++;
    });

    return { unpaid, depositPaid, fullyPaid, refunded };
  }, [registrations, selectedTrekFilter, bookingTypeFilter, searchTerm, treks, rowDrafts]);
  const totalPaidCash = filteredRegistrations.reduce((acc, r) => {
    const draftPaid = rowDrafts[r.id]?.paid_amount;
    const val = draftPaid !== undefined ? Number(draftPaid) : Number(r.paid_amount || 0);
    return acc + (isNaN(val) ? 0 : val);
  }, 0);

  const totalDueBalance = filteredRegistrations.reduce((acc, r) => {
    const draftDue = rowDrafts[r.id]?.due_amount;
    const val = draftDue !== undefined ? Number(draftDue) : Number(r.due_amount || 0);
    return acc + (isNaN(val) ? 0 : val);
  }, 0);

  const handleCopyWhatsAppNumbers = () => {
    const numbers = filteredRegistrations
      .map((r) => r.whatsapp || r.phone)
      .filter(Boolean)
      .map((num) => num.replace(/[^0-9+]/g, ''));

    const uniqueNumbers = Array.from(new Set(numbers));
    if (uniqueNumbers.length === 0) return;

    navigator.clipboard.writeText(uniqueNumbers.join(', '));
    setCopiedWhatsApp(true);
    setTimeout(() => setCopiedWhatsApp(false), 3000);
  };

  const handleRowChange = (id: string, field: keyof AdminRegistration, value: any) => {
    setRowDrafts((prev) => ({
      ...prev,
      [id]: {
        ...prev[id],
        [field]: value,
      },
    }));
  };

  const handleSaveRow = async (reg: AdminRegistration) => {
    const draft = rowDrafts[reg.id];
    const hasManualPaxEdit = draft?.paxCount !== undefined;
    const rawPax = hasManualPaxEdit ? draft.paxCount : (reg.paxCount ?? (reg as any).pax ?? 1);
    const resolvedPax = rawPax; // Allow both number and string
    const updates: Partial<AdminRegistration> = {
      paxCount: resolvedPax,
      ...(hasManualPaxEdit ? { pax_manual_override: true } : {}),
      phone_call: draft?.phone_call !== undefined ? Boolean(draft.phone_call) : Boolean(reg.phone_call),
      whatsapp_group: draft?.whatsapp_group !== undefined ? Boolean(draft.whatsapp_group) : Boolean(reg.whatsapp_group),
      status: draft?.status !== undefined ? draft.status : reg.status || 'Confirmed',
      payment_status: draft?.payment_status !== undefined ? draft.payment_status : reg.payment_status || 'Unpaid',
      paid_amount: draft?.paid_amount !== undefined ? Number(draft.paid_amount || 0) : Number(reg.paid_amount || 0),
      due_amount: draft?.due_amount !== undefined ? Number(draft.due_amount || 0) : Number(reg.due_amount || 0),
      admin_notes: draft?.admin_notes !== undefined ? draft.admin_notes : reg.admin_notes || '',
      pickup_point: draft?.pickup_point !== undefined ? draft.pickup_point : reg.pickup_point || '',
    };

    setSavingRowIds((prev) => ({ ...prev, [reg.id]: true }));
    try {
      await onUpdateRegistration(reg.id, updates);
      setRowDrafts((prev) => {
        const next = { ...prev };
        delete next[reg.id];
        return next;
      });
      setJustSavedRowIds((prev) => ({ ...prev, [reg.id]: true }));
      setTimeout(() => {
        setJustSavedRowIds((prev) => ({ ...prev, [reg.id]: false }));
      }, 2500);
    } catch (err: any) {
      console.error('Failed to save row changes:', err);
      setToastMessage(err?.message || 'Failed to save changes. Please check your connection and try again.');
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setSavingRowIds((prev) => ({ ...prev, [reg.id]: false }));
    }
  };

  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const pendingDraftCount = Object.keys(rowDrafts).length;

  const handleSaveAllRows = async () => {
    const draftEntries = Object.entries(rowDrafts);
    if (draftEntries.length === 0) return;

    setIsBulkSaving(true);
    try {
      await Promise.all(
        draftEntries.map(async ([regId, draft]) => {
          const reg = registrations.find((r) => r.id === regId);
          const hasManualPaxEdit = draft?.paxCount !== undefined;
          const rawPax = hasManualPaxEdit ? draft.paxCount : (reg?.paxCount ?? (reg as any)?.pax ?? 1);
          const updates: Partial<AdminRegistration> = {
            paxCount: rawPax,
            ...(hasManualPaxEdit ? { pax_manual_override: true } : {}),
            phone_call: draft?.phone_call !== undefined ? Boolean(draft.phone_call) : Boolean(reg?.phone_call),
            whatsapp_group: draft?.whatsapp_group !== undefined ? Boolean(draft.whatsapp_group) : Boolean(reg?.whatsapp_group),
            status: draft?.status !== undefined ? draft.status : reg?.status || 'Confirmed',
            payment_status: draft?.payment_status !== undefined ? draft.payment_status : reg?.payment_status || 'Unpaid',
            paid_amount: draft?.paid_amount !== undefined ? Number(draft.paid_amount || 0) : Number(reg?.paid_amount || 0),
            due_amount: draft?.due_amount !== undefined ? Number(draft.due_amount || 0) : Number(reg?.due_amount || 0),
            admin_notes: draft?.admin_notes !== undefined ? draft.admin_notes : reg?.admin_notes || '',
            pickup_point: draft?.pickup_point !== undefined ? draft.pickup_point : reg?.pickup_point || '',
          };
          await onUpdateRegistration(regId, updates);
        })
      );

      const savedCount = draftEntries.length;
      setRowDrafts({});
      setToastMessage(`Successfully saved changes for ${savedCount} participant(s)!`);
      setTimeout(() => setToastMessage(null), 4000);
      onRefresh();
    } catch (err: any) {
      console.error('Failed to save bulk row edits:', err);
      setToastMessage(err?.message || 'Failed to save some changes. Please try again.');
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setIsBulkSaving(false);
    }
  };

  const handleDiscardAllRows = () => {
    setRowDrafts({});
  };

  const handleDeleteConfirm = async (id: string) => {
    setDeletingId(id);
    try {
      await onDeleteRegistration(id);
    } catch (err) {
      console.error('Failed to delete registration:', err);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="w-full space-y-6">
      {/* Top Banner & Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white px-3.5 py-2.5 rounded-2xl border border-[#E5E1DB] shadow-2xs">
          <div className="flex items-center justify-between text-[#8B8680] text-xs font-semibold mb-1">
            <span className="truncate">Total Applications</span>
            <Users className="w-4 h-4 text-[#E08828] shrink-0" />
          </div>
          <div className="flex items-baseline justify-between gap-2 min-w-0">
            <div className="text-xl font-black text-[#1F1F1F] shrink-0">{registrations.length}</div>
            <div className="text-[11px] text-[#8B8680] truncate">
              {publicCount} public • <span className="font-bold text-purple-700">{privateCount} private</span>
            </div>
          </div>
        </div>

        <div className="bg-white px-3.5 py-2.5 rounded-2xl border border-[#E5E1DB] shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-emerald-700 mb-1">
            <span className="truncate">Total Paid Cash</span>
            <DollarSign className="w-4 h-4 text-emerald-600 shrink-0" />
          </div>
          <div className="flex items-baseline justify-between gap-2 min-w-0">
            <div className="text-xl font-black text-emerald-950 shrink-0">NPR {totalPaidCash.toLocaleString()}</div>
            <div className="text-[11px] text-emerald-700 truncate">Collected from hikers</div>
          </div>
        </div>

        <div className="bg-white px-3.5 py-2.5 rounded-2xl border border-[#E5E1DB] shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-amber-700 mb-1">
            <span className="truncate">Total Due Balance</span>
            <CreditCard className="w-4 h-4 text-amber-500 shrink-0" />
          </div>
          <div className="flex items-baseline justify-between gap-2 min-w-0">
            <div className="text-xl font-black text-amber-950 shrink-0">NPR {totalDueBalance.toLocaleString()}</div>
            <div className="text-[11px] text-amber-700 truncate">Pending collection</div>
          </div>
        </div>

        <div className="bg-white px-3.5 py-2.5 rounded-2xl border border-purple-200 bg-linear-to-br from-purple-50/40 to-white shadow-2xs">
          <div className="flex items-center justify-between text-xs font-semibold text-purple-800 mb-1">
            <span className="truncate">Private Requests</span>
            <Sparkles className="w-4 h-4 text-purple-600 shrink-0" />
          </div>
          <div className="flex items-baseline justify-between gap-2 min-w-0">
            <div className="text-xl font-black text-purple-950 shrink-0">{privateCount}</div>
            <div className="text-[11px] text-purple-700 truncate">Custom bespoke treks</div>
          </div>
        </div>
      </div>

      {/* Control Panel: Category Tabs, Search, Trek Filter, Status Filter & WhatsApp Action */}
      <div className="bg-white p-2.5 sm:p-3 rounded-2xl border border-[#E5E1DB] shadow-2xs space-y-2">
        {/* Category Tabs Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F0EBE5] pb-2">
          <div className="flex items-center gap-1 p-0.5 bg-[#F5EFE8] rounded-xl border border-[#E5E1DB]">
            <button
              type="button"
              onClick={() => {
                setBookingTypeFilter('all');
                if (selectedTrekFilter === 'PRIVATE') setSelectedTrekFilter('all');
              }}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                bookingTypeFilter === 'all'
                  ? 'bg-white text-[#1F1F1F] shadow-2xs'
                  : 'text-[#8B8680] hover:text-[#1F1F1F]'
              }`}
            >
              All Bookings ({registrations.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setBookingTypeFilter('public');
                if (selectedTrekFilter === 'PRIVATE') setSelectedTrekFilter('all');
              }}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                bookingTypeFilter === 'public'
                  ? 'bg-white text-[#E08828] shadow-2xs'
                  : 'text-[#8B8680] hover:text-[#1F1F1F]'
              }`}
            >
              Public Expeditions ({publicCount})
            </button>
            <button
              type="button"
              onClick={() => {
                setBookingTypeFilter('private');
              }}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                bookingTypeFilter === 'private'
                  ? 'bg-purple-700 text-white shadow-2xs'
                  : 'text-purple-800 hover:bg-purple-100/50'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Private Trek Requests ({privateCount})</span>
            </button>
          </div>

          <div className="text-[11px] font-semibold text-[#8B8680]">
            Showing <span className="font-extrabold text-[#1F1F1F]">{displayRegistrations.length}</span> record(s)
          </div>
        </div>

        <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2">
          {/* Search Bar */}
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[#8B8680] absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search by hiker name, phone, destination, remarks..."
              className="w-full pl-8.5 pr-3 py-1.5 bg-[#F9F7F5] border border-[#E5E1DB] rounded-xl text-xs font-medium text-[#1F1F1F] placeholder-[#8B8680] focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#7ABA42] focus:border-[#7ABA42] transition-colors"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Trek Selector Filter */}
            <div className="flex items-center gap-1.5 bg-[#F9F7F5] border border-[#E5E1DB] px-2.5 py-1.5 rounded-xl">
              <Filter className="w-3.5 h-3.5 text-[#8B8680]" />
              <select
                value={selectedTrekFilter}
                onChange={(e) => {
                  setSelectedTrekFilter(e.target.value);
                  if (e.target.value === 'PRIVATE') {
                    setBookingTypeFilter('private');
                  }
                }}
                className="bg-transparent text-xs font-bold text-[#1F1F1F] focus:outline-none cursor-pointer max-w-[170px]"
              >
                <option value="all">All Treks & Inquiries</option>
                <option value="PRIVATE">⭐ Private Requests ({privateCount})</option>
                <optgroup label="Public Treks">
                  {treks.map((t) => (
                    <option key={t.id} value={t.id || t.hike_number}>
                      Hike #{t.hike_number || 'TBD'} - {t.name}{t.date ? ` (${t.date})` : ''}
                    </option>
                  ))}
                </optgroup>
              </select>
            </div>

            {/* Status Filter */}
            <div className="flex items-center gap-1.5 bg-[#F9F7F5] border border-[#E5E1DB] px-2.5 py-1.5 rounded-xl">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="bg-transparent text-xs font-bold text-[#1F1F1F] focus:outline-none cursor-pointer"
              >
                <option value="all">All Statuses</option>
                <option value="confirmed">Confirmed</option>
                <option value="pending">Pending</option>
                <option value="waitlisted">Waitlisted</option>
                <option value="cancelled">Cancelled</option>
                <option value="cancelled by user">Cancelled by User</option>
              </select>
            </div>

            {/* Refresh */}
            <button
              onClick={onRefresh}
              className="p-1.5 bg-[#F9F7F5] hover:bg-[#EFEAE4] border border-[#E5E1DB] rounded-xl text-[#5A5551] transition-colors cursor-pointer"
              title="Refresh Roster Data"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#E08828]' : ''}`} />
            </button>

            {/* WhatsApp Roster Broadcast Copy */}
            <button
              onClick={handleCopyWhatsAppNumbers}
              disabled={filteredRegistrations.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[#25D366] hover:bg-[#20bd5a] active:scale-[0.98] text-white rounded-xl text-xs font-bold shadow-xs transition-all cursor-pointer disabled:opacity-50"
            >
              {copiedWhatsApp ? <Check className="w-3.5 h-3.5" /> : <MessageSquare className="w-3.5 h-3.5" />}
              <span>{copiedWhatsApp ? 'Copied WhatsApp List!' : 'Copy WhatsApp Roster'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* ── TOP EVENT CARDS STRIP (UPCOMING + LAST 1 MONTH HIKES) ── */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-bold text-stone-500 uppercase tracking-wider">
            Active &amp; Recent Expeditions (Upcoming + Last 1 Month)
          </h3>
          {selectedTrekFilter !== 'all' && (
            <button
              onClick={() => setSelectedTrekFilter('all')}
              className="text-xs font-bold text-amber-700 hover:underline cursor-pointer"
            >
              Clear Filter
            </button>
          )}
        </div>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(125px,1fr))] sm:grid-cols-[repeat(auto-fill,minmax(135px,1fr))] gap-2">
          {/* "All Expeditions" Card (Upcoming + Last 1 Month) */}
          <div
            onClick={() => setSelectedTrekFilter('all')}
            className={`p-2 rounded-xl w-full cursor-pointer transition-all border flex flex-col justify-between overflow-hidden ${
              selectedTrekFilter === 'all'
                ? 'border-2 border-amber-600 bg-amber-500/20 shadow-xs ring-2 ring-amber-600/10'
                : 'border-stone-200 bg-white hover:border-stone-300 shadow-2xs'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center justify-between text-[9px] font-bold text-stone-400 mb-0.5">
                <span className="truncate">UPCOMING + 1M</span>
                <Compass className="w-2.5 h-2.5 text-stone-400 shrink-0" />
              </div>
              <h3 className="text-[11px] font-bold text-[#1F2937] truncate mb-1" title="All Active & Recent Expeditions (Upcoming + Last 1 Month)">
                All Expeditions
              </h3>
              <div className="flex items-center gap-1.5 text-[9.5px] font-bold min-w-0">
                <span className="px-1.5 py-0.5 rounded bg-black/5 text-stone-800 font-extrabold shrink-0">
                  ALL
                </span>
                <span className="px-1.5 py-0.5 rounded bg-stone-200/70 text-stone-900 font-black truncate">
                  {
                    registrations.filter((r) => {
                      const isPriv = r.hike_number === 'PRIVATE' || r.trek_name?.toLowerCase().includes('private');
                      if (isPriv) return false;
                      if (!isRegistrationInRecentOrUpcoming(r)) return false;
                      const st = String(rowDrafts[r.id]?.status ?? r.status ?? 'Confirmed').toLowerCase().trim();
                      return !st.includes('cancelled') && st !== 'waitlisted';
                    }).length
                  } JOINED
                </span>
              </div>
            </div>
          </div>

          {/* Individual Trek Cards */}
          {visibleTreksWithCounts.map(({ trek: t, regsCount: tRegsCount }) => {
            const filterKey = t.id || t.hike_number;
            const isSelected = (selectedTrekFilter === filterKey) || (t.hike_number && t.hike_number !== 'TBD' && selectedTrekFilter === t.hike_number);

            const dt = parseTrekDate(t.date);
            const todayStartMs = new Date().setHours(0, 0, 0, 0);
            const isPast = dt !== null && dt.getTime() < todayStartMs;
            const isUpcoming = !isPast;

            const cardThemeClass = isUpcoming
              ? isSelected
                ? 'border-2 border-orange-500 bg-orange-500/20 shadow-xs ring-2 ring-orange-500/20'
                : 'border border-orange-300/60 bg-orange-500/10 hover:bg-orange-500/15 hover:border-orange-400/70 shadow-2xs'
              : isSelected
                ? 'border-2 border-blue-500 bg-blue-500/20 shadow-xs ring-2 ring-blue-500/20'
                : 'border border-blue-300/60 bg-blue-500/10 hover:bg-blue-500/15 hover:border-blue-400/70 shadow-2xs';

            return (
              <div
                key={t.id}
                onClick={() => setSelectedTrekFilter(isSelected ? 'all' : filterKey)}
                className={`p-2 rounded-xl w-full cursor-pointer transition-all flex flex-col justify-between overflow-hidden ${cardThemeClass}`}
              >
                <div className="min-w-0">
                  <div className="flex items-center justify-between text-[9px] font-bold text-stone-500 mb-0.5">
                    <span className="truncate">{t.date || 'Flexible'}</span>
                    {t.is_cancelled && (
                      <span className="px-1 py-0.2 rounded bg-rose-100 text-rose-700 text-[7.5px] font-extrabold border border-rose-200 shrink-0 ml-1">
                        CANCELLED
                      </span>
                    )}
                  </div>
                  <h3 className="text-[11px] font-bold text-[#1F2937] truncate mb-1" title={t.name}>
                    {t.name}
                  </h3>
                  <div className="flex items-center gap-1.5 text-[9.5px] font-bold min-w-0">
                    <span className="px-1.5 py-0.5 rounded bg-black/5 text-stone-800 font-extrabold shrink-0">
                      #{t.hike_number || 'N/A'}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded font-black truncate ${
                      isUpcoming ? 'bg-orange-500/20 text-orange-950' : 'bg-blue-500/20 text-blue-950'
                    }`}>
                      {tRegsCount || 0} JOINED
                    </span>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Show More / Show Less Button Card for expeditions with 0 participants */}
          {zeroParticipantCount > 0 && (
            <button
              type="button"
              onClick={() => setShowZeroParticipants((prev) => !prev)}
              className="p-2 rounded-xl w-full cursor-pointer transition-all border border-dashed border-stone-300 hover:border-amber-500 bg-stone-50/90 hover:bg-amber-50/60 text-stone-600 hover:text-amber-900 flex flex-col justify-between overflow-hidden shadow-2xs group text-left min-h-[64px]"
              title={showZeroParticipants ? "Hide expeditions with 0 participants" : `Show ${zeroParticipantCount} expeditions with 0 participants`}
            >
              <div className="flex items-center justify-between text-[9px] font-bold text-stone-400 group-hover:text-amber-700/80 mb-0.5">
                <span>{showZeroParticipants ? 'COLLAPSE' : 'EXPAND'}</span>
                {showZeroParticipants ? (
                  <ChevronUp className="w-3 h-3 text-stone-400 group-hover:text-amber-700 shrink-0" />
                ) : (
                  <ChevronDown className="w-3 h-3 text-stone-400 group-hover:text-amber-700 shrink-0" />
                )}
              </div>
              <h3 className="text-[11px] font-bold text-stone-700 group-hover:text-amber-900 truncate mb-1">
                {showZeroParticipants ? 'Show Less' : 'Show More'}
              </h3>
              <div className="flex items-center gap-1.5 text-[9.5px] font-bold min-w-0">
                <span className="px-1.5 py-0.5 rounded bg-black/5 group-hover:bg-amber-100 text-stone-600 group-hover:text-amber-900 font-extrabold shrink-0">
                  {showZeroParticipants ? 'HIDE' : `+${zeroParticipantCount}`}
                </span>
                <span className="text-[9px] text-stone-400 group-hover:text-amber-700 truncate font-medium">
                  0 Joined
                </span>
              </div>
            </button>
          )}
        </div>
      </div>

      {/* Registrations List / Table */}
      <div className="bg-white rounded-2xl border border-[#E5E1DB] shadow-2xs overflow-hidden">
        {/* Compact Read-Only Event Execution Strip (Single Public Event Only) */}
        {selectedExecutionSummary && (
          <div className="px-3 sm:px-4 py-2 bg-[#FAF8F5] border-b border-[#F0EBE5] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px]">
            <span className="font-bold text-[#1F1F1F] flex items-center gap-1.5">
              <Compass className="w-3.5 h-3.5 text-[#E08828] shrink-0" />
              <span>
                #{selectedExecutionSummary.trek.hike_number || selectedExecutionSummary.trek.id} {selectedExecutionSummary.trek.name}
              </span>
            </span>

            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                selectedExecutionSummary.status === 'Active'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : selectedExecutionSummary.status === 'Registration Closed'
                  ? 'bg-purple-50 border-purple-200 text-purple-800'
                  : selectedExecutionSummary.status === 'Completed'
                  ? 'bg-blue-50 border-blue-200 text-blue-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {selectedExecutionSummary.status === 'Registration Closed' ? 'Reg Closed' : selectedExecutionSummary.status}
            </span>

            <span className="text-[#5A5551] font-medium">
              Seats:{' '}
              <strong className="text-[#1F1F1F]">
                {selectedExecutionSummary.participants} / {selectedExecutionSummary.capacity}
              </strong>
            </span>

            <span className="text-[#5A5551] font-medium">
              Lead:{' '}
              <strong className="text-[#1F1F1F]">
                {selectedExecutionSummary.leadName || '—'}
              </strong>
            </span>

            <span className="text-[#5A5551] font-medium">
              Asst:{' '}
              <strong className="text-[#1F1F1F]">
                {selectedExecutionSummary.asstNames.length > 0
                  ? selectedExecutionSummary.asstNames.join(', ')
                  : '—'}
              </strong>
            </span>

            {selectedExecutionSummary.status === 'Cancelled' && selectedExecutionSummary.cancellationReason && (
              <span className="text-rose-700 font-semibold">
                Reason: {selectedExecutionSummary.cancellationReason}
              </span>
            )}
          </div>
        )}

        <div className="p-3 sm:p-4 border-b border-[#F0EBE5] flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
          <div className="flex items-center justify-between sm:justify-start gap-3">
            <div>
              <h3 className="text-xs font-bold text-[#1F1F1F] tracking-tight">Hiker Applications Roster</h3>
              <p className="text-[10px] text-[#8B8680] mt-0.5">
                Showing {displayRegistrations.length} application(s) • Inline status, payment &amp; notes controls
              </p>
            </div>
            <button
              type="button"
              onClick={() => setExtendedView((prev) => !prev)}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs shrink-0 ${
                extendedView
                  ? 'bg-[#16A34A] border-[#15803d] text-white shadow-xs'
                  : 'bg-[#F9F7F5] hover:bg-[#EFEAE4] border-[#E5E1DB] text-[#1F1F1F]'
              }`}
              title="Toggle extra Coordinator Hub columns (Phone, Age Group, Gender, Suggestions, Medical, Total Hikes)"
            >
              <Eye className="w-3.5 h-3.5 shrink-0" />
              <span>{extendedView ? 'Standard View' : 'Extended View'}</span>
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Reset All Filters Button */}
            {(statusFilter !== 'all' || paymentStatusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('all');
                  setPaymentStatusFilter('all');
                }}
                className="px-2 py-1 rounded-lg text-[10.5px] font-bold text-[#8B8680] hover:text-[#1F1F1F] hover:bg-[#F0EBE5] transition-colors cursor-pointer"
                title="Reset all filters"
              >
                All
              </button>
            )}

            {/* 4 Status Filter Buttons: Confirmed, Double Registration, Waitlisted, Cancelled (including Cancelled by User) */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setStatusFilter(statusFilter === 'confirmed' ? 'all' : 'confirmed')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                  statusFilter === 'confirmed'
                    ? 'bg-emerald-600 border-emerald-700 text-white shadow-xs'
                    : 'bg-emerald-50/70 hover:bg-emerald-100 border-emerald-200/80 text-emerald-800'
                }`}
                title="Filter Confirmed applications"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusFilter === 'confirmed' ? 'bg-white' : 'bg-emerald-500'}`} />
                <span>Confirmed</span>
                <span className={`text-[9.5px] px-1 py-0.2 rounded font-extrabold ${statusFilter === 'confirmed' ? 'bg-white/25 text-white' : 'bg-emerald-100 text-emerald-900'}`}>
                  {statusCounts.confirmed}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setStatusFilter(statusFilter === 'duplicate' || statusFilter === 'double registration' || statusFilter === 'pending' ? 'all' : 'duplicate')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                  statusFilter === 'duplicate' || statusFilter === 'double registration' || statusFilter === 'pending'
                    ? 'bg-amber-600 border-amber-700 text-white shadow-xs'
                    : 'bg-amber-50/70 hover:bg-amber-100 border-amber-200/80 text-amber-800'
                }`}
                title="Filter Duplicate applications"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusFilter === 'duplicate' || statusFilter === 'double registration' || statusFilter === 'pending' ? 'bg-white' : 'bg-amber-500'}`} />
                <span>Duplicate</span>
                <span className={`text-[9.5px] px-1 py-0.2 rounded font-extrabold ${statusFilter === 'duplicate' || statusFilter === 'double registration' || statusFilter === 'pending' ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-900'}`}>
                  {statusCounts.doubleRegistration}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setStatusFilter(statusFilter === 'waitlisted' ? 'all' : 'waitlisted')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                  statusFilter === 'waitlisted'
                    ? 'bg-blue-600 border-blue-700 text-white shadow-xs'
                    : 'bg-blue-50/70 hover:bg-blue-100 border-blue-200/80 text-blue-800'
                }`}
                title="Filter Waitlisted applications"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusFilter === 'waitlisted' ? 'bg-white' : 'bg-blue-500'}`} />
                <span>Waitlisted</span>
                <span className={`text-[9.5px] px-1 py-0.2 rounded font-extrabold ${statusFilter === 'waitlisted' ? 'bg-white/25 text-white' : 'bg-blue-100 text-blue-900'}`}>
                  {statusCounts.waitlisted}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setStatusFilter(statusFilter === 'cancelled' ? 'all' : 'cancelled')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                  statusFilter === 'cancelled'
                    ? 'bg-rose-600 border-rose-700 text-white shadow-xs'
                    : 'bg-rose-50/70 hover:bg-rose-100 border-rose-200/80 text-rose-800'
                }`}
                title="Filter Cancelled & Cancelled by User applications"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${statusFilter === 'cancelled' ? 'bg-white' : 'bg-rose-500'}`} />
                <span>Cancelled</span>
                <span className={`text-[9.5px] px-1 py-0.2 rounded font-extrabold ${statusFilter === 'cancelled' ? 'bg-white/25 text-white' : 'bg-rose-100 text-rose-900'}`}>
                  {statusCounts.cancelled}
                </span>
              </button>
            </div>

            {/* Subtle Divider */}
            <div className="hidden sm:block w-px h-5 bg-[#E5E1DB]" />

            {/* 4 Payment Status Filter Buttons: Unpaid, Deposit Paid, Fully Paid, Refunded */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setPaymentStatusFilter(paymentStatusFilter === 'unpaid' ? 'all' : 'unpaid')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                  paymentStatusFilter === 'unpaid'
                    ? 'bg-stone-800 border-stone-900 text-white shadow-xs'
                    : 'bg-stone-100/80 hover:bg-stone-200/80 border-stone-300 text-stone-800'
                }`}
                title="Filter Unpaid applications"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${paymentStatusFilter === 'unpaid' ? 'bg-white' : 'bg-stone-500'}`} />
                <span>Unpaid</span>
                <span className={`text-[9.5px] px-1 py-0.2 rounded font-extrabold ${paymentStatusFilter === 'unpaid' ? 'bg-white/25 text-white' : 'bg-stone-200 text-stone-900'}`}>
                  {paymentCounts.unpaid}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setPaymentStatusFilter(paymentStatusFilter === 'deposit paid' ? 'all' : 'deposit paid')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                  paymentStatusFilter === 'deposit paid'
                    ? 'bg-purple-600 border-purple-700 text-white shadow-xs'
                    : 'bg-purple-50/70 hover:bg-purple-100 border-purple-200/80 text-purple-800'
                }`}
                title="Filter Deposit Paid applications"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${paymentStatusFilter === 'deposit paid' ? 'bg-white' : 'bg-purple-500'}`} />
                <span>Deposit Paid</span>
                <span className={`text-[9.5px] px-1 py-0.2 rounded font-extrabold ${paymentStatusFilter === 'deposit paid' ? 'bg-white/25 text-white' : 'bg-purple-100 text-purple-900'}`}>
                  {paymentCounts.depositPaid}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setPaymentStatusFilter(paymentStatusFilter === 'fully paid' ? 'all' : 'fully paid')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                  paymentStatusFilter === 'fully paid'
                    ? 'bg-blue-600 border-blue-700 text-white shadow-xs'
                    : 'bg-blue-50/70 hover:bg-blue-100 border-blue-200/80 text-blue-800'
                }`}
                title="Filter Fully Paid applications"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${paymentStatusFilter === 'fully paid' ? 'bg-white' : 'bg-blue-500'}`} />
                <span>Fully Paid</span>
                <span className={`text-[9.5px] px-1 py-0.2 rounded font-extrabold ${paymentStatusFilter === 'fully paid' ? 'bg-white/25 text-white' : 'bg-blue-100 text-blue-900'}`}>
                  {paymentCounts.fullyPaid}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setPaymentStatusFilter(paymentStatusFilter === 'refunded' ? 'all' : 'refunded')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs ${
                  paymentStatusFilter === 'refunded'
                    ? 'bg-amber-700 border-amber-800 text-white shadow-xs'
                    : 'bg-amber-50/70 hover:bg-amber-100 border-amber-200/80 text-amber-800'
                }`}
                title="Filter Refunded applications"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${paymentStatusFilter === 'refunded' ? 'bg-white' : 'bg-amber-500'}`} />
                <span>Refunded</span>
                <span className={`text-[9.5px] px-1 py-0.2 rounded font-extrabold ${paymentStatusFilter === 'refunded' ? 'bg-white/25 text-white' : 'bg-amber-100 text-amber-900'}`}>
                  {paymentCounts.refunded}
                </span>
              </button>
            </div>
          </div>
        </div>

        {selectedIds.length > 0 && (
          <div className="bg-[#FAF2EB] border-b border-[#EFEAE4] p-2.5 px-3 flex flex-wrap items-center justify-between gap-2.5 animate-in fade-in slide-in-from-top-2 duration-150">
            <div className="flex items-center gap-2 text-xs font-medium text-[#E08828]">
              <AlertCircle className="w-3.5 h-3.5 text-[#E08828]" />
              <span>{selectedIds.length} registration(s) selected for batch operations</span>
            </div>
            
            <div className="flex items-center gap-2">
              <button
                onClick={() => setSelectedIds([])}
                className="px-2.5 py-1 border border-[#E5E1DB] hover:bg-[#EFEAE4] rounded-lg text-[11px] font-medium text-[#5A5551] transition-all cursor-pointer"
                disabled={isPurging}
              >
                Clear Selection
              </button>
              
              <button
                onClick={handleBatchDelete}
                className="flex items-center gap-1.5 px-3 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-[11px] font-medium shadow-xs transition-all cursor-pointer"
                disabled={isPurging}
              >
                <Trash2 className="w-3 h-3" />
                <span>{isPurging ? `Purging (${purgeProgress}/${selectedIds.length})...` : 'Purge Selected Entirely'}</span>
              </button>
            </div>
          </div>
        )}

        {pendingDraftCount > 0 && (
          <div className="bg-amber-50 border-b border-amber-200 p-2.5 px-3.5 flex flex-wrap items-center justify-between gap-2.5 animate-in fade-in slide-in-from-top-2 duration-150">
            <div className="flex items-center gap-2 text-xs font-bold text-amber-950">
              <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
              <span>{pendingDraftCount} participant row(s) have un-saved edits. Save all changes at once?</span>
            </div>
            
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDiscardAllRows}
                disabled={isBulkSaving}
                className="px-3 py-1.5 border border-amber-300 hover:bg-amber-100 rounded-lg text-[11px] font-bold text-amber-900 transition-colors cursor-pointer"
              >
                Discard Edits
              </button>
              
              <button
                type="button"
                onClick={handleSaveAllRows}
                disabled={isBulkSaving}
                className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[#E08828] hover:bg-[#c9741b] active:scale-[0.98] text-white rounded-lg text-xs font-black shadow-xs transition-all cursor-pointer disabled:opacity-50"
              >
                {isBulkSaving ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving All ({pendingDraftCount})...</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" />
                    <span>Save All Edits ({pendingDraftCount})</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="flex justify-center items-center py-16">
            <RefreshCw className="w-6 h-6 animate-spin text-[#E08828]" />
          </div>
        ) : displayRegistrations.length === 0 ? (
          <div className="text-center py-12 px-4">
            <UserX className="w-10 h-10 text-[#D8D2C9] mx-auto mb-2" />
            <p className="text-xs font-bold text-[#5A5551]">No hiker applications found</p>
            <p className="text-[11px] text-[#8B8680] mt-1">Try resetting your search filters or selecting all treks.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="bg-[#FAF8F5] border-b border-[#F0EBE5] text-[10px] font-semibold uppercase text-[#6B6560] tracking-wider">
                  <th className="py-1.5 px-2.5 text-center w-[40px]">S.N.</th>
                  <th className="py-1.5 px-2.5 w-[34px] text-center">
                    <input
                      type="checkbox"
                      checked={filteredRegistrations.length > 0 && selectedIds.length === filteredRegistrations.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedIds(filteredRegistrations.map(r => r.id));
                        } else {
                          setSelectedIds([]);
                        }
                      }}
                      className="rounded border-[#E5E1DB] text-[#7ABA42] focus:ring-[#7ABA42] cursor-pointer"
                    />
                  </th>
                  <th
                    onClick={() => handleSort('participant')}
                    className="py-1.5 px-2.5 min-w-[220px] cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group"
                    title="Click to sort by Participant & Trek"
                  >
                    <div className="flex items-center gap-1.5">
                      <span>Participant &amp; Trek</span>
                      {sortField === 'participant' ? (
                        sortOrder === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-stone-400 group-hover:text-stone-600 transition-colors opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('phone_call')}
                    className="py-1.5 px-1.5 w-[85px] cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group text-center"
                    title="Click to sort by Phone Call"
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span>Phone Call</span>
                      {sortField === 'phone_call' ? (
                        sortOrder === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-stone-400 group-hover:text-stone-600 transition-colors opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('whatsapp_group')}
                    className="py-1.5 px-1.5 w-[115px] cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group text-center"
                    title="Click to sort by WhatsApp Group"
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span>WhatsApp Group</span>
                      {sortField === 'whatsapp_group' ? (
                        sortOrder === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-stone-400 group-hover:text-stone-600 transition-colors opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('pax')}
                    className="py-1.5 px-1.5 w-[78px] cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group text-center"
                    title="Click to sort by Pax"
                  >
                    <div className="flex items-center justify-center gap-1">
                      <span>Pax</span>
                      {sortField === 'pax' ? (
                        sortOrder === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-stone-400 group-hover:text-stone-600 transition-colors opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('status')}
                    className="py-1.5 px-2 w-[125px] cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group"
                    title="Click to sort by Reg Status"
                  >
                    <div className="flex items-center gap-1.5">
                      <span>Reg Status</span>
                      {sortField === 'status' ? (
                        sortOrder === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-stone-400 group-hover:text-stone-600 transition-colors opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('payment_status')}
                    className="py-1.5 px-2 w-[125px] cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group"
                    title="Click to sort by Payment Status"
                  >
                    <div className="flex items-center gap-1.5">
                      <span>Payment Status</span>
                      {sortField === 'payment_status' ? (
                        sortOrder === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-stone-400 group-hover:text-stone-600 transition-colors opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('paid_amount')}
                    className="py-1.5 px-2 w-[90px] cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group"
                    title="Click to sort by Paid (NPR)"
                  >
                    <div className="flex items-center gap-1.5">
                      <span>Paid (NPR)</span>
                      {sortField === 'paid_amount' ? (
                        sortOrder === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-stone-400 group-hover:text-stone-600 transition-colors opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('due_amount')}
                    className="py-1.5 px-2 w-[90px] cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group"
                    title="Click to sort by Due (NPR)"
                  >
                    <div className="flex items-center gap-1.5">
                      <span>Due (NPR)</span>
                      {sortField === 'due_amount' ? (
                        sortOrder === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-stone-400 group-hover:text-stone-600 transition-colors opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  </th>
                  <th
                    onClick={() => handleSort('pickup_point')}
                    className="py-1.5 px-2 w-[130px] cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group"
                    title="Click to sort by Pickup Point"
                  >
                    <div className="flex items-center gap-1.5">
                      <span>Pickup Point</span>
                      {sortField === 'pickup_point' ? (
                        sortOrder === 'asc' ? (
                          <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        ) : (
                          <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0 font-bold" />
                        )
                      ) : (
                        <ArrowUpDown className="w-3 h-3 text-stone-400 group-hover:text-stone-600 transition-colors opacity-50 group-hover:opacity-100 shrink-0" />
                      )}
                    </div>
                  </th>
                  <th className="py-1.5 px-2.5 min-w-[180px] w-[210px]">Internal Admin Notes</th>
                  {extendedView && (
                    <>
                      <th
                        onClick={() => handleSort('phone')}
                        className="py-1.5 px-2 cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group whitespace-nowrap"
                        title="Click to sort by Phone"
                      >
                        <div className="flex items-center gap-1">
                          <span>Phone</span>
                          {sortField === 'phone' ? (
                            sortOrder === 'asc' ? <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0" /> : <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 text-stone-400 opacity-50 group-hover:opacity-100 shrink-0" />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => handleSort('age_group')}
                        className="py-1.5 px-2 cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group whitespace-nowrap"
                        title="Click to sort by Age Group"
                      >
                        <div className="flex items-center gap-1">
                          <span>Age Group</span>
                          {sortField === 'age_group' ? (
                            sortOrder === 'asc' ? <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0" /> : <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 text-stone-400 opacity-50 group-hover:opacity-100 shrink-0" />
                          )}
                        </div>
                      </th>
                      <th
                        onClick={() => handleSort('gender')}
                        className="py-1.5 px-2 cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group whitespace-nowrap"
                        title="Click to sort by Gender"
                      >
                        <div className="flex items-center gap-1">
                          <span>Gender</span>
                          {sortField === 'gender' ? (
                            sortOrder === 'asc' ? <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0" /> : <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 text-stone-400 opacity-50 group-hover:opacity-100 shrink-0" />
                          )}
                        </div>
                      </th>
                      <th className="py-1.5 px-2 min-w-[140px]">Suggestions</th>
                      <th className="py-1.5 px-2 whitespace-nowrap">Medical</th>
                      <th
                        onClick={() => handleSort('total_hikes')}
                        className="py-1.5 px-2 cursor-pointer hover:bg-[#F2ECE4] transition-colors select-none group text-center whitespace-nowrap"
                        title="Click to sort by Total Hikes"
                      >
                        <div className="flex items-center justify-center gap-1">
                          <span>Total Hikes</span>
                          {sortField === 'total_hikes' ? (
                            sortOrder === 'asc' ? <ArrowUp className="w-3 h-3 text-[#16A34A] shrink-0" /> : <ArrowDown className="w-3 h-3 text-[#16A34A] shrink-0" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 text-stone-400 opacity-50 group-hover:opacity-100 shrink-0" />
                          )}
                        </div>
                      </th>
                    </>
                  )}
                  <th className="py-1.5 px-2.5 w-[95px] text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EBE5]">
                {displayRegistrations.map((reg, index) => {
                  const isSyntheticGuide = Boolean(reg._isSyntheticGuide);
                  const draft = rowDrafts[reg.id] || {};
                  const curPhoneCall = draft.phone_call !== undefined ? Boolean(draft.phone_call) : Boolean(reg.phone_call);
                  const curWhatsAppGroup = draft.whatsapp_group !== undefined ? Boolean(draft.whatsapp_group) : Boolean(reg.whatsapp_group);
                  const curPax = draft.paxCount !== undefined ? draft.paxCount : getDefaultPaxDisplay(reg);
                  const curStatus = draft.status !== undefined ? draft.status : (reg.status === 'Pending' || reg.status === 'Double Registration' ? 'Duplicate' : reg.status || 'Confirmed');
                  const curPayment = draft.payment_status !== undefined ? draft.payment_status : reg.payment_status || 'Unpaid';
                  const curPaidAmount = draft.paid_amount !== undefined ? draft.paid_amount : reg.paid_amount ?? '';
                  const curDueAmount = draft.due_amount !== undefined ? draft.due_amount : reg.due_amount ?? '';
                  const curNotes = draft.admin_notes !== undefined ? draft.admin_notes : reg.admin_notes ?? '';
                  const curPickup = draft.pickup_point !== undefined ? draft.pickup_point : reg.pickup_point ?? '';

                  const isDirty = Object.keys(draft).length > 0;
                  const isSavingThisRow = !!savingRowIds[reg.id];
                  const isRowJustSaved = !!justSavedRowIds[reg.id];

                  const isPrivate = reg.hike_number === 'PRIVATE' || reg.trek_name?.toLowerCase().includes('private');
                  const isExpanded = expandedDetailsId === reg.id;
                  const matchedTrek = !isPrivate ? treks.find((t) => doesRegistrationMatchTrek(reg, t)) : undefined;
                  const displayHikeNum = (matchedTrek && matchedTrek.hike_number && matchedTrek.hike_number !== 'TBD')
                    ? matchedTrek.hike_number
                    : (!isPrivate ? reg.hike_number || '' : '');

                  return (
                    <React.Fragment key={reg.id}>
                      <tr className={`transition-colors hover:bg-[#FF6600]/15 cursor-pointer ${
                        isPrivate
                          ? 'bg-purple-50/25'
                          : reg._guideRole === 'leader'
                          ? 'bg-amber-50/40'
                          : reg._guideRole === 'assistant'
                          ? 'bg-sky-50/35'
                          : index % 2 === 0
                          ? 'bg-white'
                          : 'bg-[#FAF8F5]'
                      }`}>
                        {/* S.N. */}
                        <td className="py-1.5 px-2.5 text-center font-bold text-stone-600 text-xs">
                          {index + 1}
                        </td>

                        {/* Batch Selection Checkbox */}
                        <td className="py-1.5 px-2.5 text-center align-middle w-[34px]">
                          {isSyntheticGuide ? (
                            <span className="text-[10px] text-[#8B8680]">—</span>
                          ) : (
                            <input
                              type="checkbox"
                              checked={selectedIds.includes(reg.id)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedIds(prev => [...prev, reg.id]);
                                } else {
                                  setSelectedIds(prev => prev.filter(id => id !== reg.id));
                                }
                              }}
                              className="rounded border-[#E5E1DB] text-[#7ABA42] focus:ring-[#7ABA42] cursor-pointer animate-none"
                            />
                          )}
                        </td>
                        {/* Participant & Trek Info */}
                        <td className="py-1.5 px-2.5 align-middle">
                          <div className="space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  setActiveProfileHiker({
                                    name: reg.full_name,
                                    phone: reg.phone || reg.whatsapp,
                                    email: reg.email || reg.email_address || reg.user_email,
                                  })
                                }
                                className="font-medium text-[11px] text-[#1F1F1F] hover:text-[#E08828] hover:underline cursor-pointer text-left transition-colors"
                                title="Click to view full hiker profile, stats & lifetime records"
                              >
                                {reg.full_name}
                              </button>

                              {reg._guideRole === 'leader' && (
                                <span className="inline-flex items-center font-bold text-[9px] uppercase tracking-wider px-1.5 py-0.2 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                                  Leader
                                </span>
                              )}

                              {reg._guideRole === 'assistant' && (
                                <span className="inline-flex items-center font-bold text-[9px] uppercase tracking-wider px-1.5 py-0.2 rounded-full bg-sky-100 text-sky-900 border border-sky-300">
                                  Asst. Leader
                                </span>
                              )}
                              
                              {/* Distinctive Purple/Blue Private Trek Badge */}
                              {isPrivate && (
                                <span className="inline-flex items-center gap-0.5 font-medium text-[9px] uppercase tracking-wider px-1.5 py-0.2 rounded-full bg-purple-100 text-purple-800 border border-purple-200">
                                  <Sparkles className="w-2.5 h-2.5 text-purple-600 shrink-0" />
                                  <span>Private</span>
                                </span>
                              )}

                              {!isSyntheticGuide && (() => {
                                const st = String(draft.status ?? reg.status ?? 'Confirmed').toLowerCase().trim();
                                const isActiveRow = !st.includes('cancel') && st !== 'waitlisted' && st !== 'duplicate' && st !== 'double registration';
                                return isActiveRow && duplicateNamePhoneKeys.has(getDuplicateNamePhoneKey(reg));
                              })() && (
                                <span
                                  className="inline-flex items-center gap-0.5 font-bold text-red-700 bg-red-100 border border-red-300 px-1.5 py-0.2 rounded text-[9px]"
                                  title="Duplicate warning: same participant name and phone appears more than once in this event"
                                >
                                  <AlertTriangle className="w-2.5 h-2.5 text-red-600 shrink-0" />
                                  <span>Duplicate</span>
                                </span>
                              )}

                              {/* View Payment Voucher for Admins */}
                              {reg.payment_voucher_url && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setViewingAdminVoucherUrl(reg.payment_voucher_url || null);
                                    setViewingAdminVoucherReg(reg);
                                  }}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[9px] font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 shadow-2xs transition-all cursor-pointer active:scale-95"
                                  title="View uploaded payment voucher"
                                >
                                  <FileText className="w-2.5 h-2.5 text-amber-700 shrink-0" />
                                  <span>
                                    Voucher
                                    {reg.payment_voucher_url.split(',').filter(Boolean).length > 1
                                      ? ` (${reg.payment_voucher_url.split(',').filter(Boolean).length})`
                                      : ''}
                                  </span>
                                </button>
                              )}

                              {reg.paxCount && Number(reg.paxCount) > 1 && (
                                <span className="font-medium text-purple-800 bg-purple-100/70 border border-purple-200 px-1.5 py-0.2 rounded text-[9px]">
                                  {reg.paxCount} Pax Group
                                </span>
                              )}

                              {Array.isArray(reg.team_members) && reg.team_members.length > 0 && (
                                <span className="font-medium text-purple-700 bg-purple-50 px-1.5 py-0.2 rounded text-[9px]">
                                  +{reg.team_members.length} companion(s)
                                </span>
                              )}
                            </div>

                            {/* Trek Name */}
                            {(selectedTrekFilter === 'all' || selectedTrekFilter === 'PRIVATE') && (
                              <div className="flex flex-wrap items-center gap-x-1.5 text-[10px]">
                                {isPrivate ? (
                                  <span className="font-medium text-purple-900 flex items-center gap-1">
                                    <Compass className="w-2.5 h-2.5 text-purple-600 shrink-0" />
                                    <span>{reg.trek_name || 'Bespoke Private Trek'}</span>
                                  </span>
                                ) : (
                                  <span className="font-medium text-[#E08828]">
                                    {displayHikeNum ? `#${displayHikeNum} - ` : ''}
                                    {reg.trek_name || 'Himalayan Trek'}
                                  </span>
                                )}
                              </div>
                            )}

                          </div>
                        </td>

                        {/* 1 - Phone call */}
                        <td className="py-1.5 px-1.5 align-middle text-center w-[75px]">
                          {isSyntheticGuide ? (
                            <span className="text-[10px] text-[#8B8680]">—</span>
                          ) : (
                            <div className="inline-flex items-center justify-center gap-1">
                              {(() => {
                                const primaryPhone = String(reg.phone || '').trim();
                                const isCopied = copiedRowPhoneId === reg.id;
                                return (
                                  <button
                                    type="button"
                                    disabled={!primaryPhone}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!primaryPhone) return;
                                      navigator.clipboard.writeText(primaryPhone);
                                      setCopiedRowPhoneId(reg.id);
                                      setTimeout(() => {
                                        setCopiedRowPhoneId((prev) => (prev === reg.id ? null : prev));
                                      }, 1500);
                                    }}
                                    className={`p-1 rounded transition-colors ${
                                      primaryPhone
                                        ? 'text-[#6B655F] hover:text-[#1F1F1F] hover:bg-stone-100 cursor-pointer'
                                        : 'text-stone-300 cursor-not-allowed'
                                    }`}
                                    title={
                                      primaryPhone
                                        ? isCopied
                                          ? `Copied: ${primaryPhone}`
                                          : `Copy phone number (${primaryPhone})`
                                        : 'No phone number'
                                    }
                                    aria-label={primaryPhone ? `Copy phone number ${primaryPhone}` : 'No phone number'}
                                  >
                                    {isCopied ? (
                                      <Check className="w-3.5 h-3.5 text-[#7ABA42]" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                );
                              })()}
                              <label className="inline-flex items-center justify-center cursor-pointer p-1 rounded hover:bg-stone-100 transition-colors" title={`Phone call: ${curPhoneCall ? 'Yes' : 'No'}`}>
                                <input
                                  type="checkbox"
                                  checked={curPhoneCall}
                                  onChange={(e) => {
                                    const nextVal = e.target.checked;
                                    handleRowChange(reg.id, 'phone_call', nextVal);
                                    const clearFieldDraft = () => {
                                      setRowDrafts((prev) => {
                                        const cur = prev[reg.id];
                                        if (!cur || !('phone_call' in cur)) return prev;
                                        const { phone_call: _removed, ...rest } = cur;
                                        const next = { ...prev };
                                        if (Object.keys(rest).length === 0) {
                                          delete next[reg.id];
                                        } else {
                                          next[reg.id] = rest;
                                        }
                                        return next;
                                      });
                                    };
                                    onUpdateRegistration(reg.id, { phone_call: nextVal })
                                      .then(clearFieldDraft)
                                      .catch((err) => {
                                        clearFieldDraft();
                                        setToastMessage(err?.message || 'Failed to save Phone Call status.');
                                        setTimeout(() => setToastMessage(null), 4000);
                                      });
                                  }}
                                  className="w-4 h-4 rounded border-[#E5E1DB] text-[#7ABA42] focus:ring-[#7ABA42] cursor-pointer"
                                />
                              </label>
                            </div>
                          )}
                        </td>

                        {/* 2 - WhatsApp Group */}
                        <td className="py-1.5 px-1.5 align-middle text-center w-[95px]">
                          {isSyntheticGuide ? (
                            <span className="text-[10px] text-[#8B8680]">—</span>
                          ) : (
                            <div className="inline-flex items-center justify-center gap-1">
                              {(() => {
                                const whatsappNumber = String(reg.whatsapp || reg.whatsapp_number || reg.phone || '').trim();
                                const isCopied = copiedRowWhatsAppId === reg.id;
                                return (
                                  <button
                                    type="button"
                                    disabled={!whatsappNumber}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (!whatsappNumber) return;
                                      navigator.clipboard.writeText(whatsappNumber);
                                      setCopiedRowWhatsAppId(reg.id);
                                      setTimeout(() => {
                                        setCopiedRowWhatsAppId((prev) => (prev === reg.id ? null : prev));
                                      }, 1500);
                                    }}
                                    className={`p-1 rounded transition-colors ${
                                      whatsappNumber
                                        ? 'text-[#6B655F] hover:text-[#1F1F1F] hover:bg-stone-100 cursor-pointer'
                                        : 'text-stone-300 cursor-not-allowed'
                                    }`}
                                    title={
                                      whatsappNumber
                                        ? isCopied
                                          ? `Copied: ${whatsappNumber}`
                                          : `Copy WhatsApp number (${whatsappNumber})`
                                        : 'No WhatsApp number'
                                    }
                                    aria-label={whatsappNumber ? `Copy WhatsApp number ${whatsappNumber}` : 'No WhatsApp number'}
                                  >
                                    {isCopied ? (
                                      <Check className="w-3.5 h-3.5 text-[#7ABA42]" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                );
                              })()}
                              <label className="inline-flex items-center justify-center cursor-pointer p-1 rounded hover:bg-stone-100 transition-colors" title={`WhatsApp Group: ${curWhatsAppGroup ? 'Yes' : 'No'}`}>
                                <input
                                  type="checkbox"
                                  checked={curWhatsAppGroup}
                                  onChange={(e) => {
                                    const nextVal = e.target.checked;
                                    handleRowChange(reg.id, 'whatsapp_group', nextVal);
                                    const clearFieldDraft = () => {
                                      setRowDrafts((prev) => {
                                        const cur = prev[reg.id];
                                        if (!cur || !('whatsapp_group' in cur)) return prev;
                                        const { whatsapp_group: _removed, ...rest } = cur;
                                        const next = { ...prev };
                                        if (Object.keys(rest).length === 0) {
                                          delete next[reg.id];
                                        } else {
                                          next[reg.id] = rest;
                                        }
                                        return next;
                                      });
                                    };
                                    onUpdateRegistration(reg.id, { whatsapp_group: nextVal })
                                      .then(clearFieldDraft)
                                      .catch((err) => {
                                        clearFieldDraft();
                                        setToastMessage(err?.message || 'Failed to save WhatsApp Group status.');
                                        setTimeout(() => setToastMessage(null), 4000);
                                      });
                                  }}
                                  className="w-4 h-4 rounded border-[#E5E1DB] text-[#7ABA42] focus:ring-[#7ABA42] cursor-pointer"
                                />
                              </label>
                            </div>
                          )}
                        </td>

                        {/* Pax Count (Directly editable like admin notes) */}
                        <td className="py-1.5 px-1.5 align-middle w-[78px]">
                          {isSyntheticGuide ? (
                            <div className="text-center text-[11px] font-semibold text-[#5A5551]">1</div>
                          ) : (
                            <input
                              type="text"
                              value={curPax}
                              onChange={(e) => handleRowChange(reg.id, 'paxCount', e.target.value)}
                              placeholder="1"
                              title="Pax count"
                              className="w-full py-1 px-1 bg-[#F9F7F5] border border-[#E5E1DB] rounded-lg text-[11px] font-semibold text-center text-[#1F1F1F] placeholder-[#8B8680] focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#7ABA42] focus:border-[#7ABA42] transition-colors"
                            />
                          )}
                        </td>

                        {/* Registration Status */}
                        <td className="py-1.5 px-2 align-middle">
                          {isSyntheticGuide ? (
                            <span className="inline-block px-2 py-0.5 rounded-lg text-[10px] font-medium bg-emerald-50 border border-emerald-200 text-emerald-900">
                              Confirmed
                            </span>
                          ) : (
                            <select
                              value={curStatus}
                              onChange={(e: any) => handleRowChange(reg.id, 'status', e.target.value)}
                              className={`w-full py-1 px-1.5 rounded-lg text-[11px] font-medium border focus:outline-none cursor-pointer ${
                                curStatus === 'Confirmed'
                                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                                  : curStatus === 'Duplicate' || curStatus === 'Double Registration' || curStatus === 'Pending'
                                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                                  : 'bg-rose-50 border-rose-300 text-rose-900'
                              }`}
                            >
                              <option value="Confirmed">Confirmed</option>
                              <option value="Duplicate">Duplicate</option>
                              <option value="Waitlisted">Waitlisted</option>
                              <option value="Cancelled">Cancelled</option>
                              <option value="Cancelled by User">Cancelled by User</option>
                            </select>
                          )}
                        </td>

                        {/* Payment Status */}
                        <td className="py-1.5 px-2 align-middle">
                          {isSyntheticGuide ? (
                            <span className="text-[10px] font-medium text-[#8B8680]">Staff / Guide</span>
                          ) : (
                            <select
                              value={curPayment}
                              onChange={(e: any) => handleRowChange(reg.id, 'payment_status', e.target.value)}
                              className={`w-full py-1 px-1.5 rounded-lg text-[11px] font-medium border focus:outline-none cursor-pointer ${
                                curPayment === 'Fully Paid'
                                  ? 'bg-blue-50 border-blue-300 text-blue-900'
                                  : curPayment === 'Deposit Paid'
                                  ? 'bg-purple-50 border-purple-300 text-purple-900'
                                  : 'bg-[#F9F7F5] border-[#E5E1DB] text-[#1F1F1F]'
                              }`}
                            >
                              <option value="Unpaid">Unpaid</option>
                              <option value="Deposit Paid">Deposit Paid</option>
                              <option value="Fully Paid">Fully Paid</option>
                              <option value="Refunded">Refunded</option>
                            </select>
                          )}
                        </td>

                        {/* Paid Amount */}
                        <td className="py-1.5 px-2 align-middle">
                          {isSyntheticGuide ? (
                            <span className="text-[10px] text-[#8B8680]">—</span>
                          ) : (
                            <input
                              type="number"
                              value={curPaidAmount}
                              onChange={(e) =>
                                handleRowChange(
                                  reg.id,
                                  'paid_amount',
                                  e.target.value === '' ? '' : Number(e.target.value)
                                )
                              }
                              placeholder="Paid"
                              className="w-full py-1 px-1.5 bg-emerald-50/60 border border-emerald-300 rounded-lg text-[11px] font-medium text-emerald-950 placeholder-emerald-400 focus:bg-white focus:outline-none focus:border-emerald-600"
                            />
                          )}
                        </td>

                        {/* Due Amount */}
                        <td className="py-1.5 px-2 align-middle">
                          {isSyntheticGuide ? (
                            <span className="text-[10px] text-[#8B8680]">—</span>
                          ) : (
                            <input
                              type="number"
                              value={curDueAmount}
                              onChange={(e) =>
                                handleRowChange(
                                  reg.id,
                                  'due_amount',
                                  e.target.value === '' ? '' : Number(e.target.value)
                                )
                              }
                              placeholder="Due"
                              className="w-full py-1 px-1.5 bg-amber-50/60 border border-amber-300 rounded-lg text-[11px] font-medium text-amber-950 placeholder-amber-400 focus:bg-white focus:outline-none focus:border-amber-600"
                            />
                          )}
                        </td>

                        {/* Pickup Point */}
                        <td className="py-1.5 px-2 align-middle">
                          {isSyntheticGuide ? (
                            <span className="text-[10px] text-[#8B8680]">—</span>
                          ) : (
                            <input
                              type="text"
                              value={curPickup}
                              onChange={(e) => handleRowChange(reg.id, 'pickup_point', e.target.value)}
                              placeholder="Pickup Point"
                              className="w-full py-1 px-1.5 bg-[#F9F7F5] border border-[#E5E1DB] rounded-lg text-[11px] font-normal text-[#1F1F1F] placeholder-[#8B8680] focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#7ABA42] focus:border-[#7ABA42] transition-colors"
                            />
                          )}
                        </td>

                        {/* Internal Admin Notes */}
                        <td className="py-1.5 px-2.5 align-middle min-w-[180px] max-w-[240px]">
                          {isSyntheticGuide ? (
                            <span className="text-[10px] text-[#8B8680]">—</span>
                          ) : (
                            <AutoExpandingNotesTextarea
                              value={curNotes}
                              onChange={(e) => handleRowChange(reg.id, 'admin_notes', e.target.value)}
                              placeholder="Edit admin notes..."
                              className="w-full block py-1 px-1.5 bg-[#F9F7F5] border border-[#E5E1DB] rounded-lg text-[11px] font-normal leading-snug text-[#1F1F1F] placeholder-[#8B8680] focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#7ABA42] focus:border-[#7ABA42] transition-colors resize-none whitespace-pre-wrap break-words overflow-y-auto max-h-28"
                            />
                          )}
                        </td>

                        {extendedView && (
                          <>
                            {/* Phone */}
                            <td className="py-1.5 px-2 align-middle text-[11px] font-medium text-stone-600 whitespace-nowrap">
                              {reg.phone || '—'}
                            </td>

                            {/* Age Group */}
                            <td className="py-1.5 px-2 align-middle text-[11px] font-medium text-stone-700 whitespace-nowrap">
                              {reg.age_group || '—'}
                            </td>

                            {/* Gender */}
                            <td className={`py-1.5 px-2 align-middle text-[11px] font-semibold whitespace-nowrap ${getGenderTextColorClass(reg.gender)}`}>
                              {formatAdminGender(reg.gender, '—')}
                            </td>

                            {/* Suggestions */}
                            <td className="py-1.5 px-2 align-middle text-[11px] text-stone-500 max-w-[150px] truncate" title={reg.suggestions}>
                              {reg.suggestions || '—'}
                            </td>

                            {/* Medical */}
                            <td className="py-1.5 px-2 align-middle text-[11px] font-medium whitespace-nowrap">
                              {reg.has_medical && reg.has_medical.toLowerCase() !== 'no' && reg.has_medical.toLowerCase() !== 'none' ? (
                                <span className="text-rose-600 font-bold flex items-center gap-1">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  <span>{reg.specify_medical || reg.has_medical}</span>
                                </span>
                              ) : (
                                <span className="text-stone-400">None</span>
                              )}
                            </td>

                            {/* Total Hikes */}
                            <td className="py-1.5 px-2 align-middle text-center font-bold text-stone-700 text-[11px]">
                              {getHikerPastCount(reg.phone || reg.whatsapp || (reg as any).whatsapp_number || '', reg.full_name)}
                            </td>
                          </>
                        )}

                        {/* Actions */}
                        <td className="py-1.5 px-2.5 align-middle text-right whitespace-nowrap">
                          {isSyntheticGuide ? (
                            <span className="text-[10px] font-medium text-[#8B8680]">Auto-added</span>
                          ) : (
                            <div className="flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => handleSaveRow(reg)}
                                disabled={isSavingThisRow}
                                className={`px-2 py-1 text-[10px] font-medium rounded-lg transition-all cursor-pointer flex items-center gap-1 shadow-2xs ${
                                  isDirty
                                     ? 'bg-[#E08828] hover:bg-[#D07717] text-white animate-pulse'
                                     : isRowJustSaved
                                     ? 'bg-emerald-600 text-white'
                                     : 'bg-[#F9F7F5] hover:bg-[#EFEAE4] text-[#1F1F1F] border border-[#E5E1DB]'
                                }`}
                                title="Save Row Changes"
                              >
                                {isSavingThisRow ? (
                                  <RefreshCw className="w-3 h-3 animate-spin" />
                                ) : isRowJustSaved ? (
                                  <>
                                    <Check className="w-3 h-3 text-white" />
                                    <span>Saved</span>
                                  </>
                                ) : (
                                  <>
                                    <Save className="w-3 h-3" />
                                    <span>Save</span>
                                  </>
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={() => setEditingRegistration(reg)}
                                className="p-1 bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 rounded-lg transition-colors cursor-pointer"
                                title="Edit Original Application (Columnar Format)"
                              >
                                <Pencil className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>

                      {/* Expandable Specifications and Notes Drawer */}
                      {isExpanded && (
                        <tr className="bg-purple-50/50 border-b border-purple-200">
                          <td colSpan={extendedView ? 19 : 13} className="p-4">
                            <div className="bg-white rounded-xl border border-purple-200 p-4 shadow-xs space-y-3">
                              <div className="flex items-center justify-between border-b border-purple-100 pb-2">
                                <div className="flex items-center gap-2">
                                  <span className="p-1.5 rounded-lg bg-purple-100 text-purple-800">
                                    <Sparkles className="w-4 h-4" />
                                  </span>
                                  <div>
                                    <h4 className="text-xs font-black text-purple-950">
                                      {isPrivate ? 'Private Trek Custom Specifications' : 'Additional Hiker Information'}
                                    </h4>
                                    <p className="text-[11px] text-purple-700">
                                      Submitted by {reg.full_name} ({reg.phone} • {reg.email})
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setExpandedDetailsId(null)}
                                  className="text-xs font-bold text-purple-700 hover:text-purple-900 cursor-pointer"
                                >
                                  Close
                                </button>
                              </div>

                              {reg.person_remarks ? (
                                <div className="space-y-1">
                                  <span className="text-[10px] font-extrabold uppercase text-[#8B8680] tracking-wider">
                                    Captured Request Details &amp; Custom Requirements
                                  </span>
                                  <div className="text-xs text-[#2D2A26] bg-[#FAF8F5] p-3 rounded-lg border border-[#E5E1DB] whitespace-pre-wrap font-mono leading-relaxed max-h-60 overflow-y-auto">
                                    {reg.person_remarks}
                                  </div>
                                </div>
                              ) : (
                                <p className="text-xs text-[#8B8680] italic">No extended remarks recorded for this application.</p>
                              )}

                              {/* Direct Follow-up Actions */}
                              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-purple-100">
                                <a
                                  href={`https://wa.me/${(reg.whatsapp || reg.phone).replace(/[^0-9]/g, '')}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#25D366] hover:bg-[#20bd5a] text-white rounded-lg text-xs font-bold transition-all shadow-2xs"
                                >
                                  <MessageSquare className="w-3.5 h-3.5" />
                                  <span>Message on WhatsApp</span>
                                </a>
                                <a
                                  href={`tel:${reg.phone}`}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F9F7F5] hover:bg-[#EFEAE4] border border-[#E5E1DB] text-[#1F1F1F] rounded-lg text-xs font-bold transition-all"
                                >
                                  <Phone className="w-3.5 h-3.5 text-[#8B8680]" />
                                  <span>Call ({reg.phone})</span>
                                </a>
                                <a
                                  href={`mailto:${reg.email}`}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#F9F7F5] hover:bg-[#EFEAE4] border border-[#E5E1DB] text-[#1F1F1F] rounded-lg text-xs font-bold transition-all"
                                >
                                  <Mail className="w-3.5 h-3.5 text-[#8B8680]" />
                                  <span>Send Email</span>
                                </a>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
              <tfoot className="bg-[#FAF8F5] border-t-2 border-[#E5E1DB] font-bold text-[#1F1F1F]">
                <tr>
                  <td colSpan={8} className="py-2.5 px-2.5 text-right uppercase text-[9px] tracking-wider text-[#6B6560]">
                    Total
                  </td>
                  <td className="py-2.5 px-2 text-emerald-700 font-black text-xs">
                    NPR {totalPaidCash.toLocaleString()}
                  </td>
                  <td className="py-2.5 px-2 text-amber-700 font-black text-xs">
                    NPR {totalDueBalance.toLocaleString()}
                  </td>
                  <td colSpan={extendedView ? 9 : 3} className="py-2.5 px-2.5"></td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {/* Bottom of List of Participants */}
        <div className="p-4 border-t border-[#F0EBE5] bg-[#FAF8F5] flex items-center justify-between flex-wrap gap-3">
          <div className="text-[11px] font-semibold text-[#8B8680]">
            Showing <strong className="text-[#1F1F1F]">{displayRegistrations.length}</strong> participant row(s) •{' '}
            <strong className="text-[#1F1F1F]">{displayRegistrations.length}</strong> total hikers
          </div>
          <div className="flex items-center gap-2">
            {pendingDraftCount > 0 && (
              <button
                type="button"
                onClick={handleSaveAllRows}
                disabled={isBulkSaving}
                className="flex items-center gap-1.5 px-4 py-2 bg-[#E08828] hover:bg-[#c9741b] active:scale-[0.98] text-white rounded-xl text-xs font-black shadow-xs transition-all cursor-pointer disabled:opacity-50 animate-pulse"
              >
                {isBulkSaving ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                <span>Save All Edits ({pendingDraftCount})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setIsAddParticipantOpen(true)}
              className="flex items-center gap-1.5 px-4 py-2 bg-[#7ABA42] hover:bg-[#689f38] active:scale-[0.98] text-white rounded-xl text-xs font-black shadow-xs transition-all cursor-pointer"
              title="Add Participant / Manual Booking Entry"
            >
              <UserPlus className="w-4 h-4" />
              <span>+ Add Participant</span>
            </button>
          </div>
        </div>
      </div>

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 flex items-center gap-3 px-4 py-3 bg-[#1F1F1F] text-white text-xs font-semibold rounded-2xl shadow-2xl border border-stone-700 animate-in fade-in slide-in-from-bottom-4 duration-200">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toastMessage}</span>
          <button
            type="button"
            onClick={() => setToastMessage(null)}
            className="ml-2 text-stone-400 hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Delete Single Registration Confirmation Modal */}
      {pendingDeleteReg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl border border-[#E5E1DB]">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mb-4">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-[#1F1F1F]">Mark as Cancelled by User?</h3>
            <p className="text-xs text-[#5A5551] mt-2">
              Mark the registration for{' '}
              <strong className="text-[#1F1F1F]">{pendingDeleteReg.full_name}</strong> ({pendingDeleteReg.email}) as{' '}
              <strong className="text-rose-600">Cancelled by User</strong>? The record will be preserved in Cloudflare D1 for future profile history.
            </p>
            <div className="flex items-center justify-end gap-3 mt-6">
              <button
                type="button"
                onClick={() => setPendingDeleteReg(null)}
                className="px-4 py-2 text-xs font-bold text-[#5A5551] hover:text-[#1F1F1F] rounded-xl hover:bg-[#F9F7F5] transition-colors"
              >
                Keep Active
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = pendingDeleteReg.id;
                  setPendingDeleteReg(null);
                  handleDeleteConfirm(id);
                }}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl shadow-xs transition-colors"
              >
                Mark Cancelled by User
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Purge Confirmation Modal */}
      {showBulkPurgeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl border border-[#E5E1DB]">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center mb-4">
              <AlertCircle className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-[#1F1F1F]">Confirm Bulk Deletion</h3>
            <p className="text-xs text-[#5A5551] mt-2">
              You are about to permanently delete <strong className="text-rose-600">{selectedIds.length}</strong> registrations from both Cloudflare D1 and Firestore.
            </p>
            <p className="text-xs text-rose-600 font-semibold mt-2 flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-600" /> This operation is irreversible.
            </p>
            <div className="flex items-center justify-end gap-3 mt-6">
              <button
                type="button"
                onClick={() => setShowBulkPurgeModal(false)}
                className="px-4 py-2 text-xs font-bold text-[#5A5551] hover:text-[#1F1F1F] rounded-xl hover:bg-[#F9F7F5] transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeBatchDelete}
                className="px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-xl shadow-xs transition-colors"
              >
                Permanently Delete ({selectedIds.length})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Admin Payment Voucher Inspection Lightbox Modal */}
      {viewingAdminVoucherUrl && (
        <div
          className="fixed inset-0 z-[2200] bg-black/85 p-4 flex flex-col items-center justify-center animate-in fade-in duration-200"
          onClick={() => {
            setViewingAdminVoucherUrl(null);
            setViewingAdminVoucherReg(null);
          }}
        >
          <div
            className="relative max-w-2xl w-full max-h-[90vh] bg-stone-900 rounded-2xl overflow-hidden flex flex-col p-4 border border-white/10 shadow-2xl text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-white/10 text-xs font-bold">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-amber-400" />
                <span>Payment Voucher — {viewingAdminVoucherReg?.full_name || 'Participant Receipt'}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setViewingAdminVoucherUrl(null);
                  setViewingAdminVoucherReg(null);
                }}
                className="p-1 text-stone-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {viewingAdminVoucherReg && (
              <div className="p-3 bg-stone-800/80 my-2 rounded-xl text-xs space-y-1 text-stone-200">
                <div className="flex justify-between font-bold">
                  <span>Hike: #{viewingAdminVoucherReg.hike_number || '?'} - {viewingAdminVoucherReg.trek_name || 'Trek'}</span>
                  <span className="text-amber-400">Date: {viewingAdminVoucherReg.trek_date || 'N/A'}</span>
                </div>
                <div className="flex justify-between text-[11px] text-stone-400">
                  <span>Phone: {viewingAdminVoucherReg.phone} ({viewingAdminVoucherReg.email})</span>
                  <span>
                    Submitted:{' '}
                    {viewingAdminVoucherReg.payment_voucher_submitted_at
                      ? new Date(viewingAdminVoucherReg.payment_voucher_submitted_at).toLocaleString()
                      : 'Recently'}
                  </span>
                </div>
              </div>
            )}

            <div className="flex-1 overflow-auto flex flex-col items-center gap-4 p-2 bg-black/40 rounded-xl">
              {viewingAdminVoucherUrl
                .split(',')
                .map((u) => u.trim())
                .filter(Boolean)
                .map((url, idx, arr) => (
                  <div key={idx} className="w-full flex flex-col items-center gap-1.5">
                    {arr.length > 1 && (
                      <div className="flex items-center justify-between w-full px-2 text-[11px] font-bold text-amber-400">
                        <span>Receipt #{idx + 1}</span>
                        <a
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-stone-300 hover:text-white underline"
                        >
                          Open Full Size ↗
                        </a>
                      </div>
                    )}
                    <img
                      src={url}
                      alt={`Payment Voucher Receipt ${idx + 1}`}
                      className="max-w-full max-h-[55vh] object-contain rounded-lg"
                    />
                  </div>
                ))}
            </div>

            <div className="pt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 text-xs">
              <a
                href={viewingAdminVoucherUrl.split(',')[0]?.trim()}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3 py-1.5 bg-stone-800 hover:bg-stone-700 text-stone-200 rounded-lg text-xs font-bold transition-all"
              >
                Open Full Size ↗
              </a>
              <button
                type="button"
                onClick={() => {
                  setViewingAdminVoucherUrl(null);
                  setViewingAdminVoucherReg(null);
                }}
                className="px-4 py-1.5 bg-[#7ABA42] hover:bg-[#689f38] text-white rounded-lg text-xs font-bold transition-all cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full Hiker Profile Intelligence Modal */}
      {activeProfileHiker && (
        <AdminHikerProfileModal
          isOpen={Boolean(activeProfileHiker)}
          onClose={() => setActiveProfileHiker(null)}
          hikerName={activeProfileHiker.name}
          hikerPhone={activeProfileHiker.phone}
          hikerEmail={activeProfileHiker.email}
          allRegistrations={registrations}
          treks={treks}
          onViewVoucher={(url, reg) => {
            setViewingAdminVoucherUrl(url);
            setViewingAdminVoucherReg(reg);
          }}
        />
      )}

      {/* Registration Modal in Admin Proxy Mode (+ Add Participant) */}
      {isAddParticipantOpen && (
        <RegistrationModal
          trek={activeSelectedTrek}
          allTreks={upcomingTreks.length > 0 ? upcomingTreks : treks}
          isOpen={isAddParticipantOpen}
          onClose={() => setIsAddParticipantOpen(false)}
          onSubmit={handleAdminSubmitRegistration}
          isAdminProxy={true}
          pastHikers={registrations}
        />
      )}

      {/* Exact Original Form Structured Edit Application Modal */}
      {editingRegistration && (
        <AdminEditApplicationModal
          registration={editingRegistration}
          treks={treks}
          isOpen={Boolean(editingRegistration)}
          onClose={() => setEditingRegistration(null)}
          onSave={async (id, updates) => {
            await onUpdateRegistration(id, updates);
            onRefresh();
          }}
        />
      )}
    </div>
  );
};
