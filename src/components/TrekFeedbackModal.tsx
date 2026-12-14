import React, { useState, useEffect, useRef } from 'react';
import { Star, X, CheckCircle2, User, MessageSquare, Heart, Award, Shield, Mail, Loader2, AlertCircle } from 'lucide-react';
import { Trek, Booking } from '../types';
import { apiFetch } from '../services/api';
import { logUserActivity } from '../services/userActivityNotifier';

interface TrekFeedbackModalProps {
  isOpen: boolean;
  onClose: () => void;
  trek?: Trek | null;
  booking?: Booking | null;
  currentUser?: {
    name?: string;
    email?: string;
  };
  onSubmitSuccess?: () => void;
  recentHikes?: Trek[];
  isGuideReview?: boolean;
}

const hikeKey = (t?: Trek | null) => (t ? `${t.name}|${t.date || ''}` : '');

export const TrekFeedbackModal: React.FC<TrekFeedbackModalProps> = ({
  isOpen,
  onClose,
  trek,
  booking,
  currentUser,
  onSubmitSuccess,
  recentHikes,
  isGuideReview = false,
}) => {
  const [selectedKey, setSelectedKey] = useState<string>('');

  // Up to 10 recent hikes; make sure the originally passed trek is included
  const hikeOptions: Trek[] = (() => {
    const list = (recentHikes || []).slice(0, 10);
    if (trek && !list.some((t) => hikeKey(t) === hikeKey(trek))) {
      return [trek, ...list].slice(0, 10);
    }
    return list;
  })();
  const activeTrek =
    hikeOptions.find((t) => hikeKey(t) === selectedKey) || trek || null;

  const trekName = activeTrek?.name || booking?.trek_name || '';
  const trekLeader = activeTrek?.leader || 'Trail Coordinator';
  const resolveInitialName = () => {
    const raw = currentUser?.name || booking?.full_name || '';
    if (raw && !/nepal hiker|verified hiker/i.test(raw)) return raw.trim();
    try {
      const reg = localStorage.getItem('wnw_user_registration_profile') || localStorage.getItem('wnw_last_registration_data');
      if (reg) {
        const parsed = JSON.parse(reg);
        const name = parsed.fullName || parsed.full_name || parsed.name;
        if (name?.trim() && !/nepal hiker|verified hiker/i.test(name)) return name.trim();
      }
      const savedName = localStorage.getItem('wnw_user_name');
      if (savedName?.trim() && !/nepal hiker|verified hiker/i.test(savedName)) return savedName.trim();
    } catch {}
    if (currentUser?.email) {
      const prefix = currentUser.email.split('@')[0].replace(/[._-]/g, ' ').trim();
      if (prefix && !/nepal hiker|verified hiker/i.test(prefix)) {
        return prefix.charAt(0).toUpperCase() + prefix.slice(1);
      }
    }
    return '';
  };

  const resolveInitialEmail = () => {
    const raw = currentUser?.email || booking?.user_email || booking?.email || '';
    if (raw && !/nepal hiker|verified hiker/i.test(raw)) return raw.trim();
    try {
      const reg = localStorage.getItem('wnw_user_registration_profile') || localStorage.getItem('wnw_last_registration_data');
      if (reg) {
        const parsed = JSON.parse(reg);
        const email = parsed.emailAddress || parsed.email_address || parsed.email;
        if (email?.trim()) return email.trim();
      }
      const savedEmail = localStorage.getItem('wnw_user_email');
      if (savedEmail?.trim()) return savedEmail.trim();
    } catch {}
    return '';
  };

  const defaultName = resolveInitialName();
  const defaultEmail = resolveInitialEmail();

  const [hikerName, setHikerName] = useState(defaultName);
  const [hikerEmail, setHikerEmail] = useState(defaultEmail);
  const [teamRating, setTeamRating] = useState<number>(5);
  const [hoverTeamRating, setHoverTeamRating] = useState<number>(0);
  const [teamFeedback, setTeamFeedback] = useState<string>('');

  const [overallRating, setOverallRating] = useState<number>(5);
  const [hoverOverallRating, setHoverOverallRating] = useState<number>(0);
  const [overallFeedback, setOverallFeedback] = useState<string>('');

  const [submitting, setSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState(0);
  const [submitStatusText, setSubmitStatusText] = useState('Preparing your review...');
  const [isSuccess, setIsSuccess] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const progressTimersRef = useRef<number[]>([]);

  const clearProgressTimers = () => {
    progressTimersRef.current.forEach((id) => window.clearTimeout(id));
    progressTimersRef.current = [];
  };

  useEffect(() => {
    if (isOpen) {
      clearProgressTimers();
      setHikerName(resolveInitialName());
      setHikerEmail(resolveInitialEmail());
      setSelectedKey('');
      setTeamRating(5);
      setHoverTeamRating(0);
      setTeamFeedback('');
      setOverallRating(5);
      setHoverOverallRating(0);
      setOverallFeedback('');
      setSubmitting(false);
      setSubmitProgress(0);
      setSubmitStatusText('Preparing your review...');
      setIsSuccess(false);
      setErrorMessage(null);
    }
    return () => {
      clearProgressTimers();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || submitting || isSuccess) return;
    const nextName = resolveInitialName();
    const nextEmail = resolveInitialEmail();
    if (nextName) setHikerName((prev) => prev || nextName);
    if (nextEmail) setHikerEmail((prev) => prev || nextEmail);
  }, [isOpen, currentUser?.name, currentUser?.email, booking?.full_name, booking?.user_email, booking?.email]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const trimmedName = hikerName.trim();
    const trimmedEmail = hikerEmail.trim();

    if (!trimmedName || /^(verified hiker|nepal hiker|anonymous hiker|anonymous)$/i.test(trimmedName)) {
      setErrorMessage('Please enter your real full name to submit a review.');
      return;
    }

    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setErrorMessage('Please enter a valid email address to submit a review.');
      return;
    }

    if (!isGuideReview && !activeTrek && (hikeOptions.length > 0 || !booking?.trek_name?.trim())) {
      setErrorMessage('Please select which hike you are reviewing.');
      return;
    }

    clearProgressTimers();
    setSubmitting(true);
    setErrorMessage(null);
    setSubmitProgress(22);
    setSubmitStatusText('Preparing your review...');

    if (bodyRef.current) {
      bodyRef.current.scrollTo({ top: 0, behavior: 'smooth' });
    }

    progressTimersRef.current.push(
      window.setTimeout(() => {
        setSubmitProgress((prev) => (prev < 58 ? 58 : prev));
        setSubmitStatusText('Saving your ratings & feedback...');
      }, 220),
      window.setTimeout(() => {
        setSubmitProgress((prev) => (prev < 84 ? 84 : prev));
        setSubmitStatusText('Publishing to community reviews...');
      }, 650)
    );

    try {
      localStorage.setItem('wnw_user_name', trimmedName);
      localStorage.setItem('wnw_user_email', trimmedEmail);
    } catch {}

    const resolvedTrekName = isGuideReview 
        ? `GUIDE_REVIEW:${trekName}`
        : `${trekName} ${activeTrek?.date ? `(${activeTrek.date})` : ''}`.trim();
    const resolvedHikeNumber = isGuideReview
        ? "GUIDE"
        : activeTrek
          ? activeTrek.hike_number || ''
          : booking?.hike_number || '';

    const payload = {
      name: trimmedName,
      full_name: trimmedName,
      email: trimmedEmail,
      email_address: trimmedEmail,
      trek_name: resolvedTrekName,
      recentWalk: resolvedTrekName,
      hike_number: resolvedHikeNumber,
      hikeNumber: resolvedHikeNumber,
      teamFeedback: teamFeedback.trim(),
      team_feedback: teamFeedback.trim(),
      teamRating: teamRating,
      team_rating: teamRating,
      overallFeedback: isGuideReview ? "" : overallFeedback.trim(),
      overall_feedback: isGuideReview ? "" : overallFeedback.trim(),
      overallRating: isGuideReview ? 5 : overallRating,
      overall_rating: isGuideReview ? 5 : overallRating,
    };

    try {
      const startedAt = Date.now();
      const res = await apiFetch('/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        let serverMsg = 'Failed to submit feedback. Please try again.';
        try {
          const errJson = await res.json();
          if (errJson?.error || errJson?.message) {
            serverMsg = errJson.error || errJson.message;
          }
        } catch {}
        throw new Error(serverMsg);
      }

      // Persist locally so it stays static and immediately visible without recurring D1 queries
      try {
        const newLocalReview = {
          id: `live-${Date.now()}`,
          full_name: payload.name || 'Verified Hiker',
          trek_name: payload.recentWalk,
          hike_number: String(payload.hikeNumber || '').replace(/^#/, ''),
          overall_rating: payload.overallRating,
          team_rating: payload.teamRating,
          overall_feedback: payload.overallFeedback,
          team_feedback: payload.teamFeedback,
          submitted_at: new Date().toISOString().slice(0, 10),
          is_verified: true,
        };
        const existing = JSON.parse(localStorage.getItem('wnw_user_feedbacks') || '[]');
        localStorage.setItem('wnw_user_feedbacks', JSON.stringify([newLocalReview, ...existing]));
        window.dispatchEvent(new Event('wnw-feedback-updated'));
      } catch (e) {
        // Ignore storage errors
      }

      logUserActivity({
        type: 'feedback_submitted',
        title: 'Hiker Review / Feedback Submitted',
        actorName: payload.name || 'Verified Hiker',
        actorContact: payload.email,
        targetName: payload.recentWalk,
        summary: `${payload.name || 'Verified Hiker'} rated ${payload.recentWalk} ${payload.overallRating}★: "${payload.overallFeedback.slice(0, 120)}${payload.overallFeedback.length > 120 ? '...' : ''}"`,
        details: {
          Reviewer: payload.name || 'Verified Hiker',
          Trek: payload.recentWalk,
          'Overall Rating': `${payload.overallRating}/5 Stars`,
          'Team Rating': `${payload.teamRating}/5 Stars`,
          Review: payload.overallFeedback || payload.teamFeedback || undefined,
        },
      });

      // Ensure a smooth visual transition to 100% before showing completion state
      const elapsed = Date.now() - startedAt;
      if (elapsed < 450) {
        await new Promise((resolve) => setTimeout(resolve, 450 - elapsed));
      }

      clearProgressTimers();
      setSubmitProgress(100);
      setSubmitStatusText('Review saved!');

      await new Promise((resolve) => setTimeout(resolve, 300));

      setSubmitting(false);
      setIsSuccess(true);
      if (onSubmitSuccess) onSubmitSuccess();
    } catch (err: any) {
      console.error('Feedback submit error:', err);
      clearProgressTimers();
      setSubmitting(false);
      setSubmitProgress(0);
      setErrorMessage(
        err?.message || 'Could not submit your review right now. Please check your connection and try again.'
      );
    }
  };

  const getRatingLabel = (stars: number) => {
    switch (stars) {
      case 5:
        return 'Outstanding ⭐⭐⭐⭐⭐';
      case 4:
        return 'Very Good ⭐⭐⭐⭐';
      case 3:
        return 'Good / Average ⭐⭐⭐';
      case 2:
        return 'Needs Improvement ⭐⭐';
      case 1:
        return 'Poor Experience ⭐';
      default:
        return '';
    }
  };

  return (
    <div
      id="feedback-modal-overlay"
      className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl border border-neutral-100 overflow-hidden flex flex-col max-h-[92vh] animate-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="bg-gradient-to-br from-[#1F1F1F] to-[#2E3A2E] text-white p-5 sm:p-6 relative shrink-0">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close feedback modal"
            className="absolute top-4 right-4 w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-2 text-[#7ABA42] text-xs font-bold uppercase tracking-wider mb-1">
            <Award className="w-4 h-4" />
            <span>Trek Review</span>
          </div>

          <h3 className="text-lg sm:text-xl font-bold text-white leading-snug">
            {trekName || 'Select a Hike'}
          </h3>
          <p className="text-xs text-neutral-300 mt-1 flex items-center gap-1.5">
            <span>Trail Coordinator:</span>
            <span className="font-semibold text-white bg-white/15 px-2 py-0.5 rounded-md">
              {trekLeader}
            </span>
          </p>
        </div>

        {/* Content Body */}
        <div ref={bodyRef} className="p-5 sm:p-6 overflow-y-auto space-y-5">
          {isSuccess ? (
            <div className="text-center py-6 space-y-4 animate-in fade-in zoom-in-95 duration-300">
              <div className="w-16 h-16 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto shadow-inner">
                <CheckCircle2 className="w-9 h-9" />
              </div>

              <div className="space-y-1.5">
                <h4 className="text-lg sm:text-xl font-bold text-neutral-900">
                  Thank You for Your Valuable Review!
                </h4>
                <p className="text-xs text-neutral-600 max-w-sm mx-auto leading-relaxed">
                  Your review has been submitted successfully. Thank you for helping us keep Walk Nepal Walk hikes safe, welcoming, and memorable for everyone.
                </p>
              </div>

              <div className="bg-[#FAF8F5] border border-[#EAE4DC] rounded-xl p-3.5 max-w-sm mx-auto text-left space-y-1.5">
                <div className="text-[11px] font-bold text-[#1F1F1F] truncate">
                  {trekName}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#5A5551]">
                  <span className="inline-flex items-center gap-1">
                    <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                    Coordinator: <strong className="text-[#1F1F1F]">{teamRating}/5</strong>
                  </span>
                  {!isGuideReview && (
                    <span className="inline-flex items-center gap-1">
                      <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                      Overall: <strong className="text-[#1F1F1F]">{overallRating}/5</strong>
                    </span>
                  )}
                </div>
              </div>

              <div className="pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full sm:w-auto min-w-[160px] min-h-[42px] px-6 py-2.5 bg-[#7ABA42] hover:bg-[#6CA838] active:scale-[0.99] text-white rounded-xl text-xs sm:text-sm font-bold transition-all shadow-md cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          ) : submitting ? (
            <div className="py-10 px-2 text-center space-y-5 animate-in fade-in duration-200">
              <div className="w-14 h-14 bg-[#7ABA42]/15 text-[#7ABA42] rounded-full flex items-center justify-center mx-auto">
                <Loader2 className="w-7 h-7 animate-spin" />
              </div>

              <div className="space-y-1">
                <h4 className="text-base sm:text-lg font-bold text-neutral-900">
                  Submitting Your Review
                </h4>
                <p className="text-xs font-medium text-neutral-500">
                  {submitStatusText}
                </p>
              </div>

              <div className="max-w-sm mx-auto space-y-2">
                <div className="w-full h-2.5 bg-neutral-100 rounded-full overflow-hidden border border-neutral-200/70">
                  <div
                    className="h-full bg-gradient-to-r from-[#7ABA42] to-emerald-500 rounded-full transition-all duration-300 ease-out"
                    style={{ width: `${submitProgress}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-semibold text-neutral-500">
                  <span>Please wait a moment</span>
                  <span className="text-[#5C962D] font-bold">{submitProgress}%</span>
                </div>
              </div>

              <div className="flex items-center justify-center gap-2 text-[11px] text-neutral-500 pt-1">
                <span className={submitProgress >= 20 ? 'text-[#5C962D] font-semibold' : ''}>
                  1. Validating
                </span>
                <span>•</span>
                <span className={submitProgress >= 55 ? 'text-[#5C962D] font-semibold' : ''}>
                  2. Saving
                </span>
                <span>•</span>
                <span className={submitProgress >= 100 ? 'text-[#5C962D] font-semibold' : ''}>
                  3. Complete
                </span>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {/* Prefilled / Editable Hiker Name & Email Banners */}
              <div className="space-y-3">
                <div className="bg-[#FAF8F5] border border-[#EAE4DC] p-3.5 rounded-xl flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 flex-1 min-w-0">
                    <div className="w-8 h-8 rounded-full bg-[#7ABA42]/20 text-[#7ABA42] flex items-center justify-center font-bold text-xs shrink-0">
                      <User className="w-4 h-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <span className="text-[10px] uppercase font-bold text-[#8B8680] block tracking-wider">
                        Reviewing As
                      </span>
                      <input
                        type="text"
                        value={hikerName}
                        onChange={(e) => setHikerName(e.target.value)}
                        placeholder="Your Full Name"
                        className="text-xs font-bold text-[#1F1F1F] bg-transparent border-b border-dashed border-[#8B8680]/50 focus:border-[#7ABA42] focus:outline-none w-full py-0.5"
                        required
                      />
                    </div>
                  </div>
                </div>

                <div className="bg-[#FAF8F5] border border-[#EAE4DC] p-3.5 rounded-xl flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-[#7ABA42]/20 text-[#7ABA42] flex items-center justify-center font-bold text-xs shrink-0">
                    <Mail className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-[10px] uppercase font-bold text-[#8B8680] block tracking-wider">
                      Email Address
                    </span>
                    <input
                      type="email"
                      value={hikerEmail}
                      onChange={(e) => setHikerEmail(e.target.value)}
                      placeholder="your.email@example.com"
                      className="text-xs font-bold text-[#1F1F1F] bg-transparent border-b border-dashed border-[#8B8680]/50 focus:border-[#7ABA42] focus:outline-none w-full py-0.5"
                      required
                    />
                  </div>
                </div>
              </div>

              {/* Hike selector (recent 10 hikes) */}
              {!isGuideReview && hikeOptions.length > 0 && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="feedback-hike-select"
                    className="text-xs font-bold text-neutral-800"
                  >
                    Which hike are you reviewing?
                  </label>
                  <select
                    id="feedback-hike-select"
                    value={selectedKey || hikeKey(trek)}
                    onChange={(e) => {
                      setSelectedKey(e.target.value);
                      if (errorMessage) setErrorMessage(null);
                    }}
                    required
                    className="w-full text-xs p-2.5 bg-white border border-neutral-200 rounded-lg focus:outline-hidden focus:border-[#7ABA42] focus:ring-1 focus:ring-[#7ABA42] cursor-pointer"
                  >
                    {!trek && !selectedKey && (
                      <option value="" disabled>
                        Select a hike…
                      </option>
                    )}
                    {hikeOptions.map((t) => (
                      <option key={hikeKey(t)} value={hikeKey(t)}>
                        {t.hike_number ? `#${String(t.hike_number).replace(/^#/, '')} · ` : ''}
                        {t.name}
                        {t.date ? ` (${t.date})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Question 1: Trail Coordinator / Team Leader */}
              <div className="bg-neutral-50/70 border border-neutral-200/80 rounded-xl p-4 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                  <label className="text-xs sm:text-sm font-bold text-neutral-800 flex items-center gap-1.5">
                    <Shield className="w-4 h-4 text-[#7ABA42] shrink-0" />
                    <span>1. How was the Trail Coordinator?</span>
                  </label>
                  <span className="text-[11px] font-semibold text-neutral-500">
                    {getRatingLabel(hoverTeamRating || teamRating)}
                  </span>
                </div>

                {/* Star Picker */}
                <div className="flex items-center gap-1.5 pt-0.5">
                  {[1, 2, 3, 4, 5].map((star) => {
                    const isFilled = star <= (hoverTeamRating || teamRating);
                    return (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setTeamRating(star)}
                        onMouseEnter={() => setHoverTeamRating(star)}
                        onMouseLeave={() => setHoverTeamRating(0)}
                        className="p-1 text-2xl transition-transform hover:scale-115 focus:outline-hidden cursor-pointer"
                      >
                        <Star
                          className={`w-6 h-6 sm:w-7 sm:h-7 transition-colors ${
                            isFilled
                              ? 'fill-amber-400 text-amber-400'
                              : 'text-neutral-300'
                          }`}
                        />
                      </button>
                    );
                  })}
                </div>

                {/* Text Box */}
                <textarea
                  value={teamFeedback}
                  onChange={(e) => setTeamFeedback(e.target.value)}
                  placeholder="Share feedback on guidance, pacing, support, safety..."
                  rows={2}
                  className="w-full text-xs p-3 bg-white border border-neutral-200 rounded-lg focus:outline-hidden focus:border-[#7ABA42] focus:ring-1 focus:ring-[#7ABA42] resize-none"
                />
              </div>

              {/* Question 2: Overall Trek Experience */}
              {!isGuideReview && (
                <div className="bg-neutral-50/70 border border-neutral-200/80 rounded-xl p-4 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                    <label className="text-xs sm:text-sm font-bold text-neutral-800 flex items-center gap-1.5">
                      <Heart className="w-4 h-4 text-[#E08828] shrink-0" />
                      <span>2. Overall Hike Experience &amp; Suggestions</span>
                    </label>
                    <span className="text-[11px] font-semibold text-neutral-500">
                      {getRatingLabel(hoverOverallRating || overallRating)}
                    </span>
                  </div>

                  {/* Star Picker */}
                  <div className="flex items-center gap-1.5 pt-0.5">
                    {[1, 2, 3, 4, 5].map((star) => {
                      const isFilled = star <= (hoverOverallRating || overallRating);
                      return (
                        <button
                          key={star}
                          type="button"
                          onClick={() => setOverallRating(star)}
                          onMouseEnter={() => setHoverOverallRating(star)}
                          onMouseLeave={() => setHoverOverallRating(0)}
                          className="p-1 text-2xl transition-transform hover:scale-115 focus:outline-hidden cursor-pointer"
                        >
                          <Star
                            className={`w-6 h-6 sm:w-7 sm:h-7 transition-colors ${
                              isFilled
                                ? 'fill-amber-400 text-amber-400'
                                : 'text-neutral-300'
                            }`}
                          />
                        </button>
                      );
                    })}
                  </div>

                  {/* Text Box */}
                  <textarea
                    value={overallFeedback}
                    onChange={(e) => setOverallFeedback(e.target.value)}
                    placeholder="How was the route, atmosphere, vibe? Any ideas for improvement?"
                    rows={3}
                    className="w-full text-xs p-3 bg-white border border-neutral-200 rounded-lg focus:outline-hidden focus:border-[#7ABA42] focus:ring-1 focus:ring-[#7ABA42] resize-none"
                  />
                </div>
              )}

              {errorMessage && (
                <div className="text-xs text-rose-700 bg-rose-50 p-3 rounded-xl border border-rose-200 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
              )}

              {/* Submit Button */}
              <div className="pt-2">
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-[44px] py-3 px-4 bg-[#7ABA42] hover:bg-[#6CA838] active:scale-[0.99] text-white rounded-xl text-xs sm:text-sm font-bold transition-all shadow-md flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {submitting ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>Submitting Review...</span>
                    </>
                  ) : (
                    <>
                      <MessageSquare className="w-4 h-4" />
                      <span>Submit Feedback</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
