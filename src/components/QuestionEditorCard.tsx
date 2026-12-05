import React, { useState } from 'react';
import { Check, Save, X, AlertCircle, Plus, Trash2 } from 'lucide-react';
import {
  Question,
  QuestionInteractionMode,
  VIETNAMESE_QUESTION_FORMATS,
  VietnameseQuestionFormatId,
  getVietnameseQuestionFormatMeta,
} from '../types';
import {
  OPTION_KEYS,
  OptionKey,
  normalizeOptionKey,
  normalizeQuestion,
  getEffectiveQuestionType,
} from '../utils/questionOptions';

interface QuestionEditorCardProps {
  question: Question;
  index: number;
  accent?: 'emerald' | 'rose';
  onSave: (updated: Question) => void;
  onCancel: () => void;
}

export const QuestionEditorCard: React.FC<QuestionEditorCardProps> = ({
  question,
  index,
  accent = 'emerald',
  onSave,
  onCancel,
}) => {
  const normalized = normalizeQuestion(question);
  const rawOpts = (normalized.options || {}) as Partial<Record<OptionKey, string>>;
  const initialMode = getEffectiveQuestionType(normalized);

  const [questionFormat, setQuestionFormat] = useState<VietnameseQuestionFormatId | ''>(
    normalized.questionFormat || (initialMode === 'single_choice' ? 'single_choice' : '')
  );
  const [questionType, setQuestionType] = useState<QuestionInteractionMode>(initialMode);
  const [sectionTitle, setSectionTitle] = useState<string>(normalized.sectionTitle || '');
  const [questionText, setQuestionText] = useState<string>(normalized.question || '');
  const [options, setOptions] = useState<Record<OptionKey, string>>({
    A: rawOpts.A ?? '',
    B: rawOpts.B ?? '',
    C: rawOpts.C ?? '',
    D: rawOpts.D ?? '',
  });
  const [correctAnswer, setCorrectAnswer] = useState<OptionKey>(
    normalizeOptionKey(normalized.correctAnswer)
  );
  const [correctAnswers, setCorrectAnswers] = useState<OptionKey[]>(
    normalized.correctAnswers && normalized.correctAnswers.length > 0
      ? normalized.correctAnswers
      : [normalizeOptionKey(normalized.correctAnswer)]
  );
  const [acceptedAnswersText, setAcceptedAnswersText] = useState<string>(
    (normalized.acceptedAnswers || []).join('\n')
  );
  const [matchingPairs, setMatchingPairs] = useState<{ left: string; right: string }[]>(
    normalized.matchingPairs && normalized.matchingPairs.length >= 2
      ? normalized.matchingPairs
      : [
          { left: '', right: '' },
          { left: '', right: '' },
          { left: '', right: '' },
        ]
  );
  const [categories, setCategories] = useState<{ name: string; itemsText: string }[]>(
    normalized.categories && normalized.categories.length >= 2
      ? normalized.categories.map((c) => ({ name: c.name, itemsText: c.items.join(', ') }))
      : [
          { name: 'Nhóm 1', itemsText: '' },
          { name: 'Nhóm 2', itemsText: '' },
        ]
  );
  const [orderedItemsText, setOrderedItemsText] = useState<string>(
    (normalized.orderedItems || []).join('\n')
  );
  const [imagePrompt, setImagePrompt] = useState<string>(normalized.imagePrompt || '');
  const [explanation, setExplanation] = useState<string>(normalized.explanation || '');
  const [error, setError] = useState<string | null>(null);

  const isRose = accent === 'rose';
  const formatMeta = getVietnameseQuestionFormatMeta(questionFormat);

  const handleFormatSelect = (newFmt: string) => {
    if (!newFmt) {
      setQuestionFormat('');
      return;
    }
    const fmtId = newFmt as VietnameseQuestionFormatId;
    setQuestionFormat(fmtId);
    const meta = getVietnameseQuestionFormatMeta(fmtId);
    if (meta) {
      setQuestionType(meta.interactionMode);
    }
    if (error) setError(null);
  };

  const handleOptionChange = (key: OptionKey, val: string) => {
    setOptions((prev) => ({ ...prev, [key]: val }));
    if (error) setError(null);
  };

  const toggleMultiCorrect = (key: OptionKey) => {
    setCorrectAnswers((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
    if (error) setError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedQuestion = questionText.trim();
    if (!trimmedQuestion) {
      setError('Vui lòng nhập nội dung câu hỏi.');
      return;
    }

    const prevImagePrompt = (normalized.imagePrompt || '').trim();
    const nextImagePrompt = formatMeta?.needsImage ? imagePrompt.trim() : prevImagePrompt;

    const updatedQuestion: Question = {
      ...normalized,
      questionType,
      question: trimmedQuestion,
      options: { A: '', B: '', C: '', D: '' },
      correctAnswer: 'A',
      explanation: explanation.trim(),
      imagePrompt: nextImagePrompt,
    };

    if (nextImagePrompt !== prevImagePrompt) {
      delete updatedQuestion.image;
    }

    if (questionFormat) {
      updatedQuestion.questionFormat = questionFormat;
    } else {
      delete updatedQuestion.questionFormat;
    }

    // Clear unrelated interactive fields first
    delete updatedQuestion.correctAnswers;
    delete updatedQuestion.acceptedAnswers;
    delete updatedQuestion.matchingPairs;
    delete updatedQuestion.categories;
    delete updatedQuestion.orderedItems;

    if (questionType === 'single_choice' || questionType === 'multiple_choice') {
      const optA = options.A.trim();
      const optB = options.B.trim();
      const optC = options.C.trim();
      const optD = options.D.trim();
      if (!optA || !optB) {
        setError('Câu hỏi trắc nghiệm cần có ít nhất 2 đáp án A và B.');
        return;
      }
      const builtOptions: Record<string, string> = { A: optA, B: optB };
      if (optC) builtOptions.C = optC;
      if (optD) builtOptions.D = optD;
      updatedQuestion.options = builtOptions as Question['options'];

      if (questionType === 'single_choice') {
        if (!builtOptions[correctAnswer]) {
          setError(`Đáp án đúng đang chọn là ${correctAnswer} nhưng nội dung đáp án ${correctAnswer} đang trống.`);
          return;
        }
        updatedQuestion.correctAnswer = correctAnswer;
      } else {
        const validPicked = correctAnswers.filter((k) => Boolean(builtOptions[k]));
        if (validPicked.length === 0) {
          setError('Vui lòng chọn ít nhất 1 đáp án đúng cho câu trắc nghiệm nhiều lựa chọn.');
          return;
        }
        updatedQuestion.correctAnswers = validPicked;
        updatedQuestion.correctAnswer = validPicked[0];
      }
    } else if (questionType === 'fill_blank') {
      const parsedAnswers = acceptedAnswersText
        .split(/\n|;/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (parsedAnswers.length === 0) {
        setError('Vui lòng nhập ít nhất 1 đáp án đúng cho câu điền khuyết.');
        return;
      }
      updatedQuestion.acceptedAnswers = parsedAnswers;
      updatedQuestion.options = { A: parsedAnswers[0], B: '', C: '', D: '' };
      updatedQuestion.correctAnswer = 'A';
    } else if (questionType === 'matching') {
      const cleanPairs = matchingPairs
        .map((p) => ({ left: p.left.trim(), right: p.right.trim() }))
        .filter((p) => p.left && p.right);
      if (cleanPairs.length < 2) {
        setError('Câu ghép nối cần ít nhất 2 cặp đầy đủ ở Cột A và Cột B.');
        return;
      }
      updatedQuestion.matchingPairs = cleanPairs;
    } else if (questionType === 'categorize') {
      const cleanCats = categories
        .map((c) => ({
          name: c.name.trim(),
          items: c.itemsText
            .split(/,|;|\n/)
            .map((x) => x.trim())
            .filter(Boolean),
        }))
        .filter((c) => c.name && c.items.length > 0);
      if (cleanCats.length < 2) {
        setError('Câu phân loại cần ít nhất 2 nhóm và mỗi nhóm có ít nhất 1 từ.');
        return;
      }
      updatedQuestion.categories = cleanCats;
    } else if (questionType === 'ordering') {
      const cleanOrder = orderedItemsText
        .split(/\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (cleanOrder.length < 2) {
        setError('Câu sắp xếp cần ít nhất 2 mục (mỗi dòng 1 chữ cái / từ / câu theo đúng thứ tự đáp án).');
        return;
      }
      updatedQuestion.orderedItems = cleanOrder;
    }

    const trimmedSection = sectionTitle.trim();
    if (trimmedSection) {
      updatedQuestion.sectionTitle = trimmedSection;
    } else {
      delete updatedQuestion.sectionTitle;
    }

    onSave(normalizeQuestion(updatedQuestion));
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={`p-4 sm:p-5 bg-white rounded-2xl border-2 shadow-md space-y-4 ${
        isRose ? 'border-rose-300 ring-2 ring-rose-100' : 'border-emerald-300 ring-2 ring-emerald-100'
      }`}
    >
      <div className="flex items-center justify-between gap-2 pb-2 border-b border-stone-100">
        <span
          className={`text-xs font-extrabold uppercase tracking-wider px-2.5 py-1 rounded-lg ${
            isRose ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-700'
          }`}
        >
          Chỉnh sửa Câu {index + 1}
        </span>
        <button
          type="button"
          onClick={onCancel}
          className="p-1.5 text-stone-400 hover:text-stone-700 hover:bg-stone-100 rounded-lg transition-colors cursor-pointer"
          title="Đóng chỉnh sửa"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-semibold">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Dạng câu hỏi
          </label>
          <select
            value={questionFormat}
            onChange={(e) => handleFormatSelect(e.target.value)}
            className="w-full px-3 py-2 text-xs font-bold text-stone-800 bg-stone-50 border border-stone-200 rounded-xl outline-none focus:bg-white focus:border-indigo-400"
          >
            {VIETNAMESE_QUESTION_FORMATS.map((fmt) => (
              <option key={fmt.id} value={fmt.id}>
                {fmt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Tên phần / mục (tùy chọn)
          </label>
          <input
            type="text"
            value={sectionTitle}
            onChange={(e) => setSectionTitle(e.target.value)}
            placeholder="Ví dụ: Phần I. Trắc nghiệm, Vòng thi Hương..."
            className="w-full px-3.5 py-2 text-xs font-semibold text-stone-800 bg-stone-50 border border-stone-200 rounded-xl outline-none focus:bg-white focus:border-indigo-400 transition-all"
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-500">
          Nội dung câu hỏi <span className="text-rose-500">*</span>
        </label>
        <textarea
          rows={3}
          value={questionText}
          onChange={(e) => {
            setQuestionText(e.target.value);
            if (error) setError(null);
          }}
          placeholder="Nhập nội dung câu hỏi..."
          className="w-full px-3.5 py-2.5 text-sm font-medium text-stone-900 bg-stone-50 border border-stone-200 rounded-xl outline-none focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100 transition-all resize-y"
        />
      </div>

      {formatMeta?.needsImage && (
        <div className="space-y-1.5">
          <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Mô tả hình ảnh minh họa (AI tự vẽ hình)
          </label>
          <input
            type="text"
            value={imagePrompt}
            onChange={(e) => setImagePrompt(e.target.value)}
            placeholder="Ví dụ: Bức tranh minh họa một chú trâu đang cày trên cánh đồng lúa vàng..."
            className="w-full px-3.5 py-2 text-xs font-medium text-stone-800 bg-amber-50/50 border border-amber-200 rounded-xl outline-none focus:bg-white focus:border-amber-400"
          />
        </div>
      )}

      {/* Mode-specific Answer Editor */}
      {(questionType === 'single_choice' || questionType === 'multiple_choice') && (
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <label className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
              {questionType === 'multiple_choice'
                ? 'Các đáp án & chọn TẤT CẢ đáp án đúng *'
                : 'Các đáp án & chọn 1 đáp án đúng *'}
            </label>
            <span className="text-[11px] font-semibold text-stone-400">
              Bấm vào chữ cái để bật/tắt đáp án đúng
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {OPTION_KEYS.map((key) => {
              const isSelectedCorrect =
                questionType === 'multiple_choice'
                  ? correctAnswers.includes(key)
                  : correctAnswer === key;
              const isRequired = key === 'A' || key === 'B';
              return (
                <div
                  key={key}
                  className={`flex items-center gap-2 p-2 rounded-xl border transition-all ${
                    isSelectedCorrect
                      ? 'bg-emerald-50/90 border-emerald-400 shadow-xs'
                      : 'bg-stone-50 border-stone-200'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (questionType === 'multiple_choice') {
                        toggleMultiCorrect(key);
                      } else {
                        setCorrectAnswer(key);
                        if (error) setError(null);
                      }
                    }}
                    title={`Chọn đáp án ${key} là đáp án đúng`}
                    className={`w-9 h-9 shrink-0 rounded-lg font-extrabold text-sm flex items-center justify-center transition-all cursor-pointer ${
                      isSelectedCorrect
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'bg-white text-stone-600 border border-stone-200 hover:border-emerald-400 hover:text-emerald-700'
                    }`}
                  >
                    <span translate="no" aria-label={key} className={`notranslate option-letter-${key}`} />
                  </button>
                  <input
                    type="text"
                    value={options[key]}
                    onChange={(e) => handleOptionChange(key, e.target.value)}
                    placeholder={isRequired ? `Nhập đáp án ${key}...` : `Đáp án ${key} (tùy chọn)`}
                    className="flex-1 min-w-0 px-2.5 py-2 text-xs sm:text-sm font-medium text-stone-900 bg-white border border-stone-200/80 rounded-lg outline-none focus:border-emerald-500 transition-all"
                  />
                  {isSelectedCorrect && (
                    <span className="shrink-0 text-emerald-700 pr-1 flex items-center" title="Đáp án đúng">
                      <Check className="w-4 h-4" />
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {questionType === 'fill_blank' && (
        <div className="space-y-1.5">
          <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Đáp án đúng được chấp nhận (mỗi dòng 1 phương án nếu có nhiều cách viết) <span className="text-rose-500">*</span>
          </label>
          <textarea
            rows={2}
            value={acceptedAnswersText}
            onChange={(e) => {
              setAcceptedAnswersText(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Ví dụ:&#10;chăm chỉ"
            className="w-full px-3.5 py-2 text-sm font-bold text-emerald-800 bg-emerald-50/50 border border-emerald-300 rounded-xl outline-none focus:bg-white focus:border-emerald-500"
          />
        </div>
      )}

      {questionType === 'matching' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
              Các cặp ghép nối tương ứng (Cột A ↔ Cột B) <span className="text-rose-500">*</span>
            </label>
            <button
              type="button"
              onClick={() => setMatchingPairs((prev) => [...prev, { left: '', right: '' }])}
              className="text-xs font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Thêm cặp
            </button>
          </div>
          <div className="space-y-2">
            {matchingPairs.map((pair, pIdx) => (
              <div key={pIdx} className="flex items-center gap-2">
                <input
                  type="text"
                  value={pair.left}
                  onChange={(e) =>
                    setMatchingPairs((prev) =>
                      prev.map((item, idx) => (idx === pIdx ? { ...item, left: e.target.value } : item))
                    )
                  }
                  placeholder={`Cột A #${pIdx + 1}`}
                  className="flex-1 px-3 py-2 text-xs sm:text-sm font-medium bg-stone-50 border border-stone-200 rounded-xl outline-none focus:bg-white focus:border-indigo-400"
                />
                <span className="text-stone-400 font-bold text-xs">↔</span>
                <input
                  type="text"
                  value={pair.right}
                  onChange={(e) =>
                    setMatchingPairs((prev) =>
                      prev.map((item, idx) => (idx === pIdx ? { ...item, right: e.target.value } : item))
                    )
                  }
                  placeholder={`Cột B #${pIdx + 1}`}
                  className="flex-1 px-3 py-2 text-xs sm:text-sm font-medium bg-stone-50 border border-stone-200 rounded-xl outline-none focus:bg-white focus:border-indigo-400"
                />
                {matchingPairs.length > 2 && (
                  <button
                    type="button"
                    onClick={() => setMatchingPairs((prev) => prev.filter((_, idx) => idx !== pIdx))}
                    className="p-2 text-stone-400 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {questionType === 'categorize' && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
              Các nhóm phân loại (ngăn cách các từ trong nhóm bằng dấu phẩy) <span className="text-rose-500">*</span>
            </label>
            <button
              type="button"
              onClick={() =>
                setCategories((prev) => [...prev, { name: `Nhóm ${prev.length + 1}`, itemsText: '' }])
              }
              className="text-xs font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Thêm nhóm
            </button>
          </div>
          <div className="space-y-2.5">
            {categories.map((cat, cIdx) => (
              <div key={cIdx} className="p-3 rounded-xl bg-stone-50 border border-stone-200 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={cat.name}
                    onChange={(e) =>
                      setCategories((prev) =>
                        prev.map((item, idx) => (idx === cIdx ? { ...item, name: e.target.value } : item))
                      )
                    }
                    placeholder={`Tên nhóm ${cIdx + 1} (vd: Danh từ)`}
                    className="flex-1 px-3 py-1.5 text-xs font-bold bg-white border border-stone-200 rounded-lg outline-none focus:border-indigo-400"
                  />
                  {categories.length > 2 && (
                    <button
                      type="button"
                      onClick={() => setCategories((prev) => prev.filter((_, idx) => idx !== cIdx))}
                      className="p-1.5 text-stone-400 hover:text-rose-600 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={cat.itemsText}
                  onChange={(e) =>
                    setCategories((prev) =>
                      prev.map((item, idx) =>
                        idx === cIdx ? { ...item, itemsText: e.target.value } : item
                      )
                    )
                  }
                  placeholder="Các từ thuộc nhóm này, cách nhau bằng dấu phẩy (vd: bàn ghế, học sinh, quyển sách)"
                  className="w-full px-3 py-1.5 text-xs font-medium bg-white border border-stone-200 rounded-lg outline-none focus:border-indigo-400"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {questionType === 'ordering' && (
        <div className="space-y-1.5">
          <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Các phần tử theo ĐÚNG THỨ TỰ đáp án (mỗi dòng 1 chữ cái / từ / câu) <span className="text-rose-500">*</span>
          </label>
          <textarea
            rows={4}
            value={orderedItemsText}
            onChange={(e) => {
              setOrderedItemsText(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Mỗi dòng một mục theo đúng thứ tự, ví dụ:&#10;Em&#10;rất&#10;thích&#10;học&#10;Tiếng Việt."
            className="w-full px-3.5 py-2 text-xs sm:text-sm font-medium text-stone-900 bg-sky-50/50 border border-sky-200 rounded-xl outline-none focus:bg-white focus:border-sky-500"
          />
        </div>
      )}

      <div className="space-y-1.5">
        <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-500">
          Giải thích đáp án (tùy chọn)
        </label>
        <textarea
          rows={2}
          value={explanation}
          onChange={(e) => setExplanation(e.target.value)}
          placeholder="Nhập lời giải thích ngắn gọn cho học sinh..."
          className="w-full px-3.5 py-2 text-xs sm:text-sm font-medium text-stone-800 bg-stone-50 border border-stone-200 rounded-xl outline-none focus:bg-white focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 transition-all resize-y"
        />
      </div>

      <div className="flex items-center justify-end gap-2 pt-2 border-t border-stone-100">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 rounded-xl text-xs font-bold text-stone-600 bg-stone-100 hover:bg-stone-200 transition-colors cursor-pointer"
        >
          Hủy
        </button>
        <button
          type="submit"
          className={`px-4 py-2 rounded-xl text-xs font-bold text-white transition-all flex items-center gap-1.5 shadow-sm cursor-pointer ${
            isRose
              ? 'bg-rose-600 hover:bg-rose-700'
              : 'bg-emerald-600 hover:bg-emerald-700'
          }`}
        >
          <Save className="w-3.5 h-3.5" />
          Lưu câu hỏi
        </button>
      </div>
    </form>
  );
};
