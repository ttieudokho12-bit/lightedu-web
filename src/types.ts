export const DEFAULT_SCHOOL_YEAR = '2025-2026';
export const DEFAULT_USER_SCHOOL_YEAR = '2026-2027';

export const PRESET_SCHOOL_YEARS: string[] = [
  '2024-2025',
  '2025-2026',
  '2026-2027',
  '2027-2028',
  '2028-2029',
  '2029-2030'
];

export const getStoredCustomSchoolYears = (): string[] => {
  try {
    const saved = localStorage.getItem('adminCustomSchoolYears');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        return parsed.filter((y): y is string => typeof y === 'string' && y.trim().length > 0);
      }
    }
  } catch {}
  return [];
};

export const buildAvailableSchoolYears = (extraYears: (string | undefined | null)[] = []): string[] => {
  const yearSet = new Set<string>([
    ...PRESET_SCHOOL_YEARS,
    ...getStoredCustomSchoolYears()
  ]);
  extraYears.forEach((y) => {
    if (y && y.trim()) yearSet.add(y.trim());
  });
  return Array.from(yearSet).sort();
};

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string | null;
  role: 'student' | 'teacher' | 'admin';
  schoolYear?: string;
  classId?: string;
  grade?: string; // e.g., 'Lớp 1', 'Lớp 2', 'Lớp 3', 'Lớp 4', 'Lớp 5'
  schoolName?: string;
  communeName?: string;
  provinceName?: string;
  allowedGrades?: string[]; // e.g., ['Lớp 1', 'Lớp 2', 'Lớp 3', 'Lớp 4', 'Lớp 5']
  allowedSubjects?: Subject[]; // Assigned subjects for teachers
  allowedClassIds?: string[]; // Assigned classes for teachers
}

export interface ClassRoom {
  id: string;
  name: string;
  teacherId: string;
  schoolYear?: string;
  customTopics?: Record<string, string[]>;
}

export interface Assignment {
  id: string;
  classId: string;
  teacherId: string;
  templateId?: string | null;
  schoolYear?: string;
  title: string;
  subject: Subject;
  questions: Question[];
  createdAt: any;
}

export interface Question {
  id: string;
  sectionTitle?: string;
  question: string;
  options: {
    A: string;
    B: string;
    C: string;
    D: string;
  };
  correctAnswer: 'A' | 'B' | 'C' | 'D';
  explanation: string;
  difficulty?: 'Easy' | 'Medium' | 'Hard';
  image?: string;
  imagePrompt?: string;
  isListening?: boolean;
  listeningText?: string;
  vocabularyList?: { word: string; meaning: string }[];
}

export interface QuizResult {
  id?: string;
  uid: string;
  assignmentId?: string | null;
  sharedTemplateId?: string | null;
  classId?: string | null;
  schoolYear?: string;
  subject: string;
  topic: string;
  score: number;
  points?: number;
  totalQuestions: number;
  timestamp: any; // Firestore Timestamp
}

export interface PronunciationResult {
  id?: string;
  uid: string;
  studentName?: string;
  className?: string;
  schoolName?: string;
  grade?: string;
  schoolYear?: string;
  subject: string;
  word: string;
  meaning?: string;
  userSpeech?: string;
  score: number;
  accuracy: number;
  fluency?: number;
  pronunciation?: number;
  completeness?: number;
  timestamp: any;
}

export interface QuizTemplate {
  id?: string;
  teacherId: string;
  schoolYear?: string;
  title: string;
  subject: Subject;
  questions: Question[];
  createdAt: any;
}

export type Subject = 
  | 'Toán Lớp 1' | 'Toán Lớp 2' | 'Toán Lớp 3' | 'Toán Lớp 4' | 'Toán Lớp 5' | 'Toán Lớp 9'
  | 'Tiếng Việt Lớp 1' | 'Tiếng Việt Lớp 2' | 'Tiếng Việt Lớp 3' | 'Tiếng Việt Lớp 4' | 'Tiếng Việt Lớp 5' | 'Ngữ văn Lớp 9'
  | 'Tiếng Anh Lớp 1' | 'Tiếng Anh Lớp 2' | 'Tiếng Anh Lớp 3' | 'Tiếng Anh Lớp 4' | 'Tiếng Anh Lớp 5' | 'Tiếng Anh Lớp 9'
  | 'Trạng Nguyên Tiếng Việt Lớp 1' | 'Trạng Nguyên Tiếng Việt Lớp 2' | 'Trạng Nguyên Tiếng Việt Lớp 3' | 'Trạng Nguyên Tiếng Việt Lớp 4' | 'Trạng Nguyên Tiếng Việt Lớp 5';

