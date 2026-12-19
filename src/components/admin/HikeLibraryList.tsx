import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  SavedHikeRecord,
  TrekItineraryData,
  getEventPhotos
} from '../../data/defaultItineraryTemplate';
import {
  Plus,
  Search,
  Filter,
  Copy,
  Edit3,
  Share2,
  Eye,
  Trash2,
  Calendar,
  MapPin,
  TrendingUp,
  Clock,
  DollarSign,
  Tag,
  CheckCircle2,
  Clock3,
  Layers,
  Archive,
  RefreshCw,
  CloudUpload,
  LayoutGrid,
  List,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Lock,
  Check,
  X,
  MoreHorizontal,
} from 'lucide-react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType } from '../../lib/firebase';
import { ShareHikeModal } from './ShareHikeModal';
import { apiFetch } from '../../services/api';
import { parseEventDate, isHikeCompleted } from '../../adminUtils';
import { isCustomTrek } from '../../utils/trekUtils';

const STOCK_COLLECTION = 'itinerary_stock';
const MAX_STOCK_DOC_BYTES = 900_000;

const toSafeStockId = (raw: string): string => {
  const cleaned = String(raw || 'item')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return `stk_${cleaned || 'item'}`.slice(0, 128);
};

const stripUndefinedDeep = <T,>(value: T): T => {
  return JSON.parse(JSON.stringify(value ?? {}));
};

interface HikeLibraryListProps {
  hikes: SavedHikeRecord[];
  loading?: boolean;
  onSelectEdit: (hike: SavedHikeRecord) => void;
  onSelectPreview: (hike: SavedHikeRecord) => void;
  onCreateNew: () => void;
  onCloneHike: (hikeId: string, openInEditor?: boolean, sourceOverride?: SavedHikeRecord) => void;
  onDeleteHike: (hikeId: string) => void;
  onToggleStatus: (hikeId: string, newStatus: 'draft' | 'published' | 'archived') => void;
  onRefresh?: () => void;
  onUploadToDatabase?: () => void;
  isSyncingDatabase?: boolean;
  unsyncedCount?: number;
}

