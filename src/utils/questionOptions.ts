import { Question, QuestionInteractionMode, getVietnameseQuestionFormatMeta } from '../types';

export const OPTION_KEYS = ['A', 'B', 'C', 'D'] as const;
export type OptionKey = (typeof OPTION_KEYS)[number];

export function normalizeOptionKey(raw: unknown): OptionKey {
  const str = String(raw ?? '').trim().toUpperCase();
  if (str === 'A' || str === '0' || str === 'MỘT') return 'A';
  if (str === 'B' || str === '1') return 'B';
  if (str === 'C' || str === '2') return 'C';
  if (str === 'D' || str === '3') return 'D';
  const match = str.match(/^([ABCD])\b/);
  if (match) return match[1] as OptionKey;
  return 'A';
}

export function getEffectiveQuestionType(q?: Question | null): QuestionInteractionMode {
  if (!q) return 'single_choice';
  if (q.questionType === 'multiple_choice' && Array.isArray(q.correctAnswers) && q.correctAnswers.length > 0) {
    return 'multiple_choice';
  }
  if (q.questionType === 'fill_blank' && Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length > 0) {
    return 'fill_blank';
  }
  if (q.questionType === 'matching' && Array.isArray(q.matchingPairs) && q.matchingPairs.length >= 2) {
    return 'matching';
  }
  if (q.questionType === 'categorize' && Array.isArray(q.categories) && q.categories.length >= 2) {
    return 'categorize';
  }
  if (q.questionType === 'ordering' && Array.isArray(q.orderedItems) && q.orderedItems.length >= 2) {
    return 'ordering';
  }
  if (q.questionType === 'single_choice') return 'single_choice';

  // Infer from populated interactive fields if questionType wasn't set
  if (Array.isArray(q.matchingPairs) && q.matchingPairs.length >= 2) return 'matching';
  if (Array.isArray(q.categories) && q.categories.length >= 2) return 'categorize';
  if (Array.isArray(q.orderedItems) && q.orderedItems.length >= 2) return 'ordering';
  if (Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length > 0) return 'fill_blank';
  if (Array.isArray(q.correctAnswers) && q.correctAnswers.length > 1) return 'multiple_choice';

  const meta = getVietnameseQuestionFormatMeta(q.questionFormat);
  if (meta && meta.interactionMode === 'single_choice') return 'single_choice';
  return 'single_choice';
}

export function normalizeVietnameseAnswerText(text: string): string {
  return String(text ?? '')
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replace(/[“”„‟]/g, '"')
    .replace(/[‘’‚‛]/g, "'")
    .replace(/\s+/g, ' ');
}

export function isFillBlankAnswerCorrect(userInput: string, acceptedAnswers?: string[]): boolean {
  if (!acceptedAnswers || acceptedAnswers.length === 0) return false;
  const cleanedUser = normalizeVietnameseAnswerText(userInput);
  if (!cleanedUser) return false;
  return acceptedAnswers.some((ans) => {
    const cleanedAns = normalizeVietnameseAnswerText(ans);
    if (!cleanedAns) return false;
    return cleanedUser === cleanedAns;
  });
}

/**
 * Rebuilds a question's options object in strict A -> B -> C -> D order,
 * normalizes correctAnswer / correctAnswers, and keeps interactive fields intact.
 */
