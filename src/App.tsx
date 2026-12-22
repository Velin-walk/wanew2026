import React, { useState, useEffect, useCallback, useRef, useMemo, lazy, Suspense } from 'react';
import { Trek, Booking, TeamMember, BookingFormData } from './types';
import { Navbar } from './components/Navbar';
import { BottomNav } from './components/BottomNav';
import { TrekListScreen } from './screens/TrekListScreen';
import { RegistrationModal } from './components/RegistrationModal';
import { InviteModal } from './components/InviteModal';
import { ItineraryModal } from './components/ItineraryModal';
import type { SubPageType } from './components/InfoPagesModal';
import { NoticeBoardModal } from './components/NoticeBoardModal';
import { PWAInstallPrompt } from './components/PWAInstallPrompt';
import { OfflineIndicator } from './components/OfflineIndicator';
import { SocialLinksFooter } from './components/SocialLinksFooter';
import { FALLBACK_TREKS } from './data/fallbackTreks';
import { CheckCircle2, AlertCircle, Mountain, Heart, RefreshCw, ShieldCheck } from 'lucide-react';
import {
  apiFetch,
  normalizeTrek,
  deduplicateTreks,
  enrichTreksWithRegistrations,
  clearApiCache,
  fetchSingleTrek,
  fetchUserBookings,
} from './services/api';
import { isAdminEmail } from './adminUtils';
import { useSiteVisibility } from './services/siteVisibilityService';
import { MaintenanceStateCard } from './components/MaintenanceStateCard';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AuthModal } from './components/AuthModal';
import { db } from './lib/firebase';
import { logUserActivity } from './services/userActivityNotifier';

const MyBookingsScreen = lazy(() =>
  import('./screens/MyBookingsScreen').then((m) => ({ default: m.MyBookingsScreen }))
);
const GalleryScreen = lazy(() =>
  import('./screens/GalleryScreen').then((m) => ({ default: m.GalleryScreen }))
);
const LeaderboardScreen = lazy(() =>
  import('./screens/LeaderboardScreen').then((m) => ({ default: m.LeaderboardScreen }))
);
const TrekFeedbackModal = lazy(() =>
  import('./components/TrekFeedbackModal').then((m) => ({ default: m.TrekFeedbackModal }))
);
const InfoPagesModal = lazy(() =>
  import('./components/InfoPagesModal').then((m) => ({ default: m.InfoPagesModal }))
);
const VoucherModal = lazy(() =>
  import('./components/VoucherModal').then((m) => ({ default: m.VoucherModal }))
);
const ProfileModal = lazy(() =>
  import('./components/ProfileModal').then((m) => ({ default: m.ProfileModal }))
);
const MapMinersDashboard = lazy(() => import('./components/mapminers/MapMinersDashboard'));
const AdminDashboard = lazy(() => import('./components/admin/AdminDashboard'));

const TabSuspenseFallback = () => (
  <div className="w-full py-16 flex flex-col items-center justify-center gap-2.5 text-xs font-semibold text-[#8B8680]">
    <RefreshCw className="w-5 h-5 text-[#E08828] animate-spin" />
    <span>Loading view...</span>
  </div>
);
import {
  trackItineraryView,
  trackFaqView,
  trackRegistrationStart,
  trackRegistrationComplete,
} from './services/behaviorTracker';
import {
  NavigationNotifications,
  checkTreksNotification,
  checkBookingsNotification,
  checkGalleryNotification,
  checkLeaderboardNotification,
  checkMapMinersNotification,
  markNotificationAsRead,
} from './services/notificationService';
// Firestore methods removed as app now uses Cloudflare D1 for storage

import { triggerHaptic } from './utils/haptics';