export const HikeLibraryList: React.FC<HikeLibraryListProps> = ({
  hikes,
  loading = false,
  onSelectEdit,
  onSelectPreview,
  onCreateNew,
  onCloneHike,
  onDeleteHike,
  onToggleStatus,
  onRefresh,
  onUploadToDatabase,
  isSyncingDatabase = false,
  unsyncedCount = 0,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedStatus, setSelectedStatus] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('table');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [sharingHike, setSharingHike] = useState<SavedHikeRecord | null>(null);
  const [deletingHike, setDeletingHike] = useState<SavedHikeRecord | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [showAllTableEvents, setShowAllTableEvents] = useState(false);

  // Stock library state (Firestore-backed snapshots fetched as-is from existing hikes)
  const [stockHikes, setStockHikes] = useState<SavedHikeRecord[]>([]);
  const [stockDocIdMap, setStockDocIdMap] = useState<Record<string, string>>({});
  const [stockedSourceIds, setStockedSourceIds] = useState<Set<string>>(new Set());
  const [loadingStock, setLoadingStock] = useState(false);
  const [showFetchStockModal, setShowFetchStockModal] = useState(false);
  const [fetchSearchQuery, setFetchSearchQuery] = useState('');
  const [fetchCategoryFilter, setFetchCategoryFilter] = useState<string>('all');
  const [selectedToStockIds, setSelectedToStockIds] = useState<Set<string>>(new Set());
  const [savingStock, setSavingStock] = useState(false);
  const [removingStockHike, setRemovingStockHike] = useState<SavedHikeRecord | null>(null);
  const [openStockMenuId, setOpenStockMenuId] = useState<string | null>(null);
  const [authReadyUid, setAuthReadyUid] = useState<string | null>(auth.currentUser?.uid || null);

  useEffect(() => {
    if (!openStockMenuId) return;
    const handleDocClick = () => setOpenStockMenuId(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenStockMenuId(null);
    };
    window.addEventListener('click', handleDocClick);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('click', handleDocClick);
      window.removeEventListener('keydown', handleKey);
    };
  }, [openStockMenuId]);

  const showToast = (msg: string) => {
    setActionFeedback(msg);
    setTimeout(() => setActionFeedback(null), 3000);
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthReadyUid(user?.uid || null);
    });
    return unsub;
  }, []);

  const loadStockHikes = useCallback(async () => {
    if (!auth.currentUser) return;
    setLoadingStock(true);
    try {
      const q = query(collection(db, STOCK_COLLECTION), limit(200));
      const snap = await getDocs(q);
      const loaded: SavedHikeRecord[] = [];
      const docMap: Record<string, string> = {};
      const sourceSet = new Set<string>();

      snap.forEach((docSnap) => {
        const d = docSnap.data() as any;
        const recordId = String(d.sourceHikeId || docSnap.id);
        const rec: SavedHikeRecord = {
          id: recordId,
          hikeNumber: String(d.hikeNumber || ''),
          title: String(d.title || 'Untitled Hike'),
          category: (d.category || 'Day Hikes') as SavedHikeRecord['category'],
          status: (d.status || 'draft') as SavedHikeRecord['status'],
          createdAt: String(d.createdAt || ''),
          updatedAt: String(d.updatedAt || ''),
          authorEmail: String(d.addedByEmail || ''),
          data: (d.data && typeof d.data === 'object' ? d.data : {}) as TrekItineraryData,
        };
        loaded.push(rec);
        docMap[recordId] = docSnap.id;
        docMap[docSnap.id] = docSnap.id;
        if (d.sourceHikeId) sourceSet.add(String(d.sourceHikeId));
      });

      setStockHikes(loaded);
      setStockDocIdMap(docMap);
      setStockedSourceIds(sourceSet);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.LIST, STOCK_COLLECTION);
      } catch {
        // Error logged structurally by handleFirestoreError; avoid crashing UI
      }
      showToast('Could not load Stock itineraries. Check admin access.');
    } finally {
      setLoadingStock(false);
    }
  }, []);

  useEffect(() => {
    if (authReadyUid && selectedStatus === 'stock' && stockHikes.length === 0) {
      void loadStockHikes();
    }
  }, [authReadyUid, selectedStatus, stockHikes.length, loadStockHikes]);

  const handleOpenFetchStockModal = () => {
    setSelectedToStockIds(new Set());
    setFetchSearchQuery('');
    setFetchCategoryFilter('all');
    setShowFetchStockModal(true);
    if (authReadyUid && stockHikes.length === 0 && !loadingStock) {
      void loadStockHikes();
    }
  };

  const toggleSelectForStock = (hikeId: string) => {
    setSelectedToStockIds((prev) => {
      const next = new Set(prev);
      if (next.has(hikeId)) next.delete(hikeId);
      else next.add(hikeId);
      return next;
    });
  };

  const handleAddSelectedToStock = async () => {
    const user = auth.currentUser;
    if (!user) {
      showToast('Please sign in with an admin account to save Stock itineraries.');
      return;
    }
    const candidates = hikes.filter(
      (h) => selectedToStockIds.has(h.id) && !stockedSourceIds.has(h.id)
    );
    if (candidates.length === 0) {
      setShowFetchStockModal(false);
      return;
    }

    setSavingStock(true);
    try {
      const batch = writeBatch(db);
      const addedRecords: SavedHikeRecord[] = [];
      const newDocMap: Record<string, string> = { ...stockDocIdMap };
      const newSourceSet = new Set<string>(stockedSourceIds);
      let skippedOversized = 0;

      for (const h of candidates) {
        const stockId = toSafeStockId(h.id || h.hikeNumber || String(Date.now()));
        const cleanData = stripUndefinedDeep((h.data || {}) as Partial<TrekItineraryData>);
        const nowIso = new Date().toISOString();
        const payload = {
          id: stockId,
          sourceHikeId: String(h.id || stockId).slice(0, 128),
          hikeNumber: String(h.hikeNumber || cleanData.hikeNumber || 'TBD').slice(0, 64),
          title: String(h.title || cleanData.title || 'Untitled Hike').slice(0, 256),
          category: String(h.category || cleanData.category || 'Day Hikes').slice(0, 128),
          status: String(h.status || cleanData.status || 'draft').slice(0, 32),
          createdAt: String(h.createdAt || nowIso).slice(0, 64),
          updatedAt: String(h.updatedAt || nowIso).slice(0, 64),
          addedBy: user.uid,
          addedByEmail: String(user.email || '').slice(0, 256),
          addedAt: serverTimestamp(),
          data: cleanData,
        };

        const approxBytes = new Blob([JSON.stringify({ ...payload, addedAt: nowIso })]).size;
        if (approxBytes > MAX_STOCK_DOC_BYTES) {
          skippedOversized += 1;
          continue;
        }

        batch.set(doc(db, STOCK_COLLECTION, stockId), payload);
        addedRecords.push({
          id: payload.sourceHikeId,
          hikeNumber: payload.hikeNumber,
          title: payload.title,
          category: payload.category as SavedHikeRecord['category'],
          status: payload.status as SavedHikeRecord['status'],
          createdAt: payload.createdAt,
          updatedAt: payload.updatedAt,
          authorEmail: String(h.authorEmail || user.email || ''),
          data: cleanData as TrekItineraryData,
        });
        newDocMap[payload.sourceHikeId] = stockId;
        newDocMap[stockId] = stockId;
        newSourceSet.add(payload.sourceHikeId);
      }

      if (addedRecords.length > 0) {
        await batch.commit();
        setStockHikes((prev) => [...addedRecords, ...prev]);
        setStockDocIdMap(newDocMap);
        setStockedSourceIds(newSourceSet);
        showToast(
          skippedOversized > 0
            ? `Added ${addedRecords.length} to Stock (${skippedOversized} skipped: too large).`
            : `Added ${addedRecords.length} ${addedRecords.length === 1 ? 'itinerary' : 'itineraries'} to Stock.`
        );
      } else if (skippedOversized > 0) {
        showToast('Selected itineraries are too large for Stock storage.');
      }

      setShowFetchStockModal(false);
      setSelectedToStockIds(new Set());
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, STOCK_COLLECTION);
      } catch {
        // Error logged structurally by handleFirestoreError
      }
      showToast('Failed to add itineraries to Stock.');
    } finally {
      setSavingStock(false);
    }
  };

  const confirmRemoveFromStock = async () => {
    if (!removingStockHike) return;
    const targetId = removingStockHike.id;
    const stockDocId = stockDocIdMap[targetId] || toSafeStockId(targetId);
    try {
      await deleteDoc(doc(db, STOCK_COLLECTION, stockDocId));
      setStockHikes((prev) => prev.filter((h) => h.id !== targetId));
      setStockedSourceIds((prev) => {
        const next = new Set(prev);
        next.delete(targetId);
        return next;
      });
      showToast(`Removed "${removingStockHike.title}" from Stock.`);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.DELETE, `${STOCK_COLLECTION}/${stockDocId}`);
      } catch {
        // Error logged structurally by handleFirestoreError
      }
      showToast('Failed to remove itinerary from Stock.');
    } finally {
      setRemovingStockHike(null);
    }
  };


  // Helper to extract numeric hike number from string (e.g., "253", "Hike 192", "#108")
  const parseHikeNum = (h: SavedHikeRecord): number => {
    const raw = String(h.hikeNumber || h.data?.hikeNumber || '').trim();
    const match = raw.match(/\d+/);
    return match ? parseInt(match[0], 10) : -1;
  };

  // Resolve primary cover image URL (supports JSON photo arrays from ItineraryBuilder)
  const resolveHikeCoverUrl = (hike: SavedHikeRecord): string => {
    const rawCandidates = [
      hike.data?.coverImageUrl,
      (hike as any).coverImageUrl,
      (hike as any).cover_image_url,
      (hike as any).featured_image,
      hike.data?.cardImageUrl,
      (hike as any).cardImageUrl,
    ];

    for (const raw of rawCandidates) {
      if (!raw || typeof raw !== 'string' || !raw.trim()) continue;
      const trimmed = raw.trim();
      if (trimmed.startsWith('[')) {
        const photos = getEventPhotos(trimmed);
        if (photos.length > 0 && photos[0].url) {
          return photos[0].url;
        }
      } else if (!trimmed.startsWith('{') && (trimmed.startsWith('http') || trimmed.startsWith('/') || trimmed.startsWith('data:'))) {
        return trimmed;
      }
    }

    return 'https://images.unsplash.com/photo-1544735716-392fe2489ffa?auto=format&fit=crop&w=800&q=80';
  };

  const getStockCategoryOrder = (category?: string): number => {
    const c = String(category || '').toLowerCase();
    if (c.includes('multi') || (c.includes('trek') && !c.includes('day'))) return 0;
    if (c.includes('overnight') || c.includes('bus')) return 1;
    if (c.includes('day')) return 2;
    return 3;
  };

  const isStockView = selectedStatus === 'stock';
  const activeHikesSource = isStockView ? stockHikes : hikes;

  // Filter and sort hikes: highest hike number at top, lowest at bottom by default
  const filteredHikes = activeHikesSource
    .filter((h) => {
      const q = searchQuery.toLowerCase().trim();
      const matchQuery =
        !q ||
        h.title?.toLowerCase().includes(q) ||
        h.hikeNumber?.toLowerCase().includes(q) ||
        h.data?.hikeNumber?.toLowerCase().includes(q) ||
        h.data?.overview?.meetingPoint?.toLowerCase().includes(q) ||
        h.data?.overview?.endingPoint?.toLowerCase().includes(q);

      const matchCategory =
        selectedCategory === 'all' || h.category === selectedCategory;

      const matchStatus =
        isStockView || selectedStatus === 'all' || h.status === selectedStatus;

      return matchQuery && matchCategory && matchStatus;
    })
    .sort((a, b) => {
      if (isStockView) {
        const catDiff = getStockCategoryOrder(a.category) - getStockCategoryOrder(b.category);
        if (catDiff !== 0) return catDiff;
      }

      const numA = parseHikeNum(a);
      const numB = parseHikeNum(b);

      // Place duplicated / unnumbered (TBD) itineraries at the top of the catalog (newest first)
      if (numA === -1 && numB !== -1) return -1;
      if (numA !== -1 && numB === -1) return 1;
      if (numA === -1 && numB === -1) {
        const dateA = new Date(a.updatedAt || a.createdAt || 0).getTime();
        const dateB = new Date(b.updatedAt || b.createdAt || 0).getTime();
        return dateB - dateA;
      }

      if (numA !== numB) {
        return sortOrder === 'desc' ? numB - numA : numA - numB;
      }

      // Secondary sort: recent dates first
      const dateA = new Date(a.updatedAt || a.createdAt || 0).getTime();
      const dateB = new Date(b.updatedAt || b.createdAt || 0).getTime();
      return sortOrder === 'desc' ? dateB - dateA : dateA - dateB;
    });

  // Table view: split into upcoming + last 5 events by default
  const { upcomingTableHikes, pastTableHikes, tableDisplayedHikes } = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayMs = today.getTime();

    const upcoming: SavedHikeRecord[] = [];
    const past: SavedHikeRecord[] = [];

    filteredHikes.forEach((h) => {
      if (isCustomTrek(h)) {
        upcoming.push(h);
        return;
      }
      const rawDate = h.data?.hikeDate || (h.data as any)?.date || h.data?.schedule?.eventDate || '';
      const dt = parseEventDate(rawDate);
      if (dt && dt.getTime() >= todayMs) {
        upcoming.push(h);
      } else {
        past.push(h);
      }
    });

    const isFiltered = Boolean(searchQuery.trim()) || selectedCategory !== 'all' || selectedStatus !== 'all';
    const displayed = isFiltered || showAllTableEvents
      ? filteredHikes
      : [...upcoming, ...past.slice(0, 5)];

    return {
      upcomingTableHikes: upcoming,
      pastTableHikes: past,
      tableDisplayedHikes: displayed,
    };
  }, [filteredHikes, searchQuery, selectedCategory, selectedStatus, showAllTableEvents]);

  const hasMoreTablePast = !searchQuery && selectedCategory === 'all' && selectedStatus === 'all' && pastTableHikes.length > 5;

  const publishedCount = hikes.filter((h) => h.status === 'published').length;
  const draftCount = hikes.filter((h) => h.status === 'draft').length;

  const fetchModalCandidates = useMemo(() => {
    const q = fetchSearchQuery.toLowerCase().trim();
    return [...hikes]
      .filter((h) => {
        const matchQ =
          !q ||
          h.title?.toLowerCase().includes(q) ||
          h.hikeNumber?.toLowerCase().includes(q) ||
          h.data?.hikeNumber?.toLowerCase().includes(q);
        const matchCat = fetchCategoryFilter === 'all' || h.category === fetchCategoryFilter;
        return matchQ && matchCat;
      })
      .sort((a, b) => {
        const numA = parseHikeNum(a);
        const numB = parseHikeNum(b);
        if (numA !== numB) return numB - numA;
        return new Date(b.updatedAt || b.createdAt || 0).getTime() - new Date(a.updatedAt || a.createdAt || 0).getTime();
      });
  }, [hikes, fetchSearchQuery, fetchCategoryFilter]);

  const handleClone = (hike: SavedHikeRecord) => {
    onCloneHike(hike.id, false, isStockView ? hike : undefined);
    showToast(`Cloned "${hike.title}" as a new draft!`);
  };

  const handleCloneAndEdit = (hike: SavedHikeRecord) => {
    onCloneHike(hike.id, true, isStockView ? hike : undefined);
    showToast(`Created duplicate draft from "${hike.title}"`);
  };

  const activeSharingHike = useMemo(() => {
    if (!sharingHike) return null;
    return (
      hikes.find((h) => h.id === sharingHike.id) ||
      hikes.find(
        (h) =>
          h.title === sharingHike.title &&
          h.createdAt === sharingHike.createdAt
      ) ||
      sharingHike
    );
  }, [sharingHike, hikes]);

  const handleDelete = (hike: SavedHikeRecord) => {
    setDeletingHike(hike);
  };

  const confirmDelete = () => {
    if (deletingHike) {
      onDeleteHike(deletingHike.id);
      showToast(`Deleted "${deletingHike.title}"`);
      setDeletingHike(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {actionFeedback && (
        <div className="fixed bottom-6 right-6 z-50 bg-[#1F1F1F] text-white px-4.5 py-3 rounded-2xl shadow-xl flex items-center gap-2.5 text-xs font-bold border border-white/10 animate-in fade-in slide-in-from-bottom-3 duration-200">
          <CheckCircle2 className="w-4 h-4 text-[#7ABA42]" />
          <span>{actionFeedback}</span>
        </div>
      )}

      {/* Header & Stats Banner */}
      <div className="bg-white rounded-3xl border border-[#E5E1DB] p-6 shadow-2xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#E08828]/10 text-[#E08828]">
                Master Catalog
              </span>
              <span className="text-xs text-[#8B8680]">
                {hikes.length} Total Itineraries Saved
              </span>
            </div>
            <h1 className="text-2xl font-black text-[#1F1F1F] tracking-tight">
              Hike & Itinerary Library
            </h1>
            <p className="text-xs text-[#5A5551] mt-1 max-w-2xl">
              Create, edit, duplicate, and publish complete 8-section trek itineraries. Click <b>Share</b> to generate instant WhatsApp broadcast summaries and web links.
            </p>
          </div>

          <div className="flex items-center gap-2.5 self-start md:self-auto flex-wrap">
            {onUploadToDatabase && (
              <button
                id="btn-upload-to-database"
                type="button"
                onClick={onUploadToDatabase}
                disabled={isSyncingDatabase}
                title="Upload and sync all itineraries to database"
                className="flex items-center gap-2 px-3.5 py-2.5 bg-[#FAF8F5] border border-[#E5E1DB] hover:border-[#E08828] hover:text-[#E08828] text-[#5A5551] rounded-2xl font-bold text-xs transition-all cursor-pointer disabled:opacity-50"
              >
                <CloudUpload className={`w-4 h-4 ${isSyncingDatabase ? 'animate-bounce text-[#E08828]' : ''}`} />
                <span>
                  {isSyncingDatabase
                    ? 'Uploading...'
                    : unsyncedCount && unsyncedCount > 0
                    ? `Upload to Database (${unsyncedCount} unsynced)`
                    : 'Upload to Database'}
                </span>
              </button>
            )}

            {onRefresh && (
              <button
                id="btn-refresh-library"
                type="button"
                onClick={onRefresh}
                title="Refresh from server"
                className="p-2.5 bg-[#FAF8F5] border border-[#E5E1DB] hover:bg-[#F0EBE5] text-[#5A5551] rounded-2xl transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}

            <button
              id="btn-create-new-hike"
              type="button"
              onClick={onCreateNew}
              className="flex items-center gap-2 px-5 py-3 bg-[#E08828] hover:bg-[#c9741c] text-white rounded-2xl font-black text-xs shadow-sm hover:shadow-md transition-all cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>New Itinerary</span>
            </button>
          </div>
        </div>

        {/* Quick KPI Pills */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6 pt-5 border-t border-[#F0EBE5]">
          <div className="bg-[#FAF8F5] rounded-2xl p-3 border border-[#EFEAE4]">
            <div className="text-[11px] font-bold text-[#8B8680]">Total Itineraries</div>
            <div className="text-xl font-black text-[#1F1F1F] mt-0.5">{hikes.length}</div>
          </div>
          <div className="bg-[#FAF8F5] rounded-2xl p-3 border border-[#EFEAE4]">
            <div className="text-[11px] font-bold text-emerald-700">Published Live</div>
            <div className="text-xl font-black text-emerald-600 mt-0.5">{publishedCount}</div>
          </div>
          <div className="bg-[#FAF8F5] rounded-2xl p-3 border border-[#EFEAE4]">
            <div className="text-[11px] font-bold text-amber-700">Drafts In-Progress</div>
            <div className="text-xl font-black text-amber-600 mt-0.5">{draftCount}</div>
          </div>
          <div className="bg-[#FAF8F5] rounded-2xl p-3 border border-[#EFEAE4]">
            <div className="text-[11px] font-bold text-[#8B8680]">Categories</div>
            <div className="text-xl font-black text-[#1F1F1F] mt-0.5">4 Types</div>
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-white rounded-2xl border border-[#E5E1DB] p-4 shadow-2xs space-y-3">
        <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between">
          {/* Search box */}
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#8B8680] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              id="input-search-itineraries"
              type="text"
              placeholder="Search by hike number, trek name, meeting point..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full text-xs pl-10 pr-4 py-2.5 bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl text-[#1F1F1F] placeholder-[#8B8680] focus:outline-none focus:ring-1 focus:ring-[#7ABA42] focus:border-[#7ABA42] transition-colors"
            />
          </div>

          {/* Status Filter */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
            {(['all', 'published', 'draft', 'stock'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setSelectedStatus(st)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition-all ${
                  selectedStatus === st
                    ? 'bg-[#1F1F1F] text-white shadow-xs'
                    : 'bg-[#FAF8F5] text-[#5A5551] border border-[#EFEAE4] hover:bg-[#F0EBE5]'
                }`}
              >
                {st === 'all'
                  ? 'All Status'
                  : st === 'published'
                  ? 'Published'
                  : st === 'draft'
                  ? 'Drafts'
                  : 'Stock'}
              </button>
            ))}
            {isStockView && (
              <button
                id="btn-fetch-to-stock"
                type="button"
                onClick={handleOpenFetchStockModal}
                className="px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition-all bg-[#E08828] hover:bg-[#c9741c] text-white shadow-xs inline-flex items-center gap-1.5 ml-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add to Stock</span>
              </button>
            )}
          </div>
        </div>

        {/* Category Filter Pills & View Mode Toggle */}
        <div className="flex items-center justify-between gap-3 pt-1 flex-wrap">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {[
              { id: 'all', label: 'All Categories' },
              { id: 'Day Hikes', label: 'Day Hikes' },
              { id: 'Overnight Bus Hikes', label: 'Overnight Bus Hikes' },
              { id: 'Multi Day Treks', label: 'Multi Day Treks' },
              { id: 'Subscription Hikes', label: 'Subscription Hikes' },
            ].map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(cat.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer transition-all ${
                  selectedCategory === cat.id
                    ? 'bg-[#E08828] text-white shadow-xs'
                    : 'bg-[#FAF8F5] text-[#5A5551] border border-[#EFEAE4] hover:bg-[#F0EBE5]'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>

          {/* Sort & View Mode Switcher: Table vs Cards Grid */}
          <div className="flex items-center gap-2 shrink-0">
            {/* Hike # Sort Order Indicator / Toggle */}
            <button
              type="button"
              onClick={() => setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
              className="px-3 py-1.5 rounded-xl border border-[#E5E1DB] bg-[#FAF8F5] hover:bg-[#F0EBE5] text-xs font-bold text-[#1F1F1F] flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs"
              title="Toggle sorting between highest and lowest hike numbers"
            >
              <ArrowUpDown className="w-3.5 h-3.5 text-[#E08828]" />
              <span>Hike # {sortOrder === 'desc' ? '(Highest First)' : '(Lowest First)'}</span>
            </button>

            {/* View Mode Switcher: Table vs Cards Grid */}
            <div className="flex items-center gap-1 border border-[#E5E1DB] bg-[#FAF8F5] p-1 rounded-xl shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('table')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  viewMode === 'table'
                    ? 'bg-white text-[#1F1F1F] shadow-2xs border border-[#E5E1DB]'
                    : 'text-[#8B8680] hover:text-[#1F1F1F]'
                }`}
                title="Quick Tabular Roster View"
              >
                <List className="w-3.5 h-3.5 text-[#E08828]" />
                <span>Table View</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  viewMode === 'grid'
                    ? 'bg-white text-[#1F1F1F] shadow-2xs border border-[#E5E1DB]'
                    : 'text-[#8B8680] hover:text-[#1F1F1F]'
                }`}
                title="Grid Cards View"
              >
                <LayoutGrid className="w-3.5 h-3.5 text-[#E08828]" />
                <span>Grid View</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Hike Cards Grid OR Table View */}
      {(isStockView ? loadingStock : loading) ? (
        <div className="flex flex-col items-center justify-center py-20 bg-white rounded-3xl border border-[#E5E1DB]">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#E08828]"></div>
          <p className="text-xs text-[#8B8680] mt-3 font-semibold">
            {isStockView ? 'Loading stock itineraries...' : 'Loading itinerary library...'}
          </p>
        </div>
      ) : filteredHikes.length === 0 ? (
        <div className="text-center py-16 px-4 bg-white rounded-3xl border border-dashed border-[#D5D0C9]">
          <Layers className="w-10 h-10 text-[#8B8680] mx-auto mb-3 opacity-60" />
          <h3 className="text-base font-bold text-[#1F1F1F]">
            {isStockView ? 'No stock itineraries yet' : 'No itineraries found'}
          </h3>
          <p className="text-xs text-[#8B8680] mt-1 max-w-sm mx-auto">
            {isStockView
              ? 'Fetch multiple existing hikes or treks as-is into Stock so you can reuse them anytime.'
              : searchQuery || selectedCategory !== 'all' || selectedStatus !== 'all'
              ? 'Try changing your search keywords or filter options.'
              : 'Start by creating your first complete trek itinerary.'}
          </p>
          <button
            type="button"
            onClick={isStockView ? handleOpenFetchStockModal : onCreateNew}
            className="mt-4 px-4 py-2 bg-[#E08828] text-white rounded-xl text-xs font-bold hover:bg-[#c9741c] cursor-pointer inline-flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" />
            <span>{isStockView ? 'Add / Fetch Hikes to Stock' : 'Create First Itinerary'}</span>
          </button>
        </div>
      ) : viewMode === 'table' && isStockView ? (
        /* COMPACT MULTI-PER-ROW VIEW FOR STOCK ONLY */
        <div className="bg-white rounded-2xl border border-[#E5E1DB] shadow-2xs overflow-visible">
          <div className="p-4 border-b border-[#F0EBE5] flex items-center justify-between">
            <div>
              <h3 className="text-sm font-black text-[#1F1F1F] tracking-tight">Stock Itineraries</h3>
              <p className="text-[11px] text-[#8B8680] mt-0.5">
                Showing {tableDisplayedHikes.length} stock itinerary record(s)
              </p>
            </div>
          </div>
          <div className="p-3 space-y-4">
            {[
              { order: 0, label: 'Treks' },
              { order: 1, label: 'Overnight Hikes' },
              { order: 2, label: 'Day Hikes' },
              { order: 3, label: 'Other / Subscription Hikes' },
            ]
              .map((group) => ({
                ...group,
                items: tableDisplayedHikes.filter((h) => getStockCategoryOrder(h.category) === group.order),
              }))
              .filter((group) => group.items.length > 0)
              .map((group) => (
                <div key={group.order} className="space-y-2">
                  <div className="flex items-center gap-2 px-1">
                    <h4 className="text-[11px] font-black uppercase tracking-wider text-[#5A5551]">
                      {group.label}
                    </h4>
                    <span className="text-[10px] font-bold text-[#8B8680]">
                      ({group.items.length})
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
                    {group.items.map((hike, index) => {
                      const coverImg = resolveHikeCoverUrl(hike);
                      const menuKey = `${group.order}-${hike.id}-${index}`;
                      const isMenuOpen = openStockMenuId === menuKey;

                      return (
                        <div
                          key={menuKey}
                          onClick={() => onSelectPreview(hike)}
                          className="relative flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl bg-[#FAF8F5] hover:bg-[#FF6600]/10 border border-[#EFEAE4] transition-colors cursor-pointer"
                          title={`Preview ${hike.title}`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <img
                              src={coverImg}
                              alt={hike.title}
                              className="w-9 h-9 rounded-lg object-cover shrink-0 border border-[#E5E1DB]"
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                (e.target as HTMLImageElement).src =
                                  'https://images.unsplash.com/photo-1544735716-392fe2489ffa?auto=format&fit=crop&w=800&q=80';
                              }}
                            />
                            <span
                              className="font-extrabold text-xs text-[#1F1F1F] truncate"
                              title={hike.title}
                            >
                              {hike.title}
                            </span>
                          </div>

                          <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              onClick={() => setOpenStockMenuId(isMenuOpen ? null : menuKey)}
                              className={`p-1.5 rounded-lg border transition-all cursor-pointer ${
                                isMenuOpen
                                  ? 'bg-[#1F1F1F] text-white border-[#1F1F1F]'
                                  : 'bg-white text-[#5A5551] border-[#E5E1DB] hover:bg-[#F0EBE5] hover:text-[#1F1F1F]'
                              }`}
                              title="Actions"
                              aria-label={`Actions for ${hike.title}`}
                            >
                              <MoreHorizontal className="w-4 h-4" />
                            </button>

                            {isMenuOpen && (
                              <div className="absolute right-0 top-full mt-1.5 w-44 bg-white rounded-xl border border-[#E5E1DB] shadow-xl py-1.5 z-40 animate-in fade-in zoom-in-95 duration-100">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenStockMenuId(null);
                                    handleCloneAndEdit(hike);
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs font-bold text-purple-700 hover:bg-purple-50 flex items-center gap-2 cursor-pointer"
                                >
                                  <Copy className="w-3.5 h-3.5" />
                                  <span>Reuse as Draft</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenStockMenuId(null);
                                    onSelectPreview(hike);
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs font-bold text-[#1F1F1F] hover:bg-emerald-50 hover:text-emerald-700 flex items-center gap-2 cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>Preview</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenStockMenuId(null);
                                    setSharingHike(hike);
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs font-bold text-[#128C7E] hover:bg-[#25D366]/10 flex items-center gap-2 cursor-pointer"
                                >
                                  <Share2 className="w-3.5 h-3.5" />
                                  <span>Share</span>
                                </button>
                                <div className="my-1 border-t border-[#F0EBE5]" />
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenStockMenuId(null);
                                    setRemovingStockHike(hike);
                                  }}
                                  className="w-full px-3 py-2 text-left text-xs font-bold text-rose-600 hover:bg-rose-50 flex items-center gap-2 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>Remove from Stock</span>
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
          </div>
        </div>
      ) : viewMode === 'table' ? (
        /* TABULAR VIEW FOR ITINERARY LIBRARY */
        <div className="bg-white rounded-2xl border border-[#E5E1DB] shadow-2xs overflow-hidden">
          <div className="p-4 border-b border-[#F0EBE5] flex items-center justify-between">
            <div>
              <h3 className="text-sm font-black text-[#1F1F1F] tracking-tight">Itinerary Catalog Table</h3>
              <p className="text-[11px] text-[#8B8680] mt-0.5">
                {isStockView
                  ? `Showing ${tableDisplayedHikes.length} stock itinerary record(s)`
                  : `Showing ${tableDisplayedHikes.length} of ${filteredHikes.length} itinerary record(s) ${(!showAllTableEvents && hasMoreTablePast) ? '• (Upcoming + Last 5 Events)' : ''} • Sorted by Hike # (${sortOrder === 'desc' ? 'Highest at Top' : 'Lowest at Top'})`}
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#FAF8F5] border-b border-[#F0EBE5] text-[10px] font-extrabold uppercase text-[#5A5551] tracking-wider">
                  {isStockView ? (
                    <th className="py-3 px-4 min-w-[240px]">Title</th>
                  ) : (
                    <th
                      onClick={() => setSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                      className="py-3 px-4 min-w-[240px] cursor-pointer hover:bg-[#F5EFE6] transition-colors select-none"
                      title="Click to toggle sorting (highest/lowest hike #)"
                    >
                      <div className="flex items-center gap-1.5">
                        <span>Hike # &amp; Title</span>
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-[#E08828]/15 text-[#E08828] font-black normal-case tracking-normal">
                          {sortOrder === 'desc' ? '↓ Highest First' : '↑ Lowest First'}
                        </span>
                      </div>
                    </th>
                  )}
                  {!isStockView && (
                    <>
                      <th className="py-3 px-3 w-[140px]">Category</th>
                      <th className="py-3 px-3 min-w-[170px]">Date &amp; Meeting</th>
                      <th className="py-3 px-3 min-w-[150px]">Stats &amp; Leader</th>
                      <th className="py-3 px-3 w-[130px]">Price (NPR)</th>
                    </>
                  )}
                  <th className="py-3 px-3 w-[110px]">Status</th>
                  <th className="py-3 px-4 w-[190px] text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EBE5]">
                {tableDisplayedHikes.map((hike, index) => {
                  const priceTiers = hike.data?.priceTiers || [];
                  const minPrice =
                    priceTiers.length > 0
                      ? Math.min(...priceTiers.map((t) => t.price))
                      : null;
                  const maxPrice =
                    priceTiers.length > 0
                      ? Math.max(...priceTiers.map((t) => t.price))
                      : null;

                  const coverImg = resolveHikeCoverUrl(hike);
                  const completed = isHikeCompleted(hike);

                  return (
                    <tr key={`${hike.id}-${index}`} className={`${index % 2 === 0 ? 'bg-white' : 'bg-[#FAF8F5]'} hover:bg-[#FF6600]/15 transition-colors cursor-pointer`}>
                      {/* Hike # & Title */}
                      <td className="py-3 px-4 align-middle">
                        <div className="flex items-center gap-3">
                          <img
                            src={coverImg}
                            alt={hike.title}
                            className="w-10 h-10 rounded-xl object-cover shrink-0 border border-[#E5E1DB]"
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              (e.target as HTMLImageElement).src =
                                'https://images.unsplash.com/photo-1544735716-392fe2489ffa?auto=format&fit=crop&w=800&q=80';
                            }}
                          />
                          <div className="space-y-0.5 min-w-0">
                            {!isStockView && (
                              <span className="text-[10px] font-black text-[#E08828] uppercase tracking-wider block">
                                Hike #{hike.data?.hikeNumber || hike.hikeNumber || 'TBA'}
                              </span>
                            )}
                            <span className={`font-extrabold text-xs text-[#1F1F1F] block truncate ${isStockView ? 'max-w-[360px]' : 'max-w-[220px]'}`} title={hike.title}>
                              {hike.title}
                            </span>
                          </div>
                        </div>
                      </td>

                      {!isStockView && (
                        <>
                          {/* Category */}
                          <td className="py-3 px-3 align-middle">
                            <div className="flex flex-col items-start gap-1">
                              <span className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-[#FAF8F5] text-[#5A5551] border border-[#E5E1DB] inline-block whitespace-nowrap">
                                {hike.category}
                              </span>
                              {isCustomTrek(hike) && (
                                <span className="text-[10px] font-extrabold px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-200 whitespace-nowrap">
                                  Custom Trek
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Date & Meeting Location */}
                          <td className="py-3 px-3 align-middle">
                            <div className="space-y-1 text-xs text-[#5A5551]">
                              <div className="flex items-center gap-1.5 font-semibold text-[#1F1F1F]">
                                <Calendar className="w-3.5 h-3.5 text-[#E08828] shrink-0" />
                                <span className="truncate">{hike.data?.hikeDate || 'TBD Date'}</span>
                              </div>
                              {hike.data?.overview?.meetingPoint && (
                                <div className="flex items-center gap-1.5 text-[11px] text-[#8B8680]">
                                  <MapPin className="w-3 h-3 shrink-0" />
                                  <span className="truncate max-w-[150px]">{hike.data.overview.meetingPoint}</span>
                                </div>
                              )}
                            </div>
                          </td>

                          {/* Stats & Leader */}
                          <td className="py-3 px-3 align-middle">
                            <div className="space-[#0.5] text-xs">
                              <div className="font-bold text-[#1F1F1F] truncate">
                                {hike.data?.overview?.approxDistance || 'N/A'} • {hike.data?.overview?.difficulty || 'Moderate'}
                              </div>
                              <div className="text-[11px] text-[#8B8680] truncate">
                                Leader: {hike.data?.teamLeader || 'TBD'} ({hike.data?.maxCapacity || 'TBD'} pax)
                              </div>
                            </div>
                          </td>

                          {/* Price Tier */}
                          <td className="py-3 px-3 align-middle whitespace-nowrap">
                            <span className="text-xs font-black text-[#1F1F1F] bg-[#FAF8F5] px-2.5 py-1 rounded-lg border border-[#E5E1DB]">
                              {minPrice !== null
                                ? `${hike.data?.currency || 'NPR'} ${minPrice.toLocaleString()}${
                                    maxPrice && maxPrice !== minPrice ? '+' : ''
                                  }`
                                : 'Price TBD'}
                            </span>
                          </td>
                        </>
                      )}

                      {/* Status Toggle */}
                      <td className="py-3 px-3 align-middle whitespace-nowrap">
                        {isStockView ? (
                          <span
                            title="Saved in Stock as-is"
                            className="inline-block text-[10px] font-black px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 cursor-default"
                          >
                            ● Stock
                          </span>
                        ) : completed ? (
                          <span
                            title="Completed hike status is locked"
                            className="inline-block text-[10px] font-black px-2.5 py-1 rounded-full bg-stone-100 text-stone-700 border border-stone-300 cursor-default"
                          >
                            ● Completed
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              onToggleStatus(
                                hike.id,
                                hike.status === 'published' ? 'draft' : 'published'
                              )
                            }
                            title="Click to toggle status"
                            className={`text-[10px] font-black px-2.5 py-1 rounded-full cursor-pointer transition-all ${
                              hike.status === 'published'
                                ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200 border border-emerald-300'
                                : 'bg-amber-100 text-amber-800 hover:bg-amber-200 border border-amber-300'
                            }`}
                          >
                            {hike.status === 'published' ? '● Published' : '● Draft'}
                          </button>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="py-3 px-4 align-middle text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-1">
                          {completed || isStockView ? (
                            <button
                              type="button"
                              disabled
                              className="p-1.5 bg-stone-100 text-stone-400 border border-stone-200 rounded-xl cursor-not-allowed"
                              title={
                                isStockView
                                  ? 'Stock itinerary is locked. Reuse/Duplicate to create an editable draft copy.'
                                  : 'Completed hike cannot be edited directly. Create a duplicate copy to edit.'
                              }
                            >
                              <Lock className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSelectEdit(hike)}
                              className="p-1.5 bg-[#FAF8F5] hover:bg-[#E08828] hover:text-white text-[#1F1F1F] border border-[#E5E1DB] rounded-xl transition-all cursor-pointer"
                              title="Edit itinerary"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {completed || isStockView ? (
                            <button
                              type="button"
                              onClick={() => handleCloneAndEdit(hike)}
                              className="px-2 py-1.5 bg-purple-50 hover:bg-purple-600 hover:text-white text-purple-700 border border-purple-200 rounded-xl transition-all cursor-pointer inline-flex items-center gap-1 text-[10px] font-bold"
                              title={isStockView ? 'Reuse this Stock itinerary as a new editable draft' : 'Create a duplicate draft copy to edit'}
                            >
                              <Copy className="w-3.5 h-3.5" />
                              <span>{isStockView ? 'Reuse' : 'Duplicate'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleClone(hike)}
                              className="p-1.5 bg-[#FAF8F5] hover:bg-purple-50 hover:text-purple-700 hover:border-purple-300 text-[#5A5551] border border-[#E5E1DB] rounded-xl transition-all cursor-pointer"
                              title="Duplicate itinerary"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => onSelectPreview(hike)}
                            className="p-1.5 bg-[#FAF8F5] hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-300 text-[#5A5551] border border-[#E5E1DB] rounded-xl transition-all cursor-pointer"
                            title="Preview public page"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => setSharingHike(hike)}
                            className="p-1.5 bg-[#25D366]/10 text-[#128C7E] hover:bg-[#25D366] hover:text-white border border-[#25D366]/30 rounded-xl transition-all cursor-pointer"
                            title="Share & WhatsApp broadcast"
                          >
                            <Share2 className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => (isStockView ? setRemovingStockHike(hike) : handleDelete(hike))}
                            className="p-1.5 text-[#8B8680] hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors cursor-pointer"
                            title={isStockView ? 'Remove from Stock' : 'Delete itinerary'}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* View More / Less Toggle Button for Table */}
          {hasMoreTablePast && (
            <div className="p-3 border-t border-[#F0EBE5] bg-[#FAF8F5] flex justify-center">
              <button
                type="button"
                onClick={() => setShowAllTableEvents((prev) => !prev)}
                className="px-4 py-2 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl text-xs font-bold text-[#1F1F1F] shadow-2xs flex items-center gap-2 transition-all cursor-pointer"
              >
                {showAllTableEvents ? (
                  <>
                    <ChevronUp className="w-4 h-4 text-stone-500" />
                    <span>Show Less (Upcoming + Last 5 Events Only)</span>
                  </>
                ) : (
                  <>
                    <ChevronDown className="w-4 h-4 text-[#E08828]" />
                    <span>View More Past Events ({pastTableHikes.length - 5} more)</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      ) : (
        /* GRID CARDS VIEW */
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-5">
          {filteredHikes.map((hike, index) => {
            const priceTiers = hike.data?.priceTiers || [];
            const minPrice =
              priceTiers.length > 0
                ? Math.min(...priceTiers.map((t) => t.price))
                : null;
            const maxPrice =
              priceTiers.length > 0
                ? Math.max(...priceTiers.map((t) => t.price))
                : null;

            const coverImg = resolveHikeCoverUrl(hike);
            const completed = isHikeCompleted(hike);

            return (
              <div
                key={`card-${hike.id}-${index}`}
                id={`hike-card-${hike.id}`}
                onClick={isStockView ? () => onSelectPreview(hike) : undefined}
                className={`group bg-white rounded-3xl border border-[#E5E1DB] hover:border-[#D5D0C9] overflow-hidden shadow-2xs hover:shadow-md transition-all flex flex-col justify-between ${isStockView ? 'cursor-pointer' : ''}`}
              >
                {/* Option 1: Top Header Cover Image Banner */}
                <div className="relative h-36 sm:h-40 w-full overflow-hidden bg-neutral-900 shrink-0">
                  <img
                    src={coverImg}
                    alt={hike.title}
                    className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                    referrerPolicy="no-referrer"
                    onError={(e) => {
                      (e.target as HTMLImageElement).src =
                        'https://images.unsplash.com/photo-1544735716-392fe2489ffa?auto=format&fit=crop&w=800&q=80';
                    }}
                  />
                  {/* Subtle Gradient Overlay */}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-black/40" />

                  {/* Top Floating Badges */}
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-black uppercase tracking-wider px-2.5 py-1 rounded-lg bg-black/60 backdrop-blur-md text-white border border-white/20 shadow-xs">
                        Hike #{hike.data?.hikeNumber || hike.hikeNumber || 'TBA'}
                      </span>
                      <span className="text-[10px] font-bold px-2 py-1 rounded-lg bg-white/20 backdrop-blur-md text-white border border-white/20 truncate max-w-[120px]">
                        {hike.category}
                      </span>
                    </div>

                    {isStockView ? (
                      <span
                        title="Saved in Stock as-is"
                        className="text-[10px] font-black px-2.5 py-1 rounded-full backdrop-blur-md shadow-xs bg-indigo-600/90 text-white border border-indigo-300/40 cursor-default"
                      >
                        ● Stock
                      </span>
                    ) : completed ? (
                      <span
                        title="Completed hike status is locked"
                        className="text-[10px] font-black px-2.5 py-1 rounded-full backdrop-blur-md shadow-xs bg-stone-800/85 text-white border border-white/25 cursor-default"
                      >
                        ● Completed
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleStatus(
                            hike.id,
                            hike.status === 'published' ? 'draft' : 'published'
                          );
                        }}
                        title="Click to toggle status"
                        className={`text-[10px] font-black px-2.5 py-1 rounded-full cursor-pointer transition-all backdrop-blur-md shadow-xs ${
                          hike.status === 'published'
                            ? 'bg-emerald-500/90 hover:bg-emerald-500 text-white border border-emerald-300/40'
                            : 'bg-amber-500/90 hover:bg-amber-500 text-white border border-amber-300/40'
                        }`}
                      >
                        {hike.status === 'published' ? '● Published' : '● Draft'}
                      </button>
                    )}
                  </div>

                  {/* Price Tag Floating on Bottom Right of Banner */}
                  <div className="absolute bottom-2.5 right-3">
                    <span className="text-xs font-black text-white bg-[#E08828] px-2.5 py-1 rounded-lg shadow-sm">
                      {minPrice !== null
                        ? `${hike.data?.currency || 'NPR'} ${minPrice.toLocaleString()}${
                            maxPrice && maxPrice !== minPrice ? `+` : ''
                          }`
                        : 'Price TBD'}
                    </span>
                  </div>
                </div>

                {/* Card Lower Content Section */}
                <div className="p-5 flex-1 flex flex-col justify-between">
                  <div>
                    {/* Hike Title */}
                    <h3 className="text-base font-black text-[#1F1F1F] leading-snug line-clamp-2 group-hover:text-[#E08828] transition-colors">
                      {hike.title}
                    </h3>

                    {/* Date & Meeting */}
                    <div className="mt-3 space-y-1.5 text-xs text-[#5A5551]">
                      <div className="flex items-center gap-2">
                        <Calendar className="w-3.5 h-3.5 text-[#E08828] shrink-0" />
                        <span className="font-semibold text-[#1F1F1F]">
                          {hike.data?.hikeDate || 'Date to be announced'}
                        </span>
                      </div>

                      {hike.data?.overview?.meetingPoint && (
                        <div className="flex items-center gap-2">
                          <MapPin className="w-3.5 h-3.5 text-[#8B8680] shrink-0" />
                          <span className="truncate">{hike.data.overview.meetingPoint}</span>
                        </div>
                      )}
                    </div>

                    {/* Route Quick Stats */}
                    <div className="grid grid-cols-2 gap-2 mt-4 p-3 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] text-[11px]">
                      <div>
                        <span className="text-[#8B8680] block text-[10px]">Distance & Difficulty</span>
                        <span className="font-bold text-[#1F1F1F] truncate block">
                          {hike.data?.overview?.approxDistance || 'N/A'} • {hike.data?.overview?.difficulty || 'Moderate'}
                        </span>
                      </div>
                      <div>
                        <span className="text-[#8B8680] block text-[10px]">Leader & Capacity</span>
                        <span className="font-bold text-[#3D3A37] truncate block">
                          {hike.data?.teamLeader || 'TBD'} • {hike.data?.maxCapacity || 'TBD'} pax
                        </span>
                      </div>
                    </div>

                    {/* Meta items badge row */}
                    <div className="flex items-center gap-2 mt-3 text-[10px] text-[#8B8680]">
                      <span>{hike.data?.itineraryDays?.length || 1}-Day Plan</span>
                      <span>•</span>
                      <span>{hike.data?.costIncludes?.length || 0} Inclusions</span>
                      <span>•</span>
                      <span>{hike.data?.addOns?.length || 0} Add-ons</span>
                    </div>
                  </div>

                  {/* Card Action Row */}
                  <div
                    onClick={isStockView ? (e) => e.stopPropagation() : undefined}
                    className="pt-4 mt-4 border-t border-[#F0EBE5] flex items-center justify-between gap-1.5"
                  >
                    <div className="flex items-center gap-1.5">
                      {/* Edit Button */}
                      {completed || isStockView ? (
                        <button
                          id={`btn-edit-${hike.id}`}
                          type="button"
                          disabled
                          className="flex items-center gap-1 px-3 py-1.5 bg-stone-100 text-stone-400 border border-stone-200 rounded-xl text-xs font-bold cursor-not-allowed"
                          title={
                            isStockView
                              ? 'Stock itinerary is locked. Reuse/Duplicate to create an editable draft copy.'
                              : 'Completed hike cannot be edited directly. Create a duplicate copy to edit.'
                          }
                        >
                          <Lock className="w-3.5 h-3.5" />
                          <span>Locked</span>
                        </button>
                      ) : (
                        <button
                          id={`btn-edit-${hike.id}`}
                          type="button"
                          onClick={() => onSelectEdit(hike)}
                          className="flex items-center gap-1 px-3 py-1.5 bg-[#FAF8F5] hover:bg-[#E08828] hover:text-white text-[#1F1F1F] border border-[#E5E1DB] rounded-xl text-xs font-bold transition-all cursor-pointer"
                          title="Edit this itinerary"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                      )}

                      {/* Duplicate / Clone Button */}
                      {completed || isStockView ? (
                        <button
                          id={`btn-clone-${hike.id}`}
                          type="button"
                          onClick={() => handleCloneAndEdit(hike)}
                          className="flex items-center gap-1 px-2.5 py-1.5 bg-purple-50 hover:bg-purple-600 hover:text-white text-purple-700 border border-purple-200 rounded-xl text-xs font-bold transition-all cursor-pointer"
                          title={isStockView ? 'Reuse this Stock itinerary as a new editable draft' : 'Create a duplicate draft copy to edit'}
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>{isStockView ? 'Reuse' : 'Duplicate'}</span>
                        </button>
                      ) : (
                        <button
                          id={`btn-clone-${hike.id}`}
                          type="button"
                          onClick={() => handleClone(hike)}
                          className="p-1.5 bg-[#FAF8F5] hover:bg-purple-50 hover:text-purple-700 hover:border-purple-300 text-[#5A5551] border border-[#E5E1DB] rounded-xl transition-all cursor-pointer"
                          title="Duplicate / Copy as new hike"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      )}

                      {/* Preview Button */}
                      <button
                        id={`btn-preview-${hike.id}`}
                        type="button"
                        onClick={() => onSelectPreview(hike)}
                        className="p-1.5 bg-[#FAF8F5] hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-300 text-[#5A5551] border border-[#E5E1DB] rounded-xl transition-all cursor-pointer"
                        title="Preview public full-page itinerary"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>

                      {/* Share Modal Trigger */}
                      <button
                        id={`btn-share-${hike.id}`}
                        type="button"
                        onClick={() => setSharingHike(hike)}
                        className="flex items-center gap-1 px-2.5 py-1.5 bg-[#25D366]/10 text-[#128C7E] hover:bg-[#25D366] hover:text-white border border-[#25D366]/30 rounded-xl text-xs font-bold transition-all cursor-pointer"
                        title="Share link & WhatsApp broadcast"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Share</span>
                      </button>
                    </div>

                    {/* Delete Button */}
                    <button
                      id={`btn-delete-${hike.id}`}
                      type="button"
                      onClick={() => (isStockView ? setRemovingStockHike(hike) : handleDelete(hike))}
                      className="p-1.5 text-[#8B8680] hover:text-rose-600 hover:bg-rose-50 rounded-xl transition-colors cursor-pointer"
                      title={isStockView ? 'Remove from Stock' : 'Delete hike'}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Share Modal */}
      {activeSharingHike && (
        <ShareHikeModal
          hike={activeSharingHike}
          onClose={() => setSharingHike(null)}
          onStatusChange={
            isHikeCompleted(activeSharingHike)
              ? undefined
              : (newStatus) => {
                  onToggleStatus(activeSharingHike.id, newStatus);
                  setSharingHike({ ...activeSharingHike, status: newStatus });
                }
          }
          onPreview={() => {
            const h = activeSharingHike;
            setSharingHike(null);
            onSelectPreview(h);
          }}
        />
      )}

      {/* Custom Delete Confirmation Modal */}
      {deletingHike && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl max-w-md w-full border border-[#E5E1DB] p-6 shadow-2xl animate-in zoom-in-95 duration-200">
            <h3 className="text-lg font-black text-[#1F1F1F]">Delete Itinerary?</h3>
            <p className="text-xs text-[#5A5551] mt-2 leading-relaxed">
              Are you sure you want to permanently delete <strong className="text-[#1F1F1F]">"{deletingHike.title}" (Hike #{deletingHike.hikeNumber || deletingHike.data?.hikeNumber || 'TBA'})</strong>? 
              This will remove it from your itinerary library.
            </p>
            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                onClick={() => setDeletingHike(null)}
                className="px-4 py-2.5 bg-[#FAF8F5] border border-[#E5E1DB] hover:bg-[#F0EBE5] text-[#5A5551] rounded-xl font-bold text-xs transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmDelete}
                className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold text-xs shadow-xs transition-colors cursor-pointer"
              >
                Permanently Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Remove from Stock Confirmation Modal */}
      {removingStockHike && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl max-w-md w-full border border-[#E5E1DB] p-6 shadow-2xl animate-in zoom-in-95 duration-200">
            <h3 className="text-lg font-black text-[#1F1F1F]">Remove from Stock?</h3>
            <p className="text-xs text-[#5A5551] mt-2 leading-relaxed">
              Remove <strong className="text-[#1F1F1F]">"{removingStockHike.title}" (Hike #{removingStockHike.hikeNumber || removingStockHike.data?.hikeNumber || 'TBA'})</strong> from your Stock library? Your original past hike record will remain untouched.
            </p>
            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                onClick={() => setRemovingStockHike(null)}
                className="px-4 py-2.5 bg-[#FAF8F5] border border-[#E5E1DB] hover:bg-[#F0EBE5] text-[#5A5551] rounded-xl font-bold text-xs transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmRemoveFromStock}
                className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl font-bold text-xs shadow-xs transition-colors cursor-pointer"
              >
                Remove from Stock
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Multi-Select Fetch Hikes to Stock Modal */}
      {showFetchStockModal && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[85vh] flex flex-col border border-[#E5E1DB] shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-[#F0EBE5] flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-black text-[#1F1F1F]">Fetch Hikes / Treks to Stock</h3>
                <p className="text-[11px] text-[#8B8680] mt-0.5">
                  Select multiple itineraries to copy as-is into Stock for future reuse.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowFetchStockModal(false)}
                className="p-2 text-[#8B8680] hover:text-[#1F1F1F] hover:bg-[#FAF8F5] rounded-xl cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Search & Category Controls */}
            <div className="px-6 py-3 border-b border-[#F0EBE5] bg-[#FAF8F5] space-y-2.5">
              <div className="relative">
                <Search className="w-4 h-4 text-[#8B8680] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search hikes by number or title..."
                  value={fetchSearchQuery}
                  onChange={(e) => setFetchSearchQuery(e.target.value)}
                  className="w-full text-xs pl-9 pr-4 py-2 bg-white border border-[#E5E1DB] rounded-xl text-[#1F1F1F] placeholder-[#8B8680] focus:outline-none focus:ring-1 focus:ring-[#E08828]"
                />
              </div>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1 overflow-x-auto">
                  {['all', 'Day Hikes', 'Overnight Bus Hikes', 'Multi Day Treks', 'Subscription Hikes'].map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setFetchCategoryFilter(cat)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold whitespace-nowrap cursor-pointer ${
                        fetchCategoryFilter === cat
                          ? 'bg-[#E08828] text-white'
                          : 'bg-white text-[#5A5551] border border-[#E5E1DB]'
                      }`}
                    >
                      {cat === 'all' ? 'All' : cat}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const unstockedVisible = fetchModalCandidates
                      .filter((h) => !stockedSourceIds.has(h.id))
                      .map((h) => h.id);
                    const allSelected =
                      unstockedVisible.length > 0 &&
                      unstockedVisible.every((id) => selectedToStockIds.has(id));
                    if (allSelected) {
                      setSelectedToStockIds((prev) => {
                        const next = new Set(prev);
                        unstockedVisible.forEach((id) => next.delete(id));
                        return next;
                      });
                    } else {
                      setSelectedToStockIds((prev) => {
                        const next = new Set(prev);
                        unstockedVisible.forEach((id) => next.add(id));
                        return next;
                      });
                    }
                  }}
                  className="text-[11px] font-bold text-[#E08828] hover:underline cursor-pointer whitespace-nowrap"
                >
                  Toggle Visible Unstocked
                </button>
              </div>
            </div>

            {/* Candidate List */}
            <div className="flex-1 overflow-y-auto divide-y divide-[#F0EBE5]">
              {fetchModalCandidates.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#8B8680]">
                  No matching itineraries found.
                </div>
              ) : (
                fetchModalCandidates.map((h) => {
                  const alreadyInStock = stockedSourceIds.has(h.id);
                  const checked = alreadyInStock || selectedToStockIds.has(h.id);
                  return (
                    <label
                      key={h.id}
                      className={`flex items-center gap-3 px-6 py-3 transition-colors ${
                        alreadyInStock
                          ? 'bg-[#FAF8F5] opacity-65 cursor-default'
                          : checked
                          ? 'bg-[#E08828]/8 cursor-pointer'
                          : 'hover:bg-[#FAF8F5] cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={alreadyInStock}
                        onChange={() => !alreadyInStock && toggleSelectForStock(h.id)}
                        className="sr-only"
                      />
                      <span
                        className={`w-4.5 h-4.5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                          alreadyInStock
                            ? 'bg-emerald-500 border-emerald-500 text-white'
                            : checked
                            ? 'bg-[#E08828] border-[#E08828] text-white'
                            : 'bg-white border-[#D5D0C9]'
                        }`}
                      >
                        {checked && <Check className="w-3 h-3" />}
                      </span>
                      <img
                        src={resolveHikeCoverUrl(h)}
                        alt={h.title}
                        className="w-9 h-9 rounded-lg object-cover shrink-0 border border-[#E5E1DB]"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src =
                            'https://images.unsplash.com/photo-1544735716-392fe2489ffa?auto=format&fit=crop&w=800&q=80';
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[10px] font-black text-[#E08828] uppercase">
                            Hike #{h.data?.hikeNumber || h.hikeNumber || 'TBA'}
                          </span>
                          <span className="text-[10px] font-bold text-[#8B8680] truncate">
                            {h.category}
                          </span>
                        </div>
                        <div className="text-xs font-extrabold text-[#1F1F1F] truncate">
                          {h.title}
                        </div>
                        <div className="text-[10px] text-[#8B8680] truncate">
                          {h.data?.hikeDate || 'TBD Date'} • {h.data?.itineraryDays?.length || 1}-Day Plan
                        </div>
                      </div>
                      {alreadyInStock ? (
                        <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap">
                          In Stock
                        </span>
                      ) : (
                        <span
                          className={`text-[10px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${
                            h.status === 'published'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {h.status === 'published' ? 'Published' : 'Draft'}
                        </span>
                      )}
                    </label>
                  );
                })
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-4 border-t border-[#F0EBE5] bg-[#FAF8F5] flex items-center justify-between gap-3">
              <span className="text-xs font-bold text-[#5A5551]">
                {selectedToStockIds.size} selected
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowFetchStockModal(false)}
                  className="px-4 py-2 bg-white border border-[#E5E1DB] hover:bg-[#F0EBE5] text-[#5A5551] rounded-xl font-bold text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={selectedToStockIds.size === 0 || savingStock}
                  onClick={handleAddSelectedToStock}
                  className="px-4 py-2 bg-[#E08828] hover:bg-[#c9741c] disabled:opacity-50 text-white rounded-xl font-bold text-xs shadow-xs cursor-pointer"
                >
                  {savingStock
                    ? 'Saving...'
                    : `Add ${selectedToStockIds.size || ''} to Stock`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
