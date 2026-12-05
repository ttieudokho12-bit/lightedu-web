import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Check, Layers } from 'lucide-react';
import {
  VIETNAMESE_QUESTION_FORMATS,
  VietnameseQuestionFormatId,
  VietnameseQuestionFormatMeta,
} from '../types';

interface VietnameseFormatSelectorProps {
  selectedFormats: VietnameseQuestionFormatId[];
  onChange: (next: VietnameseQuestionFormatId[]) => void;
  accent?: 'emerald' | 'rose';
  defaultExpanded?: boolean;
  title?: string;
}

const CATEGORIES: VietnameseQuestionFormatMeta['category'][] = [
  'Trắc nghiệm',
  'Điền khuyết & Chính tả',
  'Ghép nối & Phân loại',
  'Sắp xếp',
  'Hình ảnh & Tư duy',
  'Đọc hiểu & Giao tiếp',
];

export const VietnameseFormatSelector: React.FC<VietnameseFormatSelectorProps> = ({
  selectedFormats,
  onChange,
  accent = 'emerald',
  defaultExpanded = false,
  title,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const isRose = accent === 'rose';

  const toggleFormat = (id: VietnameseQuestionFormatId) => {
    if (selectedFormats.includes(id)) {
      onChange(selectedFormats.filter((x) => x !== id));
    } else {
      onChange([...selectedFormats, id]);
    }
  };

  const selectAll = () => {
    onChange(VIETNAMESE_QUESTION_FORMATS.map((f) => f.id));
  };

  const clearAll = () => {
    onChange([]);
  };

  return (
    <div
      className={`rounded-2xl border transition-all ${
        isRose
          ? 'bg-rose-50/40 border-rose-200/80'
          : 'bg-emerald-50/40 border-emerald-200/80'
      }`}
    >
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <div
            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
              isRose ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
            }`}
          >
            <Layers className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs sm:text-sm font-extrabold text-stone-900">
                {title || 'Chọn dạng câu hỏi Tiếng Việt / Trạng Nguyên (20 dạng)'}
              </span>
              <span
                className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${
                  selectedFormats.length > 0
                    ? isRose
                      ? 'bg-rose-600 text-white'
                      : 'bg-emerald-600 text-white'
                    : 'bg-white text-stone-600 border border-stone-200'
                }`}
              >
                {selectedFormats.length > 0
                  ? `Đã chọn ${selectedFormats.length}/20 dạng`
                  : 'Tự động kết hợp đa dạng'}
              </span>
            </div>
            <p className="text-[11px] text-stone-500 font-medium mt-0.5 truncate">
              {selectedFormats.length > 0
                ? VIETNAMESE_QUESTION_FORMATS.filter((f) => selectedFormats.includes(f.id))
                    .slice(0, 3)
                    .map((f) => f.shortLabel)
                    .join(', ') + (selectedFormats.length > 3 ? ` +${selectedFormats.length - 3} dạng khác` : '')
                : 'Trắc nghiệm 1/nhiều đáp án, điền khuyết, ghép nối, kéo thả phân loại, sắp xếp, hình ảnh, đố chữ, đọc hiểu...'}
            </p>
          </div>
        </div>
        <span className="text-stone-500 shrink-0">
          {expanded ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
        </span>
      </button>

      {expanded && (
        <div className="px-4 pb-4 pt-2 border-t border-stone-200/60 space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="text-[11px] font-semibold text-stone-500">
              Bấm chọn các dạng muốn xuất hiện trong đề (bỏ chọn hết để hệ thống tự trộn đa dạng):
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={selectAll}
                className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-white border border-stone-200 text-stone-700 hover:bg-stone-100 cursor-pointer"
              >
                Chọn cả 20 dạng
              </button>
              {selectedFormats.length > 0 && (
                <button
                  type="button"
                  onClick={clearAll}
                  className="text-[11px] font-bold px-2.5 py-1 rounded-lg bg-white border border-stone-200 text-rose-600 hover:bg-rose-50 cursor-pointer"
                >
                  Đặt lại tự động
                </button>
              )}
            </div>
          </div>

          <div className="space-y-3">
            {CATEGORIES.map((category) => {
              const items = VIETNAMESE_QUESTION_FORMATS.filter((f) => f.category === category);
              return (
                <div key={category} className="space-y-1.5">
                  <div className="text-[11px] font-extrabold uppercase tracking-wider text-stone-500">
                    {category}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {items.map((fmt) => {
                      const checked = selectedFormats.includes(fmt.id);
                      return (
                        <button
                          key={fmt.id}
                          type="button"
                          onClick={() => toggleFormat(fmt.id)}
                          className={`px-3 py-2 rounded-xl border text-left text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer ${
                            checked
                              ? isRose
                                ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
                                : 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                              : 'bg-white text-stone-700 border-stone-200 hover:border-stone-300 hover:bg-stone-50'
                          }`}
                        >
                          <span
                            className={`w-4 h-4 rounded flex items-center justify-center shrink-0 border ${
                              checked
                                ? 'bg-white/20 border-white/40 text-white'
                                : 'bg-stone-50 border-stone-300 text-transparent'
                            }`}
                          >
                            <Check className="w-3 h-3" />
                          </span>
                          <span className="leading-snug flex-1">{fmt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
