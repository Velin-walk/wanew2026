import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { EventPhoto } from '../data/defaultItineraryTemplate';

interface ItineraryPhotoLightboxProps {
  photos: EventPhoto[];
  initialIndex: number | null;
  onClose: () => void;
}

export const ItineraryPhotoLightbox: React.FC<ItineraryPhotoLightboxProps> = ({
  photos,
  initialIndex,
  onClose,
}) => {
  const [activeIndex, setActiveIndex] = useState<number>(initialIndex ?? 0);
  const carouselRef = useRef<HTMLDivElement>(null);
  const lastWheelAtRef = useRef<number>(0);

  const isOpen = initialIndex !== null && photos.length > 0;

  useEffect(() => {
    if (initialIndex === null || photos.length === 0) return;
    const clamped = Math.max(0, Math.min(initialIndex, photos.length - 1));
    setActiveIndex(clamped);

    const frame = requestAnimationFrame(() => {
      const el = carouselRef.current;
      if (el) {
        el.scrollTo({ left: clamped * el.clientWidth, behavior: 'auto' });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [initialIndex, photos.length]);

  const scrollToIndex = (targetIdx: number) => {
    if (photos.length === 0) return;
    const clamped = Math.max(0, Math.min(targetIdx, photos.length - 1));
    setActiveIndex(clamped);
    const el = carouselRef.current;
    if (el) {
      el.scrollTo({ left: clamped * el.clientWidth, behavior: 'smooth' });
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        scrollToIndex(activeIndex + 1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        scrollToIndex(activeIndex - 1);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, activeIndex, photos.length, onClose]);

  if (!isOpen) return null;

  const handleCarouselScroll = () => {
    const el = carouselRef.current;
    if (!el || el.clientWidth === 0) return;
    const nextIdx = Math.round(el.scrollLeft / el.clientWidth);
    if (nextIdx !== activeIndex && nextIdx >= 0 && nextIdx < photos.length) {
      setActiveIndex(nextIdx);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (photos.length <= 1) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    const now = Date.now();
    if (now - lastWheelAtRef.current < 220) return;
    if (Math.abs(e.deltaY) < 8) return;
    lastWheelAtRef.current = now;
    scrollToIndex(e.deltaY > 0 ? activeIndex + 1 : activeIndex - 1);
  };

  const currentPhoto = photos[activeIndex] || photos[0];

  return (
    <div
      className="fixed inset-0 z-[999999] bg-black/92 backdrop-blur-md flex flex-col items-center justify-center p-3 sm:p-5 select-none"
      onClick={onClose}
    >
      {/* Top Bar: Counter & Close */}
      <div
        className="w-full max-w-5xl flex items-center justify-between gap-3 pb-2.5 shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="px-3 py-1 rounded-full bg-white/15 text-white text-xs font-bold tabular-nums">
          {activeIndex + 1} / {photos.length}
        </span>

        <button
          type="button"
          onClick={onClose}
          className="px-3 py-1.5 bg-white/20 hover:bg-white/30 text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5"
        >
          <X className="w-4 h-4" />
          <span>Close</span>
        </button>
      </div>

      {/* Scrollable Carousel Area */}
      <div
        className="relative w-full max-w-5xl flex-1 min-h-0 flex items-center justify-center"
        onClick={(e) => e.stopPropagation()}
      >
        {photos.length > 1 && (
          <button
            type="button"
            disabled={activeIndex <= 0}
            onClick={() => scrollToIndex(activeIndex - 1)}
            className="hidden sm:flex absolute left-2 z-20 w-10 h-10 rounded-full bg-black/60 hover:bg-black/85 disabled:opacity-25 disabled:cursor-not-allowed text-white items-center justify-center border border-white/20 transition-all cursor-pointer shadow-lg"
            title="Previous image"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        <div
          ref={carouselRef}
          onScroll={handleCarouselScroll}
          onWheel={handleWheel}
          className="w-full h-full flex overflow-x-auto snap-x snap-mandatory scroll-smooth [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]"
        >
          {photos.map((photo, idx) => (
            <div
              key={`${photo.url}-${idx}`}
              className="w-full h-full shrink-0 snap-center flex flex-col items-center justify-center px-1 sm:px-14"
              onClick={onClose}
            >
              <img
                src={photo.url}
                alt={photo.caption || `Photo ${idx + 1}`}
                onClick={(e) => e.stopPropagation()}
                className="max-w-full max-h-[70vh] object-contain rounded-2xl shadow-2xl border border-white/10"
                referrerPolicy="no-referrer"
              />
            </div>
          ))}
        </div>

        {photos.length > 1 && (
          <button
            type="button"
            disabled={activeIndex >= photos.length - 1}
            onClick={() => scrollToIndex(activeIndex + 1)}
            className="hidden sm:flex absolute right-2 z-20 w-10 h-10 rounded-full bg-black/60 hover:bg-black/85 disabled:opacity-25 disabled:cursor-not-allowed text-white items-center justify-center border border-white/20 transition-all cursor-pointer shadow-lg"
            title="Next image"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* Caption & Scrollable Thumbnail Strip */}
      <div
        className="w-full max-w-5xl pt-2.5 space-y-2.5 shrink-0 flex flex-col items-center"
        onClick={(e) => e.stopPropagation()}
      >
        {currentPhoto?.caption && (
          <p className="text-xs sm:text-sm text-white/90 text-center font-medium max-w-2xl line-clamp-2">
            {currentPhoto.caption}
          </p>
        )}

        {photos.length > 1 && (
          <div className="w-full flex items-center justify-start sm:justify-center gap-2 overflow-x-auto pb-1 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
            {photos.map((photo, idx) => (
              <button
                key={`thumb-${photo.url}-${idx}`}
                type="button"
                onClick={() => scrollToIndex(idx)}
                className={`w-14 h-11 sm:w-16 sm:h-12 rounded-lg overflow-hidden shrink-0 border-2 transition-all cursor-pointer ${
                  idx === activeIndex
                    ? 'border-[#E08828] scale-105 opacity-100'
                    : 'border-white/20 opacity-55 hover:opacity-90'
                }`}
                title={`View photo ${idx + 1}`}
              >
                <img
                  src={photo.url}
                  alt={`Thumbnail ${idx + 1}`}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
