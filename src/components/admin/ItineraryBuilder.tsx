import React, { useState, useEffect } from 'react';
import {
  TrekItineraryData,
  TrekFaqItem,
  INITIAL_ITINERARY_TEMPLATE,
  normalizeItineraryData,
  SavedHikeRecord,
  PriceTier,
  AddOnItem,
  ItineraryDay,
  SafetyRule,
  formatSingleDate,
  formatDateRange,
  getEventPhotos
} from '../../data/defaultItineraryTemplate';
import { ItineraryPreview } from './ItineraryPreview';
import { ShareHikeModal } from './ShareHikeModal';
import { ImageCropperModal } from './ImageCropperModal';
import { apiFetch, clearApiCache, uploadImageToR2WithProgress } from '../../services/api';
import {
  getAdminDeviceMetadata,
  hasValidHikeNumber,
  toDraftHikeNumberKey,
  toStockHikeNumberKey,
  computeNextHikeNumber,
  isHikeCompleted,
} from '../../adminUtils';
import { db } from '../../lib/firebase';
// Firestore methods removed as app now uses Cloudflare D1 for storage
import {
  Eye,
  Plus,
  Trash2,
  RotateCcw,
  Sparkles,
  CheckCircle,
  FileText,
  DollarSign,
  Calendar,
  CalendarDays,
  Mountain,
  CheckSquare,
  XCircle,
  Layers,
  HelpCircle,
  Clock,
  MapPin,
  Save,
  ArrowLeft,
  Share2,
  Copy,
  Check,
  Radio,
  Loader2,
  ChevronRight,
  RefreshCw,
  Image as ImageIcon,
  Upload,
  Link as LinkIcon,
  Moon,
  ArrowUp,
  ArrowDown,
  Lock
} from 'lucide-react';

interface ItineraryBuilderProps {
  initialRecord?: SavedHikeRecord | null;
  initialViewMode?: 'edit' | 'preview';
  existingHikes?: SavedHikeRecord[];
  onAllocateHikeNumber?: () => Promise<string>;
  onBackToList?: () => void;
  onSaveRecord?: (record: SavedHikeRecord) => void;
  onCloneHike?: (hikeId: string, openInEditor?: boolean) => void;
}