export function normalizeQuestion(q: Question): Question {
  if (!q) return q;
  const rawOpts = q.options as any;
  const ordered: Record<OptionKey, string> = {
    A: '',
    B: '',
    C: '',
    D: '',
  };

  if (Array.isArray(rawOpts)) {
    OPTION_KEYS.forEach((key, idx) => {
      if (rawOpts[idx] !== undefined && rawOpts[idx] !== null) {
        ordered[key] = String(rawOpts[idx]);
      }
    });
  } else if (rawOpts && typeof rawOpts === 'object') {
    const lookup: Partial<Record<OptionKey, string>> = {};
    for (const [k, v] of Object.entries(rawOpts)) {
      if (v === undefined || v === null) continue;
      const normK = k.trim().toUpperCase();
      if (normK === 'A' || normK === 'B' || normK === 'C' || normK === 'D') {
        lookup[normK] = String(v);
      }
    }
    for (const key of OPTION_KEYS) {
      if (lookup[key] !== undefined) {
        ordered[key] = lookup[key]!;
      }
    }
  }

  // Only keep keys that actually exist (e.g. True/False questions with only A & B)
  const finalOptions: any = {};
  for (const key of OPTION_KEYS) {
    if (Array.isArray(rawOpts)) {
      if (rawOpts[OPTION_KEYS.indexOf(key)] !== undefined && rawOpts[OPTION_KEYS.indexOf(key)] !== null) {
        finalOptions[key] = ordered[key];
      }
    } else if (rawOpts && typeof rawOpts === 'object') {
      const hasKey = Object.keys(rawOpts).some((k) => k.trim().toUpperCase() === key && rawOpts[k] !== undefined && rawOpts[k] !== null);
      if (hasKey) {
        finalOptions[key] = ordered[key];
      }
    }
  }

  const normalizedCorrectAnswers = Array.isArray(q.correctAnswers)
    ? Array.from(new Set(q.correctAnswers.map((k) => normalizeOptionKey(k)))).sort(
        (a, b) => OPTION_KEYS.indexOf(a) - OPTION_KEYS.indexOf(b)
      )
    : undefined;

  const normalizedAcceptedAnswers = Array.isArray(q.acceptedAnswers)
    ? q.acceptedAnswers.map((s) => String(s ?? '').trim()).filter(Boolean)
    : undefined;

  const normalizedMatchingPairs = Array.isArray(q.matchingPairs)
    ? q.matchingPairs
        .filter((p) => p && typeof p.left === 'string' && typeof p.right === 'string' && p.left.trim() && p.right.trim())
        .map((p) => ({ left: p.left.trim(), right: p.right.trim() }))
    : undefined;

  const normalizedCategories = Array.isArray(q.categories)
    ? q.categories
        .filter((c) => c && typeof c.name === 'string' && c.name.trim() && Array.isArray(c.items))
        .map((c) => ({
          name: c.name.trim(),
          items: c.items.map((item) => String(item ?? '').trim()).filter(Boolean),
        }))
        .filter((c) => c.items.length > 0)
    : undefined;

  const normalizedOrderedItems = Array.isArray(q.orderedItems)
    ? q.orderedItems.map((s) => String(s ?? '').trim()).filter(Boolean)
    : undefined;

  const rebuilt: Question = {
    ...q,
    options: Object.keys(finalOptions).length > 0 ? finalOptions : (q.options || { A: '', B: '', C: '', D: '' }),
    correctAnswer: normalizeOptionKey(q.correctAnswer),
  };

  if (normalizedCorrectAnswers && normalizedCorrectAnswers.length > 0) {
    rebuilt.correctAnswers = normalizedCorrectAnswers;
  } else {
    delete rebuilt.correctAnswers;
  }

  if (normalizedAcceptedAnswers && normalizedAcceptedAnswers.length > 0) {
    rebuilt.acceptedAnswers = normalizedAcceptedAnswers;
  } else {
    delete rebuilt.acceptedAnswers;
  }

  if (normalizedMatchingPairs && normalizedMatchingPairs.length >= 2) {
    rebuilt.matchingPairs = normalizedMatchingPairs;
  } else {
    delete rebuilt.matchingPairs;
  }

  if (normalizedCategories && normalizedCategories.length >= 2) {
    rebuilt.categories = normalizedCategories;
  } else {
    delete rebuilt.categories;
  }

  if (normalizedOrderedItems && normalizedOrderedItems.length >= 2) {
    rebuilt.orderedItems = normalizedOrderedItems;
  } else {
    delete rebuilt.orderedItems;
  }

  rebuilt.questionType = getEffectiveQuestionType(rebuilt);
  return rebuilt;
}

export function normalizeQuestions(questions: Question[] | undefined | null): Question[] {
  if (!Array.isArray(questions)) return [];
  return questions.map(normalizeQuestion);
}

export function getOrderedOptionEntries(options: Question['options'] | undefined | null): [OptionKey, string][] {
  if (!options) return [];
  const raw = options as any;
  if (Array.isArray(raw)) {
    return OPTION_KEYS
      .map((key, idx) => [key, raw[idx]] as [OptionKey, any])
      .filter(([, val]) => val !== undefined && val !== null)
      .map(([key, val]) => [key, String(val)]);
  }
  const lookup: Partial<Record<OptionKey, string>> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null) continue;
    const normK = k.trim().toUpperCase();
    if (normK === 'A' || normK === 'B' || normK === 'C' || normK === 'D') {
      lookup[normK] = String(v);
    }
  }
  return OPTION_KEYS
    .filter((key) => lookup[key] !== undefined)
    .map((key) => [key, lookup[key]!]);
}

export function formatQuestionCorrectSummary(q: Question): string {
  const mode = getEffectiveQuestionType(q);
  if (mode === 'multiple_choice' && q.correctAnswers && q.correctAnswers.length > 0) {
    return q.correctAnswers.join(', ');
  }
  if (mode === 'fill_blank' && q.acceptedAnswers && q.acceptedAnswers.length > 0) {
    return q.acceptedAnswers[0];
  }
  if (mode === 'matching' && q.matchingPairs && q.matchingPairs.length > 0) {
    return q.matchingPairs.map((p) => `${p.left} → ${p.right}`).join(' ; ');
  }
  if (mode === 'categorize' && q.categories && q.categories.length > 0) {
    return q.categories.map((c) => `${c.name}: ${c.items.join(', ')}`).join(' | ');
  }
  if (mode === 'ordering' && q.orderedItems && q.orderedItems.length > 0) {
    const isLetters = q.questionFormat === 'order_letters';
    const isSentences = q.questionFormat === 'order_sentences' || q.questionFormat === 'order_story';
    if (isLetters) return q.orderedItems.join('');
    if (isSentences) return q.orderedItems.map((s, idx) => `(${idx + 1}) ${s}`).join(' → ');
    return q.orderedItems.join(' ');
  }
  return normalizeOptionKey(q.correctAnswer);
}