function MainApp() {
  const { user, userEmail, userPhone, isAdmin, openAuthModal, authModalOpen, closeAuthModal } = useAuth();
  const { visibility, isSectionVisible } = useSiteVisibility();
  const [adminBypassedTabs, setAdminBypassedTabs] = useState<Record<string, boolean>>({});

  const activeUserEmail = userEmail || user?.email || '';
  const userIsAdmin = Boolean(isAdmin || isAdminEmail(activeUserEmail));

  const renderProtectedTab = (
    tabKey: 'gallery' | 'mapminers' | 'leaderboard' | 'saved',
    sectionName: string,
    component: React.ReactNode
  ) => {
    const visible = isSectionVisible(tabKey);
    const bypassed = adminBypassedTabs[tabKey];

    if (visible || (userIsAdmin && bypassed)) {
      return component;
    }

    return (
      <MaintenanceStateCard
        title={visibility.maintenanceNoticeTitle}
        message={visibility.maintenanceNoticeMessage}
        sectionName={sectionName}
        isAdmin={userIsAdmin}
        onBypassAdmin={() => setAdminBypassedTabs((p) => ({ ...p, [tabKey]: true }))}
        onReturnHome={() => setCurrentTab('treks')}
      />
    );
  };
  const [currentTab, setCurrentTab] = useState<'treks' | 'bookings' | 'saved' | 'mapminers' | 'gallery' | 'leaderboard' | 'admin'>(() => {
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const hash = window.location.hash || '';
      const tabParam = searchParams.get('tab');
      if (tabParam && ['treks', 'bookings', 'saved', 'mapminers', 'gallery', 'leaderboard', 'admin'].includes(tabParam)) {
        return tabParam as any;
      }
      if (hash === '#admin') return 'admin';
      if (searchParams.has('route') || hash === '#mapminers') return 'mapminers';
      const hasTrekDeepLink = Boolean(
        searchParams.get('trek') ||
          searchParams.get('hike') ||
          searchParams.get('id') ||
          searchParams.get('faq') ||
          /^#(?:itinerary|trek|faq)-/i.test(hash)
      );
      if (hasTrekDeepLink) return 'treks';
      const savedTab = sessionStorage.getItem('wnw_active_tab');
      if (
        savedTab === 'treks' ||
        savedTab === 'bookings' ||
        savedTab === 'saved' ||
        savedTab === 'mapminers' ||
        savedTab === 'gallery' ||
        savedTab === 'leaderboard' ||
        savedTab === 'admin'
      ) {
        return savedTab;
      }
    } catch {}
    return 'treks';
  });
  const [treks, setTreks] = useState<Trek[]>(() => {
    try {
      const cached = localStorage.getItem('wnw_cached_cloudflare_treks');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return deduplicateTreks(parsed);
        }
      }
    } catch {}
    return deduplicateTreks(FALLBACK_TREKS);
  });
  const [bookings, setBookings] = useState<Booking[]>(() => {
    try {
      const saved = localStorage.getItem('wnw_device_bookings');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const [loadingTreks, setLoadingTreks] = useState(true);
  const [loadingBookings, setLoadingBookings] = useState(false);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [profileModalTab, setProfileModalTab] = useState<'hikes' | 'bookings' | 'saved' | 'settings'>('hikes');

  const [selectedTrekForRegister, setSelectedTrekForRegister] = useState<Trek | null>(null);
  const [selectedTrekForInvite, setSelectedTrekForInvite] = useState<Trek | null>(null);
  const [showInviteModal, setShowInviteModal] = useState(false);

  const [itineraryModalTrek, setItineraryModalTrek] = useState<Trek | null>(null);
  const [itineraryModalType, setItineraryModalType] = useState<'itinerary' | 'faq'>('itinerary');

  const [feedbackModalTrek, setFeedbackModalTrek] = useState<Trek | null>(null);
  const [feedbackModalBooking, setFeedbackModalBooking] = useState<Booking | null>(null);
  const isReviewPageQuery = (search: string = window.location.search) => {
    try {
      const searchParams = new URLSearchParams(search);
      const pageParam = searchParams.get('page') || searchParams.get('info') || searchParams.get('view');
      if (!pageParam) return false;
      const norm = pageParam.toLowerCase().replace(/[^a-z0-9_]/g, '');
      return (
        norm === 'reviews' ||
        norm === 'review' ||
        norm === 'rateandreview' ||
        norm === 'feedback' ||
        norm === 'hikerreviews'
      );
    } catch {
      return false;
    }
  };
  const [showFeedbackModal, setShowFeedbackModal] = useState(() => isReviewPageQuery());
  const handledReviewUrlRef = useRef<string | null>(null);
  const handledTrekFetchKeyRef = useRef<string | null>(null);
  const closedTrekUrlKeyRef = useRef<string | null>(null);
  const handledUrlTabKeyRef = useRef<string | null>(null);
  const handledInfoPageUrlRef = useRef<string | null>(null);
  const handledRegisterUrlRef = useRef<string | null>(null);
  const handledTrekModalUrlRef = useRef<string | null>(null);
  const [showMapMinerContribute, setShowMapMinerContribute] = useState(false);
  const [infoModalPage, setInfoModalPage] = useState<SubPageType | null>(() => {
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const pageParam = searchParams.get('page') || searchParams.get('info') || searchParams.get('view');
      if (pageParam) {
        const norm = pageParam.toLowerCase().replace(/[^a-z0-9_]/g, '');
        if (norm === 'payment' || norm === 'pricing' || norm === 'pay' || norm === 'qr') return 'payment';
        if (norm === 'blogs' || norm === 'blog' || norm === 'stories') return 'blogs';
        if (norm === 'trek_tips' || norm === 'trektips' || norm === 'tips' || norm === 'gear' || norm === 'packing') return 'trek_tips';
        if (norm === 'creator_guide' || norm === 'creator' || norm === 'creatorguide') return 'creator_guide';
        if (norm === 'safety_policy' || norm === 'safetypolicy' || norm === 'safety' || norm === 'refund') return 'safety_policy';
        if (norm === 'request_private_trek' || norm === 'requestprivatetrek' || norm === 'privatetrek' || norm === 'private') return 'request_private_trek';
        if (norm === 'contact' || norm === 'support') return 'contact';
        if (norm === 'notices' || norm === 'notice' || norm === 'bulletin' || norm === 'announcements') return 'notices';
        if (norm === 'trek_leaders' || norm === 'trekleaders' || norm === 'leaders' || norm === 'guides' || norm === 'coordinators') return 'trek_leaders';
      }
    } catch {}
    return null;
  });
  const [showVoucherModal, setShowVoucherModal] = useState(false);
  const [voucherTargetBooking, setVoucherTargetBooking] = useState<Booking | null>(null);

  // Step-by-step hardware Back button handling for mobile phones
  const tabHistoryRef = useRef<Array<'treks' | 'bookings' | 'saved' | 'mapminers' | 'gallery' | 'leaderboard' | 'admin'>>(['treks']);
  const hasHistoryGuardRef = useRef<boolean>(false);
  const ignoringPopStateRef = useRef<boolean>(false);
  const isSteppingBackTabRef = useRef<boolean>(false);

  // Track user tab navigation stack
  useEffect(() => {
    try {
      sessionStorage.setItem('wnw_active_tab', currentTab);
    } catch {}
    if (isSteppingBackTabRef.current) {
      isSteppingBackTabRef.current = false;
      return;
    }
    const stack = tabHistoryRef.current;
    if (stack[stack.length - 1] !== currentTab) {
      if (currentTab === 'treks') {
        tabHistoryRef.current = ['treks'];
      } else {
        tabHistoryRef.current = [...stack.filter((t) => t !== currentTab), currentTab];
      }
    }
  }, [currentTab]);

  // Ensure Admin Panel and all pages inside it always open in desktop mode on all devices
  useEffect(() => {
    const metaViewport = document.querySelector('meta[name="viewport"]');
    if (!metaViewport) return;
    const defaultViewport = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover';

    if (currentTab === 'admin') {
      metaViewport.setAttribute('content', 'width=1280, user-scalable=yes, maximum-scale=5.0');
    } else {
      metaViewport.setAttribute('content', defaultViewport);
    }

    return () => {
      metaViewport.setAttribute('content', defaultViewport);
    };
  }, [currentTab]);

  const hasAnyModalOpen = Boolean(
    authModalOpen ||
      showVoucherModal ||
      showFeedbackModal ||
      showInviteModal ||
      selectedTrekForRegister ||
      itineraryModalTrek ||
      infoModalPage ||
      profileModalOpen ||
      showMapMinerContribute
  );

  const isAtRootScreen = currentTab === 'treks' && !hasAnyModalOpen && tabHistoryRef.current.length <= 1;

  const navStateRef = useRef({
    currentTab,
    authModalOpen,
    showVoucherModal,
    showFeedbackModal,
    showInviteModal,
    selectedTrekForRegister,
    itineraryModalTrek,
    infoModalPage,
    profileModalOpen,
    showMapMinerContribute,
  });

  useEffect(() => {
    navStateRef.current = {
      currentTab,
      authModalOpen,
      showVoucherModal,
      showFeedbackModal,
      showInviteModal,
      selectedTrekForRegister,
      itineraryModalTrek,
      infoModalPage,
      profileModalOpen,
      showMapMinerContribute,
    };
  }, [
    currentTab,
    authModalOpen,
    showVoucherModal,
    showFeedbackModal,
    showInviteModal,
    selectedTrekForRegister,
    itineraryModalTrek,
    infoModalPage,
    profileModalOpen,
    showMapMinerContribute,
  ]);

  // Arm browser history guard entry when user opens a modal or navigates away from root tab
  useEffect(() => {
    if (!isAtRootScreen && !hasHistoryGuardRef.current) {
      window.history.pushState({ wnwStepGuard: true }, '');
      hasHistoryGuardRef.current = true;
    }
  }, [isAtRootScreen, hasAnyModalOpen, currentTab]);

  const clearSharedLinkParams = useCallback((includeTabParams = false) => {
    try {
      const url = new URL(window.location.href);
      const paramsToClear = [
        'hike',
        'trek',
        'id',
        'faq',
        'view',
        'page',
        'info',
        'register',
        'action',
        ...(includeTabParams ? ['tab', 'route'] : []),
      ];
      let changed = false;
      for (const key of paramsToClear) {
        if (url.searchParams.has(key)) {
          url.searchParams.delete(key);
          changed = true;
        }
      }
      if (
        /^#(?:itinerary|trek|faq)-/i.test(url.hash) ||
        url.hash === '#faq' ||
        (includeTabParams && (url.hash === '#admin' || url.hash === '#mapminers'))
      ) {
        url.hash = '';
        changed = true;
      }
      if (changed) {
        const nextUrl = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState(window.history.state, '', nextUrl);
      }
    } catch {}
  }, []);

  const closeAllOverlays = useCallback(() => {
    try {
      const currentKey = `${window.location.search}${window.location.hash}`;
      if (currentKey) {
        closedTrekUrlKeyRef.current = currentKey;
      }
    } catch {}
    clearSharedLinkParams(true);
    setItineraryModalTrek(null);
    setInfoModalPage(null);
    setSelectedTrekForRegister(null);
    setShowInviteModal(false);
    setSelectedTrekForInvite(null);
    setShowFeedbackModal(false);
    setFeedbackModalTrek(null);
    setFeedbackModalBooking(null);
    setShowVoucherModal(false);
    setVoucherTargetBooking(null);
    setProfileModalOpen(false);
    setShowMapMinerContribute(false);
  }, [clearSharedLinkParams]);

  // In-app contextual navigation notifications
  const [notifications, setNotifications] = useState<NavigationNotifications>({
    treks: { hasUnread: false, count: 0 },
    bookings: { hasUnread: false, count: 0 },
    gallery: { hasUnread: false, count: 0 },
    leaderboard: { hasUnread: false, count: 0 },
    mapminers: { hasUnread: false, count: 0 },
  });

  // Per-tab scroll position memory
  const tabScrollPositionsRef = useRef<Record<string, number>>({});

  // Continuously record scroll position for active tab
  useEffect(() => {
    const handleScroll = () => {
      tabScrollPositionsRef.current[currentTab] = window.scrollY || document.documentElement.scrollTop || 0;
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [currentTab]);

  // Restore scroll position when active tab changes
  useEffect(() => {
    const targetY = tabScrollPositionsRef.current[currentTab] ?? 0;
    const timer = requestAnimationFrame(() => {
      window.scrollTo({ top: targetY, behavior: 'instant' as ScrollBehavior });
    });
    return () => cancelAnimationFrame(timer);
  }, [currentTab]);

  const handleMainTabChange = useCallback(
    (tab: 'treks' | 'bookings' | 'saved' | 'mapminers' | 'gallery' | 'leaderboard' | 'admin', targetId?: string) => {
      closeAllOverlays();

      // Clear notification for this tab FIRST (even if user clicks current active tab to view)
      if (tab === 'treks' || tab === 'bookings' || tab === 'gallery' || tab === 'leaderboard' || tab === 'mapminers') {
        markNotificationAsRead(tab, targetId);
        setNotifications((prev) => ({
          ...prev,
          [tab]: { hasUnread: false, count: 0 },
        }));
      }

      // Store current tab scroll position before switching
      const currentScrollY = window.scrollY || document.documentElement.scrollTop || 0;
      tabScrollPositionsRef.current[currentTab] = currentScrollY;

      // If user clicks currently active tab (e.g. clicking Leaderboard navbar while on Leaderboard), reset scroll to top
      if (tab === currentTab) {
        tabScrollPositionsRef.current[tab] = 0;
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      setCurrentTab(tab);
    },
    [closeAllOverlays, currentTab]
  );

  // Sync contextual notification status across tabs
  useEffect(() => {
    let isMounted = true;
    const fetchNotifications = async () => {
      const treksNotif = checkTreksNotification(treks);
      const bookingsNotif = checkBookingsNotification(bookings);
      const galleryNotif = await checkGalleryNotification();
      const mapNotif = await checkMapMinersNotification();
      const leadNotif = checkLeaderboardNotification();
      if (isMounted) {
        setNotifications({
          treks: treksNotif,
          bookings: bookingsNotif,
          gallery: galleryNotif,
          leaderboard: leadNotif,
          mapminers: mapNotif,
        });
      }
    };

    fetchNotifications();

    const handleNotifEvent = () => {
      fetchNotifications();
    };

    window.addEventListener('wnw_notifications_changed', handleNotifEvent);
    return () => {
      isMounted = false;
      window.removeEventListener('wnw_notifications_changed', handleNotifEvent);
    };
  }, [treks, bookings]);

  // Automatically mark notification as read once user is viewing the active screen
  useEffect(() => {
    if (currentTab === 'bookings' && notifications.bookings?.hasUnread) {
      markNotificationAsRead('bookings');
      setNotifications((prev) => ({ ...prev, bookings: { hasUnread: false, count: 0 } }));
    }
    if (currentTab === 'treks' && notifications.treks?.hasUnread) {
      const timer = setTimeout(() => {
        markNotificationAsRead('treks');
        setNotifications((prev) => ({ ...prev, treks: { hasUnread: false, count: 0 } }));
      }, 1500);
      return () => clearTimeout(timer);
    }
    if (currentTab === 'gallery' && notifications.gallery?.hasUnread) {
      markNotificationAsRead('gallery');
      setNotifications((prev) => ({ ...prev, gallery: { hasUnread: false, count: 0 } }));
    }
    if (currentTab === 'mapminers' && notifications.mapminers?.hasUnread) {
      markNotificationAsRead('mapminers');
      setNotifications((prev) => ({ ...prev, mapminers: { hasUnread: false, count: 0 } }));
    }
    if (currentTab === 'leaderboard' && notifications.leaderboard?.hasUnread) {
      markNotificationAsRead('leaderboard');
      setNotifications((prev) => ({ ...prev, leaderboard: { hasUnread: false, count: 0 } }));
    }
  }, [
    currentTab,
    notifications.bookings?.hasUnread,
    notifications.treks?.hasUnread,
    notifications.gallery?.hasUnread,
    notifications.mapminers?.hasUnread,
    notifications.leaderboard?.hasUnread,
  ]);

  const handleOpenInfoPage = useCallback((page: SubPageType) => {
    try {
      const currentKey = `${window.location.search}${window.location.hash}`;
      if (currentKey) {
        closedTrekUrlKeyRef.current = currentKey;
      }
    } catch {}
    clearSharedLinkParams(false);
    setItineraryModalTrek(null);
    setSelectedTrekForRegister(null);
    setShowInviteModal(false);
    setSelectedTrekForInvite(null);
    setShowFeedbackModal(false);
    setFeedbackModalTrek(null);
    setFeedbackModalBooking(null);
    setShowVoucherModal(false);
    setVoucherTargetBooking(null);
    setProfileModalOpen(false);
    setShowMapMinerContribute(false);
    setInfoModalPage(page);
  }, [clearSharedLinkParams]);

  useEffect(() => {
    const handlePopState = () => {
      if (ignoringPopStateRef.current) {
        ignoringPopStateRef.current = false;
        return;
      }

      hasHistoryGuardRef.current = false;
      const s = navStateRef.current;

      const openModalsCount = [
        s.authModalOpen,
        s.showVoucherModal,
        s.showFeedbackModal,
        s.showInviteModal,
        Boolean(s.selectedTrekForRegister),
        Boolean(s.itineraryModalTrek),
        Boolean(s.infoModalPage),
        s.profileModalOpen,
        s.showMapMinerContribute,
      ].filter(Boolean).length;

      // 1. Close topmost open modal first (one step at a time)
      if (s.authModalOpen) {
        closeAuthModal();
      } else if (s.showVoucherModal) {
        setShowVoucherModal(false);
        setVoucherTargetBooking(null);
      } else if (s.showFeedbackModal) {
        clearSharedLinkParams(false);
        setShowFeedbackModal(false);
        setFeedbackModalTrek(null);
        setFeedbackModalBooking(null);
      } else if (s.showInviteModal) {
        setShowInviteModal(false);
        setSelectedTrekForInvite(null);
      } else if (s.selectedTrekForRegister) {
        clearSharedLinkParams(false);
        setSelectedTrekForRegister(null);
      } else if (s.itineraryModalTrek) {
        try {
          closedTrekUrlKeyRef.current = `${window.location.search}${window.location.hash}`;
        } catch {}
        clearSharedLinkParams(false);
        setItineraryModalTrek(null);
      } else if (s.infoModalPage) {
        clearSharedLinkParams(false);
        setInfoModalPage(null);
      } else if (s.profileModalOpen) {
        setProfileModalOpen(false);
      } else if (s.showMapMinerContribute) {
        setShowMapMinerContribute(false);
      } else if (tabHistoryRef.current.length > 1) {
        // 2. Step back to the previous tab
        const nextStack = tabHistoryRef.current.slice(0, -1);
        const prevTab = nextStack[nextStack.length - 1] || 'treks';
        tabHistoryRef.current = nextStack.length > 0 ? nextStack : ['treks'];
        isSteppingBackTabRef.current = true;
        setCurrentTab(prevTab);
        if (prevTab !== 'treks' || tabHistoryRef.current.length > 1) {
          window.history.pushState({ wnwStepGuard: true }, '');
          hasHistoryGuardRef.current = true;
        }
        return;
      } else if (s.currentTab !== 'treks') {
        tabHistoryRef.current = ['treks'];
        isSteppingBackTabRef.current = true;
        setCurrentTab('treks');
        return;
      }

      // If we just closed a modal and there are still more modals open or we're not on the Home ('treks') tab, re-arm the guard
      if (openModalsCount > 1 || s.currentTab !== 'treks' || tabHistoryRef.current.length > 1) {
        window.history.pushState({ wnwStepGuard: true }, '');
        hasHistoryGuardRef.current = true;
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [closeAuthModal, clearSharedLinkParams]);

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const [favorites, setFavorites] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('wnw_favorites');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Up to 10 most recent past hikes for the feedback dropdown
  const recentFeedbackHikes = useMemo(() => {
    const parse = (d?: string) => {
      const t = Date.parse(d || '');
      return Number.isNaN(t) ? null : t;
    };
    const dated = treks.filter((t) => parse(t.date) !== null);
        const past = dated.filter((t) => (parse(t.date) as number) < new Date().setHours(0, 0, 0, 0));
    return past
      .sort((a, b) => (parse(b.date) as number) - (parse(a.date) as number))
      .slice(0, 10);
  }, [treks]);

  // Look up the most recent booking/registration made by the user to prefill future forms
  const latestUserBooking = React.useMemo(() => {
    // 1. Try finding from user bookings in state
    if (bookings && bookings.length > 0) {
      return bookings[0];
    }

    // 2. Try localStorage saved profile
    try {
      const saved = localStorage.getItem('wnw_user_registration_profile') || localStorage.getItem('wnw_last_registration_data');
      if (saved) return JSON.parse(saved);
    } catch {}

    // 3. Try device bookings
    try {
      const devB = localStorage.getItem('wnw_device_bookings');
      if (devB) {
        const parsed = JSON.parse(devB);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed[0];
      }
    } catch {}

    return null;
  }, [bookings]);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const lastFetchTimeRef = useRef<number>(0);

  // Pull-to-refresh mobile gesture state
  const [pullDistance, setPullDistance] = useState(0);
  const touchStartY = useRef(0);
  const touchStartX = useRef(0);
  const isPullingRef = useRef(false);

  const showToast = (message: string, type: 'success' | 'error' = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3500);
  };

  const refreshData = useCallback(async (options?: { force?: boolean }) => {
    const isForce = !!options?.force;
    if (isForce) {
      setIsRefreshing(true);
      clearApiCache();
    }

    try {
      // 1. Fetch treks: Dual-Source strategy as specified in ARCHITECTURE.md
      const trekMap = new Map<string, Trek>();
      let currentSource: 'cloudflare' | 'firebase' = 'cloudflare';
      try {
        if (localStorage.getItem('wnw_trek_data_source') === 'firebase') {
          currentSource = 'firebase';
        }
      } catch {}

      const deletedIds = new Set<string>();
      try {
        const rawDeleted = localStorage.getItem('wnw_deleted_hike_ids');
        if (rawDeleted) {
          const parsedDeleted = JSON.parse(rawDeleted);
          if (Array.isArray(parsedDeleted)) {
            parsedDeleted.forEach((id) => deletedIds.add(String(id).toLowerCase()));
          }
        }
      } catch {}

      const getTrekMapKey = (norm: Trek) => {
        const normDate = (norm.date || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        return norm.hike_number && norm.hike_number !== 'TBD'
          ? `num:${norm.hike_number}:${normDate}`
          : `id:${norm.id}`;
      };

      // A. Fetch from Cloudflare Worker & D1 (Default / Zero-Quota Mode)
      if (currentSource !== 'firebase') {
        try {
          const res = await apiFetch('/treks', { forceFresh: isForce });
          const contentType = res.headers.get('content-type') || '';
          if (res.ok && contentType.includes('application/json')) {
            const data = await res.json();
            const trekItems = Array.isArray(data) ? data : data?.data;
            if (Array.isArray(trekItems) && trekItems.length > 0) {
              trekItems.forEach((t) => {
                const norm = normalizeTrek(t);
                const tStatus = String(norm.status || (t as any)?.status || '').toLowerCase().trim();
                if (tStatus === 'stock') return;
                if (deletedIds.has(String(norm.id).toLowerCase())) return;
                const key = getTrekMapKey(norm);
                trekMap.set(key, norm);
              });
            }
          }
        } catch (err) {
          console.warn('[Cloudflare Treks] Network issue fetching treks from Cloudflare:', err);
        }
      }

      // B. Merge with local saved itineraries cache (Admin Panel published/saved treks & execution updates)
      try {
        const localSaved = localStorage.getItem('wnw_saved_itineraries_cache');
        if (localSaved) {
          const parsed = JSON.parse(localSaved);
          if (Array.isArray(parsed) && parsed.length > 0) {
            parsed.forEach((item) => {
              const norm = normalizeTrek(item);
              const key = getTrekMapKey(norm);
              const itemStatus = String(item?.status || item?.data?.status || 'published').toLowerCase();

              // Exclude deleted, draft, archived, or stock hikes from public display
              if (
                deletedIds.has(String(norm.id).toLowerCase()) ||
                itemStatus === 'draft' ||
                itemStatus === 'archived' ||
                itemStatus === 'stock'
              ) {
                trekMap.delete(key);
                return;
              }

              const existing = trekMap.get(key);
              if (!existing) {
                trekMap.set(key, norm);
              } else {
                const parseTsMs = (v?: string) => {
                  if (!v || typeof v !== 'string') return 0;
                  const s = v.trim();
                  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
                    return Date.parse(s.replace(' ', 'T') + 'Z') || 0;
                  }
                  return Date.parse(s) || 0;
                };
                const localTime = parseTsMs(item?.updatedAt || item?.data?.updatedAt);
                const serverTime = parseTsMs(existing.data?.updatedAt);

                const mergedItineraryDays = (norm.data?.itineraryDays && norm.data.itineraryDays.length > 0)
                  ? norm.data.itineraryDays
                  : (existing.data?.itineraryDays || []);
                const mergedFaqs = (norm.data?.faqs && norm.data.faqs.length > 0)
                  ? norm.data.faqs
                  : (existing.data?.faqs || []);

                if (localTime > serverTime && localTime > 0) {
                  trekMap.set(key, {
                    ...existing,
                    ...norm,
                    itinerary: norm.itinerary || existing.itinerary,
                    data: {
                      ...(existing.data || {}),
                      ...(norm.data || {}),
                      itineraryDays: mergedItineraryDays,
                      faqs: mergedFaqs,
                      overview: {
                        ...(existing.data?.overview || {}),
                        ...(norm.data?.overview || {}),
                      },
                    },
                    // Preserve server authoritative confirmed participants and gender breakdown
                    participants: existing.participants !== undefined ? existing.participants : (norm.participants || 0),
                    participants_by_gender:
                      existing.participants_by_gender || norm.participants_by_gender,
                    recent_participants:
                      (Array.isArray(existing.recent_participants) && existing.recent_participants.length > 0)
                        ? existing.recent_participants
                        : norm.recent_participants,
                  });
                } else {
                  // Keep server record, filling in any missing fields from norm
                  trekMap.set(key, {
                    ...norm,
                    ...existing,
                    itinerary: existing.itinerary || norm.itinerary,
                    data: {
                      ...(norm.data || {}),
                      ...(existing.data || {}),
                      itineraryDays: mergedItineraryDays,
                      faqs: mergedFaqs,
                    },
                  });
                }
              }
            });
          }
        }
      } catch {}

      let baseTreks = deduplicateTreks(Array.from(trekMap.values()));
      if (baseTreks.length > 0) {
        try {
          localStorage.setItem('wnw_cached_cloudflare_treks', JSON.stringify(baseTreks));
        } catch {}
      } else {
        // If live fetch returned nothing, preserve cached treks before falling back to static
        try {
          const cached = localStorage.getItem('wnw_cached_cloudflare_treks');
          if (cached) {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed) && parsed.length > 0) {
              baseTreks = deduplicateTreks(parsed);
            }
          }
        } catch {}
        if (baseTreks.length === 0) {
          baseTreks = deduplicateTreks(FALLBACK_TREKS);
        }
      }

      setTreks(baseTreks);

      // 2. Fetch all user bookings across local storage, D1, and Firestore
      await loadUserBookings(baseTreks);

      lastFetchTimeRef.current = Date.now();
      if (isForce) {
        showToast('Live database refreshed', 'success');
      }
    } catch (err) {
      console.error('Failed to refresh data:', err);
    } finally {
      setLoadingTreks(false);
      setLoadingBookings(false);
      setIsRefreshing(false);
    }
  }, [user, userEmail, isAdmin]);

  const treksRef = useRef<Trek[]>([]);
  useEffect(() => {
    treksRef.current = treks;
  }, [treks]);

  const lastUserBookingsFetchRef = useRef<number>(0);

  const loadUserBookings = useCallback(async (baseTreks?: Trek[], force = false) => {
    // Throttle user bookings queries to prevent hammering Cloudflare D1 (at most once every 2 minutes unless forced)
    const now = Date.now();
    if (!force && now - lastUserBookingsFetchRef.current < 2 * 60 * 1000 && bookings.length > 0) {
      return;
    }
    const shouldShowSkeleton = lastUserBookingsFetchRef.current === 0 && bookings.length === 0;
    lastUserBookingsFetchRef.current = now;

    if (shouldShowSkeleton) {
      setLoadingBookings(true);
    }
    try {
      const mergedMap = new Map<string, any>();

      // 1. Initial device local cache
      try {
        const localDeviceBookings = localStorage.getItem('wnw_device_bookings');
        if (localDeviceBookings) {
          const parsed: Booking[] = JSON.parse(localDeviceBookings);
          if (Array.isArray(parsed)) {
            parsed.forEach((b) => {
              const key = String(b.id || `${b.hike_number || b.trek_id}_${b.email || b.user_email}_${b.trek_date}`);
              mergedMap.set(key, b);
            });
          }
        }
      } catch {}

      // 2. Fetch from Cloudflare D1 for candidate emails and phones
      const mergeRemoteBooking = (b: any) => {
        const idKey = b.id ? String(b.id) : '';
        const existingById = idKey ? mergedMap.get(idKey) : undefined;
        // Also check if a local-only booking exists for the same hike + name
        let matchedKey = idKey || `${b.hike_number || b.trek_id}_${b.email_address || b.user_email}_${b.trek_date || b.timestamp}`;
        if (!existingById) {
          for (const [k, val] of mergedMap.entries()) {
            const sameHike = String(val.hike_number || val.trek_id || '') === String(b.hike_number || b.trek_id || '');
            const sameName = String(val.full_name || '').toLowerCase().trim() === String(b.full_name || '').toLowerCase().trim();
            if (sameHike && sameName) {
              matchedKey = idKey || k;
              if (idKey && k !== idKey) mergedMap.delete(k);
              mergedMap.set(matchedKey, {
                ...val,
                ...b,
                payment_voucher_url: b.payment_voucher_url || val.payment_voucher_url || '',
                payment_voucher_submitted_at: b.payment_voucher_submitted_at || val.payment_voucher_submitted_at || '',
              });
              return;
            }
          }
        }
        mergedMap.set(matchedKey, {
          ...(existingById || {}),
          ...b,
          payment_voucher_url: b.payment_voucher_url || existingById?.payment_voucher_url || '',
          payment_voucher_submitted_at: b.payment_voucher_submitted_at || existingById?.payment_voucher_submitted_at || '',
        });
      };

      // 2. Fetch from Cloudflare D1 for authenticated user
      const authenticatedEmail = user?.email?.toLowerCase().trim() || userEmail?.toLowerCase().trim();
      if (authenticatedEmail) {
        try {
          const userRegs = await fetchUserBookings(authenticatedEmail, userPhone?.trim() || undefined, force);
          if (Array.isArray(userRegs)) {
            userRegs.forEach(mergeRemoteBooking);
          }
        } catch (cfErr) {
          console.warn(`Could not fetch D1 bookings for ${authenticatedEmail}:`, cfErr);
        }
      }

      // 3. (Firestore registrations querying removed - now using Cloudflare D1 exclusively)

      // 4. Normalize & enrich each booking with trek details
      const cancelledIds = new Set<string>();
      try {
        const cJson = localStorage.getItem('wnw_cancelled_booking_ids');
        if (cJson) {
          const parsed = JSON.parse(cJson);
          if (Array.isArray(parsed)) parsed.forEach((id: any) => cancelledIds.add(String(id)));
        }
      } catch {}

      const rawList = Array.from(mergedMap.values()).filter((b: any) => {
        const id = String(b.id || b.registration_id || '');
        const st = String(b.roster_registration_status || b.registration_status || b.status || '').toLowerCase();
        return id && !cancelledIds.has(id) && st !== 'cancelled by user';
      });
      const currentTreks = (baseTreks && baseTreks.length > 0) ? baseTreks : treksRef.current;
      const enriched = rawList.map((b: any) => {
        const trekId = String(b.trek_id || b.trekId || b.hike_number || '');
        const hikeNum = String(b.hike_number || b.trek_id || b.trekId || '');
        const matchedTrek = currentTreks.find(
          (t) =>
            (t.id && (t.id === trekId || t.id === hikeNum)) ||
            (t.hike_number && (t.hike_number === hikeNum || t.hike_number === trekId)) ||
            (t.name && b.trek_name && t.name.toLowerCase().trim() === b.trek_name.toLowerCase().trim()) ||
            (t.name && b.trekTitle && t.name.toLowerCase().trim() === b.trekTitle.toLowerCase().trim())
        );

        const id = b.id || b.registration_id || `reg-${Math.random()}`;
        const phone = b.phone || b.phoneNumber || '';
        const email = b.email_address || b.email || b.user_email || '';
        const pax = Number(b.pax || b.paxCount) > 0 ? Number(b.pax || b.paxCount) : 1 + (b.team_members?.length || 0);

        return {
          ...b,
          id,
          trek_id: trekId || matchedTrek?.id || '',
          hike_number: hikeNum || matchedTrek?.hike_number || '',
          user_email: email,
          email: email,
          full_name: b.full_name || b.hikerName || b.name || 'Hiker',
          phone,
          whatsapp: b.whatsapp || b.whatsapp_number || phone,
          emergency_contact: b.emergency_contact || b.emergency_backup_contact || '',
          profession: b.profession || '',
          is_group: b.is_group || b.part_of_group || (pax > 1 ? 'Group' : 'Solo'),
          age_group: b.age_group || b.ageGroup || '20-30',
          gender: b.gender || 'Not specified',
          joined_at: b.joined_at || b.registeredAt || b.timestamp || new Date().toISOString(),
          trek_name: b.trek_name || b.trekTitle || matchedTrek?.name || 'Himalayan Trek',
          trek_date: b.trek_date || matchedTrek?.date || b.timestamp || '',
          trek_difficulty: b.trek_difficulty || matchedTrek?.difficulty || 'moderate',
          trek_days: b.trek_days || matchedTrek?.days || 1,
          pax,
          team_members: Array.isArray(b.team_members) ? b.team_members : [],
          has_medical: b.has_medical || (b.medical_condition && b.medical_condition !== 'No' ? 'Yes' : 'No'),
          specify_medical: b.specify_medical || b.medical_condition || '',
          recent_hikes: b.recent_hikes || '',
          agree_rules: b.agree_rules || b.agreement || 'Yes',
          guide_preference: b.guide_preference || b.guide_mode || 'Guided',
          transport_preference: b.transport_preference || b.transport_mode || 'Bus',
          suggestions: b.suggestions || '',
          itinerary_link: b.itinerary_link || matchedTrek?.itinerary_link || '',
          faq_link: b.faq_link || matchedTrek?.faq_link || '',
          whatsapp_link: b.whatsapp_link || matchedTrek?.whatsapp_link || '',
          is_cancelled: Boolean(b.is_cancelled || matchedTrek?.is_cancelled),
          cancellation_reason: b.cancellation_reason || matchedTrek?.cancellation_reason || '',
          status: b.roster_registration_status || b.registration_status || b.status || 'Confirmed',
          payment_status: b.roster_payment_status || b.payment_status || 'Unpaid',
          paid_amount: Number(b.roster_paid_amount ?? b.paid_amount) || 0,
          due_amount: Number(b.roster_due_amount ?? b.due_amount) || 0,
          pickup_point: b.roster_pickup_point || b.pickup_point || b.pickupPoint || '',
          admin_notes: b.roster_admin_notes || b.admin_notes || '',
          lead_guide:
            b.roster_lead_guide ||
            b.lead_guide ||
            matchedTrek?.leader ||
            matchedTrek?.team_leader ||
            '',
          assistant_guides: (() => {
            const raw = b.roster_assistant_guides ?? b.assistant_guides;
            if (Array.isArray(raw) && raw.length > 0) {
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
            if (Array.isArray(matchedTrek?.assistant_guides)) {
              return matchedTrek.assistant_guides;
            }
            if (typeof matchedTrek?.assistant_guide === 'string' && matchedTrek.assistant_guide.trim()) {
              return matchedTrek.assistant_guide.split(',').map((s) => s.trim()).filter(Boolean);
            }
            return [];
          })(),
        } as Booking;
      });

      enriched.sort((a, b) => {
        const timeA = new Date(a.joined_at || a.trek_date || 0).getTime();
        const timeB = new Date(b.joined_at || b.trek_date || 0).getTime();
        return timeB - timeA;
      });

      setBookings(enriched);
      try {
        localStorage.setItem('wnw_device_bookings', JSON.stringify(enriched));
      } catch {}
    } catch (err) {
      console.error('Error in loadUserBookings:', err);
    } finally {
      setLoadingBookings(false);
    }
  }, [user, userEmail, isAdmin, treks]);

  const fetchTreks = refreshData;
  const fetchBookings = refreshData;

  const findTrekForBooking = useCallback(
    (booking: Booking): Trek | null => {
      const cleanNum = (val?: string | number) => {
        if (val === undefined || val === null) return '';
        const str = String(val).trim();
        const m = str.match(/\d+/);
        return m ? m[0] : str.toLowerCase();
      };
      const normText = (s?: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

      const bNum = cleanNum(booking.hike_number || booking.trek_id);
      const bName = normText(booking.trek_name);

      const matched = treks.find((t) => {
        if (booking.trek_id && String(t.id) === String(booking.trek_id)) return true;
        if (booking.hike_number && String(t.hike_number) === String(booking.hike_number)) return true;
        const tNum = cleanNum(t.hike_number || t.id);
        if (bNum && tNum && bNum === tNum) return true;
        if (bName && t.name && normText(t.name) === bName) return true;
        return false;
      });

      if (matched) return matched;

      const fallbackId = String(booking.hike_number || booking.trek_id || '').trim();
      if (fallbackId || booking.trek_name) {
        return {
          id: fallbackId || booking.id,
          hike_number: booking.hike_number || fallbackId,
          name: booking.trek_name || (fallbackId ? `Hike #${fallbackId}` : 'Walk Nepal Walk Hike'),
          date: booking.trek_date || 'TBA',
          meeting_point: booking.pickup_point || 'Kathmandu',
          price: booking.paid_amount || booking.due_amount || 0,
        } as unknown as Trek;
      }

      return null;
    },
    [treks]
  );

  // On mount & URL change: Check if URL targets a specific shared trek, tab, info page, or register form
  useEffect(() => {
    const handleUrlRouting = () => {
      try {
        const urlKey = `${window.location.search}${window.location.hash}`;
        const searchParams = new URLSearchParams(window.location.search);
        const hash = window.location.hash || '';

        // 1. Tab Routing (?tab=bookings, ?tab=leaderboard, ?tab=gallery, ?tab=mapminers, ?tab=admin, etc.)
        const tabParam = searchParams.get('tab');
        if (handledUrlTabKeyRef.current !== urlKey) {
          if (tabParam && ['treks', 'bookings', 'saved', 'mapminers', 'gallery', 'leaderboard', 'admin'].includes(tabParam)) {
            handledUrlTabKeyRef.current = urlKey;
            setCurrentTab(tabParam as any);
          } else if (hash === '#admin') {
            handledUrlTabKeyRef.current = urlKey;
            setCurrentTab('admin');
          } else if (searchParams.has('route') || hash === '#mapminers') {
            handledUrlTabKeyRef.current = urlKey;
            setCurrentTab('mapminers');
          }
        }

        // 2. Direct Review Form & Info Pages Modal Routing (?page=reviews -> review form; ?page=payment, ?page=blogs, ?page=trek_tips, etc.)
        const pageParam = searchParams.get('page') || searchParams.get('info') || searchParams.get('view');
        if (pageParam) {
          const norm = pageParam.toLowerCase().replace(/[^a-z0-9_]/g, '');
          if (norm === 'reviews' || norm === 'review' || norm === 'rateandreview' || norm === 'feedback' || norm === 'hikerreviews') {
            if (handledReviewUrlRef.current !== window.location.search) {
              handledReviewUrlRef.current = window.location.search;
              const latestBooking = bookings[0] || latestUserBooking || null;
              setFeedbackModalBooking(latestBooking);
              setFeedbackModalTrek(latestBooking ? findTrekForBooking(latestBooking) : null);
              setShowFeedbackModal(true);
            }
          } else if (handledInfoPageUrlRef.current !== urlKey) {
            handledReviewUrlRef.current = null;
            handledInfoPageUrlRef.current = urlKey;
            if (norm === 'payment' || norm === 'pricing' || norm === 'pay' || norm === 'qr') {
              setInfoModalPage('payment');
            } else if (norm === 'blogs' || norm === 'blog' || norm === 'stories') {
              setInfoModalPage('blogs');
            } else if (norm === 'trek_tips' || norm === 'trektips' || norm === 'tips' || norm === 'gear' || norm === 'packing') {
              setInfoModalPage('trek_tips');
            } else if (norm === 'safety_policy' || norm === 'safetypolicy' || norm === 'safety' || norm === 'refund') {
              setInfoModalPage('safety_policy');
            } else if (norm === 'request_private_trek' || norm === 'requestprivatetrek' || norm === 'privatetrek' || norm === 'private') {
              setInfoModalPage('request_private_trek');
            } else if (norm === 'contact' || norm === 'support') {
              setInfoModalPage('contact');
            } else if (norm === 'about') {
              setInfoModalPage('about');
            }
          }
        } else {
          handledReviewUrlRef.current = null;
          handledInfoPageUrlRef.current = null;
        }

        // 3. Register Form Direct Routing (?page=register or ?register=... or ?action=register)
        const isRegisterPage = pageParam === 'register' || searchParams.has('register') || searchParams.get('action') === 'register';
        let regTrekTarget = searchParams.get('register');
        if (regTrekTarget === 'true' || regTrekTarget === '1') regTrekTarget = '';

        if (isRegisterPage) {
          if (handledRegisterUrlRef.current !== urlKey) {
            const targetId = regTrekTarget || searchParams.get('hike') || searchParams.get('trek') || searchParams.get('id') || '';
            const cleanTarget = targetId.trim().toLowerCase();
            const cleanNum = targetId.match(/\d+/)?.[0] || '';

            if (treks && treks.length > 0) {
              const match = treks.find((t) => {
                if (cleanTarget && String(t.id || '').toLowerCase() === cleanTarget) return true;
                if (cleanTarget && String(t.hike_number || '').toLowerCase() === cleanTarget) return true;
                if (cleanNum && (String(t.hike_number) === cleanNum || String(t.id).toLowerCase() === `hike-${cleanNum}`)) return true;
                return false;
              }) || treks[0];

              if (match) {
                handledRegisterUrlRef.current = urlKey;
                setSelectedTrekForRegister(match);
              }
            }
          }
        } else {
          handledRegisterUrlRef.current = null;
        }

        // 4. Trek Itinerary Modal Routing (?hike=..., ?trek=..., ?id=..., ?faq=..., #itinerary-...)
        let targetTrekId = searchParams.get('trek') || searchParams.get('hike') || searchParams.get('id') || searchParams.get('faq') || '';
        const isFaqView = searchParams.get('view') === 'faq' || searchParams.has('faq') || hash === '#faq';

        if (!targetTrekId && hash) {
          const hashMatch = hash.match(/^#(?:itinerary|trek|faq)-(.+)$/i);
          if (hashMatch) {
            targetTrekId = decodeURIComponent(hashMatch[1]);
          }
        }

        if (targetTrekId && targetTrekId !== 'preview' && !isRegisterPage) {
          if (closedTrekUrlKeyRef.current === urlKey) {
            return;
          }

          if (handledUrlTabKeyRef.current !== urlKey) {
            handledUrlTabKeyRef.current = urlKey;
            if (!tabParam && hash !== '#admin' && !searchParams.has('route') && hash !== '#mapminers') {
              setCurrentTab('treks');
            }
          }

          const cleanTarget = targetTrekId.trim().toLowerCase();
          const cleanNum = targetTrekId.match(/\d+/)?.[0] || '';
          const findLocalTrekMatch = () =>
            treks.find((t) => {
              if (String(t.id || '').toLowerCase() === cleanTarget) return true;
              if (String(t.hike_number || '').toLowerCase() === cleanTarget) return true;
              if (cleanNum && (String(t.hike_number) === cleanNum || String(t.id).toLowerCase() === `hike-${cleanNum}`)) return true;
              if (String(t.name || '').toLowerCase() === cleanTarget) return true;
              return false;
            });

          if (handledTrekModalUrlRef.current !== urlKey) {
            const immediateMatch = findLocalTrekMatch();
            if (immediateMatch) {
              handledTrekModalUrlRef.current = urlKey;
              setItineraryModalTrek((prev) => prev || immediateMatch);
              setItineraryModalType(isFaqView ? 'faq' : 'itinerary');
            }
          }

          if (handledTrekFetchKeyRef.current !== urlKey) {
            handledTrekFetchKeyRef.current = urlKey;
            fetchSingleTrek(targetTrekId).then((singleTrek) => {
              const liveUrlKey = `${window.location.search}${window.location.hash}`;
              if (closedTrekUrlKeyRef.current === urlKey || liveUrlKey !== urlKey) return;
              if (singleTrek) {
                handledTrekModalUrlRef.current = urlKey;
                setItineraryModalTrek(singleTrek);
                setItineraryModalType(isFaqView ? 'faq' : 'itinerary');
              } else {
                const localMatch = findLocalTrekMatch();
                if (localMatch) {
                  handledTrekModalUrlRef.current = urlKey;
                  setItineraryModalTrek(localMatch);
                  setItineraryModalType(isFaqView ? 'faq' : 'itinerary');
                }
              }
            });
          }
        } else {
          handledTrekFetchKeyRef.current = null;
          handledTrekModalUrlRef.current = null;
        }
      } catch (e) {
        console.warn('Could not parse shared URL parameters:', e);
      }
    };

    handleUrlRouting();
    window.addEventListener('hashchange', handleUrlRouting);
    window.addEventListener('popstate', handleUrlRouting);
    return () => {
      window.removeEventListener('hashchange', handleUrlRouting);
      window.removeEventListener('popstate', handleUrlRouting);
    };
  }, [treks]);

  // When user visits Bookings tab or opens Profile modal, refresh bookings so Admin roster updates appear immediately
  useEffect(() => {
    if (currentTab === 'bookings' || profileModalOpen) {
      loadUserBookings(undefined, true);
    }
  }, [currentTab, profileModalOpen, loadUserBookings]);

  // Keep a stable ref to refreshData to avoid re-attaching listeners
  const refreshDataRef = useRef(refreshData);
  useEffect(() => {
    refreshDataRef.current = refreshData;
  }, [refreshData]);

  useEffect(() => {
    // Initial fetch on mount
    refreshData();

    // Throttled focus listener: only re-fetch if at least 5 minutes have elapsed since last fetch
    const handleFocusOrVisibility = () => {
      const elapsed = Date.now() - lastFetchTimeRef.current;
      if (elapsed >= 5 * 60 * 1000) {
        refreshDataRef.current();
      }
    };

    window.addEventListener('focus', handleFocusOrVisibility);
    document.addEventListener('visibilitychange', handleFocusOrVisibility);

    const handleTreksUpdated = () => {
      refreshDataRef.current({ force: true });
    };
    const handleNavigateTabEvent = (e: any) => {
      if (e.detail) {
        const targetTab = typeof e.detail === 'string' ? e.detail : e.detail.tab;
        const targetId = typeof e.detail === 'object' ? e.detail.targetId : undefined;
        const targetPage = typeof e.detail === 'object' ? (e.detail.target || e.detail.page) : undefined;
        if (targetTab === 'info' || targetTab === 'safety_policy' || targetPage === 'safety_policy') {
          setSelectedTrekForRegister(null);
          setInfoModalPage('safety_policy');
        } else if (targetTab) {
          handleMainTabChange(targetTab as any, targetId);
        }
      }
    };
    const handleOpenProfileEvent = (e: any) => {
      const targetTab = e?.detail?.tab || 'hikes';
      closeAllOverlays();
      setProfileModalTab(targetTab);
      setProfileModalOpen(true);
    };
    window.addEventListener('wnw-treks-updated', handleTreksUpdated);
    window.addEventListener('wnw-data-source-changed', handleTreksUpdated);
    window.addEventListener('wnw-navigate-tab', handleNavigateTabEvent);
    window.addEventListener('wnw-open-profile', handleOpenProfileEvent);

    return () => {
      window.removeEventListener('focus', handleFocusOrVisibility);
      document.removeEventListener('visibilitychange', handleFocusOrVisibility);
      window.removeEventListener('wnw-treks-updated', handleTreksUpdated);
      window.removeEventListener('wnw-data-source-changed', handleTreksUpdated);
      window.removeEventListener('wnw-navigate-tab', handleNavigateTabEvent);
      window.removeEventListener('wnw-open-profile', handleOpenProfileEvent);
    };
  }, [closeAllOverlays, handleMainTabChange]); // Ensure clean reference lifecycle

  // Mobile pull-to-refresh touch event handlers
  const handleTouchStart = (e: React.TouchEvent) => {
    const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    if (scrollY <= 1 && !isRefreshing) {
      touchStartY.current = e.touches[0].clientY;
      touchStartX.current = e.touches[0].clientX;
      isPullingRef.current = true;
    } else {
      isPullingRef.current = false;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!isPullingRef.current || isRefreshing) return;
    const scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    if (scrollY > 1) {
      if (isPullingRef.current) {
        isPullingRef.current = false;
        setPullDistance(0);
      }
      return;
    }
    const currentY = e.touches[0].clientY;
    const currentX = e.touches[0].clientX;
    const diffY = currentY - touchStartY.current;
    const diffX = Math.abs(currentX - touchStartX.current);

    // Only engage if intentionally pulling downwards more than horizontally (prevents tap jitter & swipe interference)
    if (diffY > 15 && diffY > diffX) {
      const damped = Math.min((diffY - 15) * 0.4, 75);
      setPullDistance(damped);
    } else if (diffY <= 0) {
      if (pullDistance > 0) setPullDistance(0);
    }
  };

  const handleTouchEnd = async () => {
    if (!isPullingRef.current) return;
    isPullingRef.current = false;
    if (pullDistance >= 48) {
      setPullDistance(0);
      await refreshData({ force: true });
    } else if (pullDistance > 0) {
      setPullDistance(0);
    }
  };

  const toggleFavorite = useCallback((trekId: string) => {
    triggerHaptic(20);
    setFavorites((prev) => {
      const next = prev.includes(trekId)
        ? prev.filter((id) => id !== trekId)
        : [...prev, trekId];
      setTimeout(() => {
        try {
          localStorage.setItem('wnw_favorites', JSON.stringify(next));
        } catch (e) {
          // ignore storage errors
        }
      }, 0);
      return next;
    });
  }, []);

  const handleRegisterSubmit = async (formData: BookingFormData) => {
    const norm = (s?: string) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const targetDateNorm = norm(formData.trek_date);

    // Date matching helper to ensure user-chosen date strictly determines the trek
    const datesMatchLocal = (d1?: string, d2?: string): boolean => {
      if (!d1 || !d2) return false;
      const s1 = norm(d1);
      const s2 = norm(d2);
      if (s1 === s2) return true;
      if (s1.includes(s2) || s2.includes(s1)) return true;
      const m1 = String(d1).toLowerCase().match(/(\d{1,2}).*?([a-z]{3,9})/);
      const m2 = String(d2).toLowerCase().match(/(\d{1,2}).*?([a-z]{3,9})/);
      if (m1 && m2) {
        return m1[1] === m2[1] && m1[2].slice(0, 3) === m2[2].slice(0, 3);
      }
      return false;
    };

    // 1. Exact ID + Date match first
    // 2. Name/HikeNumber + Date match (User-selected date takes precedence over stale ID)
    // 3. Any trek matching the chosen date
    // 4. Fallback to Exact ID match
    // 5. Fallback to selectedTrekForRegister
    // 6. Fallback to Name/HikeNumber without date
    const trek =
      (targetDateNorm
        ? treks.find((t) => t.id === formData.trek_id && (norm(t.date) === targetDateNorm || datesMatchLocal(t.date, formData.trek_date)))
        : undefined) ||
      (targetDateNorm
        ? treks.find(
            (t) =>
              (t.hike_number === formData.trek_id ||
                (t.name && formData.trek_name && norm(t.name) === norm(formData.trek_name))) &&
              (norm(t.date) === targetDateNorm || datesMatchLocal(t.date, formData.trek_date))
          )
        : undefined) ||
      (targetDateNorm
        ? treks.find((t) => datesMatchLocal(t.date, formData.trek_date) && (!formData.trek_name || norm(t.name) === norm(formData.trek_name)))
        : undefined) ||
      treks.find((t) => t.id === formData.trek_id) ||
      (selectedTrekForRegister &&
      (selectedTrekForRegister.id === formData.trek_id ||
        norm(selectedTrekForRegister.name) === norm(formData.trek_name))
        ? selectedTrekForRegister
        : undefined) ||
      treks.find(
        (t) =>
          (t.hike_number && t.hike_number !== 'TBD' && t.hike_number === formData.trek_id) ||
          (t.name && formData.trek_name && norm(t.name) === norm(formData.trek_name))
      );

    if (!trek) {
      throw new Error('Trek not found');
    }

    const resolvedTrekDate = formData.trek_date || trek.date || '';
    const resolvedTrekName = trek.name || formData.trek_name || 'Himalayan Trek';
    const resolvedHikeNumber =
      trek.hike_number && trek.hike_number.toUpperCase() !== 'TBD'
        ? trek.hike_number
        : trek.id;
    const trekWithDateLabel = resolvedTrekDate
      ? `${resolvedTrekName} (${resolvedTrekDate})`
      : resolvedTrekName;
    const groupRemarks =
      formData.team_members && formData.team_members.length > 0
        ? `${trekWithDateLabel} • Primary contact with ${formData.team_members.length} companion(s): ${formData.team_members.map((m) => m.full_name).join(', ')}`
        : `${trekWithDateLabel} • Solo registration`;

    const resolvedLeadGuide = String(
      trek.leader || trek.team_leader || trek.data?.teamLeader || ''
    ).trim();
    const resolvedAssistantGuides: string[] = (() => {
      const rawArr = Array.isArray(trek.assistant_guides)
        ? trek.assistant_guides
        : Array.isArray(trek.data?.assistantGuides)
        ? trek.data.assistantGuides
        : null;
      if (rawArr) {
        return Array.from(new Set(rawArr.map((s: any) => String(s || '').trim()).filter(Boolean)));
      }
      const rawStr = String(trek.assistant_guide || trek.data?.assistantGuide || '').trim();
      if (!rawStr) return [];
      return Array.from(new Set(rawStr.split(',').map((s) => s.trim()).filter(Boolean)));
    })();

    const totalNewPeople = 1 + (Array.isArray(formData.team_members) ? formData.team_members.length : 0);
    const primaryPayload = {
      trek_id: trek.id,
      hike_number: resolvedHikeNumber,
      trek_name: resolvedTrekName,
      trek_date: resolvedTrekDate,
      date: resolvedTrekDate,
      full_name: formData.full_name,
      pax: totalNewPeople,
      phone: formData.phone,
      whatsapp: formData.whatsapp || formData.phone,
      email_address: formData.email || activeUserEmail,
      emergency_backup_contact: formData.emergency_contact || '',
      profession: formData.profession || '',
      part_of_group: formData.is_group || (formData.team_members && formData.team_members.length > 0 ? 'Group' : 'Solo'),
      team_members: formData.team_members || [],
      age_group: formData.age_group,
      gender: formData.gender,
      guide_mode: formData.guide_preference || 'Guided',
      transport_mode: formData.transport_preference || 'Bus',
      due: trek.price ? `NPR ${trek.price}` : '',
      paid: '',
      agreement: formData.agree_rules || 'Yes',
      suggestions: formData.suggestions || '',
      person_remarks: groupRemarks,
      updates: '',
      pickup_point: '',
      meeting_point: trek.start_location || trek.data?.overview?.meetingPoint || '',
      list_name: trekWithDateLabel,
      fitness: trek.fitness_level || '',
      medical_condition: formData.has_medical === 'Yes' ? (formData.specify_medical || 'Yes') : 'No',
      recent_hikes: formData.recent_hikes || '',
      distance: trek.distance || '',
      difficulty: trek.difficulty || '',
      season: trek.season || '',
      type_of_trail: trek.type_of_trail || '',
      lead_guide: resolvedLeadGuide,
      assistant_guides: resolvedAssistantGuides
    };

    let primaryId = `reg-${Date.now()}`;

    const postRegistration = async (payload: Record<string, any>) => {
      const res = await apiFetch('/registrations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || errBody?.message || `Registration rejected (${res.status})`);
      }
      return res.json();
    };

    let primaryData: any;
    try {
      primaryData = await postRegistration(primaryPayload);
    } catch (firstErr) {
      console.warn('[Registration Engine] Primary registration attempt 1 failed, retrying...', firstErr);
      await new Promise((resolve) => setTimeout(resolve, 600));
      try {
        primaryData = await postRegistration(primaryPayload);
      } catch (retryErr: any) {
        console.error('[Registration Engine] Cloudflare registration failed after retry:', retryErr);
        throw new Error(
          retryErr?.message && !String(retryErr.message).includes('rejected')
            ? retryErr.message
            : 'Unable to save registration to server. Please check your connection and try again.'
        );
      }
    }

    if (primaryData?.id) {
      primaryId = String(primaryData.id);
    }

    // Submit team members separately to D1
    if (formData.team_members && formData.team_members.length > 0) {
      for (const tm of formData.team_members) {
        if (tm.full_name) {
          const companionPayload = {
            trek_id: trek.id,
            hike_number: resolvedHikeNumber,
            trek_name: resolvedTrekName,
            trek_date: resolvedTrekDate,
            date: resolvedTrekDate,
            full_name: tm.full_name,
            pax: 1,
            phone: tm.phone || '',
            whatsapp: tm.phone || '',
            email_address: formData.email || activeUserEmail,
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
            person_remarks: `${trekWithDateLabel} • Companion of ${formData.full_name}`,
            updates: '',
            pickup_point: '',
            list_name: trekWithDateLabel,
            fitness: trek.fitness_level || '',
            medical_condition: 'No',
            recent_hikes: '',
            distance: trek.distance || '',
            difficulty: trek.difficulty || '',
            season: trek.season || '',
            type_of_trail: trek.type_of_trail || '',
            lead_guide: resolvedLeadGuide,
            assistant_guides: resolvedAssistantGuides
          };

          try {
            await apiFetch('/registrations', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(companionPayload)
            });
          } catch (cErr) {
            console.warn('Companion registration error:', cErr);
          }
        }
      }
    }

    // Construct full client booking record for instantaneous UI reactivity
    const newBooking: Booking = {
      id: primaryId,
      trek_id: String(trek.id || trek.hike_number || ''),
      hike_number: String(trek.hike_number || trek.id || ''),
      user_email: formData.email || activeUserEmail || '',
      email: formData.email || activeUserEmail || '',
      full_name: formData.full_name,
      phone: formData.phone,
      whatsapp: formData.whatsapp || formData.phone,
      emergency_contact: formData.emergency_contact,
      profession: formData.profession,
      is_group: formData.is_group,
      age_group: formData.age_group,
      gender: formData.gender,
      joined_at: new Date().toISOString(),
      trek_name: resolvedTrekName,
      trek_date: resolvedTrekDate,
      trek_difficulty: trek.difficulty,
      trek_days: trek.days,
      pax: totalNewPeople,
      team_members: formData.team_members || [],
      has_medical: formData.has_medical,
      specify_medical: formData.specify_medical,
      recent_hikes: formData.recent_hikes,
      agree_rules: formData.agree_rules,
      guide_preference: formData.guide_preference,
      transport_preference: formData.transport_preference,
      suggestions: formData.suggestions,
      itinerary_link: trek.itinerary_link,
      faq_link: trek.faq_link,
      whatsapp_link: trek.whatsapp_link,
      is_cancelled: Boolean(trek.is_cancelled),
      cancellation_reason: trek.cancellation_reason || '',
      status: 'Confirmed',
      payment_status: 'Unpaid',
      paid_amount: 0,
      due_amount: 0,
      pickup_point: '',
      admin_notes: '',
      lead_guide: resolvedLeadGuide,
      assistant_guides: resolvedAssistantGuides,
    };

    // Save to localStorage for seamless auto-prefill on next registration & instant bookings view
    try {
      const profileToSave = {
        fullName: formData.full_name,
        full_name: formData.full_name,
        phone: formData.phone,
        whatsapp: formData.whatsapp,
        whatsapp_number: formData.whatsapp,
        emergencyContact: formData.emergency_contact,
        emergency_backup_contact: formData.emergency_contact,
        email: formData.email,
        email_address: formData.email,
        profession: formData.profession,
        ageGroup: formData.age_group,
        age_group: formData.age_group,
        gender: formData.gender,
        medicalCondition: formData.specify_medical,
        medical_condition: formData.specify_medical,
        recentHikes: formData.recent_hikes,
        recent_hikes: formData.recent_hikes,
        guidePreference: formData.guide_preference,
        transportPreference: formData.transport_preference,
      };
      localStorage.setItem('wnw_user_registration_profile', JSON.stringify(profileToSave));
      localStorage.setItem('wnw_last_registration_data', JSON.stringify(profileToSave));
      if (formData.phone) {
        localStorage.setItem('wnw_user_phone', formData.phone.trim());
      }

      const existingDevJson = localStorage.getItem('wnw_device_bookings');
      let devBookings: Booking[] = [];
      if (existingDevJson) {
        try { devBookings = JSON.parse(existingDevJson); } catch (_) {}
      }
      const updatedDevBookings = [newBooking, ...devBookings.filter(b => String(b.id) !== String(primaryId))];
      localStorage.setItem('wnw_device_bookings', JSON.stringify(updatedDevBookings));
    } catch (e) {
      console.warn('Could not save registration profile/bookings to localStorage:', e);
    }

    setBookings((prev) => [newBooking, ...prev.filter(b => String(b.id) !== String(primaryId))]);

    // Record registration conversion telemetry
    trackRegistrationComplete(resolvedHikeNumber, totalNewPeople);

    logUserActivity({
      type: 'trek_registration',
      title: 'Trek Registration Submitted',
      actorName: formData.full_name,
      actorContact: formData.phone || formData.email || activeUserEmail,
      targetName: trek.name,
      summary: `${formData.full_name} registered for ${trek.name} (${totalNewPeople} Pax).`,
      details: {
        Hiker: formData.full_name,
        Phone: formData.phone,
        Trek: trek.name,
        'Group Size': `${totalNewPeople} Pax`,
      },
    });

    showToast(`Registered for ${trek.name}! See you on the trail!`, 'success');
    // Background refresh
    refreshData({ force: true });
  };

  const handleCancelBooking = async (bookingId: number | string) => {
    // 1. Remove from user's My Bookings display and device localStorage immediately
    const idStr = String(bookingId);
    setBookings((prev) => prev.filter((b) => String(b.id) !== idStr));
    try {
      const existingDevJson = localStorage.getItem('wnw_device_bookings');
      if (existingDevJson) {
        const parsed: Booking[] = JSON.parse(existingDevJson);
        const filtered = parsed.filter((b) => String(b.id) !== idStr);
        localStorage.setItem('wnw_device_bookings', JSON.stringify(filtered));
      }

      const cJson = localStorage.getItem('wnw_cancelled_booking_ids');
      const list = cJson ? JSON.parse(cJson) : [];
      if (!list.includes(idStr)) {
        list.push(idStr);
        localStorage.setItem('wnw_cancelled_booking_ids', JSON.stringify(list));
      }
    } catch (_) {}

    // 2. Keep record in Cloudflare D1 by updating status to 'Cancelled by User' for Admin Bookings & Roster
    try {
      await apiFetch(`/registrations/${bookingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'Cancelled by User' }),
      });
    } catch (e) {
      console.warn('Cloudflare status update to Cancelled by User failed:', e);
    }

    showToast('Registration cancelled successfully', 'success');
    await refreshData({ force: true });
  };

  // Stable callbacks so TrekCard / TrekListScreen / Navbar / BottomNav memoization holds across taps
  const handleRegisterTrek = useCallback((trek: Trek) => {
    setSelectedTrekForRegister(trek);
    setNotifications((prev) =>
      prev.treks?.hasUnread ? { ...prev, treks: { hasUnread: false, count: 0 } } : prev
    );
    setTimeout(() => {
      markNotificationAsRead('treks', trek.hike_number || trek.id);
    }, 0);
    trackRegistrationStart(trek.hike_number || trek.id, trek.name);
  }, []);

  const handleShareTrek = useCallback((trek: Trek) => {
    setSelectedTrekForInvite(trek);
    setShowInviteModal(true);
  }, []);

  const handleViewItinerary = useCallback((trek: Trek) => {
    setItineraryModalTrek(trek);
    setItineraryModalType('itinerary');
    setNotifications((prev) =>
      prev.treks?.hasUnread ? { ...prev, treks: { hasUnread: false, count: 0 } } : prev
    );
    setTimeout(() => {
      markNotificationAsRead('treks', trek.hike_number || trek.id);
    }, 0);
    trackItineraryView(trek.hike_number || trek.id, trek.name);
  }, []);

  const handleViewFaq = useCallback((trek: Trek) => {
    setItineraryModalTrek(trek);
    setItineraryModalType('faq');
    trackFaqView(trek.hike_number || trek.id, trek.name);
  }, []);

  const handleViewGallery = useCallback(
    (trek?: Trek) => {
      handleMainTabChange('gallery', trek?.id);
    },
    [handleMainTabChange]
  );

  const handleLeaveFeedback = useCallback((trek: Trek) => {
    setFeedbackModalTrek(trek);
    setFeedbackModalBooking(null);
    setShowFeedbackModal(true);
  }, []);

  const handleExploreAllTreks = useCallback(() => {
    setCurrentTab('treks');
  }, []);

  const handleOpenContribute = useCallback(() => {
    closeAllOverlays();
    setShowMapMinerContribute(true);
  }, [closeAllOverlays]);

  const handleOpenProfile = useCallback(
    (tab?: 'hikes' | 'bookings' | 'saved' | 'settings') => {
      closeAllOverlays();
      setProfileModalTab(tab || 'hikes');
      setProfileModalOpen(true);
    },
    [closeAllOverlays]
  );

  const feedbackCurrentUser = useMemo(() => {
    if (!showFeedbackModal) {
      return { name: '', email: activeUserEmail };
    }
    let resolvedName = '';
    if (feedbackModalBooking?.full_name?.trim() && !/nepal hiker/i.test(feedbackModalBooking.full_name)) {
      resolvedName = feedbackModalBooking.full_name.trim();
    } else if (user?.displayName?.trim() && !/nepal hiker/i.test(user.displayName)) {
      resolvedName = user.displayName.trim();
    } else {
      try {
        const reg =
          localStorage.getItem('wnw_user_registration_profile') ||
          localStorage.getItem('wnw_last_registration_data');
        if (reg) {
          const parsed = JSON.parse(reg);
          const name = parsed.fullName || parsed.full_name || parsed.name;
          if (name?.trim() && !/nepal hiker/i.test(name)) resolvedName = name.trim();
        }
        if (!resolvedName) {
          const savedName = localStorage.getItem('wnw_user_name');
          if (savedName?.trim() && !/nepal hiker/i.test(savedName)) resolvedName = savedName.trim();
        }
      } catch {}
    }
    if (!resolvedName && activeUserEmail) {
      const prefix = activeUserEmail.split('@')[0].replace(/[._-]/g, ' ').trim();
      if (prefix && !/nepal hiker/i.test(prefix)) {
        resolvedName = prefix.charAt(0).toUpperCase() + prefix.slice(1);
      }
    }
    return { name: resolvedName, email: activeUserEmail };
  }, [showFeedbackModal, feedbackModalBooking?.full_name, user?.displayName, activeUserEmail]);

  return (
    <div
      className="min-h-screen bg-[#F0EBE5] md:bg-[#F2ECE5] flex flex-col items-center justify-start w-full"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* PWA Install and Connectivity Indicators */}
      <PWAInstallPrompt />
      <OfflineIndicator />

      {/* Mobile Pull-to-Refresh Floating Indicator */}
      {(pullDistance > 0 || isRefreshing) && (
        <div
          id="pull-to-refresh-indicator"
          className="fixed top-2 left-1/2 -translate-x-1/2 z-[3000] transition-all duration-150 pointer-events-none flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/95 backdrop-blur-md shadow-lg border border-[#E5E1DB] text-xs font-bold text-[#1F1F1F]"
          style={{
            transform: `translate(-50%, ${pullDistance > 0 ? Math.min(pullDistance - 12, 28) : (isRefreshing ? 6 : -60)}px)`,
            opacity: isRefreshing ? 1 : Math.min(pullDistance / 40, 1),
          }}
        >
          <RefreshCw className={`w-3.5 h-3.5 text-[#E08828] ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>
            {isRefreshing
              ? 'Refreshing live data...'
              : pullDistance >= 48
              ? 'Release to refresh'
              : 'Pull down to refresh'}
          </span>
        </div>
      )}

      {/* Viewport Container: Full screen width layout */}
      <div className={`w-full bg-[#F0EBE5] md:bg-[#F2ECE5] min-h-screen flex flex-col relative ${currentTab === 'admin' ? 'min-w-[1280px] overflow-x-auto' : ''}`}>
        {/* Mobile Toast notifications (centered, responsive) */}
        {toast && (
          <div
            id="mobile-toast"
            className={`fixed top-3 left-1/2 -translate-x-1/2 z-[3000] w-[90%] max-w-sm p-3.5 rounded-2xl shadow-xl border flex items-center gap-2.5 text-xs font-semibold animate-in slide-in-from-top-4 duration-200 ${
              toast.type === 'success'
                ? 'bg-emerald-50 text-emerald-950 border-emerald-300'
                : 'bg-rose-50 text-rose-950 border-rose-300'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span className="flex-1 leading-snug">{toast.message}</span>
          </div>
        )}

        {/* Top Header */}
        <Navbar
          currentTab={currentTab}
          activeInfoPage={infoModalPage}
          onTabChange={handleMainTabChange}
          bookingCount={bookings.length}
          savedCount={favorites.length}
          onOpenContribute={handleOpenContribute}
          onOpenInfoPage={handleOpenInfoPage}
          userEmail={activeUserEmail}
          onOpenProfile={handleOpenProfile}
          notifications={notifications}
        />

        {/* Content Area - Full width responsive screen */}
        <main className={`flex-1 w-full ${currentTab === 'mapminers' ? 'p-0 max-w-none' : 'w-full px-3.5 sm:px-6 lg:px-8 py-3 sm:py-6 pb-28 md:pb-12'} ${currentTab === 'admin' ? 'min-w-[1280px]' : ''}`}>
          {currentTab === 'treks' && (
            <TrekListScreen
              treks={treks}
              loading={loadingTreks}
              favorites={favorites}
              onToggleFavorite={toggleFavorite}
              onRegister={handleRegisterTrek}
              onShare={handleShareTrek}
              onViewItinerary={handleViewItinerary}
              onViewFaq={handleViewFaq}
              onViewGallery={handleViewGallery}
              onLeaveFeedback={handleLeaveFeedback}
              activeInfoPage={infoModalPage}
              onOpenInfoPage={handleOpenInfoPage}
            />
          )}

          {currentTab === 'saved' &&
            renderProtectedTab(
              'saved',
              'Saved Hikes',
              <TrekListScreen
                treks={treks}
                loading={loadingTreks}
                favorites={favorites}
                onToggleFavorite={toggleFavorite}
                onRegister={handleRegisterTrek}
                onShare={handleShareTrek}
                onViewItinerary={handleViewItinerary}
                onViewFaq={handleViewFaq}
                onViewGallery={handleViewGallery}
                savedOnly={true}
                onExploreAll={handleExploreAllTreks}
                onLeaveFeedback={handleLeaveFeedback}
                activeInfoPage={infoModalPage}
                onOpenInfoPage={handleOpenInfoPage}
              />
            )}

          {currentTab === 'bookings' && (
            <Suspense fallback={<TabSuspenseFallback />}>
              <MyBookingsScreen
                bookings={bookings}
                loading={loadingBookings}
                onCancelBooking={handleCancelBooking}
                onExploreTreks={handleExploreAllTreks}
                onViewMyHikes={() => {
                  setProfileModalTab('hikes');
                  setProfileModalOpen(true);
                }}
                onShare={(booking) => {
                  setSelectedTrekForInvite(findTrekForBooking(booking));
                  setShowInviteModal(true);
                }}
                onLeaveFeedback={(booking) => {
                  setFeedbackModalBooking(booking);
                  setFeedbackModalTrek(findTrekForBooking(booking));
                  setShowFeedbackModal(true);
                }}
                onViewItinerary={(booking) => {
                  const matchedTrek = findTrekForBooking(booking);
                  if (matchedTrek) {
                    setItineraryModalTrek(matchedTrek);
                    setItineraryModalType('itinerary');
                  }
                }}
                onOpenPaymentPage={() => setInfoModalPage('payment')}
                onUploadVoucher={(booking) => {
                  setVoucherTargetBooking(booking);
                  setShowVoucherModal(true);
                }}
              />
            </Suspense>
          )}

          {currentTab === 'admin' && (
            isAdmin || isAdminEmail(activeUserEmail) ? (
              <Suspense fallback={<TabSuspenseFallback />}>
                <AdminDashboard currentUserEmail={activeUserEmail} />
              </Suspense>
            ) : (
              <div className="max-w-md mx-auto my-12 p-8 bg-white border border-[#E5E1DB] rounded-3xl shadow-xl text-center space-y-5 animate-in fade-in zoom-in-95">
                <div className="w-16 h-16 mx-auto rounded-2xl bg-[#FFF3E6] border border-[#FFE0BA] flex items-center justify-center text-[#E08828] shadow-xs">
                  <ShieldCheck className="w-8 h-8" />
                </div>
                <div className="space-y-2">
                  <h2 className="text-xl font-black text-[#1F1F1F] tracking-tight">
                    Admin Operations Portal
                  </h2>
                  <p className="text-xs text-[#8B8680] leading-relaxed max-w-sm mx-auto">
                    This area is restricted to authorized Walk Nepal Walk hike coordinators. Please authenticate with an authorized administrator account (<span className="font-semibold text-[#1F1F1F]">walknepalwalk@gmail.com</span>).
                  </p>
                </div>
                <div className="pt-2 space-y-3">
                  <button
                    type="button"
                    onClick={() => openAuthModal('Sign in with Admin email (walknepalwalk@gmail.com) to access the Admin Panel', () => setCurrentTab('admin'))}
                    className="w-full py-3 px-5 bg-[#E08828] hover:bg-[#cc781f] text-white font-extrabold text-sm rounded-2xl shadow-md active:scale-98 transition-all flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Sign In to Admin Portal</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentTab('treks')}
                    className="w-full py-2.5 px-4 bg-[#F9F7F5] hover:bg-[#EFEAE4] text-[#5A5551] font-bold text-xs rounded-xl transition-colors cursor-pointer"
                  >
                    Return to Treks Home
                  </button>
                </div>
              </div>
            )
          )}

          {currentTab === 'mapminers' &&
            renderProtectedTab(
              'mapminers',
              'MapMiners GPS Trails',
              <Suspense fallback={<TabSuspenseFallback />}>
                <MapMinersDashboard
                  currentUserEmail={activeUserEmail}
                  isContributionOpen={showMapMinerContribute}
                  onOpenContribution={() => setShowMapMinerContribute(true)}
                  onCloseContribution={() => setShowMapMinerContribute(false)}
                />
              </Suspense>
            )}

          {currentTab === 'gallery' &&
            renderProtectedTab(
              'gallery',
              'Community Gallery',
              <Suspense fallback={<TabSuspenseFallback />}>
                <GalleryScreen treks={treks} onOpenAuthModal={openAuthModal} />
              </Suspense>
            )}

          {currentTab === 'leaderboard' &&
            renderProtectedTab(
              'leaderboard',
              'Community Leaderboard',
              <Suspense fallback={<TabSuspenseFallback />}>
                <LeaderboardScreen onNavigateToMapMiners={() => handleMainTabChange('mapminers')} />
              </Suspense>
            )}

          {/* Micro App Footer inside shell */}
          <div className="mt-8 pt-6 border-t border-[#EFEAE4] text-center text-[11px] text-[#8B8680] space-y-3 pb-8">
            <SocialLinksFooter />
            <div className="flex items-center justify-center gap-1.5 font-bold text-[#1F1F1F]">
              <img src="/logo.png" className="w-5 h-5 object-contain rounded-sm" alt="WNW Logo" referrerPolicy="no-referrer" />
              <span>Walk Nepal Walk Mobile App</span>
            </div>
            <p className="text-[10px] text-[#8B8680] flex items-center justify-center gap-1">
              Himalayan Community Roster Platform • Made for Nepal Hikers
            </p>
          </div>
        </main>

        {/* Mobile Bottom Tab Navigation (hidden in Admin desktop mode) */}
        {currentTab !== 'admin' && (
          <BottomNav
            userEmail={activeUserEmail}
            currentTab={currentTab}
            onTabChange={handleMainTabChange}
            bookingCount={bookings.length}
            savedCount={favorites.length}
            onOpenInfoPage={handleOpenInfoPage}
            onOpenProfile={handleOpenProfile}
            notifications={notifications}
          />
        )}

        {/* Booking Registration Modal (Mobile Bottom Sheet) */}
        {Boolean(selectedTrekForRegister) && (
          <RegistrationModal
            trek={selectedTrekForRegister}
            allTreks={treks}
            userEmail={activeUserEmail}
            latestBooking={latestUserBooking}
            existingBookings={bookings}
            isOpen={Boolean(selectedTrekForRegister)}
            onClose={() => {
              clearSharedLinkParams(false);
              setSelectedTrekForRegister(null);
            }}
            onSubmit={handleRegisterSubmit}
            onNavigateToBookings={() => handleMainTabChange('bookings')}
            onNavigateToPayment={() => {
              clearSharedLinkParams(false);
              setSelectedTrekForRegister(null);
              setInfoModalPage('payment');
            }}
            onOpenSafetyPolicy={() => {
              clearSharedLinkParams(false);
              setSelectedTrekForRegister(null);
              setInfoModalPage('safety_policy');
            }}
          />
        )}

        {/* Invite & Share Modal (Mobile Bottom Sheet) */}
        {showInviteModal && (
          <InviteModal
            isOpen={showInviteModal}
            onClose={() => {
              setShowInviteModal(false);
              setSelectedTrekForInvite(null);
            }}
            selectedTrek={selectedTrekForInvite}
          />
        )}

        {/* Itinerary & FAQ Preview Modal */}
        {Boolean(itineraryModalTrek) && (
          <ItineraryModal
            isOpen={Boolean(itineraryModalTrek)}
            onClose={() => {
              try {
                closedTrekUrlKeyRef.current = `${window.location.search}${window.location.hash}`;
              } catch {}
              clearSharedLinkParams(false);
              setItineraryModalTrek(null);
            }}
            trek={itineraryModalTrek}
            type={itineraryModalType}
            onRegister={(t) => {
              try {
                closedTrekUrlKeyRef.current = `${window.location.search}${window.location.hash}`;
              } catch {}
              clearSharedLinkParams(false);
              setItineraryModalTrek(null);
              setSelectedTrekForRegister(t);
            }}
          />
        )}

        {/* Trek Feedback Modal */}
        {showFeedbackModal && (
          <Suspense fallback={null}>
            <TrekFeedbackModal
              isOpen={showFeedbackModal}
              onClose={() => {
                clearSharedLinkParams(false);
                setShowFeedbackModal(false);
                setFeedbackModalTrek(null);
                setFeedbackModalBooking(null);
              }}
              trek={feedbackModalTrek}
              booking={feedbackModalBooking}
              currentUser={feedbackCurrentUser}
              onSubmitSuccess={() => {
                showToast('Thank you for your feedback! Review saved.', 'success');
              }}
              recentHikes={recentFeedbackHikes}
            />
          </Suspense>
        )}

        {/* Info Pages Modal (Payment, Tips, Safety, Reviews, Private Trek, Contact, Trek Leaders) */}
        {Boolean(infoModalPage) && (
          <Suspense fallback={null}>
            <InfoPagesModal
              isOpen={Boolean(infoModalPage)}
              onClose={() => {
                clearSharedLinkParams(false);
                setInfoModalPage(null);
              }}
              initialPage={infoModalPage || 'payment'}
              treks={treks}
              onNavigateToBookings={() => {
                clearSharedLinkParams(true);
                setInfoModalPage(null);
                setCurrentTab('bookings');
              }}
              onOpenVoucherUpload={() => {
                setVoucherTargetBooking(bookings[0] || null);
                setShowVoucherModal(true);
              }}
              onLeaveFeedback={() => {
                const latestBooking = bookings[0] || latestUserBooking || null;
                setFeedbackModalBooking(latestBooking);
                setFeedbackModalTrek(latestBooking ? findTrekForBooking(latestBooking) : null);
                setShowFeedbackModal(true);
              }}
              onSuccessSubmitted={async () => {
                await refreshData({ force: true });
                showToast('Private Trek Request saved to Cloudflare!', 'success');
              }}
            />
          </Suspense>
        )}

        {/* Payment Voucher Upload Modal */}
        {showVoucherModal && (
          <Suspense fallback={null}>
            <VoucherModal
              isOpen={showVoucherModal}
              onClose={() => {
                setShowVoucherModal(false);
                setVoucherTargetBooking(null);
              }}
              booking={voucherTargetBooking}
              allBookings={bookings}
              userEmail={activeUserEmail}
              onVoucherUploaded={async () => {
                await refreshData({ force: true });
                showToast('Payment voucher forwarded successfully!', 'success');
              }}
            />
          </Suspense>
        )}

        {/* Firebase Authentication Modal */}
        {authModalOpen && <AuthModal />}

        {/* Site Notice Board Pop-up Modal */}
        <NoticeBoardModal />

        {/* Hiker Profile & Booking History Modal */}
        {profileModalOpen && (
          <Suspense fallback={null}>
            <ProfileModal
              isOpen={profileModalOpen}
              onClose={() => setProfileModalOpen(false)}
              userBookings={bookings}
              loadingBookings={loadingBookings}
              allTreks={treks}
              favorites={favorites}
              onToggleFavorite={toggleFavorite}
              onOpenTrek={(t) => setItineraryModalTrek(t)}
              initialTab={profileModalTab}
              onCancelBooking={handleCancelBooking}
              onExploreTreks={() => setCurrentTab('treks')}
              onShareBooking={(booking) => {
                setSelectedTrekForInvite(findTrekForBooking(booking));
                setShowInviteModal(true);
              }}
              onLeaveFeedbackBooking={(booking) => {
                setFeedbackModalBooking(booking);
                setFeedbackModalTrek(findTrekForBooking(booking));
                setShowFeedbackModal(true);
              }}
              onViewItineraryBooking={(booking) => {
                const matchedTrek = findTrekForBooking(booking);
                if (matchedTrek) {
                  setItineraryModalTrek(matchedTrek);
                  setItineraryModalType('itinerary');
                }
              }}
              onOpenPaymentPage={() => setInfoModalPage('payment')}
              onUploadVoucher={(booking) => {
                setVoucherTargetBooking(booking);
                setShowVoucherModal(true);
              }}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <MainApp />
    </AuthProvider>
  );
}
