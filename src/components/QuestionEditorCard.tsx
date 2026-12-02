import React, { useState } from 'react';
import { Check, Save, X, AlertCircle } from 'lucide-react';
import { Question } from '../types';
import { OPTION_KEYS, OptionKey, normalizeOptionKey, normalizeQuestion } from '../utils/questionOptions';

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
  const [explanation, setExplanation] = useState<string>(normalized.explanation || '');
  const [error, setError] = useState<string | null>(null);

  const isRose = accent === 'rose';

  const handleOptionChange = (key: OptionKey, val: string) => {
    setOptions((prev) => ({ ...prev, [key]: val }));
    if (error) setError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedQuestion = questionText.trim();
    if (!trimmedQuestion) {
      setError('Vui lòng nhập nội dung câu hỏi.');
      return;
    }

    const optA = options.A.trim();
    const optB = options.B.trim();
    const optC = options.C.trim();
    const optD = options.D.trim();

    if (!optA || !optB) {
      setError('Câu hỏi cần có ít nhất 2 đáp án A và B.');
      return;
    }

    const builtOptions: Record<string, string> = { A: optA, B: optB };
    if (optC) builtOptions.C = optC;
    if (optD) builtOptions.D = optD;

    if (!builtOptions[correctAnswer]) {
      setError(`Đáp án đúng đang chọn là ${correctAnswer} nhưng nội dung đáp án ${correctAnswer} đang trống.`);
      return;
    }

    const updatedQuestion: Question = {
      ...normalized,
      question: trimmedQuestion,
      options: builtOptions as Question['options'],
      correctAnswer,
      explanation: explanation.trim(),
    };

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

      <div className="space-y-1.5">
        <label className="block text-[11px] font-bold uppercase tracking-wider text-stone-500">
          Tên phần / mục (tùy chọn)
        </label>
        <input
          type="text"
          value={sectionTitle}
          onChange={(e) => setSectionTitle(e.target.value)}
          placeholder="Ví dụ: Phần I. Trắc nghiệm, Vòng thi Hương..."
          className="w-full px-3.5 py-2 text-xs font-semibold text-stone-800 bg-stone-50 border border-stone-200 rounded-xl outline-none focus:bg-white focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 transition-all"
        />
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

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <label className="text-[11px] font-bold uppercase tracking-wider text-stone-500">
            Các đáp án & chọn đáp án đúng <span className="text-rose-500">*</span>
          </label>
          <span className="text-[11px] font-semibold text-stone-400">
            Bấm vào chữ cái để chọn làm đáp án đúng
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {OPTION_KEYS.map((key) => {
            const isSelectedCorrect = correctAnswer === key;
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
                    setCorrectAnswer(key);
                    if (error) setError(null);
                  }}
                  title={`Chọn đáp án ${key} là đáp án đúng`}
                  className={`w-9 h-9 shrink-0 rounded-lg font-extrabold text-sm flex items-center justify-center transition-all cursor-pointer ${
                    isSelectedCorrect
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-white text-stone-600 border border-stone-200 hover:border-emerald-400 hover:text-emerald-700'
                  }`}
                >
                  <span
                    translate="no"
                    aria-label={key}
                    className={`notranslate option-letter-${key}`}
                  />
                </button>
                <input
                  type="text"
                  value={options[key]}
                  onChange={(e) => handleOptionChange(key, e.target.value)}
                  placeholder={isRequired ? `Nhập đáp án ${key}...` : `Đáp án ${key} (để trống nếu không dùng)`}
                  className="flex-1 min-w-0 px-2.5 py-2 text-xs sm:text-sm font-medium text-stone-900 bg-white border border-stone-200/80 rounded-lg outline-none focus:border-emerald-500 transition-all"
                />
                {isSelectedCorrect && (
                  <span
                    className="shrink-0 text-emerald-700 pr-1 flex items-center"
                    title="Đáp án đúng"
                  >
                    <Check className="w-4 h-4" />
                  </span>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-2 pt-1 flex-wrap">
          <span className="text-xs font-bold text-stone-600">Đáp án đúng hiện tại:</span>
          <div className="inline-flex items-center gap-1.5">
            {OPTION_KEYS.map((key) => {
              const active = correctAnswer === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setCorrectAnswer(key);
                    if (error) setError(null);
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-extrabold transition-all cursor-pointer ${
                    active
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-stone-100 text-stone-600 hover:bg-emerald-50 hover:text-emerald-700'
                  }`}
                >
                  <span translate="no" aria-label={key} className={`notranslate option-letter-${key}`} />
                </button>
              );
            })}
          </div>
        </div>
      </div>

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
