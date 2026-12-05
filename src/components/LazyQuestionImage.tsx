import React, { useState, useEffect, useRef } from 'react';
import { generateQuestionSvgDetailed } from '../services/gemini';
import { Loader2, Image as ImageIcon, RefreshCw } from 'lucide-react';

interface LazyQuestionImageProps {
  imagePrompt?: string;
  questionText: string;
  initialImage?: string;
  onImageLoaded?: (imageUrl: string) => void;
}

export const LazyQuestionImage: React.FC<LazyQuestionImageProps> = ({
  imagePrompt,
  questionText,
  initialImage,
  onImageLoaded
}) => {
  const [image, setImage] = useState<string | undefined>(initialImage);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isVisible, setIsVisible] = useState<boolean>(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onImageLoadedRef = useRef(onImageLoaded);
  onImageLoadedRef.current = onImageLoaded;

  const hasPrompt = Boolean(imagePrompt && imagePrompt.trim().length > 10);

  // Reset state cleanly whenever switching to a different question or receiving a pre-rendered image
  useEffect(() => {
    setImage(initialImage);
    setErrorMessage(null);
    setLoading(false);
    setIsVisible(false);
  }, [initialImage, imagePrompt, questionText]);

  // Only start lazy fallback generation for legacy exams that lack a pre-rendered image
  useEffect(() => {
    if (image || !hasPrompt) return;
    if (typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      return;
    }
    const el = containerRef.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [image, hasPrompt]);

  useEffect(() => {
    if (image || !hasPrompt || !isVisible || !imagePrompt) return;

    let isMounted = true;
    const fetchSvg = async () => {
      setLoading(true);
      setErrorMessage(null);
      try {
        const result = await generateQuestionSvgDetailed(imagePrompt, questionText);
        if (!isMounted) return;
        if (result.svgUrl) {
          setImage(result.svgUrl);
          onImageLoadedRef.current?.(result.svgUrl);
        } else {
          setErrorMessage(
            result.error || 'Chưa tải được hình minh họa lúc này.'
          );
        }
      } catch {
        if (isMounted) setErrorMessage('Chưa tải được hình minh họa lúc này.');
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchSvg();

    return () => {
      isMounted = false;
    };
  }, [imagePrompt, questionText, image, hasPrompt, isVisible]);

  const handleRetry = async () => {
    if (!imagePrompt) return;
    setLoading(true);
    setErrorMessage(null);
    try {
      const result = await generateQuestionSvgDetailed(imagePrompt, questionText, {
        bypassCooldown: true,
      });
      if (result.svgUrl) {
        setImage(result.svgUrl);
        onImageLoadedRef.current?.(result.svgUrl);
      } else {
        setErrorMessage(result.error || 'Chưa tải được hình minh họa lúc này.');
      }
    } catch {
      setErrorMessage('Chưa tải được hình minh họa lúc này.');
    } finally {
      setLoading(false);
    }
  };

  // Immediate zero-wait display whenever the illustration is already embedded on the question
  const resolvedImage = initialImage || image;
  if (resolvedImage) {
    return (
      <div
        ref={containerRef}
        className="mt-3 border border-stone-200 rounded-2xl overflow-hidden bg-white w-fit max-w-full shadow-sm p-2"
      >
        <img
          src={resolvedImage}
          alt="Hình minh họa câu hỏi"
          className="max-h-64 w-auto object-contain rounded-xl"
          referrerPolicy="no-referrer"
        />
      </div>
    );
  }

  if (!hasPrompt) return null;

  if (loading) {
    return (
      <div
        ref={containerRef}
        className="mt-2 p-4 border border-stone-100 rounded-xl bg-stone-50 flex items-center gap-3 w-fit max-w-full"
      >
        <Loader2 className="w-5 h-5 text-emerald-500 animate-spin shrink-0" />
        <span className="text-xs text-stone-500 font-medium font-sans">
          Đang vẽ hình minh họa sinh động...
        </span>
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div
        ref={containerRef}
        className="mt-2 p-3 border border-amber-200 rounded-xl bg-amber-50/70 flex items-center gap-2.5 w-fit max-w-full flex-wrap"
      >
        <ImageIcon className="w-4 h-4 text-amber-500 shrink-0" />
        <span className="text-xs text-amber-800 font-sans">{errorMessage}</span>
        <button
          type="button"
          onClick={handleRetry}
          className="text-xs text-emerald-700 hover:text-emerald-800 font-bold flex items-center gap-1 ml-1 font-sans cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" /> Thử lại
        </button>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="mt-2 p-3 border border-stone-100 rounded-xl bg-stone-50/60 flex items-center gap-2 w-fit max-w-full"
    >
      <ImageIcon className="w-4 h-4 text-stone-400 shrink-0" />
      <span className="text-xs text-stone-400 font-sans">Đang chuẩn bị hình minh họa...</span>
    </div>
  );
};
