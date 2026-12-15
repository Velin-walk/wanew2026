import React, { useState, useRef, useEffect } from 'react';
import {
  Compass,
  BookmarkCheck,
  Heart,
  Share2,
  Home,
  CreditCard,
  ShieldCheck,
  Users,
  Mail,
  ChevronRight,
  Camera,
  Trophy,
  Star,
  BookOpen,
  Bell,
  UserCheck,
  Settings,
} from 'lucide-react';
import type { SubPageType } from './InfoPagesModal';
import { useAuth } from '../context/AuthContext';
import { User, LogOut } from 'lucide-react';
import { NavigationNotifications } from '../services/notificationService';
import { getGuidesSettings } from '../services/guidesService';

interface BottomNavProps {
  currentTab: 'treks' | 'bookings' | 'saved' | 'mapminers' | 'gallery' | 'leaderboard' | 'admin';
  onTabChange: (tab: any, targetId?: string) => void;
  userEmail?: string;
  bookingCount: number;
  savedCount: number;
  onOpenInfoPage?: (page: SubPageType) => void;
  onOpenProfile?: (tab?: 'hikes' | 'bookings' | 'saved' | 'settings') => void;
  notifications?: NavigationNotifications;
}

export const BottomNav: React.FC<BottomNavProps> = React.memo(({
  currentTab,
  onTabChange,
  bookingCount,
  savedCount,
  onOpenInfoPage,
  onOpenProfile,
  notifications,
}) => {
  const { user, isAdmin, openAuthModal } = useAuth();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const [showTrekLeadersTab, setShowTrekLeadersTab] = useState<boolean>(() => {
    return getGuidesSettings().show_trek_leaders_tab !== false;
  });

  useEffect(() => {
    const handleSettingsUpdate = () => {
      setShowTrekLeadersTab(getGuidesSettings().show_trek_leaders_tab !== false);
    };
    window.addEventListener('wnw-guide-settings-updated', handleSettingsUpdate);
    return () => window.removeEventListener('wnw-guide-settings-updated', handleSettingsUpdate);
  }, []);

  const handleMobileTabClick = (tab: 'treks' | 'bookings' | 'saved' | 'mapminers' | 'gallery' | 'leaderboard' | 'admin', targetId?: string) => {
    if (tab === 'mapminers' && !user) {
      openAuthModal('Sign in to access Map Miners community trail intelligence and GPX uploads', () => onTabChange('mapminers', targetId));
      return;
    }
    if (tab === 'admin' && (!user || !isAdmin)) {
      openAuthModal('Sign in with Admin email (walknepalwalk@gmail.com) to access the Admin Panel', () => onTabChange('admin'));
      return;
    }
    onTabChange(tab, targetId);
  };

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setDropdownOpen(false);
      }
    };
    if (dropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [dropdownOpen]);

  const handleSubPageClick = (page: SubPageType | 'settings') => {
    setDropdownOpen(false);
    if (page === 'settings' && onOpenProfile) {
      onOpenProfile('settings');
      return;
    }
    if (onOpenInfoPage) {
      onOpenInfoPage(page as SubPageType);
    }
  };
  return (
    <nav
      id="mobile-bottom-nav"
      aria-label="Mobile Navigation"
      className="md:hidden fixed bottom-0 left-0 right-0 z-[1010] bg-white/95 backdrop-blur-lg border-t border-orange-200/80 shadow-[0_-4px_16px_rgba(234,88,12,0.08)] select-none"
    >
      <div className="w-full max-w-3xl mx-auto px-2 py-1.5 flex items-center justify-around gap-1">
        {/* Treks Home Tab */}
        <button
          type="button"
          id="tab-treks"
          onClick={() => handleMobileTabClick('treks')}
          className={`flex-1 flex flex-col items-center justify-center py-1.5 px-1.5 rounded-xl transition-all relative ${
            currentTab === 'treks'
              ? 'bg-gradient-to-r from-[#FF6600] to-orange-600 text-white font-bold shadow-[0_3px_10px_rgba(255,102,0,0.3)]'
              : 'text-[#5A5551] hover:text-orange-600 font-medium'
          }`}
        >
          <div className="p-0.5 rounded-lg relative">
            <Home className="w-5 h-5" />
            {notifications?.treks?.hasUnread && (
              <span
                className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 animate-pulse ${
                  currentTab === 'treks' ? 'bg-white ring-orange-500' : 'bg-[#FF6600] ring-white'
                }`}
              />
            )}
          </div>
          <span className="text-[10px] tracking-tight mt-0.5">Home</span>
        </button>

        {/* My Bookings Tab */}
        <button
          type="button"
          id="tab-bookings"
          onClick={() => handleMobileTabClick('bookings')}
          className={`flex-1 flex flex-col items-center justify-center py-1.5 px-1.5 rounded-xl transition-all relative ${
            currentTab === 'bookings'
              ? 'bg-gradient-to-r from-[#FF6600] to-orange-600 text-white font-bold shadow-[0_3px_10px_rgba(255,102,0,0.3)]'
              : 'text-[#5A5551] hover:text-orange-600 font-medium'
          }`}
        >
          <div className="p-0.5 rounded-lg relative">
            <BookmarkCheck className="w-5 h-5" />
            {notifications?.bookings?.hasUnread && (
              <span
                className={`absolute -top-1 -right-1.5 px-1 min-w-[16px] h-4 text-[9px] font-extrabold rounded-full flex items-center justify-center shadow-xs animate-pulse ${
                  currentTab === 'bookings' ? 'bg-white text-orange-600' : 'bg-[#FF6600] text-white'
                }`}
              >
                {notifications.bookings.count > 0 ? notifications.bookings.count : 1}
              </span>
            )}
          </div>
          <span className="text-[10px] tracking-tight mt-0.5">Bookings</span>
        </button>

        {/* Leaderboard Tab */}
        <button
          type="button"
          id="tab-leaderboard"
          onClick={() => handleMobileTabClick('leaderboard')}
          className={`flex-1 flex flex-col items-center justify-center py-1.5 px-1.5 rounded-xl transition-all relative ${
            currentTab === 'leaderboard'
              ? 'bg-gradient-to-r from-[#FF6600] to-orange-600 text-white font-bold shadow-[0_3px_10px_rgba(255,102,0,0.3)]'
              : 'text-[#5A5551] hover:text-orange-600 font-medium'
          }`}
        >
          <div className="p-0.5 rounded-lg relative">
            <Trophy className={`w-5 h-5 ${currentTab === 'leaderboard' ? 'text-white fill-white/25' : 'text-amber-500'}`} />
            {notifications?.leaderboard?.hasUnread && (
              <span
                className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 animate-pulse ${
                  currentTab === 'leaderboard' ? 'bg-white ring-orange-500' : 'bg-[#FF6600] ring-white'
                }`}
              />
            )}
          </div>
          <span className="text-[10px] tracking-tight mt-0.5">Leaderboard</span>
        </button>

        {/* MapMiners Tab */}
        <button
          type="button"
          id="tab-mapminers"
          onClick={() => handleMobileTabClick('mapminers', notifications?.mapminers?.targetId)}
          className={`flex-1 flex flex-col items-center justify-center py-1.5 px-1.5 rounded-xl transition-all relative ${
            currentTab === 'mapminers'
              ? 'bg-gradient-to-r from-[#FF6600] to-orange-600 text-white font-bold shadow-[0_3px_10px_rgba(255,102,0,0.3)]'
              : 'text-[#5A5551] hover:text-orange-600 font-medium'
          }`}
        >
          <div className="p-0.5 rounded-lg flex items-center justify-center relative">
            <div className="w-5 h-5 flex items-center justify-center overflow-hidden rounded-md bg-white p-[1px]">
              <img
                src="/mapminers-logo.png"
                alt="MapMiners"
                className="w-full h-full object-cover rounded-sm"
                onError={(e) => {
                  e.currentTarget.style.display = 'none';
                  const sibling = e.currentTarget.nextElementSibling;
                  if (sibling) sibling.classList.remove('hidden');
                }}
              />
              <Compass className="w-4 h-4 text-[#7ABA42] hidden" />
            </div>
            {notifications?.mapminers?.hasUnread && (
              <span
                className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 animate-pulse ${
                  currentTab === 'mapminers' ? 'bg-white ring-orange-500' : 'bg-[#7ABA42] ring-white'
                }`}
              />
            )}
          </div>
          <span className="text-[10px] tracking-tight mt-0.5">MapMiners</span>
        </button>

        {/* Gallery Tab */}
        <button
          type="button"
          id="tab-gallery"
          onClick={() => handleMobileTabClick('gallery', notifications?.gallery?.targetId)}
          className={`flex-1 flex flex-col items-center justify-center py-1.5 px-1.5 rounded-xl transition-all relative ${
            currentTab === 'gallery'
              ? 'bg-gradient-to-r from-[#FF6600] to-orange-600 text-white font-bold shadow-[0_3px_10px_rgba(255,102,0,0.3)]'
              : 'text-[#5A5551] hover:text-orange-600 font-medium'
          }`}
        >
          <div className="p-0.5 rounded-lg flex items-center justify-center relative">
            <Camera className={`w-5 h-5 ${currentTab === 'gallery' ? 'text-white' : 'text-[#7ABA42]'}`} />
            {notifications?.gallery?.hasUnread && (
              <span
                className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 animate-pulse ${
                  currentTab === 'gallery' ? 'bg-white ring-orange-500' : 'bg-[#7ABA42] ring-white'
                }`}
              />
            )}
          </div>
          <span className="text-[10px] tracking-tight mt-0.5">Gallery</span>
        </button>

        {/* Resources & Support Tab */}
        <div ref={dropdownRef} className="flex-1 flex flex-col items-center justify-center relative">
          <button
            type="button"
            id="tab-resources"
            onClick={() => setDropdownOpen(!dropdownOpen)}
            className={`w-full flex flex-col items-center justify-center py-1.5 px-1.5 rounded-xl transition-all relative ${
              dropdownOpen
                ? 'bg-gradient-to-r from-[#FF6600] to-orange-600 text-white font-bold shadow-[0_3px_10px_rgba(255,102,0,0.3)]'
                : 'text-[#5A5551] hover:text-orange-600 font-medium'
            }`}
          >
            <div className="p-0.5 rounded-lg flex items-center justify-center">
              <div className="flex flex-col items-center justify-center gap-[3px] w-5 h-5 shrink-0">
                <span className={`w-4 h-[2px] rounded-full transition-colors ${dropdownOpen ? 'bg-white' : 'bg-[#5A5551]'}`} />
                <span className={`w-4 h-[2px] rounded-full transition-colors ${dropdownOpen ? 'bg-orange-200' : 'bg-[#FF6600]'}`} />
                <span className={`w-4 h-[2px] rounded-full transition-colors ${dropdownOpen ? 'bg-white' : 'bg-[#5A5551]'}`} />
              </div>
            </div>
            <span className="text-[10px] tracking-tight mt-0.5">Resources</span>
          </button>

          {dropdownOpen && (
            <div
              id="mobile-resources-dropdown"
              className="absolute bottom-16 right-2 w-52 bg-white border border-[#EFEAE4] rounded-2xl shadow-2xl py-2 z-[1020] animate-in fade-in slide-in-from-bottom-3 duration-200"
            >
              <div className="px-3 py-1.5 border-b border-[#F9F7F5] mb-1">
                <span className="text-[9px] font-bold uppercase tracking-wider text-[#8B8680]">Guides & Support</span>
              </div>

              <button
                type="button"
                onClick={() => handleSubPageClick('blogs')}
                className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-bold text-[#1F1F1F] active:bg-[#F9F7F5] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <BookOpen className="w-4 h-4 text-[#7ABA42]" />
                  <span>Blogs &amp; Stories</span>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-[#C2BCB4]" />
              </button>

              {showTrekLeadersTab && (
                <button
                  type="button"
                  onClick={() => handleSubPageClick('trek_leaders')}
                  className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#1F1F1F] active:bg-[#F9F7F5] transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-[#E08828]" />
                    <span>Trek Leaders</span>
                  </div>
                  <ChevronRight className="w-3.5 h-3.5 text-[#C2BCB4]" />
                </button>
              )}

              <button
                type="button"
                onClick={() => handleSubPageClick('notices')}
                className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#1F1F1F] active:bg-[#F9F7F5] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[#E08828]" />
                  <span>Official Notices</span>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-[#C2BCB4]" />
              </button>

              <button
                type="button"
                onClick={() => handleSubPageClick('reviews')}
                className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#1F1F1F] active:bg-[#F9F7F5] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
                  <span>Hiker Reviews</span>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-[#C2BCB4]" />
              </button>

              <button
                type="button"
                onClick={() => handleSubPageClick('trek_tips')}
                className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#1F1F1F] active:bg-[#F9F7F5] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Compass className="w-4 h-4 text-[#7ABA42]" />
                  <span>Trek Tips & Gear</span>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-[#C2BCB4]" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setDropdownOpen(false);
                  onTabChange('saved');
                }}
                className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#1F1F1F] active:bg-[#F9F7F5] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Heart className="w-4 h-4 text-rose-500 fill-rose-500/30" />
                  <span>Saved Hikes ({savedCount})</span>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-[#C2BCB4]" />
              </button>



              <button
                type="button"
                onClick={() => handleSubPageClick('safety_policy')}
                className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#1F1F1F] active:bg-[#F9F7F5] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-[#E08828]" />
                  <span>Safety & Refund</span>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-[#C2BCB4]" />
              </button>

              <div className="my-1 border-t border-[#F9F7F5]" />

              <button
                type="button"
                onClick={() => handleSubPageClick('request_private_trek')}
                className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-bold text-[#E08828] active:bg-[#FAF2EB] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-[#E08828]" />
                  <span>Request Private Trek</span>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-[#E08828]" />
              </button>

              <button
                type="button"
                onClick={() => handleSubPageClick('contact')}
                className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#1F1F1F] active:bg-[#F9F7F5] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Mail className="w-4 h-4 text-[#7ABA42]" />
                  <span>Contact Support</span>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-[#C2BCB4]" />
              </button>

              <div className="my-1 border-t border-[#F9F7F5]" />

              <button
                type="button"
                onClick={() => handleSubPageClick('settings')}
                className="w-full flex items-center justify-between px-3 py-2 text-left text-xs font-semibold text-[#1F1F1F] active:bg-[#F9F7F5] transition-colors"
              >
                <div className="flex items-center gap-2">
                  <Settings className="w-4 h-4 text-[#5A5551]" />
                  <div>
                    <div className="leading-tight font-bold text-[#1F1F1F]">Account Settings</div>
                    <div className="text-[9px] font-normal text-[#8B8680]">Profile &amp; Preferences</div>
                  </div>
                </div>
                <ChevronRight className="w-3.5 h-3.5 text-[#C2BCB4]" />
              </button>
            </div>
          )}
        </div>
      </div>
    </nav>
  );
});
