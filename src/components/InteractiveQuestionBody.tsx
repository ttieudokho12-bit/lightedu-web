import React, { useState, useMemo, useEffect } from 'react';
import { Check, X, RotateCcw, ArrowRight, GripVertical, Link2, Sparkles } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { Question } from '../types';
import {
  getOrderedOptionEntries,
  getEffectiveQuestionType,
  isFillBlankAnswerCorrect,
  normalizeOptionKey,
  OptionKey,
} from '../utils/questionOptions';
import { formatMathSymbols } from '../services/mathUtils';

interface InteractiveQuestionBodyProps {
  question: Question;
  isAnswered: boolean;
  onSubmitResult: (isCorrect: boolean) => void;
}

function deterministicShuffle<T>(items: T[], seedStr: string): T[] {
  const arr = [...items];
  let seed = 0;
  for (let i = 0; i < seedStr.length; i++) {
    seed = (seed * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(nextRand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  // Ensure order differs from original when possible
  if (arr.length >= 2 && arr.every((v, idx) => v === items[idx])) {
    [arr[0], arr[1]] = [arr[1], arr[0]];
  }
  return arr;
}

const PAIR_COLORS = [
  { bg: 'bg-indigo-100', border: 'border-indigo-400', text: 'text-indigo-800', badge: 'bg-indigo-600 text-white' },
  { bg: 'bg-amber-100', border: 'border-amber-400', text: 'text-amber-900', badge: 'bg-amber-500 text-white' },
  { bg: 'bg-teal-100', border: 'border-teal-400', text: 'text-teal-900', badge: 'bg-teal-600 text-white' },
  { bg: 'bg-rose-100', border: 'border-rose-400', text: 'text-rose-900', badge: 'bg-rose-600 text-white' },
  { bg: 'bg-purple-100', border: 'border-purple-400', text: 'text-purple-900', badge: 'bg-purple-600 text-white' },
];

const PUNCTUATION_QUICK_KEYS = ['.', ',', '?', '!', ':', ';', '"', '-'];

export const InteractiveQuestionBody: React.FC<InteractiveQuestionBodyProps> = ({
  question,
  isAnswered,
  onSubmitResult,
}) => {
  const mode = getEffectiveQuestionType(question);

  // 1. Multiple choice state
  const [selectedKeys, setSelectedKeys] = useState<OptionKey[]>([]);

  // 2. Fill-in-the-blank state
  const [fillValue, setFillValue] = useState('');

  // 3. Matching state (leftIdx -> rightIdx in shuffledRight)
  const shuffledRight = useMemo(() => {
    const pairs = question.matchingPairs || [];
    return deterministicShuffle(
      pairs.map((p, idx) => ({ text: p.right, origIdx: idx })),
      `${question.id}_match`
    );
  }, [question.id, question.matchingPairs]);
  const [activeLeftIdx, setActiveLeftIdx] = useState<number | null>(null);
  const [matches, setMatches] = useState<Record<number, number>>({});

  // 4. Categorize state (itemKey -> categoryIndex)
  const allCatItems = useMemo(() => {
    const cats = question.categories || [];
    const flat: { id: string; text: string; trueCatIdx: number }[] = [];
    cats.forEach((c, cIdx) => {
      c.items.forEach((item, iIdx) => {
        flat.push({ id: `${cIdx}_${iIdx}_${item}`, text: item, trueCatIdx: cIdx });
      });
    });
    return deterministicShuffle(flat, `${question.id}_cat`);
  }, [question.id, question.categories]);
  const [selectedCatItemId, setSelectedCatItemId] = useState<string | null>(null);
  const [draggingCatItemId, setDraggingCatItemId] = useState<string | null>(null);
  const [catAssignments, setCatAssignments] = useState<Record<string, number>>({});

  // 5. Ordering state
  const shuffledOrderPool = useMemo(() => {
    const items = question.orderedItems || [];
    const indexed = items.map((text, origIdx) => ({ id: `${origIdx}_${text}`, text, origIdx }));
    return deterministicShuffle(indexed, `${question.id}_order`);
  }, [question.id, question.orderedItems]);
  const [arrangedIds, setArrangedIds] = useState<string[]>([]);

  // Reset local interactive state whenever question changes
  useEffect(() => {
    setSelectedKeys([]);
    setFillValue('');
    setActiveLeftIdx(null);
    setMatches({});
    setSelectedCatItemId(null);
    setDraggingCatItemId(null);
    setCatAssignments({});
    setArrangedIds([]);
  }, [question.id]);

  // ========== 1. MULTIPLE CHOICE ==========
  if (mode === 'multiple_choice') {
    const correctSet = new Set((question.correctAnswers || [normalizeOptionKey(question.correctAnswer)]).map(normalizeOptionKey));

    const toggleKey = (key: OptionKey) => {
      if (isAnswered) return;
      setSelectedKeys((prev) =>
        prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
      );
    };

    const handleCheckMultiple = () => {
      if (isAnswered || selectedKeys.length === 0) return;
      const isAllCorrect =
        selectedKeys.length === correctSet.size &&
        selectedKeys.every((k) => correctSet.has(k));
      onSubmitResult(isAllCorrect);
    };

    return (
      <div className="space-y-4 mt-6">
        <div className="grid grid-cols-1 gap-3.5">
          {getOrderedOptionEntries(question.options).map(([key, value]) => {
            const isPicked = selectedKeys.includes(key);
            const isTrueOption = correctSet.has(key);

            let cardStyle = 'bg-white border-2 border-stone-200 text-stone-700 hover:border-indigo-300 hover:bg-indigo-50/30';
            let boxStyle = 'bg-white border-2 border-stone-300 text-transparent';

            if (!isAnswered && isPicked) {
              cardStyle = 'bg-indigo-50 border-2 border-indigo-500 text-indigo-900 shadow-sm';
              boxStyle = 'bg-indigo-600 border-indigo-600 text-white';
            } else if (isAnswered) {
              if (isTrueOption && isPicked) {
                cardStyle = 'bg-emerald-50 border-2 border-emerald-500 text-emerald-900';
                boxStyle = 'bg-emerald-600 border-emerald-600 text-white';
              } else if (isTrueOption && !isPicked) {
                cardStyle = 'bg-amber-50 border-2 border-dashed border-emerald-500 text-emerald-900';
                boxStyle = 'bg-emerald-100 border-emerald-500 text-emerald-700';
              } else if (!isTrueOption && isPicked) {
                cardStyle = 'bg-rose-50 border-2 border-rose-400 text-rose-800';
                boxStyle = 'bg-rose-500 border-rose-500 text-white';
              } else {
                cardStyle = 'bg-stone-50 border border-stone-200 text-stone-400 opacity-65';
                boxStyle = 'bg-stone-100 border-stone-200 text-transparent';
              }
            }

            return (
              <button
                key={key}
                type="button"
                disabled={isAnswered}
                onClick={() => toggleKey(key)}
                className={`flex items-center gap-4 p-4 sm:p-5 rounded-2xl text-left transition-all font-bold text-base sm:text-lg cursor-pointer disabled:cursor-default ${cardStyle}`}
              >
                <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-all ${boxStyle}`}>
                  {isAnswered && !isTrueOption && isPicked ? (
                    <X className="w-4 h-4" />
                  ) : (
                    <Check className="w-4 h-4" />
                  )}
                </span>
                <span
                  translate="no"
                  aria-label={`Đáp án ${key}`}
                  className={`notranslate option-letter-${key} w-9 h-9 rounded-full bg-white/80 border border-current/20 flex items-center justify-center font-black text-base shrink-0`}
                />
                <div className="flex-1 min-w-0">
                  <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>
                    {formatMathSymbols(value)}
                  </Markdown>
                </div>
              </button>
            );
          })}
        </div>

        {!isAnswered && (
          <div className="flex justify-center pt-2">
            <button
              type="button"
              disabled={selectedKeys.length === 0}
              onClick={handleCheckMultiple}
              className="px-8 py-3.5 rounded-2xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-stone-200 disabled:text-stone-400 text-white font-extrabold text-base shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            >
              <Check className="w-5 h-5" />
              Kiểm tra đáp án ({selectedKeys.length} đã chọn)
            </button>
          </div>
        )}
      </div>
    );
  }

  // ========== 2. FILL IN THE BLANK ==========
  if (mode === 'fill_blank') {
    const isPunctuation = question.questionFormat === 'fill_punctuation';
    const isCorrectFill = isFillBlankAnswerCorrect(fillValue, question.acceptedAnswers);

    const handleSubmitFill = (e?: React.FormEvent) => {
      e?.preventDefault();
      if (isAnswered || !fillValue.trim()) return;
      onSubmitResult(isFillBlankAnswerCorrect(fillValue, question.acceptedAnswers));
    };

    return (
      <form onSubmit={handleSubmitFill} className="space-y-4 mt-6">
        <div
          className={`p-5 rounded-2xl border-2 transition-all ${
            !isAnswered
              ? 'bg-sky-50/50 border-sky-200 focus-within:border-sky-500 focus-within:bg-white'
              : isCorrectFill
                ? 'bg-emerald-50 border-emerald-500'
                : 'bg-rose-50 border-rose-400'
          }`}
        >
          <label className="block text-xs font-extrabold uppercase tracking-wider text-stone-500 mb-2">
            {isPunctuation ? 'Nhập hoặc chọn dấu câu thích hợp:' : 'Nhập câu trả lời của em:'}
          </label>
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              disabled={isAnswered}
              value={fillValue}
              onChange={(e) => setFillValue(e.target.value)}
              placeholder={
                isPunctuation
                  ? 'Ví dụ: ? hoặc ! hoặc ,'
                  : question.questionFormat === 'fill_number'
                    ? 'Nhập số...'
                    : 'Gõ đáp án vào đây...'
              }
              className="flex-1 px-4 py-3.5 rounded-xl bg-white border-2 border-stone-200 text-lg font-extrabold text-stone-900 outline-none focus:border-sky-500 disabled:bg-stone-50"
            />
            {!isAnswered && (
              <button
                type="submit"
                disabled={!fillValue.trim()}
                className="px-7 py-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-stone-200 disabled:text-stone-400 text-white font-extrabold text-base shadow-sm transition-all flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed shrink-0"
              >
                <Check className="w-5 h-5" />
                Trả lời
              </button>
            )}
          </div>

          {isPunctuation && !isAnswered && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-stone-500">Chọn nhanh dấu câu:</span>
              {PUNCTUATION_QUICK_KEYS.map((sym) => (
                <button
                  key={sym}
                  type="button"
                  onClick={() => setFillValue(sym)}
                  className={`w-10 h-10 rounded-xl font-black text-lg border-2 transition-all cursor-pointer ${
                    fillValue.trim() === sym
                      ? 'bg-sky-600 text-white border-sky-600 shadow-sm'
                      : 'bg-white text-stone-800 border-stone-200 hover:border-sky-400 hover:bg-sky-50'
                  }`}
                >
                  {sym}
                </button>
              ))}
            </div>
          )}

          {isAnswered && (
            <div className="mt-3 flex items-center gap-2 text-sm font-extrabold">
              {isCorrectFill ? (
                <span className="text-emerald-700 flex items-center gap-1.5">
                  <Check className="w-5 h-5" /> Chính xác! Tuyệt vời quá!
                </span>
              ) : (
                <span className="text-rose-700 flex items-center gap-1.5">
                  <X className="w-5 h-5" /> Chưa đúng rồi. Đáp án đúng là:{' '}
                  <strong className="px-2.5 py-0.5 rounded-lg bg-white border border-rose-200 text-emerald-700">
                    {(question.acceptedAnswers || [])[0]}
                  </strong>
                </span>
              )}
            </div>
          )}
        </div>
      </form>
    );
  }

  // ========== 3. MATCHING PAIRS (Combine Syllables / Match Pairs) ==========
  if (mode === 'matching') {
    const pairs = question.matchingPairs || [];
    const matchedCount = Object.keys(matches).length;

    const handleLeftClick = (leftIdx: number) => {
      if (isAnswered) return;
      if (matches[leftIdx] !== undefined) {
        const next = { ...matches };
        delete next[leftIdx];
        setMatches(next);
        setActiveLeftIdx(leftIdx);
        return;
      }
      setActiveLeftIdx(activeLeftIdx === leftIdx ? null : leftIdx);
    };

    const handleRightClick = (rightDisplayIdx: number) => {
      if (isAnswered) return;
      if (activeLeftIdx === null) return;
      const next = { ...matches };
      // Unlink any existing left that pointed to this rightDisplayIdx
      Object.keys(next).forEach((k) => {
        if (next[Number(k)] === rightDisplayIdx) {
          delete next[Number(k)];
        }
      });
      next[activeLeftIdx] = rightDisplayIdx;
      setMatches(next);
      setActiveLeftIdx(null);
    };

    const handleCheckMatching = () => {
      if (isAnswered || matchedCount < pairs.length) return;
      const allRight = pairs.every((_, lIdx) => {
        const chosenRightDispIdx = matches[lIdx];
        if (chosenRightDispIdx === undefined) return false;
        const chosenRightItem = shuffledRight[chosenRightDispIdx];
        return chosenRightItem && chosenRightItem.origIdx === lIdx;
      });
      onSubmitResult(allRight);
    };

    return (
      <div className="space-y-5 mt-6">
        <p className="text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-xl px-4 py-2.5 flex items-center gap-2">
          <Link2 className="w-4 h-4 shrink-0" />
          <span>Chọn 1 ô ở <strong>Cột A</strong> rồi bấm ô tương ứng ở <strong>Cột B</strong> để ghép nối nhé!</span>
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Left Column */}
          <div className="space-y-2.5">
            <div className="text-xs font-extrabold uppercase tracking-wider text-stone-400 pl-2">Cột A</div>
            {pairs.map((p, lIdx) => {
              const linkedRightIdx = matches[lIdx];
              const isLinked = linkedRightIdx !== undefined;
              const isActive = activeLeftIdx === lIdx;
              const color = PAIR_COLORS[lIdx % PAIR_COLORS.length];

              let styleClass = 'bg-white border-2 border-stone-200 text-stone-800 hover:border-indigo-400';
              if (isAnswered) {
                const isPairCorrect =
                  isLinked && shuffledRight[linkedRightIdx]?.origIdx === lIdx;
                styleClass = isPairCorrect
                  ? 'bg-emerald-50 border-2 border-emerald-500 text-emerald-900'
                  : 'bg-rose-50 border-2 border-rose-400 text-rose-900';
              } else if (isActive) {
                styleClass = 'bg-indigo-600 border-2 border-indigo-700 text-white shadow-md scale-[1.01]';
              } else if (isLinked) {
                styleClass = `${color.bg} border-2 ${color.border} ${color.text}`;
              }

              return (
                <button
                  key={lIdx}
                  type="button"
                  disabled={isAnswered}
                  onClick={() => handleLeftClick(lIdx)}
                  className={`w-full p-3.5 rounded-2xl text-left font-bold text-sm sm:text-base transition-all flex items-center justify-between gap-3 cursor-pointer disabled:cursor-default ${styleClass}`}
                >
                  <span className="flex-1">{p.left}</span>
                  <span
                    className={`w-7 h-7 rounded-full text-xs font-black flex items-center justify-center shrink-0 ${
                      isActive
                        ? 'bg-white text-indigo-700'
                        : isLinked
                          ? color.badge
                          : 'bg-stone-100 text-stone-500'
                    }`}
                  >
                    {lIdx + 1}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right Column */}
          <div className="space-y-2.5">
            <div className="text-xs font-extrabold uppercase tracking-wider text-stone-400 pl-2">Cột B</div>
            {shuffledRight.map((rItem, rDispIdx) => {
              const matchedLeftEntry = Object.entries(matches).find(
                ([, val]) => val === rDispIdx
              );
              const matchedLeftIdx = matchedLeftEntry ? Number(matchedLeftEntry[0]) : null;
              const color = matchedLeftIdx !== null ? PAIR_COLORS[matchedLeftIdx % PAIR_COLORS.length] : null;

              let styleClass =
                activeLeftIdx !== null
                  ? 'bg-white border-2 border-dashed border-indigo-300 text-stone-800 hover:bg-indigo-50 hover:border-indigo-500'
                  : 'bg-white border-2 border-stone-200 text-stone-800';

              if (isAnswered) {
                const isPairCorrect = matchedLeftIdx !== null && rItem.origIdx === matchedLeftIdx;
                styleClass = isPairCorrect
                  ? 'bg-emerald-50 border-2 border-emerald-500 text-emerald-900'
                  : 'bg-rose-50 border-2 border-rose-400 text-rose-900';
              } else if (color) {
                styleClass = `${color.bg} border-2 ${color.border} ${color.text}`;
              }

              return (
                <button
                  key={rDispIdx}
                  type="button"
                  disabled={isAnswered}
                  onClick={() => handleRightClick(rDispIdx)}
                  className={`w-full p-3.5 rounded-2xl text-left font-bold text-sm sm:text-base transition-all flex items-center gap-3 cursor-pointer disabled:cursor-default ${styleClass}`}
                >
                  {matchedLeftIdx !== null && color ? (
                    <span className={`w-7 h-7 rounded-full text-xs font-black flex items-center justify-center shrink-0 ${color.badge}`}>
                      {matchedLeftIdx + 1}
                    </span>
                  ) : (
                    <span className="w-7 h-7 rounded-full border-2 border-dashed border-stone-300 shrink-0" />
                  )}
                  <span className="flex-1">{rItem.text}</span>
                </button>
              );
            })}
          </div>
        </div>

        {!isAnswered && (
          <div className="flex items-center justify-center gap-3 pt-2">
            {matchedCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setMatches({});
                  setActiveLeftIdx(null);
                }}
                className="px-4 py-3 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 font-bold text-sm flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                Ghép lại
              </button>
            )}
            <button
              type="button"
              disabled={matchedCount < pairs.length}
              onClick={handleCheckMatching}
              className="px-8 py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-stone-200 disabled:text-stone-400 text-white font-extrabold text-base shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            >
              <Check className="w-5 h-5" />
              Kiểm tra ghép nối ({matchedCount}/{pairs.length})
            </button>
          </div>
        )}
      </div>
    );
  }

  // ========== 4. CATEGORIZE / DRAG & DROP INTO GROUPS ==========
  if (mode === 'categorize') {
    const categories = question.categories || [];
    const unassignedItems = allCatItems.filter((item) => catAssignments[item.id] === undefined);
    const assignedCount = Object.keys(catAssignments).length;

    const assignItemToGroup = (itemId: string, catIdx: number) => {
      if (isAnswered) return;
      setCatAssignments((prev) => ({ ...prev, [itemId]: catIdx }));
      setSelectedCatItemId(null);
      setDraggingCatItemId(null);
    };

    const unassignItem = (itemId: string) => {
      if (isAnswered) return;
      setCatAssignments((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
    };

    const handleCheckCategorize = () => {
      if (isAnswered || assignedCount < allCatItems.length) return;
      const isAllRight = allCatItems.every((item) => catAssignments[item.id] === item.trueCatIdx);
      onSubmitResult(isAllRight);
    };

    return (
      <div className="space-y-5 mt-6">
        <p className="text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-xl px-4 py-2.5 flex items-center gap-2">
          <GripVertical className="w-4 h-4 shrink-0" />
          <span><strong>Kéo thả</strong> hoặc <strong>bấm chọn từ</strong> rồi bấm vào nhóm tương ứng bên dưới để phân loại nhé!</span>
        </p>

        {/* Word Bank */}
        <div className="p-4 rounded-2xl bg-stone-50 border-2 border-dashed border-stone-200 min-h-[72px]">
          <div className="text-[11px] font-extrabold uppercase tracking-wider text-stone-400 mb-2.5">
            Kho từ ngữ cần phân loại ({unassignedItems.length} còn lại)
          </div>
          {unassignedItems.length === 0 ? (
            <p className="text-xs font-bold text-emerald-600 flex items-center gap-1.5">
              <Sparkles className="w-4 h-4" /> Đã phân loại hết các từ vào nhóm! Hãy bấm nút Kiểm tra bên dưới.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {unassignedItems.map((item) => {
                const isSelected = selectedCatItemId === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    draggable={!isAnswered}
                    onDragStart={() => setDraggingCatItemId(item.id)}
                    onDragEnd={() => setDraggingCatItemId(null)}
                    onClick={() => setSelectedCatItemId(isSelected ? null : item.id)}
                    className={`px-3.5 py-2 rounded-xl font-bold text-sm transition-all flex items-center gap-1.5 cursor-grab active:cursor-grabbing ${
                      isSelected
                        ? 'bg-indigo-600 text-white shadow-md ring-2 ring-indigo-300 scale-105'
                        : 'bg-white text-stone-800 border-2 border-stone-200 hover:border-indigo-400 shadow-xs'
                    }`}
                  >
                    <GripVertical className="w-3.5 h-3.5 opacity-50" />
                    <span>{item.text}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Category Buckets */}
        <div className={`grid grid-cols-1 ${categories.length === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2'} gap-4`}>
          {categories.map((cat, catIdx) => {
            const itemsInCat = allCatItems.filter((it) => catAssignments[it.id] === catIdx);
            const canDropHere = !isAnswered && (selectedCatItemId !== null || draggingCatItemId !== null);

            return (
              <div
                key={catIdx}
                onDragOver={(e) => {
                  if (!isAnswered) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (draggingCatItemId) {
                    assignItemToGroup(draggingCatItemId, catIdx);
                  }
                }}
                onClick={() => {
                  if (selectedCatItemId) {
                    assignItemToGroup(selectedCatItemId, catIdx);
                  }
                }}
                className={`p-4 rounded-2xl border-2 min-h-[140px] transition-all flex flex-col gap-3 ${
                  canDropHere
                    ? 'bg-indigo-50/60 border-indigo-400 border-dashed cursor-pointer shadow-sm'
                    : 'bg-white border-stone-200'
                }`}
              >
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-stone-100">
                  <span className="font-extrabold text-sm text-stone-900">{cat.name}</span>
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-stone-100 text-stone-600">
                    {itemsInCat.length}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2 flex-1 content-start">
                  {itemsInCat.length === 0 ? (
                    <span className="text-xs text-stone-400 font-medium italic">
                      {canDropHere ? 'Bấm hoặc thả từ vào đây...' : 'Chưa có từ nào'}
                    </span>
                  ) : (
                    itemsInCat.map((item) => {
                      const isRightGroup = item.trueCatIdx === catIdx;
                      let chipClass = 'bg-sky-50 border-sky-300 text-sky-900 hover:bg-rose-50 hover:border-rose-300';
                      if (isAnswered) {
                        chipClass = isRightGroup
                          ? 'bg-emerald-100 border-emerald-500 text-emerald-900'
                          : 'bg-rose-100 border-rose-400 text-rose-900';
                      }
                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={isAnswered}
                          onClick={(e) => {
                            e.stopPropagation();
                            unassignItem(item.id);
                          }}
                          title={isAnswered ? undefined : 'Bấm để bỏ ra khỏi nhóm'}
                          className={`px-3 py-1.5 rounded-xl border text-xs sm:text-sm font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:cursor-default ${chipClass}`}
                        >
                          <span>{item.text}</span>
                          {!isAnswered && <X className="w-3.5 h-3.5 opacity-60" />}
                          {isAnswered && (isRightGroup ? <Check className="w-3.5 h-3.5" /> : <X className="w-3.5 h-3.5" />)}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {!isAnswered && (
          <div className="flex items-center justify-center gap-3 pt-2">
            {assignedCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setCatAssignments({});
                  setSelectedCatItemId(null);
                }}
                className="px-4 py-3 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 font-bold text-sm flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                Làm lại
              </button>
            )}
            <button
              type="button"
              disabled={assignedCount < allCatItems.length}
              onClick={handleCheckCategorize}
              className="px-8 py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-stone-200 disabled:text-stone-400 text-white font-extrabold text-base shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            >
              <Check className="w-5 h-5" />
              Kiểm tra phân loại ({assignedCount}/{allCatItems.length})
            </button>
          </div>
        )}
      </div>
    );
  }

  // ========== 5. ORDERING (Letters / Words / Sentences / Story) ==========
  if (mode === 'ordering') {
    const targetItems = question.orderedItems || [];
    const isLetterMode = question.questionFormat === 'order_letters';
    const isVerticalCardMode =
      question.questionFormat === 'order_sentences' || question.questionFormat === 'order_story';

    const poolMap = new Map(shuffledOrderPool.map((item) => [item.id, item]));
    const remainingPool = shuffledOrderPool.filter((item) => !arrangedIds.includes(item.id));
    const arrangedObjects = arrangedIds
      .map((id) => poolMap.get(id))
      .filter((x): x is { id: string; text: string; origIdx: number } => Boolean(x));

    const handlePickFromPool = (id: string) => {
      if (isAnswered) return;
      setArrangedIds((prev) => [...prev, id]);
    };

    const handleRemoveFromArranged = (id: string) => {
      if (isAnswered) return;
      setArrangedIds((prev) => prev.filter((x) => x !== id));
    };

    const handleCheckOrder = () => {
      if (isAnswered || arrangedObjects.length < targetItems.length) return;
      const isExactMatch = arrangedObjects.every(
        (obj, idx) => obj.text.trim() === targetItems[idx]?.trim()
      );
      onSubmitResult(isExactMatch);
    };

    return (
      <div className="space-y-5 mt-6">
        <p className="text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 rounded-xl px-4 py-2.5 flex items-center gap-2">
          <ArrowRight className="w-4 h-4 shrink-0" />
          <span>
            {isLetterMode
              ? 'Bấm lần lượt từng chữ cái bên dưới để ghép thành từ có nghĩa nhé!'
              : isVerticalCardMode
                ? 'Bấm lần lượt các câu theo đúng thứ tự từ đầu đến cuối nhé!'
                : 'Bấm lần lượt từng từ ngữ để sắp xếp thành câu hoàn chỉnh nhé!'}
          </span>
        </p>

        {/* Answer Tray */}
        <div className="p-4 sm:p-5 rounded-2xl bg-sky-50/70 border-2 border-sky-200 min-h-[86px] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-sky-700">
              Thứ tự em đã sắp xếp ({arrangedObjects.length}/{targetItems.length})
            </span>
            {!isAnswered && arrangedObjects.length > 0 && (
              <button
                type="button"
                onClick={() => setArrangedIds([])}
                className="text-xs font-bold text-stone-500 hover:text-rose-600 flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Xếp lại
              </button>
            )}
          </div>

          {arrangedObjects.length === 0 ? (
            <div className="text-sm text-stone-400 font-semibold italic py-2">
              Chưa chọn mục nào. Hãy bấm các ô phía dưới theo đúng thứ tự...
            </div>
          ) : isVerticalCardMode ? (
            <div className="space-y-2">
              {arrangedObjects.map((obj, idx) => {
                const isSlotRight = obj.text.trim() === targetItems[idx]?.trim();
                let style = 'bg-white border-sky-300 text-stone-900 hover:border-rose-300 hover:bg-rose-50/40';
                if (isAnswered) {
                  style = isSlotRight
                    ? 'bg-emerald-50 border-emerald-500 text-emerald-900'
                    : 'bg-rose-50 border-rose-400 text-rose-900';
                }
                return (
                  <button
                    key={obj.id}
                    type="button"
                    disabled={isAnswered}
                    onClick={() => handleRemoveFromArranged(obj.id)}
                    className={`w-full p-3.5 rounded-xl border-2 text-left text-sm sm:text-base font-bold flex items-start gap-3 transition-all cursor-pointer disabled:cursor-default ${style}`}
                  >
                    <span className="w-6 h-6 rounded-full bg-sky-600 text-white text-xs font-black flex items-center justify-center shrink-0 mt-0.5">
                      {idx + 1}
                    </span>
                    <span className="flex-1">{obj.text}</span>
                    {!isAnswered && <X className="w-4 h-4 text-stone-400 shrink-0 mt-0.5" />}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {arrangedObjects.map((obj, idx) => {
                  const isSlotRight = obj.text.trim() === targetItems[idx]?.trim();
                  let style = 'bg-white border-sky-400 text-sky-900 hover:bg-rose-50 hover:border-rose-300 shadow-xs';
                  if (isAnswered) {
                    style = isSlotRight
                      ? 'bg-emerald-100 border-emerald-500 text-emerald-900'
                      : 'bg-rose-100 border-rose-400 text-rose-900';
                  }
                  return (
                    <button
                      key={obj.id}
                      type="button"
                      disabled={isAnswered}
                      onClick={() => handleRemoveFromArranged(obj.id)}
                      className={`${
                        isLetterMode ? 'min-w-[44px] h-11 px-3 text-lg uppercase' : 'px-3.5 py-2 text-sm sm:text-base'
                      } rounded-xl border-2 font-black transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-default ${style}`}
                    >
                      <span>{obj.text}</span>
                    </button>
                  );
                })}
              </div>
              {isLetterMode && (
                <div className="text-xs font-bold text-stone-500 pt-1">
                  Từ đang ghép:{' '}
                  <span className="text-base font-black text-indigo-700 tracking-wide">
                    {arrangedObjects.map((o) => o.text).join('')}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Remaining Pool */}
        {!isAnswered && remainingPool.length > 0 && (
          <div className={isVerticalCardMode ? 'space-y-2' : 'flex flex-wrap gap-2.5'}>
            {remainingPool.map((obj) => (
              <button
                key={obj.id}
                type="button"
                onClick={() => handlePickFromPool(obj.id)}
                className={
                  isVerticalCardMode
                    ? 'w-full p-3.5 rounded-xl bg-white border-2 border-stone-200 hover:border-indigo-400 hover:bg-indigo-50/40 text-left text-sm sm:text-base font-bold text-stone-800 transition-all cursor-pointer shadow-xs'
                    : `${
                        isLetterMode ? 'min-w-[48px] h-12 px-3.5 text-lg uppercase' : 'px-4 py-2.5 text-sm sm:text-base'
                      } rounded-xl bg-white border-2 border-stone-200 hover:border-indigo-500 hover:bg-indigo-50 text-stone-800 font-black transition-all cursor-pointer shadow-xs active:scale-95`
                }
              >
                {obj.text}
              </button>
            ))}
          </div>
        )}

        {!isAnswered && (
          <div className="flex justify-center pt-1">
            <button
              type="button"
              disabled={arrangedObjects.length < targetItems.length}
              onClick={handleCheckOrder}
              className="px-8 py-3.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-stone-200 disabled:text-stone-400 text-white font-extrabold text-base shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            >
              <Check className="w-5 h-5" />
              Kiểm tra thứ tự
            </button>
          </div>
        )}
      </div>
    );
  }

  return null;
};