export const TRANG_NGUYEN_SUBJECTS: Subject[] = [
  'Trạng Nguyên Tiếng Việt Lớp 1',
  'Trạng Nguyên Tiếng Việt Lớp 2',
  'Trạng Nguyên Tiếng Việt Lớp 3',
  'Trạng Nguyên Tiếng Việt Lớp 4',
  'Trạng Nguyên Tiếng Việt Lớp 5'
];

export const isTrangNguyenSubject = (subject?: string | null): boolean =>
  Boolean(subject && subject.toLowerCase().includes('trạng nguyên'));

export const SUBJECTS: Subject[] = [
  'Toán Lớp 1', 'Toán Lớp 2', 'Toán Lớp 3', 'Toán Lớp 4', 'Toán Lớp 5', 'Toán Lớp 9',
  'Tiếng Việt Lớp 1', 'Tiếng Việt Lớp 2', 'Tiếng Việt Lớp 3', 'Tiếng Việt Lớp 4', 'Tiếng Việt Lớp 5', 'Ngữ văn Lớp 9',
  'Tiếng Anh Lớp 1', 'Tiếng Anh Lớp 2', 'Tiếng Anh Lớp 3', 'Tiếng Anh Lớp 4', 'Tiếng Anh Lớp 5', 'Tiếng Anh Lớp 9',
  ...TRANG_NGUYEN_SUBJECTS
];