export const ItineraryBuilder: React.FC<ItineraryBuilderProps> = ({
  initialRecord,
  initialViewMode = 'edit',
  existingHikes = [],
  onAllocateHikeNumber,
  onBackToList,
  onSaveRecord,
  onCloneHike,
}) => {
  const draftKey = initialRecord?.id ? `wnw_itinerary_draft_${initialRecord.id}` : 'wnw_itinerary_new_draft';

  const [formData, setFormData] = useState<TrekItineraryData>(() => {
    if (initialRecord?.data) {
      return normalizeItineraryData(initialRecord.data);
    }
    const saved = localStorage.getItem(draftKey);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return normalizeItineraryData(parsed);
      } catch (e) {
        return normalizeItineraryData(null);
      }
    }
    return normalizeItineraryData(null);
  });

  const [currentStatus, setCurrentStatus] = useState<'draft' | 'published' | 'archived' | 'stock'>(
    initialRecord?.status || 'draft'
  );
  const [recordId, setRecordId] = useState<string | undefined>(initialRecord?.id);
  const isCompletedLocked = Boolean(initialRecord && isHikeCompleted(initialRecord));

  const [viewMode, setViewMode] = useState<'edit' | 'preview'>(initialViewMode);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [isResetConfirmOpen, setIsResetConfirmOpen] = useState(false);
  const [copiedFaqLink, setCopiedFaqLink] = useState(false);
  
  // Image Uploading & Cropping States
  const [croppingImage, setCroppingImage] = useState<string | null>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Resize image client-side via canvas (max 1600px, 0.85 quality) and upload directly to Cloudflare R2
  const handleUploadPhotoFile = async (file: File) => {
    if (!file) return;
    setIsUploadingPhoto(true);
    setUploadProgress(0);
    setUploadError(null);

    try {
      // 1. Resize/compress image client-side via canvas to ensure fast upload and small footprint (~150KB-300KB)
      const blob: Blob = await new Promise((resolve) => {
        const img = new Image();
        const reader = new FileReader();

        reader.onload = (e) => {
          img.src = e.target?.result as string;
        };

        img.onload = () => {
          const maxDim = 1600;
          let w = img.width;
          let h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) {
              h = Math.round((maxDim / w) * h);
              w = maxDim;
            } else {
              w = Math.round((maxDim / h) * w);
              h = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, w, h);
            canvas.toBlob(
              (b) => {
                resolve(b || file);
              },
              'image/jpeg',
              0.85
            );
          } else {
            resolve(file);
          }
        };

        img.onerror = () => {
          resolve(file);
        };

        reader.readAsDataURL(file);
      });

      // 2. Upload directly to Cloudflare R2 Storage with progress tracking
      const result = await uploadImageToR2WithProgress(blob, 'covers', (pct) => {
        setUploadProgress(pct);
      });

      if (!result?.url) {
        throw new Error('Failed to retrieve uploaded image URL from Cloudflare');
      }

      // 3. Append to event photos array
      const current = getEventPhotos(formData.coverImageUrl);
      if (current.length < 10) {
        const updated = [...current, { url: result.url, caption: '' }];
        updateData((prev) => ({ ...prev, coverImageUrl: JSON.stringify(updated) }));
        // If it's the very first photo (cover), open cropping tool to frame the card preview
        if (current.length === 0) {
          setCroppingImage(result.url);
        }
      }
    } catch (err: any) {
      console.error('Photo upload failed:', err);
      setUploadError(err.message || 'Failed to upload photo. Please check your connection.');
      setTimeout(() => setUploadError(null), 5000);
    } finally {
      setIsUploadingPhoto(false);
      setUploadProgress(null);
    }
  };

  // Hike Date Interactive Calendar States
  const [datePickerMode, setDatePickerMode] = useState<'single' | 'range' | 'custom'>('single');
  const [singleDateInput, setSingleDateInput] = useState<string>('');
  const [rangeStartInput, setRangeStartInput] = useState<string>('');
  const [rangeEndInput, setRangeEndInput] = useState<string>('');

  // Section 4, 5, 7: List format raw multiline text states
  const [includesInputText, setIncludesInputText] = useState<string>(() => {
    const normalized = normalizeItineraryData(initialRecord?.data);
    return (normalized.costIncludes || []).join('\n');
  });
  const [excludesInputText, setExcludesInputText] = useState<string>(() => {
    const normalized = normalizeItineraryData(initialRecord?.data);
    return (normalized.costExcludes || []).join('\n');
  });
  const [dayScheduleTexts, setDayScheduleTexts] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    const normalized = normalizeItineraryData(initialRecord?.data);
    const days = normalized.itineraryDays || [];
    days.forEach((d) => {
      map[d.id] = (d.items || []).map((it) => (it.time ? `${it.time} - ${it.activity}` : it.activity)).join('\n');
    });
    return map;
  });
  const [tierIncludesTexts, setTierIncludesTexts] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    (formData.priceTiers || []).forEach((t) => {
      if (Array.isArray(t.includes)) {
        map[t.id] = t.includes.join('\n');
      }
    });
    return map;
  });

  useEffect(() => {
    if (initialRecord) {
      const normalized = normalizeItineraryData(initialRecord.data);
      setFormData(normalized);
      setCurrentStatus(initialRecord.status || 'draft');
      setRecordId(initialRecord.id);
      setIncludesInputText((normalized.costIncludes || []).join('\n'));
      setExcludesInputText((normalized.costExcludes || []).join('\n'));
      const map: Record<string, string> = {};
      (normalized.itineraryDays || []).forEach((d) => {
        map[d.id] = (d.items || []).map((it) => (it.time ? `${it.time} - ${it.activity}` : it.activity)).join('\n');
      });
      setDayScheduleTexts(map);
      const tierMap: Record<string, string> = {};
      (normalized.priceTiers || []).forEach((t) => {
        if (Array.isArray(t.includes)) {
          tierMap[t.id] = t.includes.join('\n');
        }
      });
      setTierIncludesTexts(tierMap);
      if (normalized.isCustomTrek) {
        setDatePickerMode('custom');
      } else if (normalized.category === 'Multi Day Treks') {
        setDatePickerMode('range');
      }
    } else {
      const blank = normalizeItineraryData(null);
      setFormData(blank);
      setCurrentStatus('draft');
      setRecordId(undefined);
      setIncludesInputText((blank.costIncludes || []).join('\n'));
      setExcludesInputText((blank.costExcludes || []).join('\n'));
      const map: Record<string, string> = {};
      (blank.itineraryDays || []).forEach((d) => {
        map[d.id] = (d.items || []).map((it) => (it.time ? `${it.time} - ${it.activity}` : it.activity)).join('\n');
      });
      setDayScheduleTexts(map);
      setTierIncludesTexts({});
    }
  }, [initialRecord]);

  // Helper to parse multiline schedule text to structured DayItem[]
  const parseScheduleLines = (text: string, dayId: string) => {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    return lines.map((line, idx) => {
      // Matches: "06:30 AM - Meeting", "6:00 AM : Departs", "08:00 AM Breakfast", "7am - Walk"
      const match = line.match(/^(\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm)?)\s*(?:[-–—:|]\s*|\s{2,}|\s+)(.*)$/i);
      if (match && match[1] && match[2]) {
        return {
          id: `item-${idx + 1}-${dayId}`,
          time: match[1].trim().toUpperCase(),
          activity: match[2].trim(),
        };
      }
      const timeOnlyMatch = line.match(/^(\d{1,2}(?::\d{2})?\s*(?:AM|PM|am|pm))\s+(.*)$/i);
      if (timeOnlyMatch && timeOnlyMatch[1] && timeOnlyMatch[2]) {
        return {
          id: `item-${idx + 1}-${dayId}`,
          time: timeOnlyMatch[1].trim().toUpperCase(),
          activity: timeOnlyMatch[2].trim(),
        };
      }
      return {
        id: `item-${idx + 1}-${dayId}`,
        time: '',
        activity: line,
      };
    });
  };

  // Helper to parse pasted package pricing options & separate per-package inclusion lists
  const parsePackageOptionsAndIncludes = (text: string) => {
    const rawLines = text.replace(/\r\n/g, '\n').split('\n');
    const blocks: Array<{
      label: string;
      price: number;
      currency: 'USD' | 'NPR' | null;
      includes: string[];
    }> = [];
    let currentBlock: {
      label: string;
      price: number;
      currency: 'USD' | 'NPR' | null;
      includes: string[];
    } | null = null;

    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      const headerCandidate = trimmed
        .replace(/^#{1,6}\s*/, '')
        .replace(/^[-•*]\s+/, '')
        .replace(/\*{1,2}|__/g, '')
        .trim();

      const headerMatch = headerCandidate.match(
        /^(.+?)\s*(?:[:\-–—|]+|\s+)\s*(?:(USD|US\$|\$|NPR|NRS\.?|RS\.?)\s*([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(USD|NPR|NRS\.?|RS\.?))\s*(?:\/-|\s*(?:per|\/)\s*(?:person|pax|hiker|trek|trip|head))?\s*$/i
      );

      if (headerMatch) {
        const label = headerMatch[1].trim().replace(/[:\-–—|]+$/, '').trim();
        const currToken = (headerMatch[2] || headerMatch[5] || '').toUpperCase();
        const priceRaw = (headerMatch[3] || headerMatch[4] || '').replace(/,/g, '');
        const parsedPrice = Number(priceRaw);

        if (label && !Number.isNaN(parsedPrice) && parsedPrice > 0) {
          const detectedCurrency: 'USD' | 'NPR' | null =
            currToken === 'USD' || currToken === 'US$' || currToken === '$'
              ? 'USD'
              : currToken.startsWith('NPR') || currToken.startsWith('NRS') || currToken.startsWith('RS')
              ? 'NPR'
              : null;

          currentBlock = {
            label,
            price: parsedPrice,
            currency: detectedCurrency,
            includes: [],
          };
          blocks.push(currentBlock);
          continue;
        }
      }

      if (currentBlock) {
        const cleanedLine = trimmed
          .replace(/^[-•*]\s*/, '')
          .replace(/^\d+\.\s*/, '')
          .trim();
        if (cleanedLine) {
          currentBlock.includes.push(cleanedLine);
        }
      }
    }

    return blocks;
  };

  // Section 4: Cost Includes text change handler
  const handleIncludesTextChange = (text: string) => {
    if (isCompletedLocked) return;
    setIncludesInputText(text);
    const cleaned = text
      .split('\n')
      .map((l) => l.trim().replace(/^[-•*]\s*/, '').replace(/^\d+\.\s*/, ''))
      .filter(Boolean);
    updateData((prev) => ({ ...prev, costIncludes: cleaned }));
  };

  // Section 4: Per-package inclusion text change handler
  const handleTierIncludesTextChange = (tierId: string, text: string) => {
    if (isCompletedLocked) return;
    setTierIncludesTexts((prev) => ({ ...prev, [tierId]: text }));
    const cleaned = text
      .split('\n')
      .map((l) => l.trim().replace(/^[-•*]\s*/, '').replace(/^\d+\.\s*/, ''))
      .filter(Boolean);
    updateData((prev) => ({
      ...prev,
      priceTiers: (prev.priceTiers || []).map((t) =>
        t.id === tierId ? { ...t, includes: cleaned } : t
      ),
    }));
  };

  const handleRemoveTierIncludes = (tierId: string) => {
    if (isCompletedLocked) return;
    setTierIncludesTexts((prev) => {
      const next = { ...prev };
      delete next[tierId];
      return next;
    });
    updateData((prev) => ({
      ...prev,
      priceTiers: (prev.priceTiers || []).map((t) => {
        if (t.id !== tierId) return t;
        const { includes: _removed, ...rest } = t;
        return rest;
      }),
    }));
  };

  // Section 4: Smart paste handler to auto-detect package price options & package-wise inclusions
  const handleIncludesPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (isCompletedLocked) return;
    const pastedText = e.clipboardData?.getData('text') || '';
    if (!pastedText.trim()) return;

    const blocks = parsePackageOptionsAndIncludes(pastedText);
    const currentText = includesInputText.trim();
    const el = e.currentTarget;
    const isReplacingAll =
      el.selectionStart === 0 && el.selectionEnd === el.value.length;

    const shouldSplit =
      blocks.length >= 2 ||
      (blocks.length === 1 &&
        blocks[0].includes.length > 0 &&
        (!currentText || isReplacingAll));

    if (!shouldSplit) return;

    e.preventDefault();

    const baseTs = Date.now();
    const nextTierTexts: Record<string, string> = {};
    const newTiers: PriceTier[] = blocks.map((b, idx) => {
      const id = `tier-${baseTs}-${idx + 1}`;
      nextTierTexts[id] = b.includes.join('\n');
      return {
        id,
        label: b.label,
        price: b.price,
        includes: b.includes,
      };
    });

    const detectedCurrency = blocks.find((b) => b.currency !== null)?.currency;

    const defaultIncludesText = INITIAL_ITINERARY_TEMPLATE.costIncludes.join('\n').trim();
    const isUntouchedDefaultIncludes =
      !currentText || currentText === defaultIncludesText || isReplacingAll;

    if (isUntouchedDefaultIncludes) {
      setIncludesInputText('');
    }
    setTierIncludesTexts(nextTierTexts);

    updateData((prev) => ({
      ...prev,
      currency: detectedCurrency || prev.currency,
      priceTiers: newTiers,
      costIncludes: isUntouchedDefaultIncludes ? [] : prev.costIncludes,
    }));

    const currLabel = detectedCurrency || formData.currency;
    setSaveStatus(
      `Auto-detected ${newTiers.length} Package ${newTiers.length === 1 ? 'Option' : 'Options'} (${currLabel}) & separate inclusion lists!`
    );
    setTimeout(() => setSaveStatus(null), 4000);
  };

  // Section 5: Cost Excludes text change handler
  const handleExcludesTextChange = (text: string) => {
    if (isCompletedLocked) return;
    setExcludesInputText(text);
    const cleaned = text
      .split('\n')
      .map((l) => l.trim().replace(/^[-•*]\s*/, '').replace(/^\d+\.\s*/, ''))
      .filter(Boolean);
    updateData((prev) => ({ ...prev, costExcludes: cleaned }));
  };

  // Helper to parse pasted multi-day / night itinerary blocks into structured ItineraryDay[]
  const parseMultiDayItinerary = (text: string) => {
    const rawLines = text.replace(/\r\n/g, '\n').split('\n');
    const blocks: Array<{ type: 'day' | 'night'; title: string; lines: string[] }> = [];
    let currentBlock: { type: 'day' | 'night'; title: string; lines: string[] } | null = null;

    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;

      const headerCandidate = trimmed
        .replace(/^#{1,6}\s*/, '')
        .replace(/^[-•*]\s+/, '')
        .replace(/\*{1,2}|__/g, '')
        .trim();

      const headerMatch = headerCandidate.match(
        /^(day|night)\s*0*(\d+)(?:\s*[:\-–—.|]\s*(.*))?$/i
      );

      if (headerMatch) {
        const kind = headerMatch[1].toLowerCase() === 'night' ? 'night' : 'day';
        const rawTitle = (headerMatch[3] || '').trim();
        currentBlock = {
          type: kind,
          title: rawTitle || (kind === 'night' ? 'Overnight Stage' : 'Trek Stage'),
          lines: [],
        };
        blocks.push(currentBlock);
      } else if (currentBlock) {
        const cleanedLine = trimmed.replace(/^[-•*]\s+/, '').trim();
        if (cleanedLine) {
          currentBlock.lines.push(cleanedLine);
        }
      }
    }

    return blocks;
  };

  // Section 7: Day schedule text change handler
  const handleDayScheduleTextChange = (dayId: string, text: string) => {
    if (isCompletedLocked) return;
    setDayScheduleTexts((prev) => ({ ...prev, [dayId]: text }));
    const parsed = parseScheduleLines(text, dayId);
    updateData((prev) => ({
      ...prev,
      itineraryDays: (prev.itineraryDays || []).map((d) =>
        d.id === dayId ? { ...d, items: parsed } : d
      ),
    }));
  };

  // Section 7: Smart paste handler to auto-detect Day / Night blocks and create separate cards
  const handleDaySchedulePaste = (
    dayId: string,
    e: React.ClipboardEvent<HTMLTextAreaElement>
  ) => {
    if (isCompletedLocked) return;
    const pastedText = e.clipboardData?.getData('text') || '';
    if (!pastedText.trim()) return;

    const blocks = parseMultiDayItinerary(pastedText);
    const currentText = (dayScheduleTexts[dayId] || '').trim();
    const el = e.currentTarget;
    const isReplacingAll =
      el.selectionStart === 0 && el.selectionEnd === el.value.length;

    const shouldSplit =
      blocks.length >= 2 ||
      (blocks.length === 1 &&
        blocks[0].lines.length > 0 &&
        (!currentText || isReplacingAll));

    if (!shouldSplit) return;

    e.preventDefault();

    const baseTs = Date.now();
    const newTextEntries: Record<string, string> = {};
    const parsedDays: ItineraryDay[] = blocks.map((block, idx) => {
      const newId = `${block.type}-${baseTs}-${idx + 1}`;
      const scheduleText = block.lines.join('\n');
      newTextEntries[newId] = scheduleText;
      return {
        id: newId,
        dayNumber: idx + 1,
        type: block.type,
        title: block.title,
        items: parseScheduleLines(scheduleText, newId),
      };
    });

    const currentDays = formData.itineraryDays || [];
    const targetIdx = currentDays.findIndex((d) => d.id === dayId);
    const remainingAfter = targetIdx >= 0 ? currentDays.slice(targetIdx + 1) : [];
    const defaultTrailing = INITIAL_ITINERARY_TEMPLATE.itineraryDays.slice(1);
    const isUntouchedDefaultTrailing =
      targetIdx === 0 &&
      remainingAfter.length === defaultTrailing.length &&
      remainingAfter.every(
        (d, i) => d.id === defaultTrailing[i].id && d.title === defaultTrailing[i].title
      );

    const nextList =
      targetIdx >= 0
        ? [
            ...currentDays.slice(0, targetIdx),
            ...parsedDays,
            ...(isUntouchedDefaultTrailing ? [] : remainingAfter),
          ]
        : [...currentDays, ...parsedDays];

    const renumbered = renumberSchedule(nextList);

    setDayScheduleTexts((prev) => {
      const next = { ...prev };
      delete next[dayId];
      if (isUntouchedDefaultTrailing) {
        remainingAfter.forEach((d) => {
          delete next[d.id];
        });
      }
      return { ...next, ...newTextEntries };
    });

    updateData((prev) => ({
      ...prev,
      itineraryDays: renumbered,
    }));

    const dayCount = parsedDays.filter((d) => d.type !== 'night').length;
    const nightCount = parsedDays.filter((d) => d.type === 'night').length;
    const parts: string[] = [];
    if (dayCount > 0) parts.push(`${dayCount} ${dayCount === 1 ? 'Day' : 'Days'}`);
    if (nightCount > 0) parts.push(`${nightCount} ${nightCount === 1 ? 'Night' : 'Nights'}`);
    setSaveStatus(`Auto-detected and added ${parts.join(' & ')} to Section 7!`);
    setTimeout(() => setSaveStatus(null), 4000);
  };

  // Helper to compute upcoming date in YYYY-MM-DD
  const getUpcomingDayDate = (dayOfWeek: number, weeksAhead: number = 0): string => {
    // 0 = Sun, 1 = Mon, ..., 6 = Sat
    const now = new Date();
    const result = new Date(now);
    const currentDay = now.getDay();
    let distance = dayOfWeek - currentDay;
    if (distance < 0 || (distance === 0 && weeksAhead > 0)) {
      distance += 7;
    }
    distance += weeksAhead * 7;
    result.setDate(now.getDate() + distance);
    const y = result.getFullYear();
    const m = String(result.getMonth() + 1).padStart(2, '0');
    const d = String(result.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  const handleApplySingleDate = (isoDate: string) => {
    setSingleDateInput(isoDate);
    if (!isoDate) return;
    const formatted = formatSingleDate(isoDate);
    updateData((prev) => ({ ...prev, hikeDate: formatted }));
  };

  const handleApplyDateRange = (startIso: string, endIso: string) => {
    setRangeStartInput(startIso);
    setRangeEndInput(endIso);
    if (!startIso) return;
    const effectiveEnd = endIso && endIso >= startIso ? endIso : startIso;
    const formatted = formatDateRange(startIso, effectiveEnd);
    updateData((prev) => ({ ...prev, hikeDate: formatted }));
  };

  // Thorough sanitizer to strip all in-memory base64 image strings before saving to localStorage
  const sanitizeItineraryForStorage = (data: TrekItineraryData): TrekItineraryData => {
    const copy = { ...data };
    if (typeof copy.cardImageUrl === 'string' && copy.cardImageUrl.startsWith('data:image')) {
      copy.cardImageUrl = '';
    }
    if (typeof copy.coverImageUrl === 'string') {
      if (copy.coverImageUrl.startsWith('data:image')) {
        copy.coverImageUrl = '';
      } else if (copy.coverImageUrl.startsWith('[')) {
        try {
          const arr = JSON.parse(copy.coverImageUrl);
          if (Array.isArray(arr)) {
            const cleanArr = arr
              .filter((item: any) => item && typeof item.url === 'string' && !item.url.startsWith('data:image'))
              .map((item: any) => ({
                url: item.url,
                caption: typeof item.caption === 'string' ? item.caption : '',
              }));
            copy.coverImageUrl = cleanArr.length > 0 ? JSON.stringify(cleanArr) : '';
          }
        } catch (_) {}
      }
    }
    return copy;
  };

  // Auto-save draft changes to localStorage
  const updateData = (updater: (prev: TrekItineraryData) => TrekItineraryData) => {
    if (isCompletedLocked) return;
    setFormData((prev) => {
      const next = updater(prev);
      try {
        const sanitized = sanitizeItineraryForStorage(next);
        localStorage.setItem(draftKey, JSON.stringify(sanitized));
      } catch (_) {}
      return next;
    });
  };

  // Section 1: Price Tier Helpers
  const handleAddPriceTier = () => {
    if ((formData.priceTiers || []).length >= 3) return;
    updateData((prev) => ({
      ...prev,
      priceTiers: [
        ...(prev.priceTiers || []),
        { id: `tier-${Date.now()}`, label: 'Special Tier', price: 0 }
      ]
    }));
  };

  const handleUpdatePriceTier = (id: string, field: 'label' | 'price', value: any) => {
    updateData((prev) => ({
      ...prev,
      priceTiers: (prev.priceTiers || []).map((t) =>
        t.id === id ? { ...t, [field]: field === 'price' ? Number(value) || 0 : value } : t
      )
    }));
  };

  const handleRemovePriceTier = (id: string) => {
    setTierIncludesTexts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    updateData((prev) => ({
      ...prev,
      priceTiers: (prev.priceTiers || []).filter((t) => t.id !== id)
    }));
  };

  // Section 4 & 5: Inclusions / Exclusions Helpers
  const handleAddInclusion = () => {
    updateData((prev) => ({
      ...prev,
      costIncludes: [...(prev.costIncludes || []), '']
    }));
  };

  const handleUpdateInclusion = (index: number, val: string) => {
    updateData((prev) => {
      const copy = [...(prev.costIncludes || [])];
      copy[index] = val;
      return { ...prev, costIncludes: copy };
    });
  };

  const handleRemoveInclusion = (index: number) => {
    updateData((prev) => ({
      ...prev,
      costIncludes: (prev.costIncludes || []).filter((_, i) => i !== index)
    }));
  };

  const handleAddExclusion = () => {
    updateData((prev) => ({
      ...prev,
      costExcludes: [...(prev.costExcludes || []), '']
    }));
  };

  const handleUpdateExclusion = (index: number, val: string) => {
    updateData((prev) => {
      const copy = [...(prev.costExcludes || [])];
      copy[index] = val;
      return { ...prev, costExcludes: copy };
    });
  };

  const handleRemoveExclusion = (index: number) => {
    updateData((prev) => ({
      ...prev,
      costExcludes: (prev.costExcludes || []).filter((_, i) => i !== index)
    }));
  };

  // Section 6: Add-Ons Helpers
  const handleAddAddOn = () => {
    updateData((prev) => ({
      ...prev,
      addOns: [
        ...(prev.addOns || []),
        { id: `addon-${Date.now()}`, name: 'New Addon', price: 500, unit: 'per person' }
      ]
    }));
  };

  const handleUpdateAddOn = (id: string, field: keyof AddOnItem, val: any) => {
    updateData((prev) => ({
      ...prev,
      addOns: (prev.addOns || []).map((a) =>
        a.id === id ? { ...a, [field]: field === 'price' ? Number(val) || 0 : val } : a
      )
    }));
  };

  const handleRemoveAddOn = (id: string) => {
    updateData((prev) => ({
      ...prev,
      addOns: (prev.addOns || []).filter((a) => a.id !== id)
    }));
  };

  // Section 7: Itinerary Days Helpers
  const renumberSchedule = (days: ItineraryDay[]): ItineraryDay[] => {
    let dayCount = 0;
    let nightCount = 0;
    return days.map((d) => {
      if (d.type === 'night') {
        nightCount += 1;
        return { ...d, dayNumber: nightCount };
      }
      dayCount += 1;
      return { ...d, dayNumber: dayCount };
    });
  };

  const handleAddDay = () => {
    const existingDays = (formData.itineraryDays || []).filter((d) => d.type !== 'night');
    const nextDayNum = existingDays.length + 1;
    const newDayId = `day-${Date.now()}`;
    const defaultText = `06:30 AM - Morning gathering & briefing\n07:00 AM - Departure towards destination\n01:00 PM - Lunch & scenic exploration\n05:00 PM - Arrive at destination / Teahouse check-in`;
    const defaultItems = parseScheduleLines(defaultText, newDayId);

    setDayScheduleTexts((prev) => ({
      ...prev,
      [newDayId]: defaultText,
    }));

    updateData((prev) => ({
      ...prev,
      itineraryDays: renumberSchedule([
        ...(prev.itineraryDays || []),
        {
          id: newDayId,
          dayNumber: nextDayNum,
          type: 'day',
          title: `Day ${nextDayNum}: Trek Stage`,
          items: defaultItems,
        },
      ]),
    }));
  };

  const handleAddNight = () => {
    const existingNights = (formData.itineraryDays || []).filter((d) => d.type === 'night');
    const nextNightNum = existingNights.length + 1;
    const newNightId = `night-${Date.now()}`;
    const defaultText = `08:00 PM - Gathering & attendance at meeting point\n08:30 PM - Overnight bus / vehicle departs\n11:30 PM - Highway refreshment break`;
    const defaultItems = parseScheduleLines(defaultText, newNightId);

    setDayScheduleTexts((prev) => ({
      ...prev,
      [newNightId]: defaultText,
    }));

    updateData((prev) => ({
      ...prev,
      itineraryDays: renumberSchedule([
        ...(prev.itineraryDays || []),
        {
          id: newNightId,
          dayNumber: nextNightNum,
          type: 'night',
          title: `Night ${nextNightNum}: Overnight Departure`,
          items: defaultItems,
        },
      ]),
    }));
  };

  const handleMoveDay = (dayId: string, direction: 'up' | 'down') => {
    updateData((prev) => {
      const list = [...(prev.itineraryDays || [])];
      const idx = list.findIndex((d) => d.id === dayId);
      if (idx === -1) return prev;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= list.length) return prev;
      const [moved] = list.splice(idx, 1);
      list.splice(targetIdx, 0, moved);
      return {
        ...prev,
        itineraryDays: renumberSchedule(list),
      };
    });
  };

  const handleRemoveDay = (dayId: string) => {
    setDayScheduleTexts((prev) => {
      const copy = { ...prev };
      delete copy[dayId];
      return copy;
    });
    updateData((prev) => ({
      ...prev,
      itineraryDays: renumberSchedule(
        (prev.itineraryDays || []).filter((d) => d.id !== dayId)
      ),
    }));
  };

  // Section 9: FAQ Handlers
  const handleAddFaq = () => {
    const newFaq: TrekFaqItem = {
      id: `faq-${Date.now()}`,
      question: '',
      answer: '',
    };
    updateData((prev) => ({
      ...prev,
      faqs: [...(prev.faqs || []), newFaq],
    }));
  };

  const handleRemoveFaq = (faqId: string) => {
    updateData((prev) => ({
      ...prev,
      faqs: (prev.faqs || []).filter((f) => f.id !== faqId),
    }));
  };

  const handleUpdateFaq = (faqId: string, field: 'question' | 'answer', value: string) => {
    updateData((prev) => ({
      ...prev,
      faqs: (prev.faqs || []).map((f) => (f.id === faqId ? { ...f, [field]: value } : f)),
    }));
  };

  const handleAddPresetFaq = (presetQuestion: string, presetAnswer: string) => {
    const newFaq: TrekFaqItem = {
      id: `faq-${Date.now()}`,
      question: presetQuestion,
      answer: presetAnswer,
    };
    updateData((prev) => ({
      ...prev,
      faqs: [...(prev.faqs || []), newFaq],
    }));
  };

  const handleCopyBuilderFaqLink = async () => {
    const hikeNum = formData.hikeNumber || initialRecord?.hikeNumber || recordId || 'preview';
    const link = `${window.location.origin}${window.location.pathname}?trek=${encodeURIComponent(hikeNum)}&view=faq`;
    try {
      await navigator.clipboard.writeText(link);
      setCopiedFaqLink(true);
      setTimeout(() => setCopiedFaqLink(false), 2200);
    } catch (_) {}
  };

  const handleResetToExample = () => {
    if (isCompletedLocked) return;
    setIsResetConfirmOpen(true);
  };

  const confirmResetToExample = () => {
    const tpl = INITIAL_ITINERARY_TEMPLATE;
    updateData(() => tpl);
    setIncludesInputText(tpl.costIncludes.join('\n'));
    setExcludesInputText(tpl.costExcludes.join('\n'));
    const map: Record<string, string> = {};
    tpl.itineraryDays.forEach((d) => {
      map[d.id] = d.items.map((it) => (it.time ? `${it.time} - ${it.activity}` : it.activity)).join('\n');
    });
    setDayScheduleTexts(map);
    setTierIncludesTexts({});
    setSaveStatus('Template reset to Sailung sample data');
    setTimeout(() => setSaveStatus(null), 3000);
    setIsResetConfirmOpen(false);
  };

  const handleSaveToServer = async (targetStatus?: 'draft' | 'published' | 'archived' | 'stock') => {
    if (isCompletedLocked) {
      setSaveStatus('Completed hikes cannot be edited. Create a duplicate copy to edit.');
      setTimeout(() => setSaveStatus(null), 5000);
      return;
    }
    setIsSaving(true);
    const statusToSave = targetStatus || currentStatus;

    // Hike number policy: keep valid numbers static; auto-allocate only when publishing without a number; never allocate for drafts or stock.
    const existingCleanNum = String(formData.hikeNumber || initialRecord?.hikeNumber || '').trim();
    let resolvedHikeNumber = statusToSave === 'stock' ? '' : (hasValidHikeNumber(existingCleanNum) ? existingCleanNum : '');
    if (!resolvedHikeNumber && statusToSave === 'published') {
      if (onAllocateHikeNumber) {
        resolvedHikeNumber = await onAllocateHikeNumber();
      } else {
        let serverHikes: any[] = [];
        try {
          const listRes = await apiFetch('admin/itineraries', { forceFresh: true });
          if (listRes.ok) {
            const listJson = await listRes.json();
            const listItems = Array.isArray(listJson) ? listJson : listJson?.data;
            if (Array.isArray(listItems)) serverHikes = listItems;
          }
        } catch (_) {}
        resolvedHikeNumber = computeNextHikeNumber([...existingHikes, ...serverHikes]);
      }
    }

    const updatedFormData = {
      ...(initialRecord?.data || {}),
      ...formData,
      hikeNumber: statusToSave === 'stock' ? 'TBD' : resolvedHikeNumber,
      maxCapacity: Number(formData.maxCapacity) || 25,
      teamLeader: formData.teamLeader || 'Walk Nepal Walk Guide',
      status: statusToSave,
    };
    setFormData(updatedFormData);
    setCurrentStatus(statusToSave);

    try {
      // Safe local draft backup (strip large base64 data to avoid quota errors)
      const sanitizedDraft = sanitizeItineraryForStorage(updatedFormData);
      localStorage.setItem('wnw_itinerary_template_draft', JSON.stringify(sanitizedDraft));
    } catch (_) {}

    const cleanHikeNum = resolvedHikeNumber.trim();
    let trekFinalId = recordId;
    const isTempId = (id?: string) =>
      Boolean(
        id &&
          (id.startsWith('hike-copy-') ||
            id.startsWith('hike-clone-') ||
            id.startsWith('hike-draft-') ||
            id.startsWith('stk_') ||
            id === 'TBD' ||
            /^hike-\d{10,}$/.test(id))
      );
    const previousTempId = isTempId(recordId) ? recordId! : null;

    // When publishing an unnumbered clone/draft/stock with a newly allocated Hike Number (e.g. 291), upgrade ID to hike-291
    if (statusToSave !== 'stock' && hasValidHikeNumber(cleanHikeNum)) {
      if (!trekFinalId || isTempId(trekFinalId)) {
        trekFinalId = `hike-${cleanHikeNum}`;
      }
    } else if (!trekFinalId) {
      trekFinalId = statusToSave === 'stock' ? `stk_${Date.now()}` : `hike-draft-${Date.now()}`;
    }

    try {
      let res;
      
      // Calculate min/max price for D1 treks table matching server.ts
      const priceTiers = updatedFormData.priceTiers || [];
      const minPrice = priceTiers.length > 0 ? Math.min(...priceTiers.map((t: any) => Number(t.price) || 0)) : 0;
      const maxPrice = priceTiers.length > 0 ? Math.max(...priceTiers.map((t: any) => Number(t.price) || 0)) : 0;

      // Purge cached API responses before saving
      clearApiCache();

      const activeDevice = getAdminDeviceMetadata();

      // Extract the primary cover photo URL for the D1 treks table column
      const photosList = getEventPhotos(updatedFormData.coverImageUrl);
      const primaryCoverUrl = photosList[0]?.url || (typeof updatedFormData.coverImageUrl === 'string' && !updatedFormData.coverImageUrl.startsWith('[') ? updatedFormData.coverImageUrl : '');

      const serverHikeNumber =
        statusToSave === 'stock'
          ? toStockHikeNumberKey(trekFinalId)
          : hasValidHikeNumber(cleanHikeNum)
          ? cleanHikeNum
          : toDraftHikeNumberKey(trekFinalId);

      const syncPayload = {
        id: trekFinalId,
        hike_number: serverHikeNumber,
        hikeNumber: cleanHikeNum || 'TBD',
        title: updatedFormData.title || 'Walk Nepal Walk Hike',
        category: updatedFormData.category || 'Overnight Bus Hikes',
        status: statusToSave,
        cover_image_url: primaryCoverUrl,
        hike_date: updatedFormData.hikeDate || '',
        min_price: minPrice,
        max_price: maxPrice,
        currency: updatedFormData.currency || 'NPR',
        meeting_point: updatedFormData.overview?.meetingPoint || '',
        meeting_time: updatedFormData.overview?.meetingTime || '',
        expected_duration: updatedFormData.overview?.expectedDuration || '',
        days: updatedFormData.overview?.days || '',
        difficulty: updatedFormData.overview?.difficulty || 'Moderate',
        approx_distance: updatedFormData.overview?.approxDistance || '',
        elevation_range: updatedFormData.overview?.elevationRange || '',
        max_capacity: Number(updatedFormData.maxCapacity) || 25,
        team_leader: updatedFormData.teamLeader || 'Walk Nepal Walk Guide',
        device_name: activeDevice.device_name,
        device_id: activeDevice.device_id,
        user_agent: activeDevice.user_agent,
        data: {
          ...updatedFormData,
          device_name: activeDevice.device_name,
          device_id: activeDevice.device_id,
          user_agent: activeDevice.user_agent,
        },
        author_email: 'walknepalwalk@gmail.com',
      };

      // 1. Save directly to Cloudflare Worker treks table
      try {
        res = await apiFetch('treks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(syncPayload),
          forceFresh: true,
        });

        // If the ID was upgraded from a previous temporary clone/copy ID, clean up the obsolete temp clone row
        if (previousTempId && previousTempId !== trekFinalId) {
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

        // Keep event_executions table in sync so capacity & leader never conflict with Event Execution tab
        if (statusToSave !== 'stock') {
          await apiFetch(`admin/itineraries/${encodeURIComponent(trekFinalId)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              capacity: Number(updatedFormData.maxCapacity) || 25,
              leader: updatedFormData.teamLeader || 'Walk Nepal Walk Guide',
              status: statusToSave,
              device_name: activeDevice.device_name,
              device_id: activeDevice.device_id,
              user_agent: activeDevice.user_agent,
            }),
            forceFresh: true,
          }).catch(() => {});
        }
      } catch (cfErr) {
        console.warn('[ItineraryBuilder] Failed direct Cloudflare save:', cfErr);
      }

      if (res && res.ok) {
        const json = await res.json();
        const savedData = json.data || syncPayload;
        const serverCoverUrl = json.data?.cover_image_url || json.data?.coverImageUrl || json.data?.data?.coverImageUrl || (typeof savedData.cover_image_url === 'string' && !savedData.cover_image_url.startsWith('data:') ? savedData.cover_image_url : null);
        
        if (serverCoverUrl) {
          updatedFormData.coverImageUrl = serverCoverUrl;
          updateData((prev) => ({ ...prev, coverImageUrl: serverCoverUrl }));
        }

        const finalSavedRecord: SavedHikeRecord = {
          id: savedData.id || trekFinalId,
          hikeNumber: cleanHikeNum || 'TBD',
          title: syncPayload.title,
          category: syncPayload.category,
          status: statusToSave,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          authorEmail: 'walknepalwalk@gmail.com',
          data: updatedFormData,
        };

        setRecordId(finalSavedRecord.id);
        setCurrentStatus(statusToSave);
        clearApiCache();
        try {
          localStorage.removeItem(draftKey);
          localStorage.removeItem('wnw_itinerary_template_draft');
          localStorage.removeItem('wnw_saved_itineraries_cache');
        } catch (_) {}
        if (onSaveRecord) {
          onSaveRecord(finalSavedRecord);
        }

        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('wnw-treks-updated'));
        }

        setSaveStatus(
          statusToSave === 'published'
            ? 'Itinerary published and live for all users!'
            : statusToSave === 'stock'
            ? 'Stock itinerary saved to Cloudflare D1!'
            : 'Itinerary draft saved successfully!'
        );
      } else {
        throw new Error('Server returned non-200 response');
      }
    } catch (err: any) {
      console.warn('Network save fallback to localStorage:', err);
      // Guarantee local persistence and UI sync
      const fallbackId = trekFinalId || recordId || `hike-draft-${Date.now().toString(36)}`;
      setRecordId(fallbackId);
      setCurrentStatus(statusToSave);
      const fallbackRecord: SavedHikeRecord = {
        id: fallbackId,
        hikeNumber: updatedFormData.hikeNumber || 'TBD',
        title: updatedFormData.title || 'Untitled Hike',
        category: updatedFormData.category,
        status: statusToSave,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        authorEmail: 'admin@walknepalwalk.com',
        data: updatedFormData,
      };
      if (onSaveRecord) {
        onSaveRecord(fallbackRecord);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('wnw-treks-updated'));
      }
      setSaveStatus(
        `Saved locally: Cloudflare sync error (${err?.message || 'Network error'}). Click Publish again to retry.`
      );
    } finally {
      setIsSaving(false);
      setTimeout(() => setSaveStatus(null), 8000);
    }
  };

  const currentHikeRecord: SavedHikeRecord = {
    id: recordId || 'temp-id',
    hikeNumber: hasValidHikeNumber(formData.hikeNumber) ? formData.hikeNumber : 'TBD',
    title: formData.title,
    category: formData.category,
    status: currentStatus,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    authorEmail: 'admin@walknepalwalk.com',
    data: formData,
  };

  if (viewMode === 'preview') {
    return (
      <ItineraryPreview
        data={formData}
        backLabel={isCompletedLocked ? (onBackToList ? 'Back to Catalog' : 'Back to Details') : 'Back to Editor'}
        onBackToEdit={() => {
          if (isCompletedLocked && onBackToList) {
            onBackToList();
          } else {
            setViewMode('edit');
          }
        }}
        onPublishTemplate={
          isCompletedLocked
            ? undefined
            : async () => {
                await handleSaveToServer('published');
                setViewMode('edit');
              }
        }
      />
    );
  }

  return (
    <div className="w-full bg-[#FAF8F5] text-[#1F1F1F] p-4 sm:p-6 rounded-3xl border border-[#EFEAE4]">
      {/* Top Header & Toolbar */}
      <div className="flex flex-col gap-4 pb-5 border-b border-[#EFEAE4]">
        {/* Navigation & Status Row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {onBackToList && (
              <button
                id="btn-back-to-hike-list"
                type="button"
                onClick={onBackToList}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#E5E1DB] hover:bg-[#F9F7F5] rounded-xl text-xs font-bold text-[#1F1F1F] transition-all cursor-pointer shadow-2xs"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Hike Catalog</span>
              </button>
            )}

            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-[#E08828]" />
              <h2 className="text-lg sm:text-xl font-black tracking-tight text-[#1F1F1F] truncate">
                {formData.title || 'Untitled Itinerary'}
              </h2>
            </div>
          </div>

          {/* Visibility Status Badge Selector */}
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <div className="flex items-center bg-white p-1 rounded-xl border border-[#E5E1DB] shadow-2xs">
              <button
                type="button"
                disabled={isCompletedLocked}
                onClick={() => {
                  if (!isCompletedLocked) setCurrentStatus('draft');
                }}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                  isCompletedLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                } ${
                  currentStatus === 'draft'
                    ? 'bg-amber-500 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#F9F7F5]'
                }`}
              >
                Draft
              </button>
              <button
                type="button"
                disabled={isCompletedLocked}
                onClick={() => {
                  if (!isCompletedLocked) setCurrentStatus('stock');
                }}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                  isCompletedLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                } ${
                  currentStatus === 'stock'
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#F9F7F5]'
                }`}
              >
                Stock
              </button>
              <button
                type="button"
                disabled={isCompletedLocked}
                onClick={() => {
                  if (!isCompletedLocked) setCurrentStatus('published');
                }}
                className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
                  isCompletedLocked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                } ${
                  currentStatus === 'published'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-[#5A5551] hover:bg-[#F9F7F5]'
                }`}
              >
                Published
              </button>
            </div>

            {/* Share Trigger */}
            <button
              id="btn-share-current-hike"
              type="button"
              onClick={() => setIsShareModalOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[#25D366]/10 text-[#128C7E] border border-[#25D366]/30 hover:bg-[#25D366] hover:text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-2xs"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share</span>
            </button>
          </div>
        </div>

        {/* Action Controls Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <p className="text-xs text-[#8B8680]">
            Edit 8 structured sections. Save drafts or publish directly to the live catalog and WhatsApp.
          </p>

          <div className="flex items-center flex-wrap gap-2">
            <button
              type="button"
              disabled={isCompletedLocked}
              onClick={handleResetToExample}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#E5E1DB] hover:bg-[#F9F7F5] rounded-xl text-xs font-semibold text-[#5A5551] transition-all cursor-pointer shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
              title="Load Sailung sample data"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Reset Example</span>
            </button>

            {recordId && onCloneHike && (
              <button
                type="button"
                onClick={() => onCloneHike(recordId)}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#E5E1DB] hover:bg-purple-50 hover:text-purple-700 text-[#5A5551] rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer"
                title="Duplicate this itinerary as a new copy"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Clone</span>
              </button>
            )}

            {(currentStatus === 'stock' || initialRecord?.status === 'stock') && (
              <button
                id="btn-save-stock"
                type="button"
                disabled={isSaving || isCompletedLocked}
                onClick={() => handleSaveToServer('stock')}
                className="flex items-center gap-1.5 px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>Save Stock</span>
              </button>
            )}

            <button
              id="btn-save-draft"
              type="button"
              disabled={isSaving || isCompletedLocked}
              onClick={() => handleSaveToServer('draft')}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-white border border-[#E5E1DB] hover:bg-[#F9F7F5] text-[#1F1F1F] rounded-xl text-xs font-bold transition-all shadow-2xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSaving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E08828]" />
              ) : (
                <Save className="w-3.5 h-3.5 text-[#E08828]" />
              )}
              <span>Save Draft</span>
            </button>

            <button
              id="btn-save-publish"
              type="button"
              disabled={isSaving || isCompletedLocked}
              onClick={() => handleSaveToServer('published')}
              className="flex items-center gap-1.5 px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CheckCircle className="w-3.5 h-3.5" />
              <span>Publish</span>
            </button>

            <button
              id="btn-preview-full-itinerary"
              type="button"
              onClick={() => setViewMode('preview')}
              className="flex items-center gap-1.5 px-4 py-1.5 bg-[#E08828] hover:bg-[#C86B1A] text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
            >
              <Eye className="w-4 h-4" />
              <span>Preview</span>
            </button>
          </div>
        </div>
      </div>

      {saveStatus && (
        <div className={`fixed top-24 sm:top-28 left-1/2 -translate-x-1/2 z-[99999] max-w-[92vw] sm:max-w-2xl px-5 py-3.5 rounded-2xl shadow-2xl backdrop-blur-md border flex items-center gap-3 animate-in fade-in slide-in-from-top-6 duration-200 ${
          saveStatus.toLowerCase().includes('locally') || saveStatus.toLowerCase().includes('failed') || saveStatus.toLowerCase().includes('error')
            ? 'bg-[#2D1418]/95 text-rose-100 border-rose-500/40 shadow-rose-950/40'
            : 'bg-[#1F1F1F]/95 text-white border-white/20 shadow-black/50'
        }`}>
          {saveStatus.toLowerCase().includes('locally') || saveStatus.toLowerCase().includes('failed') || saveStatus.toLowerCase().includes('error') ? (
            <XCircle className="w-5 h-5 text-rose-400 shrink-0" />
          ) : (
            <CheckCircle className="w-5 h-5 text-emerald-400 shrink-0" />
          )}
          <span className="text-xs sm:text-sm font-bold leading-snug">{saveStatus}</span>
          {onBackToList && (
            <button
              type="button"
              onClick={onBackToList}
              className="ml-2 text-[11px] font-bold text-[#E08828] hover:underline cursor-pointer shrink-0"
            >
              View Catalog →
            </button>
          )}
          <button
            type="button"
            onClick={() => setSaveStatus(null)}
            className="ml-auto text-white/50 hover:text-white p-1 rounded-lg text-xs cursor-pointer"
            title="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      {/* Share Modal Dialog */}
      {isShareModalOpen && (
        <ShareHikeModal
          hike={currentHikeRecord}
          onClose={() => setIsShareModalOpen(false)}
          onStatusChange={
            isCompletedLocked
              ? undefined
              : (newStatus) => {
                  setCurrentStatus(newStatus);
                  handleSaveToServer(newStatus);
                }
          }
          onPreview={() => {
            setIsShareModalOpen(false);
            setViewMode('preview');
          }}
        />
      )}

      {isCompletedLocked && (
        <div className="mt-5 p-4 sm:p-5 rounded-2xl bg-amber-50 border-2 border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-700 flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-xs sm:text-sm font-black text-amber-950">
                Completed Event Locked (Read-Only)
              </h3>
              <p className="text-[11px] sm:text-xs text-amber-900/80 mt-0.5 leading-relaxed">
                This hike has already been completed and cannot be edited directly. Create a duplicate draft copy to edit or reuse this itinerary.
              </p>
            </div>
          </div>
          {recordId && onCloneHike && (
            <button
              type="button"
              onClick={() => onCloneHike(recordId, true)}
              className="flex items-center justify-center gap-1.5 px-4 py-2.5 bg-purple-600 hover:bg-purple-700 text-white rounded-xl text-xs font-black shadow-xs transition-all cursor-pointer shrink-0"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Duplicate &amp; Edit Copy</span>
            </button>
          )}
        </div>
      )}

      {/* Form Sections Grid */}
      <div className="mt-6 space-y-6">
        <fieldset disabled={isCompletedLocked} className="min-w-0 border-0 p-0 m-0 space-y-6">
        {/* ========================================================
            SECTION 1: Basic Information (Marketing & Pricing Data)
        ======================================================== */}
        <div className="bg-gradient-to-br from-white to-orange-50/40 p-5 sm:p-6 rounded-2xl border-2 border-orange-200/80 border-l-4 border-l-[#E08828] shadow-2xs">
          <div className="flex items-center gap-2 mb-4 pb-2 border-b border-orange-100">
            <span className="w-6 h-6 rounded-lg bg-[#E08828] text-white flex items-center justify-center text-xs font-black shadow-2xs">
              1
            </span>
            <h3 className="text-sm sm:text-base font-bold text-orange-950">
              Section 1: Basic Information & Pricing Strategy
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Hike Number */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Hike Number
              </label>
              <input
                type="text"
                readOnly
                value={hasValidHikeNumber(formData.hikeNumber) ? formData.hikeNumber : ''}
                placeholder="Auto-allocated on publish"
                className="w-full px-3 py-2 text-xs bg-stone-100 text-[#5A5551] font-bold border border-[#E5E1DB] rounded-xl cursor-not-allowed focus:outline-none"
              />
              <span className="text-[10px] text-[#8B8680] block mt-1">
                {hasValidHikeNumber(formData.hikeNumber)
                  ? 'Static after publish (locked)'
                  : 'Drafts have no number until published'}
              </span>
            </div>

            {/* Trek Title */}
            <div className="sm:col-span-2">
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Trek Title
              </label>
              <input
                type="text"
                value={formData.title || ''}
                onChange={(e) => updateData((prev) => ({ ...prev, title: e.target.value }))}
                placeholder="e.g. Sailung Overnight Hike"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
            </div>

            {/* Category / Group */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Category / Group
              </label>
              <select
                value={formData.category}
                onChange={(e) => {
                  const newCat = e.target.value as any;
                  updateData((prev) => ({ ...prev, category: newCat }));
                  if (newCat === 'Multi Day Treks' && datePickerMode !== 'range') {
                    setDatePickerMode('range');
                  }
                }}
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              >
                <option value="Day Hikes">Day Hikes</option>
                <option value="Overnight Bus Hikes">Overnight Bus Hikes</option>
                <option value="Multi Day Treks">Multi Day Treks</option>
                <option value="Subscription Hikes">Subscription Hikes</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-4">
            {/* Team Leader */}
            <div className="sm:col-span-2">
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Team Leader / Guide
              </label>
              <input
                type="text"
                value={formData.teamLeader || ''}
                onChange={(e) => updateData((prev) => ({ ...prev, teamLeader: e.target.value }))}
                placeholder="e.g. Biraj Thing / Certified Guide"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
            </div>

            {/* Max Capacity */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Max Capacity (Hikers)
              </label>
              <input
                type="number"
                value={formData.maxCapacity || 0}
                onChange={(e) => updateData((prev) => ({ ...prev, maxCapacity: Number(e.target.value) || 0 }))}
                placeholder="e.g. 25"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
            </div>

            {/* Departure Type */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Departure Type
              </label>
              <select
                value={formData.isCustomTrek ? 'custom' : 'fixed'}
                onChange={(e) => {
                  const isCustom = e.target.value === 'custom';
                  updateData((prev) => {
                    const isDefaultGuideline =
                      (prev.participationGuidelines || '').trim() ===
                      INITIAL_ITINERARY_TEMPLATE.participationGuidelines.trim();
                    const nextGuideline = isCustom
                      ? isDefaultGuideline
                        ? ''
                        : prev.participationGuidelines
                      : !prev.participationGuidelines
                      ? INITIAL_ITINERARY_TEMPLATE.participationGuidelines
                      : prev.participationGuidelines;
                    const nextDate = isCustom
                      ? prev.hikeDate || 'Flexible Dates'
                      : prev.hikeDate === 'Flexible Dates'
                      ? ''
                      : prev.hikeDate;
                    return {
                      ...prev,
                      isCustomTrek: isCustom,
                      participationGuidelines: nextGuideline,
                      hikeDate: nextDate,
                    };
                  });
                  if (isCustom) {
                    setDatePickerMode('custom');
                  }
                }}
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              >
                <option value="fixed">Fixed Departure (Group)</option>
                <option value="custom">Custom Trek (Flexible Dates)</option>
              </select>
              <span className="text-[10px] text-[#8B8680] block mt-1">
                {formData.isCustomTrek
                  ? 'Shown in Custom Treks on homepage; age guideline hidden by default'
                  : 'Shown under Upcoming Fixed Departures'}
              </span>
            </div>
          </div>

          {/* Cover & Preview Photos (Upto 10 Photos) */}
          <div className="mt-4 pt-4 border-t border-[#F5F2ED]">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
              <div>
                <label className="text-xs font-bold text-[#1F1F1F] flex items-center gap-1.5">
                  <ImageIcon className="w-4 h-4 text-[#E08828]" />
                  <span>Event Photos (Up to 10 Photos) - 1st photo is Cover, rest are Preview Thumbnails</span>
                </label>
                <span className="text-[11px] text-[#8B8680]">
                  Upload or add up to 10 event photos. The first photo acts as the main cover banner.
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[10px] text-[#8B8680] font-semibold">Nepal Presets:</span>
                <button
                  type="button"
                  onClick={() => {
                    const photos = getEventPhotos('https://images.unsplash.com/photo-1544735716-392fe2489ffa?auto=format&fit=crop&w=1200&q=80');
                    updateData((prev) => ({ ...prev, coverImageUrl: JSON.stringify(photos), cardImageUrl: '' }));
                  }}
                  className="px-2 py-0.5 text-[10px] font-semibold bg-[#FAF8F5] hover:bg-[#E08828] hover:text-white border border-[#E5E1DB] rounded-md transition-colors cursor-pointer"
                >
                  Sailung Ridge
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const photos = getEventPhotos('https://images.unsplash.com/photo-1585938389612-a552a28d6914?auto=format&fit=crop&w=1200&q=80');
                    updateData((prev) => ({ ...prev, coverImageUrl: JSON.stringify(photos), cardImageUrl: '' }));
                  }}
                  className="px-2 py-0.5 text-[10px] font-semibold bg-[#FAF8F5] hover:bg-[#E08828] hover:text-white border border-[#E5E1DB] rounded-md transition-colors cursor-pointer"
                >
                  Gosainkunda
                </button>
              </div>
            </div>

            {/* Add Photo Input / Uploader Row */}
            {getEventPhotos(formData.coverImageUrl).length < 10 && (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mb-4">
                <div className="relative flex-1">
                  <LinkIcon className="w-3.5 h-3.5 text-[#8B8680] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="url"
                    id="input-add-photo-url"
                    placeholder="Paste image URL to add photo (up to 10)"
                    className="w-full pl-8 pr-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const val = (e.target as HTMLInputElement).value.trim();
                        if (val) {
                          const current = getEventPhotos(formData.coverImageUrl);
                          if (current.length < 10) {
                            const updated = [...current, { url: val, caption: '' }];
                            updateData((prev) => ({ ...prev, coverImageUrl: JSON.stringify(updated) }));
                            (e.target as HTMLInputElement).value = '';
                          }
                        }
                      }
                    }}
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const input = document.getElementById('input-add-photo-url') as HTMLInputElement;
                    if (input && input.value.trim()) {
                      const val = input.value.trim();
                      const current = getEventPhotos(formData.coverImageUrl);
                      if (current.length < 10) {
                        const updated = [...current, { url: val, caption: '' }];
                        updateData((prev) => ({ ...prev, coverImageUrl: JSON.stringify(updated) }));
                        input.value = '';
                      }
                    }
                  }}
                  className="px-3 py-2 bg-[#FAF8F5] hover:bg-[#F0EBE5] border border-[#E5E1DB] text-[#1F1F1F] rounded-xl text-xs font-bold transition-all cursor-pointer shrink-0"
                >
                  Add URL
                </button>

                <label
                  className={`flex items-center justify-center gap-1.5 px-3.5 py-2 border rounded-xl text-xs font-bold transition-all shrink-0 ${
                    isUploadingPhoto
                      ? 'bg-amber-50 border-amber-300 text-amber-800 cursor-wait opacity-80'
                      : 'bg-[#FAF8F5] hover:bg-[#F0EBE5] border-[#E5E1DB] text-[#1F1F1F] cursor-pointer'
                  }`}
                >
                  {isUploadingPhoto ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 text-[#E08828] animate-spin" />
                      <span>{uploadProgress !== null ? `Uploading (${uploadProgress}%)...` : 'Uploading...'}</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-3.5 h-3.5 text-[#E08828]" />
                      <span>Upload Photo ({getEventPhotos(formData.coverImageUrl).length}/10)</span>
                    </>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    disabled={isUploadingPhoto}
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        handleUploadPhotoFile(file);
                        e.target.value = '';
                      }
                    }}
                  />
                </label>
              </div>
            )}

            {/* Upload Error Banner */}
            {uploadError && (
              <div className="mb-3 p-2.5 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 flex items-center justify-between">
                <span>{uploadError}</span>
                <button
                  type="button"
                  onClick={() => setUploadError(null)}
                  className="text-rose-500 hover:text-rose-700 font-bold ml-2 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Photos Grid: 4 per row, larger preview, text caption input underneath */}
            {(() => {
              const photos = getEventPhotos(formData.coverImageUrl);
              if (photos.length === 0) return null;
              return (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                    {photos.map((photo, idx) => (
                      <div
                        key={idx}
                        className="bg-white rounded-2xl border-2 border-[#E5E1DB] overflow-hidden shadow-2xs flex flex-col group relative"
                      >
                        <div className="relative w-full h-40 sm:h-44 bg-neutral-900 overflow-hidden flex items-center justify-center">
                          <img
                            src={photo.url}
                            alt={`Photo ${idx + 1}`}
                            className="w-full h-full object-cover"
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              (e.target as HTMLImageElement).src =
                                'https://images.unsplash.com/photo-1544735716-392fe2489ffa?auto=format&fit=crop&w=600&q=80';
                            }}
                          />
                          {/* Badge */}
                          <div className="absolute top-2 left-2 px-2.5 py-1 rounded-lg text-[10px] font-black uppercase shadow-xs bg-black/75 text-white backdrop-blur-xs">
                            {idx === 0 ? '★ Cover Photo' : `Preview #${idx}`}
                          </div>

                          {/* Hover action overlay */}
                          <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center gap-2 transition-opacity p-2">
                            {idx !== 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  const copy = [...photos];
                                  const [removed] = copy.splice(idx, 1);
                                  copy.unshift(removed);
                                  updateData((prev) => ({ ...prev, coverImageUrl: JSON.stringify(copy) }));
                                }}
                                className="px-2.5 py-1.5 bg-[#E08828] text-white text-[11px] font-bold rounded-xl hover:bg-[#C86B1A] transition-colors cursor-pointer shadow-xs"
                                title="Make main cover photo"
                              >
                                Make Cover
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                const copy = photos.filter((_, i) => i !== idx);
                                updateData((prev) => ({
                                  ...prev,
                                  coverImageUrl: copy.length > 0 ? JSON.stringify(copy) : '',
                                }));
                              }}
                              className="p-2 bg-rose-600 text-white rounded-xl hover:bg-rose-700 transition-colors cursor-pointer shadow-xs"
                              title="Remove photo"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        {/* Caption input underneath */}
                        <div className="p-3 bg-[#FAF8F5] border-t border-[#E5E1DB] flex-1 flex flex-col justify-end">
                          <label className="text-[10px] font-bold text-[#8B8680] uppercase tracking-wider block mb-1">
                            {idx === 0 ? 'Cover Banner Caption / Title' : `Picture #${idx} Caption / Description`}
                          </label>
                          <input
                            type="text"
                            value={photo.caption || ''}
                            onChange={(e) => {
                              const val = e.target.value;
                              const copy = [...photos];
                              copy[idx] = { ...copy[idx], caption: val };
                              updateData((prev) => ({ ...prev, coverImageUrl: JSON.stringify(copy) }));
                            }}
                            placeholder={idx === 0 ? 'e.g. Sunrise view at Sailung summit' : 'e.g. En-route tea break at Mudhe'}
                            className="w-full px-3 py-1.5 text-xs bg-white border border-[#E5E1DB] rounded-xl focus:outline-[#E08828] text-[#1F1F1F]"
                          />
                        </div>
                      </div>
                    ))}
                  </div>

                  {photos.length > 0 && (
                    <div className="flex items-center justify-between text-[11px] text-[#8B8680]">
                      <span>{photos.length} / 10 photos uploaded (4 per row). Add captions underneath each picture for rich storytelling.</span>
                      {photos[0]?.url && (
                        <button
                          type="button"
                          onClick={() => setCroppingImage(photos[0].url)}
                          className="text-[#E08828] hover:underline font-bold cursor-pointer flex items-center gap-1"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>Adjust Trek Card Crop</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* External Links Subsection */}
            <div className="mt-4 pt-4 border-t border-[#F5F2ED]">
              <div className="max-w-md">
                <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                  WhatsApp Group Link
                </label>
                <input
                  type="url"
                  value={formData.whatsappLink || ''}
                  onChange={(e) => updateData((prev) => ({ ...prev, whatsappLink: e.target.value }))}
                  placeholder="https://chat.whatsapp.com/..."
                  className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
                />
              </div>
            </div>
          </div>

          {/* Pricing Strategy: Multi-Price inputs (up to 3) */}
          <div className="mt-5 pt-4 border-t border-[#F5F2ED]">
            <div className="flex items-center justify-between mb-3">
              <div>
                <label className="text-xs font-bold text-[#1F1F1F] block">
                  Multi-Price Strategy (up to 3 price tiers)
                </label>
                <span className="text-[11px] text-[#8B8680]">
                  Add normal, student, or subscription rate tiers for this trek.
                </span>
              </div>

              {(formData.priceTiers || []).length < 3 && (
                <button
                  type="button"
                  onClick={handleAddPriceTier}
                  className="flex items-center gap-1 text-xs font-bold text-[#E08828] hover:text-[#C86B1A]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Price Tier</span>
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {(formData.priceTiers || []).map((tier, idx) => (
                <div
                  key={tier.id || idx}
                  className="p-3 bg-[#FAF8F5] rounded-xl border border-[#EFEAE4] space-y-2 relative"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase text-[#8B8680]">
                      Tier #{idx + 1}
                    </span>
                    {(formData.priceTiers || []).length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemovePriceTier(tier.id)}
                        className="text-neutral-400 hover:text-rose-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  <input
                    type="text"
                    value={tier.label || ''}
                    onChange={(e) => handleUpdatePriceTier(tier.id, 'label', e.target.value)}
                    placeholder="e.g. Normal Price / Student"
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#E5E1DB] rounded-lg focus:outline-[#E08828]"
                  />

                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-[#5A5551]">{formData.currency}</span>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      value={tier.price || 0}
                      onChange={(e) => handleUpdatePriceTier(tier.id, 'price', e.target.value)}
                      placeholder="e.g. 5500"
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#E5E1DB] rounded-lg font-bold focus:outline-[#E08828]"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
              {/* Currency */}
              <div>
                <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                  Currency
                </label>
                <select
                  value={formData.currency}
                  onChange={(e) =>
                    updateData((prev) => ({ ...prev, currency: e.target.value as any }))
                  }
                  className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
                >
                  <option value="NPR">NPR (Nepalese Rupee)</option>
                  <option value="USD">USD ($)</option>
                </select>
              </div>

              {/* Pricing Notes */}
              <div className="sm:col-span-2">
                <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                  Pricing Notes
                </label>
                <input
                  type="text"
                  value={formData.pricingNotes || ''}
                  onChange={(e) =>
                    updateData((prev) => ({ ...prev, pricingNotes: e.target.value }))
                  }
                  placeholder='e.g. "Normal Package price per person by Scorpio (7/8 pax)"'
                  className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
                />
              </div>
            </div>
          </div>
        </div>

        {/* ========================================================
            SECTION 2 & 3: Hike Date & Hike Overview
        ======================================================== */}
        <div className="bg-gradient-to-br from-white to-sky-50/45 p-5 sm:p-6 rounded-2xl border-2 border-sky-200/80 border-l-4 border-l-sky-500 shadow-2xs">
          <div className="flex items-center gap-2 mb-4 pb-2 border-b border-sky-100">
            <span className="w-6 h-6 rounded-lg bg-sky-600 text-white flex items-center justify-center text-xs font-black shadow-2xs">
              2-3
            </span>
            <h3 className="text-sm sm:text-base font-bold text-sky-950">
              Section 2 & 3: Hike Date & Overview Metrics
            </h3>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Section 2: Hike Date Calendar Module */}
            <div className="sm:col-span-2 bg-[#FAF8F5] p-3.5 rounded-2xl border border-[#EFEAE4] space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Calendar className="w-4 h-4 text-[#E08828]" />
                  <label className="text-[11px] font-bold text-[#1F1F1F] uppercase tracking-wider">
                    Hike Date (Calendar Picker)
                  </label>
                </div>

                {/* Mode Selector Tabs */}
                <div className="flex items-center gap-1 bg-white p-0.5 rounded-lg border border-[#E5E1DB]">
                  <button
                    type="button"
                    onClick={() => setDatePickerMode('single')}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition-all cursor-pointer ${
                      datePickerMode === 'single'
                        ? 'bg-[#E08828] text-white shadow-2xs'
                        : 'text-[#5A5551] hover:bg-[#FAF8F5]'
                    }`}
                  >
                    Single Day
                  </button>
                  <button
                    type="button"
                    onClick={() => setDatePickerMode('range')}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition-all cursor-pointer ${
                      datePickerMode === 'range'
                        ? 'bg-[#E08828] text-white shadow-2xs'
                        : 'text-[#5A5551] hover:bg-[#FAF8F5]'
                    }`}
                  >
                    Multi-Day
                  </button>
                  <button
                    type="button"
                    onClick={() => setDatePickerMode('custom')}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-md transition-all cursor-pointer ${
                      datePickerMode === 'custom'
                        ? 'bg-[#1F1F1F] text-white shadow-2xs'
                        : 'text-[#5A5551] hover:bg-[#FAF8F5]'
                    }`}
                  >
                    Custom Text
                  </button>
                </div>
              </div>

              {/* Single Day Mode */}
              {datePickerMode === 'single' && (
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="relative flex-1">
                      <input
                        type="date"
                        value={singleDateInput}
                        onChange={(e) => handleApplySingleDate(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-semibold bg-white border border-[#E5E1DB] rounded-xl text-[#1F1F1F] focus:outline-[#E08828]"
                      />
                    </div>
                  </div>

                  {/* 1-Click Quick Presets */}
                  <div className="flex items-center gap-1.5 flex-wrap pt-1">
                    <span className="text-[10px] font-bold text-[#8B8680]">Quick Presets:</span>
                    <button
                      type="button"
                      onClick={() => handleApplySingleDate(getUpcomingDayDate(6, 0))}
                      className="px-2 py-0.5 bg-white hover:bg-neutral-100 border border-[#E5E1DB] rounded-md text-[10px] font-semibold text-[#5A5551] cursor-pointer transition-colors"
                    >
                      This Saturday
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApplySingleDate(getUpcomingDayDate(6, 1))}
                      className="px-2 py-0.5 bg-white hover:bg-neutral-100 border border-[#E5E1DB] rounded-md text-[10px] font-semibold text-[#5A5551] cursor-pointer transition-colors"
                    >
                      Next Saturday
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApplySingleDate(getUpcomingDayDate(0, 0))}
                      className="px-2 py-0.5 bg-white hover:bg-neutral-100 border border-[#E5E1DB] rounded-md text-[10px] font-semibold text-[#5A5551] cursor-pointer transition-colors"
                    >
                      This Sunday
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApplySingleDate(getUpcomingDayDate(0, 1))}
                      className="px-2 py-0.5 bg-white hover:bg-neutral-100 border border-[#E5E1DB] rounded-md text-[10px] font-semibold text-[#5A5551] cursor-pointer transition-colors"
                    >
                      Next Sunday
                    </button>
                  </div>
                </div>
              )}

              {/* Multi-Day Range Mode */}
              {datePickerMode === 'range' && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <span className="text-[10px] font-bold text-[#5A5551] block mb-1">Start Date</span>
                      <input
                        type="date"
                        value={rangeStartInput}
                        onChange={(e) => handleApplyDateRange(e.target.value, rangeEndInput)}
                        className="w-full px-3 py-2 text-xs font-semibold bg-white border border-[#E5E1DB] rounded-xl text-[#1F1F1F] focus:outline-[#E08828]"
                      />
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-[#5A5551] block mb-1">End Date</span>
                      <input
                        type="date"
                        min={rangeStartInput}
                        value={rangeEndInput}
                        onChange={(e) => handleApplyDateRange(rangeStartInput, e.target.value)}
                        className="w-full px-3 py-2 text-xs font-semibold bg-white border border-[#E5E1DB] rounded-xl text-[#1F1F1F] focus:outline-[#E08828]"
                      />
                    </div>
                  </div>

                  {/* Range Presets */}
                  <div className="flex items-center gap-1.5 flex-wrap pt-1">
                    <span className="text-[10px] font-bold text-[#8B8680]">Duration Presets:</span>
                    <button
                      type="button"
                      onClick={() => {
                        const sat = getUpcomingDayDate(6, 0);
                        const sun = getUpcomingDayDate(0, 0);
                        handleApplyDateRange(sat, sun);
                      }}
                      className="px-2 py-0.5 bg-white hover:bg-neutral-100 border border-[#E5E1DB] rounded-md text-[10px] font-semibold text-[#5A5551] cursor-pointer transition-colors"
                    >
                      Weekend (Sat - Sun, 2 Days)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const fri = getUpcomingDayDate(5, 0);
                        const sun = getUpcomingDayDate(0, 0);
                        handleApplyDateRange(fri, sun);
                      }}
                      className="px-2 py-0.5 bg-white hover:bg-neutral-100 border border-[#E5E1DB] rounded-md text-[10px] font-semibold text-[#5A5551] cursor-pointer transition-colors"
                    >
                      Long Weekend (Fri - Sun, 3 Days)
                    </button>
                  </div>
                </div>
              )}

              {/* Custom Text Mode */}
              {datePickerMode === 'custom' && (
                <div className="space-y-1">
                  <input
                    type="text"
                    value={formData.hikeDate || ''}
                    onChange={(e) => updateData((prev) => ({ ...prev, hikeDate: e.target.value }))}
                    placeholder="e.g. Saturday 12 Sep 2026 or Every Saturday"
                    className="w-full px-3 py-2 text-xs bg-white border border-[#E5E1DB] rounded-xl focus:outline-[#E08828]"
                  />
                  <span className="text-[10px] text-[#8B8680]">
                    Enter custom schedule phrasing or tentative dates manually.
                  </span>
                </div>
              )}

              {/* Active Formatted Date Badge */}
              <div className="pt-2 border-t border-[#EFEAE4] flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-[10px] font-bold uppercase text-[#8B8680]">Live Hike Date:</span>
                  <span className="font-bold text-[#1F1F1F]">
                    {formData.hikeDate || 'Not selected yet'}
                  </span>
                </div>
                {formData.hikeDate && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 bg-emerald-100/60 px-2 py-0.5 rounded-md">
                    <CheckCircle className="w-3 h-3 text-emerald-600" /> Formatted
                  </span>
                )}
              </div>
            </div>

            {/* Meeting Time */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Meeting Time
              </label>
              <input
                type="text"
                value={formData.overview.meetingTime || ''}
                onChange={(e) =>
                  updateData((prev) => ({
                    ...prev,
                    overview: { ...prev.overview, meetingTime: e.target.value }
                  }))
                }
                placeholder="e.g. 8 AM"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
            </div>

            {/* Meeting Point */}
            <div className="space-y-1.5">
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block">
                Starting / Meeting Point
              </label>
              <input
                type="text"
                value={formData.overview.meetingPoint || ''}
                onChange={(e) =>
                  updateData((prev) => ({
                    ...prev,
                    overview: { ...prev.overview, meetingPoint: e.target.value }
                  }))
                }
                placeholder="e.g. Godawari Bus park"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
              <div className="relative">
                <LinkIcon className="w-3.5 h-3.5 text-[#8B8680] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="url"
                  value={formData.overview.meetingPointLink || ''}
                  onChange={(e) =>
                    updateData((prev) => ({
                      ...prev,
                      overview: { ...prev.overview, meetingPointLink: e.target.value }
                    }))
                  }
                  placeholder="Starting / Meeting point link (e.g. Google Maps URL)"
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
                />
              </div>
            </div>

            {/* Expected Duration */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Expected Duration
              </label>
              <input
                type="text"
                value={formData.overview.expectedDuration || ''}
                onChange={(e) =>
                  updateData((prev) => ({
                    ...prev,
                    overview: { ...prev.overview, expectedDuration: e.target.value }
                  }))
                }
                placeholder="e.g. 6 Hours or 2 Days"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
            </div>

            {/* Days (example 3D 2N) */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Days (e.g. 3D 2N)
              </label>
              <input
                type="text"
                value={formData.overview.days || ''}
                onChange={(e) =>
                  updateData((prev) => ({
                    ...prev,
                    overview: { ...prev.overview, days: e.target.value }
                  }))
                }
                placeholder="e.g. 3D 2N"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
            </div>

            {/* Difficulty Level */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Difficulty Level
              </label>
              <select
                value={formData.overview.difficulty || ''}
                onChange={(e) =>
                  updateData((prev) => ({
                    ...prev,
                    overview: { ...prev.overview, difficulty: e.target.value }
                  }))
                }
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              >
                <option value="">Select Difficulty</option>
                <option value="Easy">Easy</option>
                <option value="Moderate">Moderate</option>
                <option value="Hard">Hard</option>
                <option value="Extreme">Extreme</option>
              </select>
            </div>

            {/* Distance & Altitudes */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Approx Distance
              </label>
              <input
                type="text"
                value={formData.overview.approxDistance || ''}
                onChange={(e) =>
                  updateData((prev) => ({
                    ...prev,
                    overview: { ...prev.overview, approxDistance: e.target.value }
                  }))
                }
                placeholder="e.g. 11.54km"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
            </div>

            {/* Elevation Range / Gross */}
            <div>
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
                Elevation Range & Gross
              </label>
              <input
                type="text"
                value={formData.overview.elevationRange || ''}
                onChange={(e) =>
                  updateData((prev) => ({
                    ...prev,
                    overview: { ...prev.overview, elevationRange: e.target.value }
                  }))
                }
                placeholder="e.g. Range: 1516m to 2026m"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
            </div>

            {/* Ending Point */}
            <div className="sm:col-span-2 space-y-1.5">
              <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block">
                Ending Point
              </label>
              <input
                type="text"
                value={formData.overview.endingPoint || ''}
                onChange={(e) =>
                  updateData((prev) => ({
                    ...prev,
                    overview: { ...prev.overview, endingPoint: e.target.value }
                  }))
                }
                placeholder="e.g. Takhel Bageshwori Temple"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
              />
              <div className="relative">
                <LinkIcon className="w-3.5 h-3.5 text-[#8B8680] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="url"
                  value={formData.overview.endingPointLink || ''}
                  onChange={(e) =>
                    updateData((prev) => ({
                      ...prev,
                      overview: { ...prev.overview, endingPointLink: e.target.value }
                    }))
                  }
                  placeholder="Ending point link (e.g. Google Maps URL)"
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
                />
              </div>
            </div>
          </div>
        </div>

        {/* ========================================================
            SECTION 4 & 5: Cost Includes & Cost Excludes (Single List Inputs)
        ======================================================== */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Section 4: Cost Includes */}
          <div className="bg-gradient-to-br from-white to-emerald-50/50 p-5 rounded-2xl border-2 border-emerald-200/80 border-l-4 border-l-emerald-500 shadow-2xs space-y-3">
            {(() => {
              const tiersWithIncludes = (formData.priceTiers || []).filter((t) =>
                Array.isArray(t.includes)
              );
              const totalIncludedItems =
                tiersWithIncludes.reduce((sum, t) => sum + (t.includes?.length || 0), 0) +
                (formData.costIncludes || []).length;

              return (
                <>
                  <div className="flex items-center justify-between pb-2 border-b border-emerald-100">
                    <div className="flex items-center gap-2">
                      <span className="w-6 h-6 rounded-lg bg-emerald-600 text-white flex items-center justify-center text-xs font-black shadow-2xs">
                        4
                      </span>
                      <h3 className="text-sm font-bold text-emerald-950">Cost Includes</h3>
                    </div>
                    <span className="text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                      {totalIncludedItems} Items Listed
                    </span>
                  </div>

                  {tiersWithIncludes.length > 0 && (
                    <div className="space-y-3">
                      {tiersWithIncludes.map((tier) => (
                        <div
                          key={tier.id}
                          className="p-3 bg-white/90 rounded-xl border border-emerald-200 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-xs font-bold text-emerald-950 truncate">
                                {tier.label || 'Package'}
                              </span>
                              <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200 shrink-0">
                                {formData.currency} {Number(tier.price || 0).toLocaleString()}
                              </span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRemoveTierIncludes(tier.id)}
                              className="text-neutral-400 hover:text-rose-500 p-0.5 cursor-pointer"
                              title="Remove package inclusion list"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <textarea
                            rows={4}
                            value={tierIncludesTexts[tier.id] ?? (tier.includes || []).join('\n')}
                            onChange={(e) => handleTierIncludesTextChange(tier.id, e.target.value)}
                            placeholder="1 inclusion item per line"
                            className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-emerald-200 rounded-lg focus:bg-white focus:outline-emerald-500 font-normal leading-relaxed text-[#1F1F1F]"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <label className="font-bold text-[#5A5551] uppercase tracking-wider">
                        {tiersWithIncludes.length > 0
                          ? 'General / Shared Inclusions (Optional)'
                          : 'List Items (1 per line)'}
                      </label>
                      <span className="text-[#8B8680] text-[10px]">Bullets & dashes automatically cleaned</span>
                    </div>
                    <textarea
                      rows={tiersWithIncludes.length > 0 ? 3 : 6}
                      value={includesInputText}
                      onChange={(e) => handleIncludesTextChange(e.target.value)}
                      onPaste={handleIncludesPaste}
                      placeholder={`e.g.\nRound trip Bus/EV transportation from Kathmandu\n1 Night Hotel/Lodge accommodation (Twin sharing)\nDinner & morning breakfast\nExperienced guide & medical first-aid kit\nLocal permits & club coordination`}
                      className="w-full px-3.5 py-2.5 text-xs bg-[#FAF8F5] border border-emerald-200 rounded-xl focus:bg-white focus:outline-emerald-500 font-normal leading-relaxed text-[#1F1F1F]"
                    />
                  </div>
                </>
              );
            })()}
          </div>

          {/* Section 5: Cost Excludes */}
          <div className="bg-gradient-to-br from-white to-rose-50/50 p-5 rounded-2xl border-2 border-rose-200/80 border-l-4 border-l-rose-500 shadow-2xs space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-rose-100">
              <div className="flex items-center gap-2">
                <span className="w-6 h-6 rounded-lg bg-rose-600 text-white flex items-center justify-center text-xs font-black shadow-2xs">
                  5
                </span>
                <h3 className="text-sm font-bold text-rose-950">Cost Excludes</h3>
              </div>
              <span className="text-[11px] font-bold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-md border border-rose-200">
                {(formData.costExcludes || []).length} Items Listed
              </span>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <label className="font-bold text-[#5A5551] uppercase tracking-wider">
                  List Items (1 per line)
                </label>
                <span className="text-[#8B8680] text-[10px]">Bullets & dashes automatically cleaned</span>
              </div>
              <textarea
                rows={6}
                value={excludesInputText}
                onChange={(e) => handleExcludesTextChange(e.target.value)}
                placeholder={`e.g.\nPersonal expenses, snacks & cold drinks\nBottled water & soft beverages\nPersonal travel & medical insurance\nHot shower & battery charging fees\nTips for driver & guide (optional)`}
                className="w-full px-3.5 py-2.5 text-xs bg-[#FAF8F5] border border-rose-200 rounded-xl focus:bg-white focus:outline-rose-500 font-normal leading-relaxed text-[#1F1F1F]"
              />
            </div>
          </div>
        </div>

        {/* ========================================================
            SECTION 6: Additional Add Ons
        ======================================================== */}
        <div className="bg-gradient-to-br from-white to-violet-50/45 p-5 sm:p-6 rounded-2xl border-2 border-violet-200/80 border-l-4 border-l-violet-500 shadow-2xs">
          <div className="flex items-center justify-between pb-2 mb-4 border-b border-violet-100">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-lg bg-violet-600 text-white flex items-center justify-center text-xs font-black shadow-2xs">
                6
              </span>
              <h3 className="text-sm sm:text-base font-bold text-violet-950">
                Section 6: Additional Add Ons
              </h3>
            </div>
            <button
              type="button"
              onClick={handleAddAddOn}
              className="flex items-center gap-1 text-xs font-bold text-violet-700 hover:text-violet-900"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Add-on Item</span>
            </button>
          </div>

          <div className="space-y-3">
            {(formData.addOns || []).map((addon) => (
              <div
                key={addon.id}
                className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 bg-[#FAF8F5] rounded-xl border border-[#E5E1DB] items-center"
              >
                <div className="sm:col-span-5">
                  <input
                    type="text"
                    value={addon.name || ''}
                    onChange={(e) => handleUpdateAddOn(addon.id, 'name', e.target.value)}
                    placeholder="Addon name (e.g. Couple Room)"
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#E5E1DB] rounded-lg"
                  />
                </div>
                <div className="sm:col-span-3">
                  <input
                    type="number"
                    value={addon.price || 0}
                    onChange={(e) => handleUpdateAddOn(addon.id, 'price', e.target.value)}
                    placeholder="Price (e.g. 1200)"
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#E5E1DB] rounded-lg font-bold"
                  />
                </div>
                <div className="sm:col-span-3">
                  <input
                    type="text"
                    value={addon.unit || ''}
                    onChange={(e) => handleUpdateAddOn(addon.id, 'unit', e.target.value)}
                    placeholder="Unit (e.g. per room extra)"
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#E5E1DB] rounded-lg"
                  />
                </div>
                <div className="sm:col-span-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => handleRemoveAddOn(addon.id)}
                    className="text-neutral-400 hover:text-rose-500 p-1"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-3">
            <label className="text-[11px] font-bold text-[#5A5551] uppercase tracking-wider block mb-1">
              Add-ons Notice Note
            </label>
            <input
              type="text"
              value={formData.addOnsNotice || ''}
              onChange={(e) => updateData((prev) => ({ ...prev, addOnsNotice: e.target.value }))}
              placeholder="e.g. *Please inform us for customization so that we can book logistics in advance accordingly*"
              className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#E08828]"
            />
          </div>
        </div>

        {/* ========================================================
            SECTION 7: Itinerary Details (Day-by-Day Schedule)
        ======================================================== */}
        <div className="bg-gradient-to-br from-white to-teal-50/45 p-5 sm:p-6 rounded-2xl border-2 border-teal-200/80 border-l-4 border-l-teal-600 shadow-2xs space-y-4">
          <div className="flex items-center justify-between pb-2 border-b border-teal-100">
            <div className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-lg bg-teal-600 text-white flex items-center justify-center text-xs font-black shadow-2xs">
                7
              </span>
              <div>
                <h3 className="text-sm sm:text-base font-bold text-teal-950">
                  Section 7: Day-by-Day Itinerary Schedule
                </h3>
                <p className="text-[11px] text-[#8B8680]">
                  Enter timetable entries in list format: <span className="font-semibold text-[#1F1F1F]">Time - Activity</span> (one per line)
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={handleAddNight}
                className="flex items-center gap-1 text-xs font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50/80 px-3 py-1.5 rounded-xl border border-indigo-200 cursor-pointer"
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Add Night</span>
              </button>
              <button
                type="button"
                onClick={handleAddDay}
                className="flex items-center gap-1 text-xs font-bold text-teal-700 hover:text-teal-900 bg-teal-50/70 px-3 py-1.5 rounded-xl border border-teal-200 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Another Day</span>
              </button>
            </div>
          </div>

          <div className="space-y-5">
            {(formData.itineraryDays || []).map((day, dayIndex, allDays) => {
              const isNight = day.type === 'night';
              return (
              <div
                key={day.id}
                className={`p-4 sm:p-5 rounded-2xl border space-y-3 ${
                  isNight
                    ? 'bg-indigo-50/40 border-indigo-200'
                    : 'bg-[#FAF8F5] border-[#E5E1DB]'
                }`}
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 flex-1">
                    <span
                      className={`px-2.5 py-1 rounded-lg text-xs font-bold shrink-0 inline-flex items-center gap-1 ${
                        isNight
                          ? 'bg-indigo-900 text-indigo-100'
                          : 'bg-[#E08828] text-white'
                      }`}
                    >
                      {isNight && <Moon className="w-3 h-3" />}
                      <span>{isNight ? `Night ${day.dayNumber}` : `Day ${day.dayNumber}`}</span>
                    </span>
                    <input
                      type="text"
                      value={day.title || ''}
                      onChange={(e) =>
                        updateData((prev) => ({
                          ...prev,
                          itineraryDays: (prev.itineraryDays || []).map((d) =>
                            d.id === day.id ? { ...d, title: e.target.value } : d
                          )
                        }))
                      }
                      placeholder={
                        isNight
                          ? 'Night Title e.g. Night 1: Kathmandu Departure & Overnight Bus'
                          : 'Day Title e.g. Day 1: Kathmandu to Trailhead & Hike to Lodge'
                      }
                      className={`w-full px-3 py-1.5 text-xs bg-white border rounded-xl font-bold text-[#1F1F1F] ${
                        isNight
                          ? 'border-indigo-200 focus:outline-indigo-600'
                          : 'border-[#E5E1DB] focus:outline-[#E08828]'
                      }`}
                    />
                  </div>

                  {allDays.length > 1 && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={dayIndex === 0}
                        onClick={() => handleMoveDay(day.id, 'up')}
                        className="text-neutral-400 hover:text-[#1F1F1F] p-1.5 rounded-lg hover:bg-white border border-transparent hover:border-[#E5E1DB] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                        title="Move up"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={dayIndex === allDays.length - 1}
                        onClick={() => handleMoveDay(day.id, 'down')}
                        className="text-neutral-400 hover:text-[#1F1F1F] p-1.5 rounded-lg hover:bg-white border border-transparent hover:border-[#E5E1DB] transition-colors cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                        title="Move down"
                      >
                        <ArrowDown className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRemoveDay(day.id)}
                        className="text-neutral-400 hover:text-rose-500 p-1.5 rounded-lg hover:bg-white border border-transparent hover:border-rose-100 transition-colors cursor-pointer"
                        title={isNight ? 'Remove Night' : 'Remove Day'}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>

                {/* Single List Input for Day Schedule */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <label className="font-bold text-[#5A5551] uppercase tracking-wider">
                      Schedule Timeline (List Format: Time - Activity)
                    </label>
                    <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                      {day.items.length} Milestones Parsed
                    </span>
                  </div>
                  <textarea
                    rows={6}
                    value={dayScheduleTexts[day.id] || ''}
                    onChange={(e) => handleDayScheduleTextChange(day.id, e.target.value)}
                    onPaste={(e) => handleDaySchedulePaste(day.id, e)}
                    placeholder={
                      isNight
                        ? `e.g.\n08:00 PM - Meeting at Sundhara & Attendance\n08:30 PM - Overnight bus departs Kathmandu\n11:30 PM - Highway tea & refreshment break`
                        : `e.g.\n06:30 AM - Meeting at Sundhara & Attendance\n07:00 AM - Vehicle departs sharp for trailhead\n08:30 AM - Highway breakfast stop\n12:30 PM - Arrive at starting point & start trek\n04:30 PM - Reach ridge viewpoint & photo session\n06:30 PM - Check-in at teahouse, dinner & trail briefing`
                    }
                    className={`w-full px-3.5 py-2.5 text-xs bg-white border rounded-xl font-normal leading-relaxed text-[#1F1F1F] ${
                      isNight
                        ? 'border-indigo-200 focus:outline-indigo-600'
                        : 'border-[#E5E1DB] focus:outline-[#E08828]'
                    }`}
                  />
                </div>

                {/* Quick Parsed Items Preview Pill Strip */}
                {day.items.length > 0 && (
                  <div className="pt-2 border-t border-[#EFEAE4]">
                    <span className="text-[10px] font-bold uppercase text-[#8B8680] block mb-1.5">
                      Parsed Timeline Preview:
                    </span>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {day.items.map((item, idx) => (
                        <div
                          key={item.id || idx}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white border border-[#E5E1DB] rounded-lg text-[11px]"
                        >
                          {item.time && (
                            <span className="font-bold text-[#E08828]">{item.time}</span>
                          )}
                          <span className="text-[#3D3A37] truncate max-w-[200px]">{item.activity}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              );
            })}
          </div>
        </div>

        {/* ========================================================
            SECTION 8: Standard Booking Process & Safety Guidelines
        ======================================================== */}
        <div className="bg-gradient-to-br from-white to-lime-50/50 p-5 sm:p-6 rounded-2xl border-2 border-lime-200/90 border-l-4 border-l-[#7ABA42] shadow-2xs">
          <div className="flex items-center gap-2 mb-3 pb-2 border-b border-lime-100">
            <span className="w-6 h-6 rounded-lg bg-[#65A332] text-white flex items-center justify-center text-xs font-black shadow-2xs">
              8
            </span>
            <div>
              <h3 className="text-sm sm:text-base font-bold text-lime-950">
                Section 8: Booking Process & Participation Guidelines (Standard Policies)
              </h3>
              <p className="text-[11px] text-[#8B8680]">
                Preloaded standard policies (WhatsApp payments, age criteria, safety waiver) shared across all hikes.
              </p>
            </div>
          </div>

          <div className="space-y-4 text-xs">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="font-bold text-[#5A5551] block">
                  Participation Fitness & Age Requirements
                </label>
                {formData.isCustomTrek && (
                  <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded-md">
                    Hidden by default for Custom Treks (leave blank to hide)
                  </span>
                )}
              </div>
              <textarea
                rows={3}
                value={formData.participationGuidelines || ''}
                placeholder={
                  formData.isCustomTrek
                    ? 'Leave blank to hide participation & age guideline on Custom Treks, or enter a custom note...'
                    : ''
                }
                onChange={(e) =>
                  updateData((prev) => ({ ...prev, participationGuidelines: e.target.value }))
                }
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white focus:outline-[#7ABA42]"
              />
            </div>

            <div>
              <label className="font-bold text-[#5A5551] block mb-1">
                Support WhatsApp Contacts
              </label>
              <input
                type="text"
                value={(formData.helpContacts || []).join(', ')}
                onChange={(e) =>
                  updateData((prev) => ({
                    ...prev,
                    helpContacts: e.target.value.split(',').map((s) => s.trim())
                  }))
                }
                placeholder="+977-9860071064, +977-9803568612"
                className="w-full px-3 py-2 text-xs bg-[#FAF8F5] border border-[#E5E1DB] rounded-xl focus:bg-white"
              />
            </div>
          </div>
        </div>

        {/* ========================================================
            SECTION 9: Trek-Specific Frequently Asked Questions (FAQ)
        ======================================================== */}
        <div className="bg-gradient-to-br from-white to-indigo-50/45 p-5 sm:p-6 rounded-2xl border-2 border-indigo-200/80 border-l-4 border-l-indigo-500 shadow-2xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-indigo-100">
            <div className="flex items-center gap-2.5">
              <span className="w-6 h-6 rounded-lg bg-indigo-600 text-white flex items-center justify-center text-xs font-black shrink-0 shadow-2xs">
                9
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm sm:text-base font-bold text-indigo-950">
                    Section 9: Trek-Specific FAQ (Questions & Answers)
                  </h3>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200">
                    Private by default
                  </span>
                </div>
                <p className="text-[11px] text-[#8B8680]">
                  Visible in Admin preview. Public hikers will only see this section when accessing via the shared FAQ link.
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
              <button
                type="button"
                onClick={handleCopyBuilderFaqLink}
                className="flex items-center gap-1.5 text-xs font-bold text-[#5A5551] hover:text-[#1F1F1F] bg-[#FAF8F5] hover:bg-[#F0EBE5] px-3 py-1.5 rounded-xl border border-[#E5E1DB] transition-all cursor-pointer shadow-3xs"
                title="Copy shareable link that reveals this FAQ section"
              >
                {copiedFaqLink ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700">FAQ Link Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-[#E08828]" />
                    <span>Copy FAQ Link</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleAddFaq}
                className="flex items-center gap-1 text-xs font-bold text-white bg-[#E08828] hover:bg-[#C86B1A] px-3 py-1.5 rounded-xl transition-all cursor-pointer shadow-2xs active:scale-95"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Question</span>
              </button>
            </div>
          </div>

          {/* Quick-Add Preset Chips */}
          <div className="flex items-center gap-2 flex-wrap text-[11px]">
            <span className="text-[10px] font-bold uppercase text-[#8B8680]">Quick Presets:</span>
            <button
              type="button"
              onClick={() =>
                handleAddPresetFaq(
                  'What essential packing items are recommended for this hike?',
                  'Sturdy hiking shoes with grip, 1.5L to 2L drinking water, rain poncho/windcheater, sunscreen, personal medication, lightweight backpack, and energetic trail snacks.'
                )
              }
              className="px-2.5 py-1 rounded-lg bg-[#FAF8F5] hover:bg-[#EAE4DC] border border-[#E5E1DB] text-[#5A5551] font-semibold transition-colors cursor-pointer"
            >
              + Packing List
            </button>
            <button
              type="button"
              onClick={() =>
                handleAddPresetFaq(
                  'Where and when will the pickup take place?',
                  'Central pickup starts at Sundhara Kathmandu at the listed meeting time. En-route pickups at Koteshwor and Bhaktapur Highway can be requested in advance.'
                )
              }
              className="px-2.5 py-1 rounded-lg bg-[#FAF8F5] hover:bg-[#EAE4DC] border border-[#E5E1DB] text-[#5A5551] font-semibold transition-colors cursor-pointer"
            >
              + Pickup & Timing
            </button>
            <button
              type="button"
              onClick={() =>
                handleAddPresetFaq(
                  'What is the policy if it rains or weather changes suddenly?',
                  'Our hikes proceed safely rain or shine under certified guides. Should adverse mountain weather occur, coordinators adjust timing or trails to ensure group safety.'
                )
              }
              className="px-2.5 py-1 rounded-lg bg-[#FAF8F5] hover:bg-[#EAE4DC] border border-[#E5E1DB] text-[#5A5551] font-semibold transition-colors cursor-pointer"
            >
              + Rain & Weather Policy
            </button>
            <button
              type="button"
              onClick={() =>
                handleAddPresetFaq(
                  'Can beginners or first-time hikers join this route?',
                  'Yes, provided you have baseline walking fitness. The team coordinators maintain a steady, supportive pace with regular hydration breaks.'
                )
              }
              className="px-2.5 py-1 rounded-lg bg-[#FAF8F5] hover:bg-[#EAE4DC] border border-[#E5E1DB] text-[#5A5551] font-semibold transition-colors cursor-pointer"
            >
              + Beginner Suitability
            </button>
          </div>

          {/* List of FAQ Cards */}
          {(!formData.faqs || formData.faqs.length === 0) ? (
            <div className="p-6 text-center bg-[#FAF8F5] rounded-2xl border border-dashed border-[#E5E1DB] space-y-2">
              <HelpCircle className="w-8 h-8 text-[#8B8680] mx-auto opacity-70" />
              <p className="text-xs font-bold text-[#5A5551]">No custom questions added yet</p>
              <p className="text-[11px] text-[#8B8680] max-w-md mx-auto">
                Add trek-specific questions about trails, logistics, gear, or teahouses. Use the presets above or click "Add Question".
              </p>
              <button
                type="button"
                onClick={handleAddFaq}
                className="mt-2 inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#E08828] text-white text-xs font-bold rounded-xl cursor-pointer hover:bg-[#C86B1A] transition-all shadow-xs"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add First Question</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              {formData.faqs.map((faq, index) => (
                <div
                  key={faq.id || index}
                  className="p-4 bg-[#FAF8F5] rounded-2xl border border-[#E5E1DB] space-y-3 hover:border-[#D5CFC7] transition-all"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-black uppercase tracking-wider text-[#E08828] bg-white px-2.5 py-0.5 rounded-md border border-[#E5E1DB]">
                      Question #{index + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveFaq(faq.id)}
                      className="text-neutral-400 hover:text-rose-600 p-1 rounded-lg hover:bg-white transition-colors cursor-pointer"
                      title="Delete Question"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div>
                    <input
                      type="text"
                      value={faq.question}
                      onChange={(e) => handleUpdateFaq(faq.id, 'question', e.target.value)}
                      placeholder="e.g. Can beginners join this trek?"
                      className="w-full px-3 py-2 text-xs font-bold text-[#1F1F1F] bg-white border border-[#E5E1DB] rounded-xl focus:outline-[#E08828]"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] font-bold uppercase text-[#8B8680] block mb-1">
                      Answer / Details
                    </label>
                    <textarea
                      rows={3}
                      value={faq.answer}
                      onChange={(e) => handleUpdateFaq(faq.id, 'answer', e.target.value)}
                      placeholder="Write comprehensive, helpful answer for hikers..."
                      className="w-full px-3 py-2 text-xs text-[#3D3A37] bg-white border border-[#E5E1DB] rounded-xl focus:outline-[#E08828] leading-relaxed"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        </fieldset>

        {/* Bottom Floating Action Bar */}
        <div className="sticky bottom-4 z-20 bg-white/95 backdrop-blur-md p-3.5 sm:p-4 rounded-2xl border border-[#EFEAE4] shadow-xl flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-[#8B8680] truncate max-w-xs sm:max-w-md">
            <span className="font-bold text-[#1F1F1F]">{formData.title || 'Untitled Hike'}</span> • Hike #{hasValidHikeNumber(formData.hikeNumber) ? formData.hikeNumber : 'TBD'} ({formData.category})
            <span className={`ml-2 px-2 py-0.5 rounded text-[10px] font-bold ${currentStatus === 'published' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
              {currentStatus.toUpperCase()}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isSaving || isCompletedLocked}
              onClick={() => handleSaveToServer('draft')}
              className="px-3.5 py-2 bg-white border border-[#E5E1DB] hover:bg-[#F9F7F5] text-[#1F1F1F] text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all shadow-2xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E08828]" /> : <Save className="w-3.5 h-3.5 text-[#E08828]" />}
              <span>Save Draft</span>
            </button>
            <button
              type="button"
              disabled={isSaving || isCompletedLocked}
              onClick={() => handleSaveToServer('published')}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CheckCircle className="w-3.5 h-3.5" />
              <span>Publish</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('preview')}
              className="px-4 py-2 bg-[#E08828] hover:bg-[#C86B1A] text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all shadow-xs cursor-pointer active:scale-95"
            >
              <Eye className="w-4 h-4" />
              <span className="hidden sm:inline">Preview Full Itinerary</span>
              <span className="sm:hidden">Preview</span>
            </button>
          </div>
        </div>
      </div>

      {/* Custom Reset Confirmation Modal */}
      {isResetConfirmOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-3xl max-w-md w-full border border-[#E5E1DB] p-6 shadow-2xl animate-in zoom-in-95 duration-200">
            <h3 className="text-lg font-black text-[#1F1F1F]">Reset to Example Template?</h3>
            <p className="text-xs text-[#5A5551] mt-2 leading-relaxed">
              Are you sure you want to reset all itinerary builder fields to the standard **Sailung Hike** sample template? This will overwrite your current inputs.
            </p>
            <div className="flex items-center justify-end gap-2.5 mt-6">
              <button
                type="button"
                onClick={() => setIsResetConfirmOpen(false)}
                className="px-4 py-2.5 bg-[#FAF8F5] border border-[#E5E1DB] hover:bg-[#F0EBE5] text-[#5A5551] rounded-xl font-bold text-xs transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmResetToExample}
                className="px-4 py-2.5 bg-[#E08828] hover:bg-[#C86B1A] text-white rounded-xl font-bold text-xs shadow-xs transition-colors cursor-pointer"
              >
                Reset Template
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Share Modal from Top Bar */}
      {isShareModalOpen && (
        <ShareHikeModal
          hike={currentHikeRecord}
          onClose={() => setIsShareModalOpen(false)}
          onStatusChange={
            isCompletedLocked
              ? undefined
              : async (newStatus) => {
                  setCurrentStatus(newStatus);
                  await handleSaveToServer(newStatus);
                }
          }
          onPreview={() => {
            setIsShareModalOpen(false);
            setViewMode('preview');
          }}
        />
      )}

      {/* Image Cropper Modal */}
      {croppingImage && (
        <ImageCropperModal
          image={croppingImage}
          onClose={() => setCroppingImage(null)}
          onCropComplete={async (croppedImage) => {
            setCroppingImage(null);
            if (croppedImage.startsWith('data:image')) {
              try {
                const parts = croppedImage.split(',');
                const mime = parts[0].match(/:(.*?);/)?.[1] || 'image/jpeg';
                const bstr = atob(parts[1]);
                let n = bstr.length;
                const u8arr = new Uint8Array(n);
                while (n--) {
                  u8arr[n] = bstr.charCodeAt(n);
                }
                const blob = new Blob([u8arr], { type: mime });
                const uploaded = await uploadImageToR2WithProgress(blob, 'cards');
                if (uploaded?.url) {
                  updateData((prev) => ({
                    ...prev,
                    coverImageUrl: prev.coverImageUrl || croppingImage,
                    cardImageUrl: uploaded.url,
                  }));
                  return;
                }
              } catch (cropErr) {
                console.warn('Failed to upload cropped card image to R2:', cropErr);
              }
            }
            updateData((prev) => ({
              ...prev,
              coverImageUrl: prev.coverImageUrl || croppingImage,
              cardImageUrl: croppedImage.startsWith('data:image') ? '' : croppedImage,
            }));
          }}
        />
      )}
    </div>
  );
};
