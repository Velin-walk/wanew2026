import React, { useRef, useState } from 'react';
import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas-pro';
import {
  TrekItineraryData,
  normalizeItineraryData,
  getEventPhotos
} from '../../data/defaultItineraryTemplate';
import { ItineraryPhotoLightbox } from '../ItineraryPhotoLightbox';
import {
  Calendar,
  Clock,
  MapPin,
  Mountain,
  CheckCircle2,
  XCircle,
  PlusCircle,
  ShieldCheck,
  Phone,
  MessageCircle,
  ArrowLeft,
  Share2,
  FileCheck2,
  Layers,
  Sparkles,
  HelpCircle,
  Printer,
  ExternalLink,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';

interface ItineraryPreviewProps {
  data: TrekItineraryData;
  onBackToEdit: () => void;
  backLabel?: string;
  onPublishTemplate?: () => void;
  onShare?: () => void;
}

export const ItineraryPreview: React.FC<ItineraryPreviewProps> = ({
  data: rawData,
  onBackToEdit,
  backLabel = 'Back to Editor',
  onPublishTemplate,
  onShare,
}) => {
  const data = normalizeItineraryData(rawData);
  const [selectedLightboxIndex, setSelectedLightboxIndex] = useState<number | null>(null);
  const photosStripRef = useRef<HTMLDivElement>(null);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [pdfNotice, setPdfNotice] = useState<{ type: 'warning' | 'error'; message: string } | null>(null);
  const pdfContainerRef = useRef<HTMLDivElement>(null);
  const [pdfRenderPhotos, setPdfRenderPhotos] = useState<Array<{ url: string; caption?: string }> | null>(null);

  const loadImageForPdf = async (url: string): Promise<string | null> => {
    if (!url) return null;
    if (url.startsWith('data:')) return url;

    const fromImg = await new Promise<string | null>((resolve) => {
      const timeout = setTimeout(() => resolve(null), 5000);
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        clearTimeout(timeout);
        try {
          const maxW = 1400;
          const scale = img.width > maxW ? maxW / img.width : 1;
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(null);
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.9));
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => {
        clearTimeout(timeout);
        resolve(null);
      };
      img.src = url;
    });

    if (fromImg) return fromImg;

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(url, { mode: 'cors', signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) return null;
      const blob = await res.blob();
      return await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch {
      return null;
    }
  };

  const handleDownloadPDF = async () => {
    if (isGeneratingPdf) return;
    setIsGeneratingPdf(true);
    setPdfNotice(null);
    try {
      // Pre-load all photos as data URLs so html2canvas renders them crisply without CORS taint
      const rawPhotos = getEventPhotos(data.coverImageUrl);
      const loadedUrls = await Promise.all(rawPhotos.map((p) => loadImageForPdf(p.url)));
      const failedPhotos: string[] = [];
      const preparedPhotos = rawPhotos
        .map((p, idx) => {
          const loaded = loadedUrls[idx];
          if (!loaded) {
            failedPhotos.push(p.url);
            console.warn('[ItineraryPreview PDF] Failed to load photo (CORS/network):', p.url);
          }
          return { url: loaded || '', caption: p.caption };
        })
        .filter((p) => Boolean(p.url));

      if (failedPhotos.length > 0) {
        setPdfNotice({
          type: 'warning',
          message: `${failedPhotos.length} photo${failedPhotos.length > 1 ? 's' : ''} could not be embedded in the PDF due to image CORS restrictions.`,
        });
        setTimeout(() => setPdfNotice(null), 6000);
      }

      setPdfRenderPhotos(preparedPhotos);

      // Wait for React render, fonts, and embedded images
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (document.fonts?.ready) {
        await document.fonts.ready;
      }

      const container = pdfContainerRef.current;
      if (!container) throw new Error('PDF container not mounted');

      const imgs = Array.from(container.querySelectorAll('img'));
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise<void>((res) => {
                img.onload = () => res();
                img.onerror = () => res();
              })
        )
      );

      const doc = new jsPDF('p', 'mm', 'a4');
      const pageWidth = 210;
      const pageHeight = 297;
      const marginX = 10;
      const marginTop = 10;
      const pageBottom = 282; // leaves 15mm bottom area for footer
      const contentW = pageWidth - marginX * 2; // 190mm
      const maxPageContentH = pageBottom - marginTop; // 272mm
      const blockGapMm = 5;

      const paintPageBackground = () => {
        doc.setFillColor(253, 251, 249); // #FDFBF9 matching preview background
        doc.rect(0, 0, pageWidth, pageHeight, 'F');
      };

      paintPageBackground();
      let y = marginTop;

      const addNewPage = () => {
        doc.addPage();
        paintPageBackground();
        y = marginTop;
      };

      const containerWidthPx = container.getBoundingClientRect().width || 800;
      const mmPerPx = contentW / containerWidthPx;

      const captureAndPlaceBlock = async (el: HTMLElement, isSplitSubblock = false, gapAfter = blockGapMm) => {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;

        // Collect anchor links before capture so we can overlay clickable PDF links
        const links = Array.from(el.querySelectorAll('a[href]')).map((a) => {
          const r = a.getBoundingClientRect();
          return {
            href: (a as HTMLAnchorElement).href,
            relLeft: (r.left - rect.left) / rect.width,
            relTop: (r.top - rect.top) / rect.height,
            relW: r.width / rect.width,
            relH: r.height / rect.height,
          };
        });

        const hasPhoto = Boolean(el.querySelector('img'));
        const desiredScale = hasPhoto ? 2 : 3;
        const maxSafeScale = Math.min(
          4096 / Math.max(1, rect.width),
          rect.height > 0 ? Math.sqrt(12_000_000 / (rect.width * rect.height)) : desiredScale
        );
        const safeScale = Math.max(1, Math.min(desiredScale, maxSafeScale));

        const canvas = await html2canvas(el, {
          scale: safeScale,
          useCORS: true,
          allowTaint: false,
          backgroundColor: '#FDFBF9',
          logging: false,
          onclone: (_clonedDoc, clonedEl) => {
            if (
              isSplitSubblock &&
              !clonedEl.classList.contains('rounded-2xl') &&
              !clonedEl.classList.contains('rounded-3xl')
            ) {
              clonedEl.style.backgroundColor = '#ffffff';
              clonedEl.style.border = '1px solid #EFEAE4';
              clonedEl.style.borderRadius = '20px';
            }
          },
        });

        const blockW = rect.width * mmPerPx;
        const totalHeightMm = rect.height * mmPerPx;
        const x = marginX + (contentW - blockW) / 2;
        const imgFormat = hasPhoto ? 'JPEG' : 'PNG';
        const toImgData = (cvs: HTMLCanvasElement) =>
          hasPhoto ? cvs.toDataURL('image/jpeg', 0.92) : cvs.toDataURL('image/png');

        if (totalHeightMm <= maxPageContentH) {
          if (y + totalHeightMm > pageBottom) {
            addNewPage();
          }
          const imgData = toImgData(canvas);
          doc.addImage(imgData, imgFormat, x, y, blockW, totalHeightMm, undefined, 'FAST');

          links.forEach((lnk) => {
            if (!lnk.href) return;
            doc.link(
              x + lnk.relLeft * blockW,
              y + lnk.relTop * totalHeightMm,
              Math.max(1, lnk.relW * blockW),
              Math.max(1, lnk.relH * totalHeightMm),
              { url: lnk.href }
            );
          });

          y += totalHeightMm + gapAfter;
        } else {
          // Rare oversized single block (> 1 full page height): slice cleanly across pages
          if (y > marginTop + 20) {
            addNewPage();
          }
          const pxPerMm = canvas.height / totalHeightMm;
          let renderedPx = 0;

          while (renderedPx < canvas.height) {
            const availMm = pageBottom - y;
            const slicePx = Math.min(canvas.height - renderedPx, Math.floor(availMm * pxPerMm));
            if (slicePx <= 0) {
              addNewPage();
              continue;
            }
            const sliceCanvas = document.createElement('canvas');
            sliceCanvas.width = canvas.width;
            sliceCanvas.height = slicePx;
            const ctx = sliceCanvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#FDFBF9';
              ctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
              ctx.drawImage(canvas, 0, renderedPx, canvas.width, slicePx, 0, 0, canvas.width, slicePx);
              const sliceHeightMm = slicePx / pxPerMm;
              doc.addImage(
                toImgData(sliceCanvas),
                imgFormat,
                x,
                y,
                blockW,
                sliceHeightMm,
                undefined,
                'FAST'
              );
              y += sliceHeightMm;
            }
            renderedPx += slicePx;
            if (renderedPx < canvas.height) {
              addNewPage();
            }
          }
          y += gapAfter;
        }
      };

      const cards = Array.from(container.querySelectorAll<HTMLElement>('[data-pdf-card]'));

      for (const card of cards) {
        const cardRect = card.getBoundingClientRect();
        const estH = cardRect.height * mmPerPx;
        const remaining = pageBottom - y;
        const subblocks = Array.from(card.querySelectorAll<HTMLElement>('[data-pdf-subblock]'));

        if (estH <= remaining) {
          await captureAndPlaceBlock(card, false, blockGapMm);
        } else if (subblocks.length > 0) {
          for (let i = 0; i < subblocks.length; i++) {
            await captureAndPlaceBlock(
              subblocks[i],
              true,
              i === subblocks.length - 1 ? blockGapMm : 3.5
            );
          }
        } else {
          await captureAndPlaceBlock(card, false, blockGapMm);
        }
      }

      // Subtle footer on every page
      const totalPages = doc.getNumberOfPages();
      for (let p = 1; p <= totalPages; p++) {
        doc.setPage(p);
        doc.setDrawColor(239, 234, 228);
        doc.line(marginX, 285, pageWidth - marginX, 285);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(139, 134, 128);
        doc.text(`Walk Nepal Walk • Hike #${data.hikeNumber || '---'} Itinerary`, marginX, 290);
        doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, 290, { align: 'right' });
      }

      const safeTitle = (data.title || 'hike_itinerary')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_');
      doc.save(`itinerary_hike_${data.hikeNumber || 'draft'}_${safeTitle}.pdf`);
    } catch (err) {
      console.error('PDF Generation Failed:', err);
      setPdfNotice({
        type: 'error',
        message: 'Could not generate the PDF file. Please try again or check your browser console.',
      });
      setTimeout(() => setPdfNotice(null), 6000);
    } finally {
      setPdfRenderPhotos(null);
      setIsGeneratingPdf(false);
    }
  };

  return (
    <div className="w-full bg-[#FDFBF9] min-h-screen text-[#1F1F1F]">
      {/* Sticky Admin Preview Action Header */}
      <div className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-[#EFEAE4] px-4 py-3 shadow-xs print:hidden">
        <div className="max-w-4xl mx-auto flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBackToEdit}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[#F4EFEA] hover:bg-[#EBE5DE] text-[#1F1F1F] rounded-xl text-xs font-bold transition-all cursor-pointer active:scale-95"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{backLabel}</span>
          </button>

          <div className="flex items-center gap-2">
            <span className="hidden lg:inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
              <Sparkles className="w-3 h-3 text-emerald-600" />
              Public Itinerary Preview Mode
            </span>
            <button
              type="button"
              disabled={isGeneratingPdf}
              onClick={handleDownloadPDF}
              className="flex items-center gap-1.5 px-3.5 py-1.5 bg-sky-50 hover:bg-sky-600 border border-sky-200 hover:border-sky-600 text-sky-700 hover:text-white rounded-xl text-xs font-bold transition-all cursor-pointer active:scale-95 disabled:opacity-60"
              title="Download full itinerary as PDF"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{isGeneratingPdf ? 'Generating PDF...' : 'Download PDF'}</span>
            </button>
            {onShare && (
              <button
                type="button"
                onClick={onShare}
                className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[#25D366]/15 hover:bg-[#25D366] text-[#128C7E] hover:text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share</span>
              </button>
            )}
            {onPublishTemplate && (
              <button
                type="button"
                onClick={onPublishTemplate}
                className="flex items-center gap-1.5 px-4 py-1.5 bg-[#7ABA42] hover:bg-[#6CA838] text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
              >
                <FileCheck2 className="w-3.5 h-3.5" />
                <span>Publish Itinerary</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {pdfNotice && (
        <div
          className={`max-w-4xl mx-auto mt-3 px-4 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-3 ${
            pdfNotice.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <span>{pdfNotice.message}</span>
          <button
            type="button"
            onClick={() => setPdfNotice(null)}
            className="text-xs font-bold opacity-70 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="max-w-4xl mx-auto px-4 py-6 space-y-6">
        {/* Section 1 & 2: Hero & Basic Info */}
        <div className="bg-white rounded-3xl border border-[#EFEAE4] shadow-xs relative overflow-hidden">
          {(() => {
            const photos = getEventPhotos(data.coverImageUrl);
            const mainPhoto = photos[0];
            return (
              <>
                {mainPhoto && (
                  <div
                    className="relative w-full overflow-hidden bg-neutral-900 flex items-center justify-center cursor-pointer group"
                    onClick={() => setSelectedLightboxIndex(0)}
                    title="Click to view full image"
                  >
                    <img
                      src={mainPhoto.url}
                      alt={data.title}
                      className="w-full h-auto object-contain block transition-transform duration-500 group-hover:scale-101"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        (e.target as HTMLImageElement).src =
                          'https://images.unsplash.com/photo-1544735716-392fe2489ffa?auto=format&fit=crop&w=1200&q=80';
                      }}
                    />
                    <div className="absolute bottom-3 right-3 bg-black/60 text-white text-[11px] font-bold px-2.5 py-1 rounded-lg backdrop-blur-xs opacity-0 group-hover:opacity-100 transition-opacity">
                      Click to expand
                    </div>
                  </div>
                )}

                {/* Preview Photos Strip underneath main cover photo (Horizontally Scrollable) */}
                {photos.length > 1 && (
                  <div className="relative px-3 py-3 sm:px-6 sm:py-5 bg-[#FAF8F5] border-t border-[#EFEAE4] group/strip">
                    <button
                      type="button"
                      onClick={() => photosStripRef.current?.scrollBy({ left: -260, behavior: 'smooth' })}
                      className="hidden sm:flex absolute left-2 top-1/2 -translate-y-1/2 z-10 w-8 h-8 rounded-full bg-white/95 hover:bg-white text-[#1F1F1F] border border-[#E5E1DB] shadow-md items-center justify-center opacity-0 group-hover/strip:opacity-100 transition-opacity cursor-pointer"
                      title="Scroll photos left"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>

                    <div
                      ref={photosStripRef}
                      className="flex gap-2.5 sm:gap-4 overflow-x-auto snap-x snap-mandatory scroll-smooth pb-1 [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]"
                    >
                      {photos.map((photo, idx) => (
                        <div key={idx} className="w-[65%] sm:w-[205px] shrink-0 snap-start bg-white p-2 sm:p-2.5 rounded-xl sm:rounded-2xl border border-[#E5E1DB] shadow-2xs space-y-1.5 sm:space-y-2">
                          <button
                            type="button"
                            onClick={() => setSelectedLightboxIndex(idx)}
                            className="relative w-full aspect-4/3 sm:h-40 rounded-lg sm:rounded-xl overflow-hidden bg-neutral-900 block cursor-pointer group"
                          >
                            <img
                              src={photo.url}
                              alt={`Photo ${idx + 1}`}
                              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                              referrerPolicy="no-referrer"
                            />
                            {idx === 0 && (
                              <span className="absolute top-1.5 left-1.5 sm:top-2 sm:left-2 px-1.5 sm:px-2 py-0.5 bg-[#E08828] text-white text-[9px] font-bold rounded-md uppercase">
                                Cover
                              </span>
                            )}
                          </button>
                          {photo.caption && (
                            <p className="text-[11px] sm:text-xs text-[#5A5551] font-medium px-0.5 sm:px-1 line-clamp-2">
                              {photo.caption}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => photosStripRef.current?.scrollBy({ left: 260, behavior: 'smooth' })}
                      className="hidden sm:flex absolute right-2 top-1/2 -translate-y-1/2 z-10 w-8 h-8 rounded-full bg-white/95 hover:bg-white text-[#1F1F1F] border border-[#E5E1DB] shadow-md items-center justify-center opacity-0 group-hover/strip:opacity-100 transition-opacity cursor-pointer"
                      title="Scroll photos right"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </>
            );
          })()}

          <div className="p-6 sm:p-8">
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <span className="px-3 py-1 rounded-full text-xs font-black tracking-wide uppercase bg-[#E08828]/10 text-[#E08828] border border-[#E08828]/20">
                Hike #{data.hikeNumber || '---'}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-[#7ABA42]/10 text-[#5B8F2D] border border-[#7ABA42]/20">
                {data.category}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-medium bg-neutral-100 text-[#5A5551]">
                <Calendar className="w-3 h-3 inline mr-1 text-[#8B8680]" />
                {data.hikeDate || 'Date to be announced'}
              </span>
            </div>

            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-black text-[#1F1F1F] tracking-tight leading-tight mb-4">
              {data.title || 'Untitled Hike Itinerary'}
            </h1>

          {/* Pricing Tiers Matrix */}
          <div className="mt-6 pt-5 border-t border-[#F0EBE5]">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#8B8680] block mb-2.5">
              Available Package Pricing
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {data.priceTiers && data.priceTiers.length > 0 ? (
                data.priceTiers.map((tier, idx) => (
                  <div
                    key={tier.id || idx}
                    className="p-3.5 rounded-2xl bg-[#FAF8F5] border border-[#EFEAE4] flex flex-col justify-between"
                  >
                    <span className="text-xs font-semibold text-[#5A5551]">{tier.label}</span>
                    <div className="mt-2 flex items-baseline gap-1">
                      <span className="text-lg sm:text-xl font-black text-[#1F1F1F]">
                        {data.currency} {Number(tier.price).toLocaleString()}
                      </span>
                      <span className="text-[10px] text-[#8B8680]">/ person</span>
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-3 rounded-xl bg-[#FAF8F5] text-xs text-[#8B8680]">
                  No pricing tiers specified
                </div>
              )}
            </div>

              {data.pricingNotes && (
                <p className="mt-3 text-xs text-[#8B8680] italic flex items-center gap-1.5">
                  <span>ℹ️</span>
                  <span>{data.pricingNotes}</span>
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Section 3: Hike Overview Cards */}
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-[#EFEAE4] shadow-xs">
          <h2 className="text-base sm:text-lg font-black text-[#1F1F1F] mb-4 flex items-center gap-2">
            <Mountain className="w-5 h-5 text-[#7ABA42]" />
            <span>Hike Overview & Metrics</span>
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
            <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4]">
              <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-[#E08828]" /> Meeting Time
              </span>
              <p className="text-sm font-bold text-[#1F1F1F] mt-1">{data.overview.meetingTime || '---'}</p>
            </div>

            <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4]">
              <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5 text-[#E08828]" /> Meeting Point
              </span>
              {data.overview.meetingPointLink ? (
                <a
                  href={data.overview.meetingPointLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-bold text-[#E08828] hover:text-[#C86B1A] hover:underline mt-1 truncate flex items-center gap-1 group"
                  title={`Open map/link for ${data.overview.meetingPoint || 'Meeting Point'}`}
                >
                  <span className="truncate">{data.overview.meetingPoint || '---'}</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-70 group-hover:opacity-100" />
                </a>
              ) : (
                <p className="text-sm font-bold text-[#1F1F1F] mt-1">{data.overview.meetingPoint || '---'}</p>
              )}
            </div>

            <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4]">
              <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-[#7ABA42]" /> Duration
              </span>
              <p className="text-sm font-bold text-[#1F1F1F] mt-1">{data.overview.expectedDuration || '---'}</p>
            </div>

            <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4]">
              <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                <Mountain className="w-3.5 h-3.5 text-[#7ABA42]" /> Difficulty
              </span>
              <div className="mt-1">
                <span className={`px-2 py-0.5 rounded-md text-xs font-black uppercase tracking-wide border ${
                  (data.overview.difficulty || '').toLowerCase() === 'easy'
                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                    : (data.overview.difficulty || '').toLowerCase() === 'moderate'
                    ? 'bg-yellow-100 text-yellow-800 border-yellow-200'
                    : (data.overview.difficulty || '').toLowerCase() === 'hard' || (data.overview.difficulty || '').toLowerCase() === 'difficult'
                    ? 'bg-orange-100 text-orange-800 border-orange-200'
                    : (data.overview.difficulty || '').toLowerCase() === 'extreme'
                    ? 'bg-red-100 text-red-800 border-red-200'
                    : 'bg-neutral-100 text-neutral-600 border-neutral-200'
                }`}>
                  {data.overview.difficulty || '---'}
                </span>
              </div>
            </div>

            <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4]">
              <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                <Layers className="w-3.5 h-3.5 text-[#E08828]" /> Distance & Altitudes
              </span>
              <p className="text-sm font-bold text-[#1F1F1F] mt-1">{data.overview.approxDistance || '---'}</p>
              <p className="text-[11px] text-[#8B8680] mt-0.5">
                {data.overview.elevationRange} • {data.overview.elevationGross}
              </p>
            </div>

            <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4]">
              <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                <MapPin className="w-3.5 h-3.5 text-emerald-600" /> Ending Point
              </span>
              {data.overview.endingPointLink ? (
                <a
                  href={data.overview.endingPointLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-bold text-emerald-600 hover:text-emerald-700 hover:underline mt-1 truncate flex items-center gap-1 group"
                  title={`Open map/link for ${data.overview.endingPoint || 'Ending Point'}`}
                >
                  <span className="truncate">{data.overview.endingPoint || '---'}</span>
                  <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-70 group-hover:opacity-100" />
                </a>
              ) : (
                <p className="text-sm font-bold text-[#1F1F1F] mt-1">{data.overview.endingPoint || '---'}</p>
              )}
            </div>

            <div className="p-3.5 bg-amber-50/40 rounded-2xl border border-amber-100">
              <span className="text-[11px] text-amber-800 font-semibold flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-600" /> Team Leader
              </span>
              <p className="text-sm font-bold text-amber-950 mt-1">{data.teamLeader || '---'}</p>
            </div>

            <div className="p-3.5 bg-blue-50/40 rounded-2xl border border-blue-100">
              <span className="text-[11px] text-blue-800 font-semibold flex items-center gap-1">
                <Layers className="w-3.5 h-3.5 text-blue-600" /> Max Capacity
              </span>
              <p className="text-sm font-bold text-blue-950 mt-1">{data.maxCapacity ? `${data.maxCapacity} Trekkers` : '---'}</p>
            </div>
          </div>
        </div>

        {/* External Resources Quick Links */}
        {(data.whatsappLink || data.itineraryLink) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {data.whatsappLink && (
              <a 
                href={data.whatsappLink} 
                target="_blank" 
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-2 p-3.5 bg-[#25D366]/10 hover:bg-[#25D366] text-[#128C7E] hover:text-white border border-[#25D366]/30 rounded-2xl transition-all font-bold text-xs shadow-2xs"
              >
                <MessageCircle className="w-4 h-4" />
                <span>Join WhatsApp Group</span>
              </a>
            )}
            {data.itineraryLink && (
              <a 
                href={data.itineraryLink} 
                target="_blank" 
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-2 p-3.5 bg-blue-50 hover:bg-blue-600 text-blue-700 hover:text-white border border-blue-200 rounded-2xl transition-all font-bold text-xs shadow-2xs"
              >
                <FileCheck2 className="w-4 h-4" />
                <span>View Full Itinerary</span>
              </a>
            )}
          </div>
        )}

        {/* Section 4 & 5: Cost Includes & Cost Excludes */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Inclusions */}
          <div className="bg-white rounded-3xl p-6 border border-emerald-100 shadow-xs">
            <h3 className="text-sm font-bold text-emerald-800 uppercase tracking-wider mb-4 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>Cost Includes</span>
            </h3>
            {(() => {
              const tiersWithIncludes = (data.priceTiers || []).filter(
                (t) => Array.isArray(t.includes) && t.includes.length > 0
              );
              if (tiersWithIncludes.length === 0) {
                return (
                  <ul className="space-y-2.5">
                    {data.costIncludes.map((item, idx) => (
                      <li key={idx} className="flex items-start gap-2.5 text-xs text-[#3D3A37] leading-relaxed">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                );
              }
              return (
                <div className="space-y-4">
                  {tiersWithIncludes.map((tier, tIdx) => (
                    <div
                      key={tier.id || tIdx}
                      className="p-3.5 rounded-2xl bg-emerald-50/50 border border-emerald-100 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-emerald-100">
                        <span className="text-xs font-black text-emerald-950">{tier.label}</span>
                        <span className="text-[11px] font-bold text-emerald-700 shrink-0">
                          {data.currency} {Number(tier.price || 0).toLocaleString()}
                        </span>
                      </div>
                      <ul className="space-y-1.5">
                        {(tier.includes || []).map((item, idx) => (
                          <li key={idx} className="flex items-start gap-2 text-xs text-[#3D3A37] leading-relaxed">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  {data.costIncludes && data.costIncludes.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <span className="text-[11px] font-bold text-emerald-800 uppercase tracking-wider block">
                        General Inclusions
                      </span>
                      <ul className="space-y-2">
                        {data.costIncludes.map((item, idx) => (
                          <li key={idx} className="flex items-start gap-2.5 text-xs text-[#3D3A37] leading-relaxed">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Exclusions */}
          <div className="bg-white rounded-3xl p-6 border border-rose-100 shadow-xs">
            <h3 className="text-sm font-bold text-rose-800 uppercase tracking-wider mb-4 flex items-center gap-2">
              <XCircle className="w-4 h-4 text-rose-500" />
              <span>Cost Excludes</span>
            </h3>
            <ul className="space-y-2.5">
              {data.costExcludes.map((item, idx) => (
                <li key={idx} className="flex items-start gap-2.5 text-xs text-[#3D3A37] leading-relaxed">
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-400 mt-1.5 shrink-0" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* Section 6: Additional Add-Ons */}
        {data.addOns && data.addOns.length > 0 && (
          <div className="bg-white rounded-3xl p-6 border border-[#EFEAE4] shadow-xs">
            <h3 className="text-sm font-bold text-[#1F1F1F] uppercase tracking-wider mb-3 flex items-center gap-2">
              <PlusCircle className="w-4 h-4 text-[#E08828]" />
              <span>Optional Add-Ons & Room Customizations</span>
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
              {data.addOns.map((addon, idx) => (
                <div key={addon.id || idx} className="p-3 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] flex items-center justify-between">
                  <span className="text-xs font-bold text-[#1F1F1F]">{addon.name}</span>
                  <span className="text-xs font-black text-[#E08828]">
                    {data.currency} {Number(addon.price).toLocaleString()} <span className="text-[10px] font-normal text-[#8B8680]">{addon.unit}</span>
                  </span>
                </div>
              ))}
            </div>
            {data.addOnsNotice && (
              <p className="text-[11px] text-[#8B8680] italic">
                {data.addOnsNotice}
              </p>
            )}
          </div>
        )}

        {/* Section 7: Itinerary Details (Day-by-Day Timeline) */}
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-[#EFEAE4] shadow-xs">
          <h2 className="text-base sm:text-lg font-black text-[#1F1F1F] mb-6 flex items-center gap-2">
            <Calendar className="w-5 h-5 text-[#E08828]" />
            <span>Itinerary Details & Schedule</span>
          </h2>

          <div className="space-y-6">
            {data.itineraryDays.map((day) => {
              const isNight = day.type === 'night';
              return (
              <div key={day.id} className={`border-l-2 pl-4 sm:pl-6 space-y-3 relative ${isNight ? 'border-indigo-400/50' : 'border-[#E08828]/40'}`}>
                <div className={`absolute -left-[9px] top-0 w-4 h-4 rounded-full text-white flex items-center justify-center text-[9px] font-bold ${isNight ? 'bg-indigo-700' : 'bg-[#E08828]'}`}>
                  {isNight ? `N` : day.dayNumber}
                </div>
                <div>
                  <h3 className="text-sm font-black text-[#1F1F1F]">
                    {isNight ? 'Night' : 'Day'} {day.dayNumber}: {day.title}
                  </h3>
                </div>

                <div className="space-y-2 mt-2">
                  {day.items.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 p-2.5 rounded-xl bg-[#FAF8F5] text-xs"
                    >
                      {item.time && (
                        <span className="font-bold text-[#E08828] shrink-0 w-24">
                          {item.time}
                        </span>
                      )}
                      <span className="text-[#3D3A37]">{item.activity}</span>
                    </div>
                  ))}
                </div>
              </div>
              );
            })}
          </div>
        </div>

        {/* Section 8: Booking Process & Participation Guidelines */}
        <div className="bg-white rounded-3xl p-6 sm:p-8 border border-[#EFEAE4] shadow-xs space-y-6">
          <div>
            <h2 className="text-base sm:text-lg font-black text-[#1F1F1F] mb-4 flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#7ABA42]" />
              <span>Booking Process & Policy Notes</span>
            </h2>

            <ol className="space-y-3">
              {data.bookingProcessSteps.map((step, idx) => (
                <li key={idx} className="flex items-start gap-3 text-xs text-[#3D3A37]">
                  <span className="w-5 h-5 rounded-full bg-[#7ABA42]/15 text-[#5B8F2D] flex items-center justify-center text-[10px] font-bold shrink-0 mt-0.5">
                    {idx + 1}
                  </span>
                  <span className="leading-relaxed">{step}</span>
                </li>
              ))}
            </ol>

            {data.bookingNotes && data.bookingNotes.length > 0 && (
              <div className="mt-4 p-3.5 bg-amber-50/70 border border-amber-200/80 rounded-2xl space-y-1.5">
                <span className="text-[11px] font-bold text-amber-900 uppercase tracking-wider block">Important Booking Notes:</span>
                {data.bookingNotes.map((note, idx) => (
                  <p key={idx} className="text-xs text-amber-900/90 leading-relaxed">
                    • {note}
                  </p>
                ))}
              </div>
            )}
          </div>

          <div className="pt-5 border-t border-[#F0EBE5]">
            <h3 className="text-sm font-black text-[#1F1F1F] mb-2">
              Participation & Age Guidelines
            </h3>
            <p className="text-xs text-[#5A5551] leading-relaxed">
              {data.participationGuidelines}
            </p>
          </div>

          <div className="pt-5 border-t border-[#F0EBE5]">
            <h3 className="text-sm font-black text-[#1F1F1F] mb-3">
              Participation, Safety & Trail Ethics
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {data.safetyRules.map((rule) => (
                <div key={rule.id} className="p-3 bg-[#FAF8F5] rounded-xl border border-[#EFEAE4]">
                  <span className="text-xs font-bold text-[#1F1F1F] block mb-0.5">{rule.title}</span>
                  <p className="text-[11px] text-[#6A6560] leading-relaxed">{rule.description}</p>
                </div>
              ))}
            </div>
            <div className="mt-4 rounded-2xl border border-[#FDBA74]/60 bg-gradient-to-r from-[#FFF7ED] via-[#FFFBEB] to-[#F2FAE9] px-5 py-4 text-center shadow-2xs">
              <div className="mx-auto mb-2 flex items-center justify-center gap-2">
                <span className="h-[2px] w-8 rounded-full bg-[#FF6600]/45" />
                <span className="h-1.5 w-1.5 rounded-full bg-[#7ABA42]" />
                <span className="h-[2px] w-8 rounded-full bg-[#7ABA42]/55" />
              </div>
              <p className="text-lg sm:text-2xl font-black tracking-wider uppercase leading-snug">
                <span className="block text-[#FF6600]">GOING TOGETHER,</span>
                <span className="block text-[#16A34A]">HELPING EACH OTHER</span>
              </p>
              <div className="mx-auto mt-2 flex items-center justify-center gap-2">
                <span className="h-[2px] w-8 rounded-full bg-[#7ABA42]/55" />
                <span className="h-1.5 w-1.5 rounded-full bg-[#FF6600]" />
                <span className="h-[2px] w-8 rounded-full bg-[#FF6600]/45" />
              </div>
            </div>
          </div>

          {/* Need Help WhatsApp footer */}
          <div className="p-4 bg-[#7ABA42]/10 border border-[#7ABA42]/30 rounded-2xl flex flex-col sm:flex-row items-center justify-between gap-3">
            <div>
              <span className="text-xs font-bold text-[#1F1F1F] flex items-center gap-1.5">
                <MessageCircle className="w-4 h-4 text-[#5B8F2D]" />
                Need help or custom coordination?
              </span>
              <p className="text-[11px] text-[#5A5551] mt-0.5">
                Direct WhatsApp assistance: {data.helpContacts.join('  •  ')}
              </p>
            </div>
            <a
              href={`https://wa.me/9779803568612?text=${encodeURIComponent(`Hi Walk Nepal Walk, I have a question regarding Hike #${data.hikeNumber} (${data.title})`)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3.5 py-1.5 bg-[#7ABA42] hover:bg-[#6CA838] text-white text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all cursor-pointer shadow-2xs"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>WhatsApp Support</span>
            </a>
          </div>
        </div>

        {/* Section 9: Trek-Specific Frequently Asked Questions (FAQ Preview) */}
        {data.faqs && data.faqs.length > 0 && (
          <div className="bg-white rounded-3xl p-6 sm:p-8 border border-[#EFEAE4] shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#F0EBE5]">
              <div className="flex items-center gap-2">
                <HelpCircle className="w-5 h-5 text-[#E08828]" />
                <h2 className="text-base sm:text-lg font-black text-[#1F1F1F]">
                  Trek-Specific Frequently Asked Questions (FAQ)
                </h2>
              </div>
              <span className="text-[10px] font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                Shared via FAQ Link Only
              </span>
            </div>

            <p className="text-xs text-[#5A5551] leading-relaxed">
              These questions and answers are specifically prepared for {data.title || `Hike #${data.hikeNumber}`}. Public users only see this section when accessing through the dedicated coordinator FAQ link.
            </p>

            <div className="space-y-3 pt-2">
              {data.faqs.map((faq, idx) => (
                <div key={faq.id || idx} className="p-4 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] space-y-1.5">
                  <div className="text-xs font-bold text-[#1F1F1F] flex items-start gap-2.5">
                    <span className="w-5 h-5 rounded-full bg-[#E08828]/15 text-[#C86B1A] flex items-center justify-center text-[10px] font-black shrink-0 mt-0.5">
                      Q
                    </span>
                    <span className="leading-snug">{faq.question}</span>
                  </div>
                  <div className="text-xs text-[#5A5551] leading-relaxed pl-7 whitespace-pre-line font-medium">
                    {faq.answer}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Lightbox Modal */}
      <ItineraryPhotoLightbox
        photos={getEventPhotos(data.coverImageUrl)}
        initialIndex={selectedLightboxIndex}
        onClose={() => setSelectedLightboxIndex(null)}
      />

      {/* Off-screen Fixed Desktop-Proportioned PDF Capture Template (matches Preview 1:1) */}
      {pdfRenderPhotos !== null && (
        <div
          ref={pdfContainerRef}
          aria-hidden="true"
          style={{ position: 'fixed', left: '-10000px', top: 0, width: '800px', zIndex: -1 }}
          className="bg-[#FDFBF9] text-[#1F1F1F] space-y-5 pointer-events-none"
        >
          {/* PDF Card 1A: Cover Photo */}
          {pdfRenderPhotos[0] && (
            <div data-pdf-card className="bg-neutral-900 rounded-3xl border border-[#EFEAE4] shadow-xs overflow-hidden flex items-center justify-center">
              <img
                src={pdfRenderPhotos[0].url}
                alt={data.title}
                className="w-full h-auto max-h-[420px] object-contain block"
              />
            </div>
          )}

          {/* PDF Card 1B: Photo Grid (capped at 8 photos to keep layout compact) */}
          {pdfRenderPhotos.length > 1 && (
            <div data-pdf-card className="bg-white rounded-3xl p-4 border border-[#EFEAE4] shadow-xs">
              <div className="grid grid-cols-4 gap-3">
                {pdfRenderPhotos.slice(0, 8).map((photo, idx) => (
                  <div key={idx} className="bg-[#FAF8F5] p-2 rounded-xl border border-[#E5E1DB] shadow-2xs space-y-1.5">
                    <div className="relative w-full aspect-4/3 rounded-lg overflow-hidden bg-neutral-900">
                      <img
                        src={photo.url}
                        alt={`Photo ${idx + 1}`}
                        className="w-full h-full object-cover"
                      />
                      {idx === 0 && (
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 bg-[#E08828] text-white text-[9px] font-bold rounded-md uppercase">
                          Cover
                        </span>
                      )}
                    </div>
                    {photo.caption && (
                      <p className="text-[11px] text-[#5A5551] font-medium px-0.5 leading-snug">
                        {photo.caption}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* PDF Card 1C: Title, Badges & Available Package Pricing */}
          <div data-pdf-card className="bg-white rounded-3xl p-7 border border-[#EFEAE4] shadow-xs">
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <span className="px-3 py-1 rounded-full text-xs font-black tracking-wide uppercase bg-[#E08828]/10 text-[#E08828] border border-[#E08828]/20">
                Hike #{data.hikeNumber || '---'}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-[#7ABA42]/10 text-[#5B8F2D] border border-[#7ABA42]/20">
                {data.category}
              </span>
              <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-neutral-100 text-[#5A5551]">
                <Calendar className="w-3 h-3 mr-1 text-[#8B8680]" />
                {data.hikeDate || 'Date to be announced'}
              </span>
            </div>

            <h1 className="text-3xl font-black text-[#1F1F1F] tracking-tight leading-tight mb-4 break-words">
              {data.title || 'Untitled Hike Itinerary'}
            </h1>

            <div className="mt-5 pt-5 border-t border-[#F0EBE5]">
              <span className="text-[11px] font-bold uppercase tracking-wider text-[#8B8680] block mb-2.5">
                Available Package Pricing
              </span>
              <div className="grid grid-cols-3 gap-3">
                {data.priceTiers && data.priceTiers.length > 0 ? (
                  data.priceTiers.map((tier, idx) => (
                    <div
                      key={tier.id || idx}
                      className="p-3.5 rounded-2xl bg-[#FAF8F5] border border-[#EFEAE4] flex flex-col justify-between min-w-0"
                    >
                      <span className="text-xs font-semibold text-[#5A5551] break-words">{tier.label}</span>
                      <div className="mt-2 flex flex-wrap items-baseline gap-1">
                        <span className="text-xl font-black text-[#1F1F1F]">
                          {data.currency} {Number(tier.price).toLocaleString()}
                        </span>
                        <span className="text-[10px] text-[#8B8680]">/ person</span>
                      </div>
                    </div>
                  ))
                ) : (
                  <div className="p-3 rounded-xl bg-[#FAF8F5] text-xs text-[#8B8680]">
                    No pricing tiers specified
                  </div>
                )}
              </div>

              {data.pricingNotes && (
                <p className="mt-3 text-xs text-[#8B8680] italic flex items-start gap-1.5 break-words">
                  <span className="shrink-0">ℹ️</span>
                  <span className="min-w-0 break-words">{data.pricingNotes}</span>
                </p>
              )}
            </div>
          </div>

          {/* PDF Card 2: Hike Overview & Metrics */}
          <div data-pdf-card className="bg-white rounded-3xl p-7 border border-[#EFEAE4] shadow-xs">
            <h2 className="text-lg font-black text-[#1F1F1F] mb-4 flex items-center gap-2">
              <Mountain className="w-5 h-5 text-[#7ABA42]" />
              <span>Hike Overview & Metrics</span>
            </h2>

            <div className="grid grid-cols-3 gap-3.5">
              <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] min-w-0">
                <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-[#E08828] shrink-0" /> Meeting Time
                </span>
                <p className="text-sm font-bold text-[#1F1F1F] mt-1 break-words">{data.overview.meetingTime || '---'}</p>
              </div>

              <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] min-w-0">
                <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-[#E08828] shrink-0" /> Meeting Point
                </span>
                {data.overview.meetingPointLink ? (
                  <a
                    href={data.overview.meetingPointLink}
                    className="text-sm font-bold text-[#E08828] underline mt-1 flex items-start gap-1 min-w-0"
                  >
                    <span className="min-w-0 break-words">{data.overview.meetingPoint || '---'}</span>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  </a>
                ) : (
                  <p className="text-sm font-bold text-[#1F1F1F] mt-1 break-words">{data.overview.meetingPoint || '---'}</p>
                )}
              </div>

              <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] min-w-0">
                <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-[#7ABA42] shrink-0" /> Duration
                </span>
                <p className="text-sm font-bold text-[#1F1F1F] mt-1 break-words">{data.overview.expectedDuration || '---'}</p>
              </div>

              <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] min-w-0">
                <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                  <Mountain className="w-3.5 h-3.5 text-[#7ABA42] shrink-0" /> Difficulty
                </span>
                <div className="mt-1">
                  <span
                    className={`inline-block px-2 py-0.5 rounded-md text-xs font-black uppercase tracking-wide border ${
                      (data.overview.difficulty || '').toLowerCase() === 'easy'
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                        : (data.overview.difficulty || '').toLowerCase() === 'moderate'
                        ? 'bg-yellow-100 text-yellow-800 border-yellow-200'
                        : (data.overview.difficulty || '').toLowerCase() === 'hard' ||
                          (data.overview.difficulty || '').toLowerCase() === 'difficult'
                        ? 'bg-orange-100 text-orange-800 border-orange-200'
                        : (data.overview.difficulty || '').toLowerCase() === 'extreme'
                        ? 'bg-red-100 text-red-800 border-red-200'
                        : 'bg-neutral-100 text-neutral-600 border-neutral-200'
                    }`}
                  >
                    {data.overview.difficulty || '---'}
                  </span>
                </div>
              </div>

              <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] min-w-0">
                <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                  <Layers className="w-3.5 h-3.5 text-[#E08828] shrink-0" /> Distance & Altitudes
                </span>
                <p className="text-sm font-bold text-[#1F1F1F] mt-1 break-words">{data.overview.approxDistance || '---'}</p>
                <p className="text-[11px] text-[#8B8680] mt-0.5 break-words">
                  {data.overview.elevationRange} • {data.overview.elevationGross}
                </p>
              </div>

              <div className="p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] min-w-0">
                <span className="text-[11px] text-[#8B8680] font-semibold flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-emerald-600 shrink-0" /> Ending Point
                </span>
                {data.overview.endingPointLink ? (
                  <a
                    href={data.overview.endingPointLink}
                    className="text-sm font-bold text-emerald-600 underline mt-1 flex items-start gap-1 min-w-0"
                  >
                    <span className="min-w-0 break-words">{data.overview.endingPoint || '---'}</span>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  </a>
                ) : (
                  <p className="text-sm font-bold text-[#1F1F1F] mt-1 break-words">{data.overview.endingPoint || '---'}</p>
                )}
              </div>

              <div className="p-3.5 bg-amber-50/40 rounded-2xl border border-amber-100 min-w-0">
                <span className="text-[11px] text-amber-800 font-semibold flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-amber-600 shrink-0" /> Team Leader
                </span>
                <p className="text-sm font-bold text-amber-950 mt-1 break-words">{data.teamLeader || '---'}</p>
              </div>

              <div className="p-3.5 bg-blue-50/40 rounded-2xl border border-blue-100 min-w-0">
                <span className="text-[11px] text-blue-800 font-semibold flex items-center gap-1">
                  <Layers className="w-3.5 h-3.5 text-blue-600 shrink-0" /> Max Capacity
                </span>
                <p className="text-sm font-bold text-blue-950 mt-1 break-words">
                  {data.maxCapacity ? `${data.maxCapacity} Trekkers` : '---'}
                </p>
              </div>
            </div>
          </div>

          {/* PDF Card 3: Quick Links */}
          {(data.whatsappLink || data.itineraryLink) && (
            <div data-pdf-card className="grid grid-cols-2 gap-3">
              {data.whatsappLink && (
                <a
                  href={data.whatsappLink}
                  className="flex items-center justify-center gap-2 p-3.5 bg-[#25D366]/10 text-[#128C7E] border border-[#25D366]/30 rounded-2xl font-bold text-xs shadow-2xs"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>Join WhatsApp Group</span>
                </a>
              )}
              {data.itineraryLink && (
                <a
                  href={data.itineraryLink}
                  className="flex items-center justify-center gap-2 p-3.5 bg-blue-50 text-blue-700 border border-blue-200 rounded-2xl font-bold text-xs shadow-2xs"
                >
                  <FileCheck2 className="w-4 h-4" />
                  <span>View Full Itinerary</span>
                </a>
              )}
            </div>
          )}

          {/* PDF Card 4: Cost Includes & Cost Excludes */}
          <div data-pdf-card className="grid grid-cols-2 gap-4">
            <div className="bg-white rounded-3xl p-6 border border-emerald-100 shadow-xs min-w-0">
              <h3 className="text-sm font-bold text-emerald-800 uppercase tracking-wider mb-4 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Cost Includes</span>
              </h3>
              {(() => {
                const tiersWithIncludes = (data.priceTiers || []).filter(
                  (t) => Array.isArray(t.includes) && t.includes.length > 0
                );
                if (tiersWithIncludes.length === 0) {
                  return (
                    <ul className="space-y-2.5">
                      {data.costIncludes.map((item, idx) => (
                        <li key={idx} className="flex items-start gap-2.5 text-xs text-[#3D3A37] leading-relaxed">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                          <span className="min-w-0 break-words">{item}</span>
                        </li>
                      ))}
                    </ul>
                  );
                }
                return (
                  <div className="space-y-4">
                    {tiersWithIncludes.map((tier, tIdx) => (
                      <div
                        key={tier.id || tIdx}
                        className="p-3.5 rounded-2xl bg-emerald-50/50 border border-emerald-100 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-emerald-100">
                          <span className="text-xs font-black text-emerald-950 min-w-0 break-words">{tier.label}</span>
                          <span className="text-[11px] font-bold text-emerald-700 shrink-0">
                            {data.currency} {Number(tier.price || 0).toLocaleString()}
                          </span>
                        </div>
                        <ul className="space-y-1.5">
                          {(tier.includes || []).map((item, idx) => (
                            <li key={idx} className="flex items-start gap-2 text-xs text-[#3D3A37] leading-relaxed">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                              <span className="min-w-0 break-words">{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                    {data.costIncludes && data.costIncludes.length > 0 && (
                      <div className="space-y-2 pt-1">
                        <span className="text-[11px] font-bold text-emerald-800 uppercase tracking-wider block">
                          General Inclusions
                        </span>
                        <ul className="space-y-2">
                          {data.costIncludes.map((item, idx) => (
                            <li key={idx} className="flex items-start gap-2.5 text-xs text-[#3D3A37] leading-relaxed">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 mt-1.5 shrink-0" />
                              <span className="min-w-0 break-words">{item}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="bg-white rounded-3xl p-6 border border-rose-100 shadow-xs min-w-0">
              <h3 className="text-sm font-bold text-rose-800 uppercase tracking-wider mb-4 flex items-center gap-2">
                <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
                <span>Cost Excludes</span>
              </h3>
              <ul className="space-y-2.5">
                {data.costExcludes.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2.5 text-xs text-[#3D3A37] leading-relaxed">
                    <span className="w-1.5 h-1.5 rounded-full bg-rose-400 mt-1.5 shrink-0" />
                    <span className="min-w-0 break-words">{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* PDF Card 5: Optional Add-Ons */}
          {data.addOns && data.addOns.length > 0 && (
            <div data-pdf-card className="bg-white rounded-3xl p-6 border border-[#EFEAE4] shadow-xs">
              <h3 className="text-sm font-bold text-[#1F1F1F] uppercase tracking-wider mb-3 flex items-center gap-2">
                <PlusCircle className="w-4 h-4 text-[#E08828] shrink-0" />
                <span>Optional Add-Ons & Room Customizations</span>
              </h3>
              <div className="grid grid-cols-2 gap-3 mb-3">
                {data.addOns.map((addon, idx) => (
                  <div
                    key={addon.id || idx}
                    className="p-3 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 min-w-0"
                  >
                    <span className="text-xs font-bold text-[#1F1F1F] min-w-0 break-words">{addon.name}</span>
                    <span className="text-xs font-black text-[#E08828] min-w-0 break-words">
                      {data.currency} {Number(addon.price).toLocaleString()}{' '}
                      <span className="text-[10px] font-normal text-[#8B8680]">{addon.unit}</span>
                    </span>
                  </div>
                ))}
              </div>
              {data.addOnsNotice && (
                <p className="text-[11px] text-[#8B8680] italic break-words">{data.addOnsNotice}</p>
              )}
            </div>
          )}

          {/* PDF Card 6: Itinerary Details & Schedule */}
          {data.itineraryDays && data.itineraryDays.length > 0 && (
            <div data-pdf-card className="bg-white rounded-3xl p-4 border border-[#EFEAE4] shadow-xs space-y-2">
              {data.itineraryDays.map((day, dayIdx) => {
                const isNight = day.type === 'night';
                return (
                  <div key={day.id || dayIdx} data-pdf-subblock className="p-3 space-y-4">
                    {dayIdx === 0 && (
                      <h2 className="text-lg font-black text-[#1F1F1F] flex items-center gap-2">
                        <Calendar className="w-5 h-5 text-[#E08828]" />
                        <span>Itinerary Details & Schedule</span>
                      </h2>
                    )}
                    <div
                      className={`border-l-2 pl-6 space-y-3 relative ${
                        isNight ? 'border-indigo-400/50' : 'border-[#E08828]/40'
                      }`}
                    >
                      <div
                        className={`absolute -left-[9px] top-0 w-4 h-4 rounded-full text-white flex items-center justify-center text-[9px] font-bold ${
                          isNight ? 'bg-indigo-700' : 'bg-[#E08828]'
                        }`}
                      >
                        {isNight ? 'N' : day.dayNumber}
                      </div>
                      <div>
                        <h3 className="text-sm font-black text-[#1F1F1F] break-words">
                          {isNight ? 'Night' : 'Day'} {day.dayNumber}: {day.title}
                        </h3>
                      </div>

                      <div className="space-y-2 mt-2">
                        {day.items.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-start gap-3 p-2.5 rounded-xl bg-[#FAF8F5] text-xs"
                          >
                            {item.time && (
                              <span className="font-bold text-[#E08828] shrink-0 w-24">
                                {item.time}
                              </span>
                            )}
                            <span className="text-[#3D3A37] leading-relaxed min-w-0 break-words">{item.activity}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* PDF Card 7: Booking Process & Policy Notes */}
          <div data-pdf-card className="bg-white rounded-3xl p-4 border border-[#EFEAE4] shadow-xs space-y-3">
            <div data-pdf-subblock className="p-3">
              <h2 className="text-lg font-black text-[#1F1F1F] mb-4 flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[#7ABA42] shrink-0" />
                <span>Booking Process & Policy Notes</span>
              </h2>

              <ol className="space-y-3">
                {data.bookingProcessSteps.map((step, idx) => (
                  <li key={idx} className="flex items-start gap-3 text-xs text-[#3D3A37]">
                    <span className="w-5 h-5 rounded-full bg-[#7ABA42]/15 text-[#5B8F2D] flex items-center justify-center text-[10px] font-bold shrink-0 mt-0.5">
                      {idx + 1}
                    </span>
                    <span className="leading-relaxed min-w-0 break-words">{step}</span>
                  </li>
                ))}
              </ol>

              {data.bookingNotes && data.bookingNotes.length > 0 && (
                <div className="mt-4 p-3.5 bg-amber-50/70 border border-amber-200/80 rounded-2xl space-y-1.5">
                  <span className="text-[11px] font-bold text-amber-900 uppercase tracking-wider block">
                    Important Booking Notes:
                  </span>
                  {data.bookingNotes.map((note, idx) => (
                    <p key={idx} className="text-xs text-amber-900/90 leading-relaxed break-words">
                      • {note}
                    </p>
                  ))}
                </div>
              )}
            </div>

            <div data-pdf-subblock className="p-3 space-y-5">
              {data.participationGuidelines && (
                <div className="pt-4 border-t border-[#F0EBE5]">
                  <h3 className="text-sm font-black text-[#1F1F1F] mb-2">
                    Participation & Age Guidelines
                  </h3>
                  <p className="text-xs text-[#5A5551] leading-relaxed break-words">
                    {data.participationGuidelines}
                  </p>
                </div>
              )}

              {data.safetyRules && data.safetyRules.length > 0 && (
                <div className="pt-4 border-t border-[#F0EBE5]">
                  <h3 className="text-sm font-black text-[#1F1F1F] mb-3">
                    Participation, Safety & Trail Ethics
                  </h3>
                  <div className="grid grid-cols-2 gap-3">
                    {data.safetyRules.map((rule) => (
                      <div key={rule.id} className="p-3 bg-[#FAF8F5] rounded-xl border border-[#EFEAE4] min-w-0">
                        <span className="text-xs font-bold text-[#1F1F1F] block mb-0.5 break-words">{rule.title}</span>
                        <p className="text-[11px] text-[#6A6560] leading-relaxed break-words">{rule.description}</p>
                      </div>
                    ))}
                  </div>
                  <div className="mt-4 rounded-2xl border border-[#FDBA74]/60 bg-gradient-to-r from-[#FFF7ED] via-[#FFFBEB] to-[#F2FAE9] px-5 py-4 text-center shadow-2xs">
                    <div className="mx-auto mb-2 flex items-center justify-center gap-2">
                      <span className="h-[2px] w-8 rounded-full bg-[#FF6600]/45" />
                      <span className="h-1.5 w-1.5 rounded-full bg-[#7ABA42]" />
                      <span className="h-[2px] w-8 rounded-full bg-[#7ABA42]/55" />
                    </div>
                    <p className="text-xl font-black tracking-wider uppercase leading-snug">
                      <span className="block text-[#FF6600]">GOING TOGETHER,</span>
                      <span className="block text-[#16A34A]">HELPING EACH OTHER</span>
                    </p>
                    <div className="mx-auto mt-2 flex items-center justify-center gap-2">
                      <span className="h-[2px] w-8 rounded-full bg-[#7ABA42]/55" />
                      <span className="h-1.5 w-1.5 rounded-full bg-[#FF6600]" />
                      <span className="h-[2px] w-8 rounded-full bg-[#FF6600]/45" />
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div
              data-pdf-subblock
              className="p-4 bg-[#7ABA42]/10 border border-[#7ABA42]/30 rounded-2xl flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <span className="text-xs font-bold text-[#1F1F1F] flex items-center gap-1.5">
                  <MessageCircle className="w-4 h-4 text-[#5B8F2D] shrink-0" />
                  <span>Need help or custom coordination?</span>
                </span>
                <p className="text-[11px] text-[#5A5551] mt-0.5 break-words">
                  Direct WhatsApp assistance: {data.helpContacts.join('  •  ')}
                </p>
              </div>
              <a
                href={`https://wa.me/9779803568612?text=${encodeURIComponent(
                  `Hi Walk Nepal Walk, I have a question regarding Hike #${data.hikeNumber} (${data.title})`
                )}`}
                className="px-3.5 py-1.5 bg-[#7ABA42] text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shrink-0 shadow-2xs"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                <span>WhatsApp Support</span>
              </a>
            </div>
          </div>

          {/* PDF Card 8: Trek-Specific FAQs */}
          {data.faqs && data.faqs.length > 0 && (
            <div data-pdf-card className="bg-white rounded-3xl p-4 border border-[#EFEAE4] shadow-xs space-y-1">
              {data.faqs.map((faq, idx) => (
                <div key={faq.id || idx} data-pdf-subblock className="p-3 space-y-3">
                  {idx === 0 && (
                    <div className="space-y-2 pb-1">
                      <div className="flex items-center justify-between gap-3 pb-3 border-b border-[#F0EBE5]">
                        <div className="flex items-center gap-2 min-w-0">
                          <HelpCircle className="w-5 h-5 text-[#E08828] shrink-0" />
                          <h2 className="text-lg font-black text-[#1F1F1F] break-words">
                            Trek-Specific Frequently Asked Questions (FAQ)
                          </h2>
                        </div>
                        <span className="text-[10px] font-bold px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 shrink-0">
                          Shared via FAQ Link Only
                        </span>
                      </div>
                      <p className="text-xs text-[#5A5551] leading-relaxed break-words">
                        These questions and answers are specifically prepared for {data.title || `Hike #${data.hikeNumber}`}. Public users only see this section when accessing through the dedicated coordinator FAQ link.
                      </p>
                    </div>
                  )}
                  <div className="p-4 bg-[#FAF8F5] rounded-2xl border border-[#EFEAE4] space-y-1.5">
                    <div className="text-xs font-bold text-[#1F1F1F] flex items-start gap-2.5">
                      <span className="w-5 h-5 rounded-full bg-[#E08828]/15 text-[#C86B1A] flex items-center justify-center text-[10px] font-black shrink-0 mt-0.5">
                        Q
                      </span>
                      <span className="leading-snug min-w-0 break-words">{faq.question}</span>
                    </div>
                    <div className="text-xs text-[#5A5551] leading-relaxed pl-7 whitespace-pre-line font-medium break-words">
                      {faq.answer}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