export const PREDEFINED_TOPICS: Record<Subject, string[]> = {
  'Toán Lớp 1': [],
  'Toán Lớp 2': [],
  'Toán Lớp 3': [],
  'Toán Lớp 4': [],
  'Toán Lớp 5': [],
  'Toán Lớp 9': [],
  'Tiếng Việt Lớp 1': [
    'Ôn tập các âm, vần đã học',
    'Phân biệt chính tả c/k, g/gh, ng/ngh; các âm đầu dễ nhầm l/n, s/x, ch/tr',
    'Kết hợp các tiếng để tạo thành từ, kết hợp các từ ngữ để tạo thành câu',
    'Mở rộng vốn từ theo các chủ điểm quen thuộc (Gia đình, nhà trường, thiên nhiên, bạn bè...)',
    'Câu đố (Câu đố vui dân gian, câu đố tìm con vật, đồ vật đơn giản)',
    'Sắp xếp các chữ để tạo thành từ, sắp xếp các từ để tạo thành câu',
    'Chữ cái (Nhận biết chữ hoa, chữ thường; ghép cặp chữ; tìm chữ còn thiếu; sắp xếp bảng chữ cái)',
    'Âm và vần (Nhận biết âm, vần; đọc vần; ghép tiếng; phân biệt các vần dễ nhầm)',
    'Tiếng (Tách tiếng thành âm đầu, vần, thanh; ghép tiếng từ âm và vần)',
    'Thanh điệu (Thanh ngang, sắc, huyền, hỏi, ngã, nặng)',
    'Đọc tiếng (Đọc đúng tiếng chứa âm, vần đã học)',
    'Đọc từ (Đọc và hiểu nghĩa từ đơn giản)',
    'Đọc câu (Chọn câu đúng, điền từ còn thiếu, sắp xếp câu)',
    'Đọc đoạn văn (Đọc hiểu đoạn ngắn, trả lời câu hỏi)',
    'Chính tả (Chọn chữ đúng, điền âm đầu, vần, dấu thanh, sửa lỗi chính tả)',
    'Viết (Viết chữ, viết tiếng, viết câu ngắn)',
    'Kể chuyện (Sắp xếp tranh, chọn nội dung đúng, trả lời câu hỏi về câu chuyện)'
  ],
  'Tiếng Việt Lớp 2': [],
  'Tiếng Việt Lớp 3': [],
  'Tiếng Việt Lớp 4': [],
  'Tiếng Việt Lớp 5': [],
  'Ngữ văn Lớp 9': [],
  'Tiếng Anh Lớp 1': [],
  'Tiếng Anh Lớp 2': [],
  'Tiếng Anh Lớp 3': [],
  'Tiếng Anh Lớp 4': [],
  'Tiếng Anh Lớp 5': [],
  'Tiếng Anh Lớp 9': [],
  'Trạng Nguyên Tiếng Việt Lớp 1': [
    'Chính tả c/k, g/gh, ng/ngh và âm đầu l/n, s/x, ch/tr',
    'Ghép âm, vần, thanh điệu và cấu tạo tiếng',
    'Giải câu đố dân gian và đố vui con vật, đồ vật',
    'Mở rộng vốn từ theo chủ điểm Gia đình, Nhà trường, Thiên nhiên',
    'Sắp xếp chữ thành từ, sắp xếp từ thành câu hoàn chỉnh',
    'Đọc hiểu đoạn văn ngắn & Câu hỏi tư duy',
    'Thi thử Vòng Sơ khảo - Cấp Trường Lớp 1',
    'Thi thử Vòng Hương - Vòng Hội (Nâng cao) Lớp 1'
  ],
  'Trạng Nguyên Tiếng Việt Lớp 2': [
    'Chính tả âm đầu và vần dễ nhầm (ch/tr, s/x, r/d/gi, hỏi/ngã)',
    'Từ chỉ sự vật, hoạt động, đặc điểm & Mở rộng vốn từ',
    'Các kiểu câu Ai là gì? Ai làm gì? Ai thế nào?',
    'Ca dao, tục ngữ và câu đố dân gian Lớp 2',
    'Dấu chấm, dấu phẩy, dấu hỏi chấm, dấu chấm than',
    'Đọc hiểu đoạn văn & Cảm nhận nội dung bài đọc',
    'Thi thử Vòng Sơ khảo - Cấp Trường Lớp 2',
    'Thi thử Vòng Hương - Cấp Huyện Lớp 2'
  ],
  'Trạng Nguyên Tiếng Việt Lớp 3': [
    'Biện pháp tu từ So sánh và Nhân hóa',
    'Từ cùng nghĩa, từ trái nghĩa & Mở rộng vốn từ Lớp 3',
    'Chính tả, sửa lỗi dùng từ và đặt câu hỏi (Khi nào, Ở đâu, Vì sao)',
    'Ca dao, tục ngữ, thành ngữ & Câu đố dân gian Lớp 3',
    'Câu kể, câu hỏi, câu khiến, câu cảm & Dấu câu',
    'Đọc hiểu văn bản và cảm thụ chi tiết nghệ thuật',
    'Thi thử Vòng Sơ khảo - Cấp Trường Lớp 3',
    'Thi thử Vòng Hương - Vòng Hội (Cấp Huyện/Tỉnh) Lớp 3'
  ],
  'Trạng Nguyên Tiếng Việt Lớp 4': [
    'Cấu tạo tiếng, từ đơn, từ ghép và từ láy',
    'Danh từ, động từ, tính từ & Mở rộng vốn từ theo chủ điểm',
    'Chủ ngữ, vị ngữ, trạng ngữ & Dấu ngoặc kép, dấu hai chấm',
    'Thành ngữ, tục ngữ, ca dao & Giải đố chữ Lớp 4',
    'Biện pháp tu từ (So sánh, Nhân hóa) & Cảm thụ văn học',
    'Đọc hiểu đoạn văn, thơ và tìm ý chính',
    'Thi thử Vòng Hương - Cấp Trường/Huyện Lớp 4',
    'Thi thử Vòng Hội - Vòng Đình (Cấp Tỉnh) Lớp 4'
  ],
  'Trạng Nguyên Tiếng Việt Lớp 5': [
    'Từ đồng nghĩa, từ trái nghĩa, từ đồng âm và từ nhiều nghĩa',
    'Đại từ, kết từ (quan hệ từ) và liên kết câu trong đoạn văn',
    'Câu đơn, câu ghép & Quan hệ ý nghĩa giữa các vế câu ghép',
    'Thành ngữ, tục ngữ, ca dao & Đố chữ trí tuệ Lớp 5',
    'Biện pháp tu từ (Điệp từ, Điệp ngữ, So sánh, Nhân hóa) & Cảm thụ',
    'Đọc hiểu văn bản văn học, nghị luận thiếu nhi',
    'Thi thử Vòng Hương - Vòng Hội (Cấp Huyện/Tỉnh) Lớp 5',
    'Thi thử Vòng Đình - Trạng Nguyên Tiếng Việt Quốc gia Lớp 5'
  ]
};
