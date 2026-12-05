import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Plus, Users, Send, BookOpen, Trash2, CheckCircle, CheckCircle2, AlertCircle, Loader2, Sparkles, FileText, BarChart3, ChevronRight, User, Clock, Award, BrainCircuit, X, Library, Upload, FileUp, Download, CheckSquare, Square, Eye, Copy, HelpCircle, Home, Volume2, Mic, Play, Languages, Camera, Folder, Target, Pencil, Key, Search, Bot, ScanLine, QrCode, Gamepad2, Share2, Link2, Check, Calendar, Save } from 'lucide-react';
import { db, auth, serverTimestamp, handleFirestoreError, OperationType, parseDate, cleanFirestoreData } from '../firebase';
import { collection, addDoc, query, where, onSnapshot, deleteDoc, doc, getDocs, orderBy, writeBatch, updateDoc } from 'firebase/firestore';
import { ClassRoom, Subject, SUBJECTS, TRANG_NGUYEN_SUBJECTS, isTrangNguyenSubject, isVietnameseOrTrangNguyenSubject, VietnameseQuestionFormatId, getVietnameseQuestionFormatMeta, Question, Assignment, QuizResult, PronunciationResult, UserProfile, QuizTemplate, PREDEFINED_TOPICS, DEFAULT_SCHOOL_YEAR, DEFAULT_USER_SCHOOL_YEAR, buildAvailableSchoolYears } from '../types';
import { generateQuestions, generateQuestionsFromContent, analyzeStudentPerformance, generateQuestionsFromFiles } from '../services/gemini';
import { LazyQuestionImage } from './LazyQuestionImage';
import { QuestionEditorCard } from './QuestionEditorCard';
import { VietnameseFormatSelector } from './VietnameseFormatSelector';
import Markdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import { formatMathSymbols } from '../services/mathUtils';
import { getOrderedOptionEntries, normalizeOptionKey, normalizeQuestions, getEffectiveQuestionType, formatQuestionCorrectSummary } from '../utils/questionOptions';
import * as XLSX from 'xlsx';
import { VocabularyIllustration } from './VocabularyIllustration';
import { SpeakingPractice } from './SpeakingPractice';
import Quiz from './Quiz';
import ScanGrading from './ScanGrading';
import TeacherEducationalGames from './TeacherEducationalGames';

type TeacherTab = 'CLASSES' | 'CREATE_QUIZ' | 'TRANG_NGUYEN' | 'LIBRARY' | 'STUDENTS' | 'RESULTS' | 'GAMES' | 'SCAN_GRADING';

interface TeacherDashboardProps {
  userProfile?: UserProfile | null;
  selectedSchoolYear?: string;
  onChangeSchoolYear?: (year: string) => void;
}

export default function TeacherDashboard({ userProfile, selectedSchoolYear: selectedSchoolYearProp, onChangeSchoolYear: onChangeSchoolYearProp }: TeacherDashboardProps) {
  const currentTeacherUid = userProfile?.uid || auth.currentUser?.uid || (() => {
    try {
      const local = localStorage.getItem('localUserSession');
      if (local) return JSON.parse(local).uid;
    } catch (e) {}
    return null;
  })();

  const [teacherProfile, setTeacherProfile] = useState<UserProfile | null>(userProfile || null);
  const [internalSchoolYear, setInternalSchoolYear] = useState<string>(selectedSchoolYearProp || DEFAULT_USER_SCHOOL_YEAR);
  const activeSchoolYear = selectedSchoolYearProp || internalSchoolYear;

  const handleSelectSchoolYear = (year: string) => {
    setInternalSchoolYear(year);
    onChangeSchoolYearProp?.(year);
  };

  useEffect(() => {
    if (userProfile) {
      setTeacherProfile(userProfile);
    }
    if (!currentTeacherUid) return;
    const unsub = onSnapshot(doc(db, 'users', currentTeacherUid), (docSnap) => {
      if (docSnap.exists()) {
        setTeacherProfile(docSnap.data() as UserProfile);
      }
    });
    return () => unsub();
  }, [currentTeacherUid, userProfile]);

  const teacherAllowedSubjects: Subject[] = React.useMemo(() => {
    const base: Subject[] = (teacherProfile?.allowedSubjects && teacherProfile.allowedSubjects.length > 0)
      ? [...teacherProfile.allowedSubjects]
      : [...SUBJECTS];
    const existingSet = new Set<Subject>(base);
    const matchedPrimaryGrades = new Set<string>();
    base.forEach((s) => {
      const m = s.match(/Lớp ([1-5])/);
      if (m) matchedPrimaryGrades.add(m[1]);
    });
    const tnToAdd = matchedPrimaryGrades.size > 0
      ? TRANG_NGUYEN_SUBJECTS.filter((s) => Array.from(matchedPrimaryGrades).some((g) => s.endsWith(`Lớp ${g}`)))
      : TRANG_NGUYEN_SUBJECTS;
    tnToAdd.forEach((s) => {
      if (!existingSet.has(s)) {
        base.push(s);
        existingSet.add(s);
      }
    });
    return base;
  }, [teacherProfile?.allowedSubjects]);

  const teacherTrangNguyenSubjects: Subject[] = React.useMemo(() => {
    const allowedTn = teacherAllowedSubjects.filter((s) => isTrangNguyenSubject(s));
    return allowedTn.length > 0 ? allowedTn : TRANG_NGUYEN_SUBJECTS;
  }, [teacherAllowedSubjects]);

  const [activeTab, setActiveTab] = useState<TeacherTab>('CLASSES');
  const [classes, setClasses] = useState<ClassRoom[]>([]);
  const [rawStudents, setRawStudents] = useState<UserProfile[]>([]);

  const availableSchoolYears = React.useMemo(() => {
    return buildAvailableSchoolYears([
      activeSchoolYear,
      teacherProfile?.schoolYear,
      ...classes.map(c => c.schoolYear),
      ...rawStudents.map(s => s.schoolYear)
    ]);
  }, [activeSchoolYear, teacherProfile?.schoolYear, classes, rawStudents]);

  const classYearMap = React.useMemo(() => {
    const map = new Map<string, string>();
    classes.forEach(c => {
      map.set(c.id, c.schoolYear || DEFAULT_SCHOOL_YEAR);
    });
    return map;
  }, [classes]);

  const studentYearMap = React.useMemo(() => {
    const map = new Map<string, string>();
    rawStudents.forEach(s => {
      map.set(s.uid, s.schoolYear || DEFAULT_SCHOOL_YEAR);
    });
    return map;
  }, [rawStudents]);

  const allStudents = React.useMemo(() => {
    return rawStudents.filter(s => (s.schoolYear || DEFAULT_SCHOOL_YEAR) === activeSchoolYear);
  }, [rawStudents, activeSchoolYear]);

  // Filter classes belonging to the selected school year & teacher assignment
  const assignedClasses = React.useMemo(() => {
    const yearClasses = classes.filter(c => (c.schoolYear || DEFAULT_SCHOOL_YEAR) === activeSchoolYear);
    const allowedIds = teacherProfile?.allowedClassIds;
    if (allowedIds && Array.isArray(allowedIds) && allowedIds.length > 0) {
      return yearClasses.filter(c => allowedIds.includes(c.id) || c.teacherId === currentTeacherUid);
    }
    if (allowedIds && Array.isArray(allowedIds) && allowedIds.length === 0) {
      return [];
    }
    const myClasses = yearClasses.filter(c => c.teacherId === currentTeacherUid);
    if (myClasses.length > 0) {
      return myClasses;
    }
    return yearClasses;
  }, [classes, teacherProfile?.allowedClassIds, currentTeacherUid, activeSchoolYear]);

  const assignedClassIds = React.useMemo(() => {
    return assignedClasses.map(c => c.id);
  }, [assignedClasses]);
  const [selectedClassForStudents, setSelectedClassForStudents] = useState<string | null>(null);
  const [studentSearchTerm, setStudentSearchTerm] = useState<string>('');
  
  // AI Analysis State
  const [analyzingStudent, setAnalyzingStudent] = useState<string | null>(null);
  const [analysisResult, setAnalysisResult] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [selectedStudents, setSelectedStudents] = useState<string[]>([]);
  const [batchAnalysisResults, setBatchAnalysisResults] = useState<{ name: string, email: string, class: string, analysis: string }[]>([]);
  const [isBatchAnalyzing, setIsBatchAnalyzing] = useState(false);
  
  // Quiz Creation State
  const [selectedClass, setSelectedClass] = useState<string>('');
  const [selectedSubject, setSelectedSubject] = useState<Subject>('Toán Lớp 2');
  const [topic, setTopic] = useState('');
  const [manualContent, setManualContent] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');
  const [preserveSourceQuestions, setPreserveSourceQuestions] = useState(false);
  const [useSourceQuestionCount, setUseSourceQuestionCount] = useState(false);
  const [selectedQuestionFormats, setSelectedQuestionFormats] = useState<VietnameseQuestionFormatId[]>([]);
  const [creationMode, setCreationMode] = useState<'topic' | 'content' | 'file'>('file');

  useEffect(() => {
    if (activeTab === 'TRANG_NGUYEN') {
      if (!isTrangNguyenSubject(selectedSubject)) {
        setSelectedSubject(teacherTrangNguyenSubjects[0] || 'Trạng Nguyên Tiếng Việt Lớp 2');
      }
      return;
    }
    if (teacherAllowedSubjects.length > 0 && !teacherAllowedSubjects.includes(selectedSubject)) {
      setSelectedSubject(teacherAllowedSubjects[0]);
    }
  }, [teacherAllowedSubjects, teacherTrangNguyenSubjects, activeTab]);
  const [questionCount, setQuestionCount] = useState(10);
  const [selectedDifficulty, setSelectedDifficulty] = useState<string>('All');
  const isEnglishSubject = Boolean(
    selectedSubject?.toLowerCase().includes('anh') || selectedSubject?.toLowerCase().includes('english')
  );
  const isTrangNguyenSelected = isTrangNguyenSubject(selectedSubject);
  const [englishPercent, setEnglishPercent] = useState<number>(() => {
    return (selectedSubject?.toLowerCase().includes('anh') || selectedSubject?.toLowerCase().includes('english')) ? 100 : 0;
  });

  useEffect(() => {
    if (isEnglishSubject) {
      setEnglishPercent(100);
    } else if (isTrangNguyenSelected) {
      setEnglishPercent(0);
    }
  }, [isEnglishSubject, isTrangNguyenSelected]);

  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingSeconds, setGeneratingSeconds] = useState(0);
  const [generatingStage, setGeneratingStage] = useState<string>('');
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generatedQuestions, setGeneratedQuestions] = useState<Question[]>([]);
  const [generatedSubjectLabel, setGeneratedSubjectLabel] = useState<string>('');
  const [assignmentTitle, setAssignmentTitle] = useState('');
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const generatedPreviewRef = React.useRef<HTMLDivElement | null>(null);
  const lastAutoTitleRef = React.useRef<string>('');

  const formatFileSize = (bytes: number) => {
    if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)}GB`;
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
    return `${Math.max(1, Math.round(bytes / 1024))}KB`;
  };

  useEffect(() => {
    if (!isGenerating) {
      setGeneratingSeconds(0);
      setGeneratingStage('');
      return;
    }
    const timer = setInterval(() => {
      setGeneratingSeconds((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [isGenerating]);

  // Camera State
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);

  // Preview & Interactive Quiz Trial State
  const [previewTab, setPreviewTab] = useState<'QUESTIONS' | 'VOCABULARY' | 'PRONUNCIATION'>('QUESTIONS');
  const [viewingQuizSubject, setViewingQuizSubject] = useState<string>('');
  const [interactiveQuizPreview, setInteractiveQuizPreview] = useState<{ questions: Question[]; subject: string; title: string } | null>(null);

  // Library State
  const [quizTemplates, setQuizTemplates] = useState<QuizTemplate[]>([]);
  const [selectedTemplates, setSelectedTemplates] = useState<string[]>([]);
  const [isAssigningFromLibrary, setIsAssigningFromLibrary] = useState(false);
  const [assignClassesByTemplate, setAssignClassesByTemplate] = useState<Record<string, string[]>>({});
  const [copiedTemplateId, setCopiedTemplateId] = useState<string | null>(null);
  const [copiedCodeId, setCopiedCodeId] = useState<string | null>(null);
  const [shareLinkPopup, setShareLinkPopup] = useState<{ id: string; title: string; url: string; convertedFromDev: boolean; paramType?: 'exam' | 'assignment' } | null>(null);
  const [assignedSuccessModal, setAssignedSuccessModal] = useState<{
    shareId: string;
    shareUrl: string;
    title: string;
    subject: string;
    questionCount: number;
    convertedFromDev: boolean;
    classNames: string[];
  } | null>(null);
  const [copiedModalKey, setCopiedModalKey] = useState<string | null>(null);
  const [customShareBaseUrl, setCustomShareBaseUrl] = useState<string>(() => {
    try {
      return localStorage.getItem('customShareBaseUrl') || '';
    } catch {
      return '';
    }
  });
  const [showCustomDomainInput, setShowCustomDomainInput] = useState<boolean>(false);

  // Results State
  const [results, setResults] = useState<QuizResult[]>([]);
  const [rawPronunciationResults, setRawPronunciationResults] = useState<PronunciationResult[]>([]);
  const [resultsSubTab, setResultsSubTab] = useState<'quiz' | 'pronunciation'>('quiz');
  const [rawAssignments, setRawAssignments] = useState<Assignment[]>([]);
  const [selectedAssignment, setSelectedAssignment] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const assignments = React.useMemo(() => {
    return rawAssignments.filter(a => {
      const year = a.schoolYear || classYearMap.get(a.classId) || DEFAULT_SCHOOL_YEAR;
      return year === activeSchoolYear;
    });
  }, [rawAssignments, classYearMap, activeSchoolYear]);

  const pronunciationResults = React.useMemo(() => {
    return rawPronunciationResults.filter(p => {
      const year = p.schoolYear || studentYearMap.get(p.uid) || DEFAULT_SCHOOL_YEAR;
      return year === activeSchoolYear;
    });
  }, [rawPronunciationResults, studentYearMap, activeSchoolYear]);

  // Reset year-dependent selections whenever activeSchoolYear changes
  useEffect(() => {
    setSelectedClass('');
    setSelectedClassForStudents(null);
    setSelectedAssignment(null);
    setSelectedStudents([]);
    setAssignClassesByTemplate({});
  }, [activeSchoolYear]);

  // View, Edit & Re-assign State
  const [editingGeneratedIndex, setEditingGeneratedIndex] = useState<number | null>(null);
  const [viewingQuiz, setViewingQuiz] = useState<Question[] | null>(null);
  const [viewingQuizTitle, setViewingQuizTitle] = useState('');
  const [viewingQuizId, setViewingQuizId] = useState<string | null>(null);
  const [viewingQuizType, setViewingQuizType] = useState<'assignment' | 'template' | null>(null);
  const [editingViewingIndex, setEditingViewingIndex] = useState<number | null>(null);
  const [viewingQuizDirty, setViewingQuizDirty] = useState(false);
  const [isSavingViewingQuiz, setIsSavingViewingQuiz] = useState(false);
  const [reassigningAssignment, setReassigningAssignment] = useState<Assignment | null>(null);
  const [reassignToClasses, setReassignToClasses] = useState<string[]>([]);
  const [isReassigning, setIsReassigning] = useState(false);
  const [confirmDeleteModal, setConfirmDeleteModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
  } | null>(null);
  const [toast, setToast] = useState<{ message: string, type: 'success' | 'error' } | null>(null);

  const handleSpeakWord = (word: string) => {
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(word);
        utterance.lang = 'en-US';
        utterance.rate = 0.85;
        window.speechSynthesis.speak(utterance);
      } catch (e) {
        console.error(e);
      }
    }
  };

  const getEnglishVocabList = (questions: Question[]) => {
    if (!questions || questions.length === 0) return [];
    let list = questions[0]?.vocabularyList || [];
    if (list.length === 0) {
      const extracted: { word: string; meaning: string }[] = [];
      const seenWords = new Set<string>();
      
      questions.forEach(q => {
        const qText = q.question || "";
        const quoteRegex = /['"“‘]([^'"“”’]{2,})['"”’]/;
        const match = qText.match(quoteRegex);
        if (match) {
          const word = match[1].trim();
          if (/^[a-zA-Z\s\-!?,.]+$/.test(word) && !seenWords.has(word.toLowerCase()) && word.length < 25) {
            seenWords.add(word.toLowerCase());
            const correctOptionText = q.options ? q.options[q.correctAnswer] : "";
            const hasVietnamese = /[àáảãạâầấẩẫậăằắẳẵặèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i.test(correctOptionText);
            let meaning = "Từ mới trong bài học";
            if (hasVietnamese && correctOptionText.length < 50) {
              meaning = correctOptionText;
            } else if (q.explanation) {
              meaning = q.explanation.replace(/^[’'"]|[’'"]$/g, '');
            }
            extracted.push({ word, meaning });
          }
        }
      });
      list = extracted;
    }

    if (list.length === 0) {
      list = [
        { word: "Vocabulary", meaning: "Từ vựng" },
        { word: "Practice", meaning: "Luyện tập" },
        { word: "English", meaning: "Tiếng Anh" },
        { word: "Student", meaning: "Học sinh" },
        { word: "Teacher", meaning: "Giáo viên" },
        { word: "School", meaning: "Trường học" }
      ];
    }
    return list;
  };

  const getTopicsForSubject = (subj: Subject, diff: string) => {
    const isEng = subj.toLowerCase().includes('anh') || subj.toLowerCase().includes('english');
    if (isEng) {
      switch (diff) {
        case 'Easy':
          return ['Nhận biết từ vựng', 'Điền chữ cái còn thiếu', 'Dịch từ Việt - Anh', 'Chọn đáp án đúng', 'Bài nghe (Listening)', 'Từ vựng & Phát âm cơ bản'];
        case 'Medium':
          return ['Hoàn thành câu tiếng Anh', 'Sắp xếp từ thành câu', 'Từ vựng theo chủ đề', 'Bài tập Đúng/Sai', 'Luyện nghe & Điền từ', 'Từ vựng & Luyện phát âm'];
        case 'Hard':
          return ['Sắp xếp câu hoàn chỉnh', 'Chọn câu đúng ngữ pháp', 'Sửa lỗi chính tả & Từ vựng', 'Phân loại từ vựng', 'Đọc hiểu đoạn văn ngắn', 'Luyện nghe & Ngữ âm nâng cao'];
        default:
          return [
            'Tổng hợp kiến thức & Từ vựng',
            'Nhận biết từ vựng', 'Điền chữ cái', 'Dịch từ vựng',
            'Hoàn thành câu', 'Sắp xếp từ', 'Từ vựng theo chủ đề',
            'Sắp xếp câu', 'Đọc hiểu & Ngữ pháp', 'Bài nghe (Listening)',
            'Từ vựng & Luyện phát âm'
          ];
      }
    }
    return PREDEFINED_TOPICS[subj] && PREDEFINED_TOPICS[subj].length > 0
      ? PREDEFINED_TOPICS[subj]
      : [
          'Ôn tập tổng hợp kiến thức',
          'Luyện tập kỹ năng cơ bản',
          'Vận dụng giải bài tập',
          'Kiểm tra định kỳ',
          'Đề thi nâng cao'
        ];
  };

  const displayedTeacherTopics = getTopicsForSubject(selectedSubject, selectedDifficulty);

  const handleImageLoaded = (index: number, imageUrl: string) => {
    setGeneratedQuestions(prev => {
      const updated = [...prev];
      if (updated[index]) {
        updated[index] = { ...updated[index], image: imageUrl };
      }
      return updated;
    });
  };

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  useEffect(() => {
    let snapshotsReceived = 0;
    const totalSnapshots = 5;

    const checkLoading = () => {
      snapshotsReceived++;
      if (snapshotsReceived >= totalSnapshots) {
        setLoading(false);
      }
    };

    const q = query(collection(db, 'classes'));
    const unsubscribeClasses = onSnapshot(q, (snapshot) => {
      const classList = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ClassRoom));
      setClasses(classList);
      checkLoading();
    }, (error) => {
      console.error('Error fetching classes:', error);
      checkLoading();
    });

    const qAssignments = currentTeacherUid
      ? query(collection(db, 'assignments'), where('teacherId', '==', currentTeacherUid))
      : query(collection(db, 'assignments'));

    const unsubscribeAssignments = onSnapshot(qAssignments, (snapshot) => {
      const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Assignment));
      list.sort((a, b) => parseDate(b.createdAt).getTime() - parseDate(a.createdAt).getTime());
      setRawAssignments(list);
      checkLoading();
    }, (error) => {
      console.error('Error fetching assignments:', error);
      checkLoading();
    });

    const qResults = query(collection(db, 'results'));
    const unsubscribeResults = onSnapshot(qResults, (snapshot) => {
      const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as QuizResult));
      list.sort((a, b) => parseDate(b.timestamp).getTime() - parseDate(a.timestamp).getTime());
      setResults(list);
      checkLoading();
    }, (error) => {
      console.error('Error fetching results:', error);
      checkLoading();
    });

    const qStudents = query(collection(db, 'users'), where('role', '==', 'student'));
    const unsubscribeStudents = onSnapshot(qStudents, (snapshot) => {
      const list = snapshot.docs.map(doc => doc.data() as UserProfile);
      setRawStudents(list);
      checkLoading();
    }, (error) => {
      console.error('Error fetching students:', error);
      checkLoading();
    });

    const qTemplates = currentTeacherUid
      ? query(collection(db, 'quiz_templates'), where('teacherId', '==', currentTeacherUid))
      : query(collection(db, 'quiz_templates'));

    const unsubscribeTemplates = onSnapshot(qTemplates, (snapshot) => {
      const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as QuizTemplate));
      list.sort((a, b) => parseDate(b.createdAt).getTime() - parseDate(a.createdAt).getTime());
      setQuizTemplates(list);
      checkLoading();
    }, (error) => {
      console.error('Error fetching templates:', error);
      checkLoading();
    });

    const qPronunciation = query(collection(db, 'pronunciation_results'));
    const unsubscribePronunciation = onSnapshot(qPronunciation, (snapshot) => {
      const list = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as PronunciationResult));
      list.sort((a, b) => parseDate(b.timestamp).getTime() - parseDate(a.timestamp).getTime());
      setRawPronunciationResults(list);
    }, (error) => {
      console.error('Error fetching pronunciation results:', error);
    });

    return () => {
      unsubscribeClasses();
      unsubscribeAssignments();
      unsubscribeResults();
      unsubscribeStudents();
      unsubscribeTemplates();
      unsubscribePronunciation();
    };
  }, [currentTeacherUid]);

  const startCamera = async () => {
    setCameraError(null);
    setIsCameraOpen(true);
    try {
      if (!navigator?.mediaDevices?.getUserMedia) {
        setCameraError('Trình duyệt không hỗ trợ mở camera trực tiếp. Vui lòng nhấn "Dùng máy ảnh thiết bị" bên dưới hoặc chọn ảnh có sẵn.');
        return;
      }
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }
      });
      streamRef.current = mediaStream;
      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
      }
    } catch (err: any) {
      console.warn('Camera access unavailable or permission denied:', err?.name || err?.message || err);
      if (err?.name === 'NotAllowedError' || err?.message?.includes('Permission denied')) {
        setCameraError('Quyền truy cập Camera bị từ chối hoặc bị hạn chế bởi trình duyệt/iFrame. Thầy cô vui lòng nhấn nút "Dùng máy ảnh thiết bị" bên dưới hoặc tải ảnh có sẵn.');
      } else {
        setCameraError('Không thể mở camera tự động. Thầy cô có thể nhấn "Dùng máy ảnh thiết bị" bên dưới hoặc chọn ảnh từ máy.');
      }
    }
  };

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    setIsCameraOpen(false);
    setCameraError(null);
  };

  const capturePhoto = () => {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => {
        if (blob) {
          const timestamp = new Date().toLocaleTimeString('vi-VN').replace(/:/g, '-');
          const file = new File([blob], `Anh_chup_camera_${timestamp}.jpg`, { type: 'image/jpeg' });
          setUploadedFiles(prev => [...prev, file]);
          stopCamera();
          setToast({ message: 'Đã chụp và lưu ảnh tài liệu thành công!', type: 'success' });
        }
      }, 'image/jpeg', 0.92);
    }
  };

  const handleNativeCameraCapture = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setUploadedFiles(prev => [...prev, ...Array.from(e.target.files!)]);
      setToast({ message: 'Đã thêm ảnh chụp camera!', type: 'success' });
      stopCamera();
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      setUploadedFiles(prev => [...prev, ...Array.from(e.target.files!)]);
    }
  };

  const handleGenerate = async () => {
    const trimmedTopic = topic.trim();
    const trimmedContent = manualContent.trim();
    const isTrangNguyenMode = activeTab === 'TRANG_NGUYEN' || isTrangNguyenSelected;
    const effectiveSubject: Subject =
      activeTab === 'TRANG_NGUYEN' && !isTrangNguyenSubject(selectedSubject)
        ? (teacherTrangNguyenSubjects[0] || 'Trạng Nguyên Tiếng Việt Lớp 2')
        : selectedSubject;

    if (creationMode === 'topic' && !trimmedTopic && !isTrangNguyenMode) {
      const msg = 'Vui lòng nhập hoặc chọn một chủ đề bài học trước khi tạo đề thi.';
      setGenerateError(msg);
      setToast({ message: msg, type: 'error' });
      return;
    }
    if (creationMode === 'content' && !trimmedContent) {
      const msg = 'Vui lòng nhập hoặc dán nội dung văn bản nguồn trước khi tạo đề thi.';
      setGenerateError(msg);
      setToast({ message: msg, type: 'error' });
      return;
    }
    if (creationMode === 'file' && uploadedFiles.length === 0) {
      const msg = 'Vui lòng tải lên ít nhất 1 tệp tài liệu hoặc chụp ảnh trước khi tạo đề thi.';
      setGenerateError(msg);
      setToast({ message: msg, type: 'error' });
      return;
    }

    const effectiveTopic = trimmedTopic || `Tổng hợp kiến thức & Đề thi thử ${effectiveSubject}`;
    setGenerateError(null);
    setIsGenerating(true);
    try {
      let questions: Question[];
      const effectiveEnglishPercent = isEnglishSubject ? 100 : isTrangNguyenSubject(effectiveSubject) ? 0 : englishPercent;
      const activeQuestionFormats =
        isVietnameseOrTrangNguyenSubject(effectiveSubject) && selectedQuestionFormats.length > 0
          ? selectedQuestionFormats
          : undefined;
      if (creationMode === 'topic') {
        questions = await generateQuestions(
          effectiveSubject,
          effectiveTopic,
          questionCount,
          customInstructions,
          selectedDifficulty,
          effectiveEnglishPercent,
          activeQuestionFormats
        );
      } else if (creationMode === 'content') {
        questions = await generateQuestionsFromContent(
          effectiveSubject,
          trimmedContent,
          questionCount,
          customInstructions,
          selectedDifficulty,
          effectiveEnglishPercent,
          { preserveSourceQuestions, useSourceQuestionCount, questionFormats: activeQuestionFormats }
        );
      } else {
        questions = await generateQuestionsFromFiles(
          effectiveSubject,
          uploadedFiles,
          questionCount,
          customInstructions,
          selectedDifficulty,
          effectiveEnglishPercent,
          {
            preserveSourceQuestions,
            useSourceQuestionCount,
            questionFormats: activeQuestionFormats,
            onProgress: (statusText) => setGeneratingStage(statusText),
          }
        );
      }

      const normalized = normalizeQuestions(questions).filter(
        (q) => q && typeof q.question === 'string' && q.question.trim().length > 0
      );
      if (normalized.length === 0) {
        throw new Error('Hệ thống chưa trích xuất được câu hỏi nào từ yêu cầu này. Vui lòng thử lại hoặc đổi chủ đề/tài liệu khác.');
      }

      setGeneratedQuestions(normalized);
      setEditingGeneratedIndex(null);
      setGeneratedSubjectLabel(effectiveSubject);
      
      // Set default title if empty or if it still holds the previous auto-generated title
      if (!assignmentTitle.trim() || assignmentTitle.trim() === lastAutoTitleRef.current) {
        let nextTitle = `Đề ôn tập ${effectiveSubject}`;
        if (creationMode === 'topic') {
          nextTitle = trimmedTopic
            ? (isTrangNguyenSubject(effectiveSubject) ? `Ôn thi ${effectiveSubject}: ${trimmedTopic}` : `Đề ôn tập: ${trimmedTopic}`)
            : `Đề Ôn thi ${effectiveSubject}`;
        } else {
          nextTitle = isTrangNguyenSubject(effectiveSubject) ? `Đề Ôn thi ${effectiveSubject}` : `Đề ôn tập ${effectiveSubject}`;
        }
        lastAutoTitleRef.current = nextTitle;
        setAssignmentTitle(nextTitle);
      }

      setToast({
        message: `Đã tạo đề thi thành công (${normalized.length} câu hỏi)! Xem trước & giao bài ngay bên dưới.`,
        type: 'success'
      });

      setTimeout(() => {
        generatedPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 140);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Lỗi khi tạo câu hỏi. Vui lòng thử lại.';
      setGenerateError(errorMessage);
      setToast({ message: errorMessage, type: 'error' });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleSaveToLibrary = async () => {
    if (!assignmentTitle || generatedQuestions.length === 0 || !currentTeacherUid) return;
    
    try {
      const sanitizedQuestions = normalizeQuestions(generatedQuestions).map((q) => cleanFirestoreData(q));
      await addDoc(collection(db, 'quiz_templates'), {
        teacherId: currentTeacherUid,
        title: assignmentTitle,
        subject: selectedSubject,
        questions: sanitizedQuestions,
        createdAt: serverTimestamp()
      });
      setToast({ message: 'Đã lưu đề thi (kèm hình ảnh minh họa) vào thư viện thành công!', type: 'success' });
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'quiz_templates');
      setToast({ message: 'Lỗi khi lưu đề thi.', type: 'error' });
    }
  };

  const handleUpdateGeneratedQuestion = (index: number, updated: Question) => {
    setGeneratedQuestions((prev) => prev.map((q, idx) => (idx === index ? updated : q)));
    setEditingGeneratedIndex(null);
    setToast({ message: `Đã lưu chỉnh sửa Câu ${index + 1}!`, type: 'success' });
  };

  const handleDeleteGeneratedQuestion = (index: number) => {
    setGeneratedQuestions((prev) => prev.filter((_, idx) => idx !== index));
    setEditingGeneratedIndex((prev) => {
      if (prev === null) return null;
      if (prev === index) return null;
      return prev > index ? prev - 1 : prev;
    });
    setToast({ message: `Đã xóa Câu ${index + 1}.`, type: 'success' });
  };

  const handleAddGeneratedQuestion = (effectiveSubject?: Subject) => {
    const newQ: Question = {
      id: `q_manual_${Date.now()}`,
      question: '',
      options: { A: '', B: '', C: '', D: '' },
      correctAnswer: 'A',
      explanation: '',
      difficulty: 'Medium',
    };
    const nextIndex = generatedQuestions.length;
    setGeneratedQuestions((prev) => [...prev, newQ]);
    if (effectiveSubject && !generatedSubjectLabel) {
      setGeneratedSubjectLabel(effectiveSubject);
    }
    if (!assignmentTitle.trim()) {
      const subj = effectiveSubject || selectedSubject;
      const autoTitle = isTrangNguyenSubject(subj) ? `Đề Ôn thi ${subj}` : `Đề ôn tập ${subj}`;
      lastAutoTitleRef.current = autoTitle;
      setAssignmentTitle(autoTitle);
    }
    setEditingGeneratedIndex(nextIndex);
    setTimeout(() => {
      generatedPreviewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 120);
  };

  const openQuizViewer = (
    questions: Question[],
    title: string,
    id: string,
    type: 'assignment' | 'template',
    subjectLabel?: string,
    editFirstQuestion = false
  ) => {
    const normalized = normalizeQuestions(questions);
    setViewingQuiz(normalized);
    setViewingQuizTitle(title);
    setViewingQuizId(id);
    setViewingQuizType(type);
    setViewingQuizSubject(subjectLabel || '');
    setViewingQuizDirty(false);
    setEditingViewingIndex(editFirstQuestion && normalized.length > 0 ? 0 : null);
  };

  const closeQuizViewer = () => {
    setViewingQuiz(null);
    setViewingQuizId(null);
    setViewingQuizType(null);
    setViewingQuizSubject('');
    setEditingViewingIndex(null);
    setViewingQuizDirty(false);
  };

  const handleUpdateViewingQuestion = (index: number, updated: Question) => {
    setViewingQuiz((prev) => (prev ? prev.map((q, idx) => (idx === index ? updated : q)) : prev));
    setEditingViewingIndex(null);
    setViewingQuizDirty(true);
    setToast({ message: `Đã cập nhật Câu ${index + 1}. Bấm "Lưu thay đổi" để lưu vào hệ thống.`, type: 'success' });
  };

  const handleDeleteViewingQuestion = (index: number) => {
    setViewingQuiz((prev) => (prev ? prev.filter((_, idx) => idx !== index) : prev));
    setEditingViewingIndex((prev) => {
      if (prev === null) return null;
      if (prev === index) return null;
      return prev > index ? prev - 1 : prev;
    });
    setViewingQuizDirty(true);
  };

  const handleAddViewingQuestion = () => {
    const newQ: Question = {
      id: `q_manual_${Date.now()}`,
      question: '',
      options: { A: '', B: '', C: '', D: '' },
      correctAnswer: 'A',
      explanation: '',
      difficulty: 'Medium',
    };
    const nextIdx = viewingQuiz ? viewingQuiz.length : 0;
    setViewingQuiz((prev) => (prev ? [...prev, newQ] : [newQ]));
    setEditingViewingIndex(nextIdx);
    setViewingQuizDirty(true);
  };

  const handleSaveViewingQuizChanges = async () => {
    if (!viewingQuizId || !viewingQuizType || !viewingQuiz) return;
    if (editingViewingIndex !== null) {
      setToast({ message: 'Vui lòng bấm "Lưu câu hỏi" hoặc "Hủy" ở câu đang sửa trước khi lưu toàn bộ đề.', type: 'error' });
      return;
    }
    const trimmedTitle = viewingQuizTitle.trim();
    if (!trimmedTitle) {
      setToast({ message: 'Vui lòng nhập tiêu đề đề thi.', type: 'error' });
      return;
    }
    if (viewingQuiz.length === 0) {
      setToast({ message: 'Đề thi phải có ít nhất 1 câu hỏi.', type: 'error' });
      return;
    }

    const sanitizedQuestions = normalizeQuestions(viewingQuiz);
    const firestoreQuestions = sanitizedQuestions.map((q) => cleanFirestoreData(q));
    const collectionName = viewingQuizType === 'assignment' ? 'assignments' : 'quiz_templates';

    setIsSavingViewingQuiz(true);
    try {
      await updateDoc(doc(db, collectionName, viewingQuizId), {
        title: trimmedTitle,
        questions: firestoreQuestions,
      });

      if (viewingQuizType === 'template') {
        setQuizTemplates((prev) =>
          prev.map((t) =>
            t.id === viewingQuizId ? { ...t, title: trimmedTitle, questions: sanitizedQuestions } : t
          )
        );
      } else {
        setRawAssignments((prev) =>
          prev.map((a) =>
            a.id === viewingQuizId ? { ...a, title: trimmedTitle, questions: sanitizedQuestions } : a
          )
        );
      }

      setViewingQuiz(sanitizedQuestions);
      setViewingQuizTitle(trimmedTitle);
      setViewingQuizDirty(false);
      setToast({ message: 'Đã lưu các thay đổi của đề thi thành công!', type: 'success' });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `${collectionName}/${viewingQuizId}`);
      setToast({ message: 'Lỗi khi lưu thay đổi đề thi.', type: 'error' });
    } finally {
      setIsSavingViewingQuiz(false);
    }
  };

  const buildPublicShareUrl = (id: string, overrideBaseUrl?: string, paramType: 'exam' | 'assignment' = 'exam') => {
    const customBase = (overrideBaseUrl !== undefined ? overrideBaseUrl : customShareBaseUrl).trim().replace(/\/+$/, '');
    if (customBase) {
      const normalized = /^https?:\/\//i.test(customBase) ? customBase : `https://${customBase}`;
      return {
        url: `${normalized}/?${paramType}=${encodeURIComponent(id)}`,
        convertedFromDev: false
      };
    }

    let origin = window.location.origin;
    let convertedFromDev = false;
    // AI Studio's private dev URL (ais-dev-...) blocks all Gmail accounts except the app owner (redirects to aistudio.google.com/404).
    // Automatically switch to the public/shared URL (ais-pre-...) so students & other accounts can open the link.
    if (/^https?:\/\/ais-dev-/i.test(origin)) {
      origin = origin.replace(/^(https?:\/\/)ais-dev-/i, '$1ais-pre-');
      convertedFromDev = true;
    }

    const cleanPath = window.location.pathname.replace(/\/+$/, '');
    return {
      url: `${origin}${cleanPath}/?${paramType}=${encodeURIComponent(id)}`,
      convertedFromDev
    };
  };

  const copyTextToClipboard = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fallback below
    }
    try {
      const textArea = document.createElement('textarea');
      textArea.value = text;
      textArea.style.position = 'fixed';
      textArea.style.left = '-9999px';
      textArea.style.top = '-9999px';
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textArea);
      return ok;
    } catch {
      return false;
    }
  };

  const getAssignmentShareId = (as: Assignment): string => {
    if (as.templateId) return as.templateId;
    const matchedTemplate = quizTemplates.find(
      t => t.id && t.title === as.title && t.subject === as.subject
    );
    return matchedTemplate?.id || as.id;
  };

  const handleAssignFromLibrary = async (template: QuizTemplate) => {
    const targetClasses = template.id ? (assignClassesByTemplate[template.id] || []) : [];
    if (targetClasses.length === 0 || !currentTeacherUid) {
      setToast({ message: 'Vui lòng chọn ít nhất một lớp học để giao đề.', type: 'error' });
      return;
    }

    setIsAssigningFromLibrary(true);
    try {
      const batch = writeBatch(db);
      const assignedClassNames: string[] = [];
      let firstAssignmentId = '';

      const sanitizedTemplateQuestions = normalizeQuestions(template.questions).map((q) => cleanFirestoreData(q));
      targetClasses.forEach(classId => {
        const newAssignmentRef = doc(collection(db, 'assignments'));
        if (!firstAssignmentId) firstAssignmentId = newAssignmentRef.id;
        batch.set(newAssignmentRef, {
          classId,
          teacherId: currentTeacherUid,
          templateId: template.id || null,
          schoolYear: classYearMap.get(classId) || activeSchoolYear,
          title: template.title,
          subject: template.subject,
          questions: sanitizedTemplateQuestions,
          createdAt: serverTimestamp()
        });

        const className = classes.find(c => c.id === classId)?.name || classId;
        assignedClassNames.push(className);
      });

      await batch.commit();

      // Use the exact same ?exam=<templateId> link as the Share button next to each exam title
      const shareId = template.id || firstAssignmentId;
      const { url: shareUrl, convertedFromDev } = buildPublicShareUrl(shareId, undefined, 'exam');

      // Clear selected classes for this template
      if (template.id) {
        setAssignClassesByTemplate(prev => ({ ...prev, [template.id!]: [] }));
      }

      // Open modal immediately with the unified copyable link
      setAssignedSuccessModal({
        shareId,
        shareUrl,
        title: template.title,
        subject: template.subject,
        questionCount: template.questions.length,
        convertedFromDev,
        classNames: assignedClassNames
      });

      setToast({ message: `Đã giao đề thi cho ${targetClasses.length} lớp thành công!`, type: 'success' });
      setIsAssigningFromLibrary(false);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'assignments');
      setToast({ message: 'Lỗi khi giao đề thi.', type: 'error' });
      setIsAssigningFromLibrary(false);
    }
  };

  const handleDeleteTemplate = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!id) return;
    const template = quizTemplates.find(t => t.id === id);
    setConfirmDeleteModal({
      isOpen: true,
      title: 'Xác nhận xóa mẫu đề thi',
      message: `Bạn có đồng ý xóa đề thi "${template?.title || ''}" khỏi thư viện không?`,
      onConfirm: async () => {
        // Optimistic UI update
        setQuizTemplates(prev => prev.filter(t => t.id !== id));
        if (viewingQuizId === id) {
          closeQuizViewer();
        }
        try {
          await deleteDoc(doc(db, 'quiz_templates', id));
          setToast({ message: 'Đã xóa đề thi khỏi thư viện thành công!', type: 'success' });
        } catch (error) {
          console.error('Lỗi khi xóa mẫu đề:', error);
          handleFirestoreError(error, OperationType.DELETE, `quiz_templates/${id}`);
          setToast({ message: 'Lỗi khi xóa đề thi.', type: 'error' });
        }
      }
    });
  };

  const handleCopyShareLink = async (
    targetId: string,
    title: string,
    overrideBaseUrl?: string,
    paramType: 'exam' | 'assignment' = 'exam'
  ) => {
    const { url: shareUrl, convertedFromDev } = buildPublicShareUrl(targetId, overrideBaseUrl, paramType);
    const copiedOk = await copyTextToClipboard(shareUrl);

    setCopiedTemplateId(targetId);
    setShareLinkPopup({ id: targetId, title, url: shareUrl, convertedFromDev, paramType });
    setToast({
      message: copiedOk
        ? `Đã sao chép link chia sẻ đề "${title}"!`
        : 'Đã tạo link chia sẻ! Bạn có thể chọn và sao chép link trong hộp thông báo.',
      type: 'success'
    });

    setTimeout(() => {
      setCopiedTemplateId(prev => (prev === targetId ? null : prev));
    }, 2500);
  };

  const handleCopyModalLink = async (key: string, textToCopy: string, label: string) => {
    const ok = await copyTextToClipboard(textToCopy);
    setCopiedModalKey(key);
    setToast({
      message: ok ? `Đã sao chép ${label}!` : 'Vui lòng bôi đen ô đường dẫn để sao chép.',
      type: 'success'
    });
    setTimeout(() => {
      setCopiedModalKey(prev => (prev === key ? null : prev));
    }, 2500);
  };

  const handleCopyExamCode = async (templateId: string) => {
    const copiedOk = await copyTextToClipboard(templateId);
    setCopiedCodeId(templateId);
    setToast({
      message: copiedOk ? `Đã sao chép mã đề: ${templateId}` : 'Hãy bôi đen mã đề để sao chép.',
      type: 'success'
    });
    setTimeout(() => {
      setCopiedCodeId(prev => (prev === templateId ? null : prev));
    }, 2500);
  };

  const handleSendToClass = async () => {
    if (!selectedClass || !assignmentTitle || generatedQuestions.length === 0 || !currentTeacherUid) return;
    
    try {
      const matchedTemplate = quizTemplates.find(
        t => t.id && t.title === assignmentTitle && t.subject === selectedSubject
      );
      const sanitizedQuestions = normalizeQuestions(generatedQuestions).map((q) => cleanFirestoreData(q));
      const docRef = await addDoc(collection(db, 'assignments'), {
        classId: selectedClass,
        teacherId: currentTeacherUid,
        templateId: matchedTemplate?.id || null,
        schoolYear: classYearMap.get(selectedClass) || activeSchoolYear,
        title: assignmentTitle,
        subject: selectedSubject,
        questions: sanitizedQuestions,
        createdAt: serverTimestamp()
      });

      const shareId = matchedTemplate?.id || docRef.id;
      const { url: shareUrl, convertedFromDev } = buildPublicShareUrl(shareId, undefined, 'exam');
      const className = classes.find(c => c.id === selectedClass)?.name || selectedClass;

      setAssignedSuccessModal({
        shareId,
        shareUrl,
        title: assignmentTitle,
        subject: selectedSubject,
        questionCount: generatedQuestions.length,
        convertedFromDev,
        classNames: [className]
      });

      setToast({ message: 'Đã gửi đề bài vào lớp thành công!', type: 'success' });
      setGeneratedQuestions([]);
      setEditingGeneratedIndex(null);
      setAssignmentTitle('');
      setTopic('');
      setManualContent('');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'assignments');
      setToast({ message: 'Lỗi khi gửi đề bài.', type: 'error' });
    }
  };

  const handleDeleteAssignment = (id: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!id) return;
    const assignment = assignments.find(a => a.id === id);
    setConfirmDeleteModal({
      isOpen: true,
      title: 'Xác nhận xóa đề thi',
      message: `Bạn có đồng ý xóa đề thi "${assignment?.title || ''}" không?`,
      onConfirm: async () => {
        // Optimistic UI update
        setRawAssignments(prev => prev.filter(a => a.id !== id));
        if (viewingQuizId === id) {
          closeQuizViewer();
        }
        try {
          await deleteDoc(doc(db, 'assignments', id));
          setToast({ message: 'Đã xóa đề thi thành công!', type: 'success' });
        } catch (error) {
          console.error('Lỗi khi xóa đề thi:', error);
          handleFirestoreError(error, OperationType.DELETE, `assignments/${id}`);
          setToast({ message: 'Lỗi khi xóa đề thi.', type: 'error' });
        }
      }
    });
  };

  const handleAnalyze = async (student: UserProfile) => {
    const studentResults = results.filter(r => r.uid === student.uid);
    if (studentResults.length === 0) {
      setToast({ message: 'Học sinh này chưa có kết quả làm bài để phân tích.', type: 'error' });
      return;
    }

    setIsAnalyzing(true);
    setAnalyzingStudent(student.displayName || student.email);
    try {
      const analysis = await analyzeStudentPerformance(student.displayName || student.email, studentResults);
      setAnalysisResult(analysis);
    } catch (error) {
      setToast({ message: 'Lỗi khi phân tích dữ liệu.', type: 'error' });
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleBatchAnalyze = async () => {
    if (selectedStudents.length === 0) return;
    
    setIsBatchAnalyzing(true);
    const newBatchResults: { name: string, email: string, class: string, analysis: string }[] = [];
    
    try {
      for (const studentUid of selectedStudents) {
        const student = allStudents.find(s => s.uid === studentUid);
        if (!student) continue;
        
        const studentResults = results.filter(r => r.uid === studentUid);
        if (studentResults.length === 0) continue;
        
        const analysis = await analyzeStudentPerformance(student.displayName || student.email, studentResults);
        newBatchResults.push({
          name: student.displayName || 'N/A',
          email: student.email,
          class: classes.find(c => c.id === student.classId)?.name || 'Chưa xếp lớp',
          analysis
        });
      }
      setBatchAnalysisResults(newBatchResults);
      setToast({ message: `Đã hoàn thành phân tích cho ${newBatchResults.length} học sinh.`, type: 'success' });
    } catch (error) {
      setToast({ message: 'Lỗi khi phân tích hàng loạt.', type: 'error' });
    } finally {
      setIsBatchAnalyzing(false);
    }
  };

  const handleReassign = async () => {
    if (!reassigningAssignment || reassignToClasses.length === 0 || !currentTeacherUid) return;

    setIsReassigning(true);
    try {
      const shareId = getAssignmentShareId(reassigningAssignment);
      const linkedTemplateId =
        reassigningAssignment.templateId ||
        quizTemplates.find(t => t.id && t.title === reassigningAssignment.title && t.subject === reassigningAssignment.subject)?.id ||
        null;

      const batch = writeBatch(db);
      const assignedClassNames: string[] = [];
      const sanitizedReassignQuestions = normalizeQuestions(reassigningAssignment.questions).map((q) => cleanFirestoreData(q));
      reassignToClasses.forEach(classId => {
        const newAssignmentRef = doc(collection(db, 'assignments'));
        batch.set(newAssignmentRef, {
          classId,
          teacherId: currentTeacherUid,
          templateId: linkedTemplateId,
          schoolYear: classYearMap.get(classId) || activeSchoolYear,
          title: reassigningAssignment.title,
          subject: reassigningAssignment.subject,
          questions: sanitizedReassignQuestions,
          createdAt: serverTimestamp()
        });
        assignedClassNames.push(classes.find(c => c.id === classId)?.name || classId);
      });
      await batch.commit();

      const { url: shareUrl, convertedFromDev } = buildPublicShareUrl(shareId, undefined, 'exam');
      setAssignedSuccessModal({
        shareId,
        shareUrl,
        title: reassigningAssignment.title,
        subject: reassigningAssignment.subject,
        questionCount: reassigningAssignment.questions.length,
        convertedFromDev,
        classNames: assignedClassNames
      });

      setToast({ message: `Đã giao lại đề thi cho ${reassignToClasses.length} lớp thành công!`, type: 'success' });
      setReassigningAssignment(null);
      setReassignToClasses([]);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'assignments');
      setToast({ message: 'Lỗi khi giao lại đề thi.', type: 'error' });
    } finally {
      setIsReassigning(false);
    }
  };

  const exportToExcel = () => {
    if (batchAnalysisResults.length === 0) return;
    
    const data = batchAnalysisResults.map(r => ({
      'Họ tên': r.name,
      'Email': r.email,
      'Lớp': r.class,
      'Kết quả phân tích': r.analysis
    }));
    
    const worksheet = XLSX.utils.json_to_sheet(data);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Phân tích học sinh");
    
    XLSX.writeFile(workbook, `Phan_tich_hoc_sinh_${new Date().toLocaleDateString('vi-VN')}.xlsx`);
  };

  const handleExportStudentAccountsForTeacher = () => {
    const filtered = allStudents.filter(s => {
      const isStudentInAssignedClass = assignedClassIds.length === 0 || (s.classId && assignedClassIds.includes(s.classId));
      const matchesClass = selectedClassForStudents 
        ? s.classId === selectedClassForStudents 
        : isStudentInAssignedClass;
      const searchLower = studentSearchTerm.toLowerCase().trim();
      const normalizedEmail = s.email ? s.email.replace(/@tuanlo\.vn$/i, '@lightedu.vn') : '';
      const username = normalizedEmail ? normalizedEmail.replace(/@lightedu\.vn$/i, '') : '';
      const matchesSearch = !searchLower || (
        (s.displayName && s.displayName.toLowerCase().includes(searchLower)) ||
        normalizedEmail.toLowerCase().includes(searchLower) ||
        username.toLowerCase().includes(searchLower)
      );
      return matchesClass && matchesSearch;
    });

    if (filtered.length === 0) {
      setToast({ message: 'Không tìm thấy học sinh nào để xuất file Excel!', type: 'error' });
      return;
    }

    const data = filtered.map((student, index) => {
      const className = classes.find(c => c.id === student.classId)?.name || student.classId || 'Chưa xếp lớp';
      const normalizedEmail = student.email ? student.email.replace(/@tuanlo\.vn$/i, '@lightedu.vn') : '';
      const username = normalizedEmail ? normalizedEmail.replace(/@lightedu\.vn$/i, '') : '---';
      const password = (student as any).password || '123456';
      return {
        'STT': index + 1,
        'Năm học': student.schoolYear || activeSchoolYear,
        'Họ và tên học sinh': student.displayName || 'Chưa cập nhật',
        'Lớp': className,
        'Tên đăng nhập / Mã HS': username,
        'Email đầy đủ': normalizedEmail || '---',
        'Mật khẩu': password,
        'Trường học': student.schoolName || '---',
        'Xã/Phường': student.communeName || '---',
        'Tỉnh/Thành phố': student.provinceName || '---'
      };
    });

    const worksheet = XLSX.utils.json_to_sheet(data);
    worksheet['!cols'] = [
      { wch: 6 },  // STT
      { wch: 14 }, // Năm học
      { wch: 25 }, // Họ và tên
      { wch: 15 }, // Lớp
      { wch: 25 }, // Tên đăng nhập
      { wch: 32 }, // Email
      { wch: 15 }, // Mật khẩu
      { wch: 25 }, // Trường
      { wch: 20 }, // Xã
      { wch: 20 }  // Tỉnh
    ];

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Tai_Khoan_Hoc_Sinh");

    const classNameStr = selectedClassForStudents 
      ? classes.find(c => c.id === selectedClassForStudents)?.name || selectedClassForStudents 
      : 'Tat_Ca_Cac_Lop';

    XLSX.writeFile(workbook, `Tai_Khoan_Hoc_Sinh_${activeSchoolYear}_Lop_${classNameStr.replace(/\s+/g, '_')}.xlsx`);
  };

  const normalizeExamText = (text?: string | null) =>
    (text || '').trim().toLowerCase().replace(/\s+/g, ' ');

  const filteredResults = results.filter(r => {
    const selectedAsObj = selectedAssignment && !selectedAssignment.startsWith('template_')
      ? assignments.find(a => a.id === selectedAssignment)
      : null;
    const directAsObj = r.assignmentId && !r.assignmentId.startsWith('template_')
      ? rawAssignments.find(a => a.id === r.assignmentId)
      : null;
    const student = allStudents.find(s => s.uid === r.uid);
    const resultClassId = r.classId || directAsObj?.classId || student?.classId;
    const resultSchoolYear =
      directAsObj?.schoolYear ||
      (directAsObj?.classId ? classYearMap.get(directAsObj.classId) : undefined) ||
      r.schoolYear ||
      (resultClassId ? classYearMap.get(resultClassId) : undefined) ||
      studentYearMap.get(r.uid) ||
      DEFAULT_SCHOOL_YEAR;

    const matchesSelectedAsObj = Boolean(
      selectedAsObj && (
        r.assignmentId === selectedAsObj.id ||
        (selectedAsObj.templateId &&
          (r.sharedTemplateId === selectedAsObj.templateId || r.assignmentId === `template_${selectedAsObj.templateId}`) &&
          (!selectedAsObj.classId || resultClassId === selectedAsObj.classId)) ||
        ((r.sharedTemplateId || r.assignmentId?.startsWith('template_')) &&
          normalizeExamText(r.topic) === normalizeExamText(selectedAsObj.title) &&
          normalizeExamText(r.subject) === normalizeExamText(selectedAsObj.subject) &&
          (!selectedAsObj.classId || resultClassId === selectedAsObj.classId))
      )
    );

    if (resultSchoolYear !== activeSchoolYear && !matchesSelectedAsObj) return false;

    const matchesAssignment = !selectedAssignment
      || r.assignmentId === selectedAssignment
      || (selectedAssignment.startsWith('template_') && (
        r.sharedTemplateId === selectedAssignment.replace('template_', '') ||
        r.assignmentId === selectedAssignment
      ))
      || matchesSelectedAsObj;
    const matchesAssignedClasses = assignedClassIds.length === 0 || (student?.classId && assignedClassIds.includes(student.classId)) || (r.classId && assignedClassIds.includes(r.classId));
    return matchesAssignment && matchesAssignedClasses;
  });

  if (loading) {
    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center">
        <Loader2 className="w-12 h-12 text-stone-900 animate-spin mb-4" />
        <p className="text-stone-500 font-mono uppercase tracking-widest text-xs">Đang tải dữ liệu...</p>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 md:py-8 space-y-6 md:space-y-8">
      {/* Home button when not on main classes tab */}
      {activeTab !== 'CLASSES' && (
        <div className="flex justify-start">
          <button
            onClick={() => setActiveTab('CLASSES')}
            className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-xs rounded-xl transition-all shadow-sm border border-indigo-100"
          >
            <Home className="w-4 h-4" />
            <span>Quay lại Trang chủ</span>
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex bg-white p-1.5 rounded-full border border-stone-200/90 shadow-sm w-full md:w-fit mx-auto overflow-x-auto no-scrollbar">
        <div className="flex min-w-max md:min-w-0 w-full justify-center gap-1">
          <button 
            onClick={() => setActiveTab('CLASSES')}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-full text-xs md:text-sm font-semibold transition-all whitespace-nowrap ${
              activeTab === 'CLASSES' 
                ? 'bg-[#00A66C] text-white shadow-md shadow-emerald-600/20' 
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <Users className="w-4 h-4" />
            Lớp học & Đề thi
          </button>
          <button 
            onClick={() => setActiveTab('CREATE_QUIZ')}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-full text-xs md:text-sm font-semibold transition-all whitespace-nowrap ${
              activeTab === 'CREATE_QUIZ' 
                ? 'bg-[#00A66C] text-white shadow-md shadow-emerald-600/20' 
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            Tạo đề thi tự động
          </button>
          <button 
            onClick={() => {
              setActiveTab('TRANG_NGUYEN');
              if (!isTrangNguyenSubject(selectedSubject)) {
                setSelectedSubject(teacherTrangNguyenSubjects[0] || 'Trạng Nguyên Tiếng Việt Lớp 2');
              }
              setCreationMode('topic');
              setEnglishPercent(0);
            }}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-full text-xs md:text-sm font-semibold transition-all whitespace-nowrap ${
              activeTab === 'TRANG_NGUYEN' 
                ? 'bg-rose-600 text-white shadow-md shadow-rose-600/20' 
                : 'text-rose-700 hover:text-rose-900 hover:bg-rose-50/70'
            }`}
          >
            <Award className={`w-4 h-4 ${activeTab === 'TRANG_NGUYEN' ? 'text-amber-200' : 'text-rose-600'}`} />
            Ôn thi Trạng Nguyên TV
          </button>
          <button 
            onClick={() => setActiveTab('LIBRARY')}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-full text-xs md:text-sm font-semibold transition-all whitespace-nowrap ${
              activeTab === 'LIBRARY' 
                ? 'bg-[#00A66C] text-white shadow-md shadow-emerald-600/20' 
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <BookOpen className="w-4 h-4" />
            Thư viện đề thi
          </button>
          <button 
            onClick={() => setActiveTab('STUDENTS')}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-full text-xs md:text-sm font-semibold transition-all whitespace-nowrap ${
              activeTab === 'STUDENTS' 
                ? 'bg-[#00A66C] text-white shadow-md shadow-emerald-600/20' 
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <User className="w-4 h-4" />
            Học sinh
          </button>
          <button 
            onClick={() => setActiveTab('RESULTS')}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-full text-xs md:text-sm font-semibold transition-all whitespace-nowrap ${
              activeTab === 'RESULTS' 
                ? 'bg-[#00A66C] text-white shadow-md shadow-emerald-600/20' 
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            Kết quả học tập
          </button>
          <button 
            onClick={() => setActiveTab('GAMES')}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-full text-xs md:text-sm font-semibold transition-all whitespace-nowrap ${
              activeTab === 'GAMES' 
                ? 'bg-amber-500 text-white shadow-md shadow-amber-500/20' 
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <Gamepad2 className="w-4 h-4 text-amber-500" />
            Trò chơi học tập
          </button>
          <button 
            onClick={() => setActiveTab('SCAN_GRADING')}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-full text-xs md:text-sm font-semibold transition-all whitespace-nowrap ${
              activeTab === 'SCAN_GRADING' 
                ? 'bg-blue-600 text-white shadow-md shadow-blue-600/20' 
                : 'text-stone-600 hover:text-stone-900'
            }`}
          >
            <ScanLine className="w-4 h-4" />
            Quét mã chấm bài
          </button>
        </div>
      </div>

      {/* Teaching Assignment Banner with Interactive School Year Selector */}
      <div className="bg-gradient-to-r from-emerald-950 via-stone-900 to-indigo-950 text-white p-5 rounded-3xl shadow-xl border border-emerald-900/40 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-3 bg-emerald-500/20 rounded-2xl border border-emerald-500/30 text-emerald-400 shrink-0">
            <BookOpen className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-base md:text-lg font-bold text-white flex items-center gap-2 flex-wrap">
              Phân công giảng dạy
              <span className="text-[10px] uppercase font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                Giáo viên
              </span>
            </h2>
            <p className="text-xs text-stone-300 mt-0.5">
              Tài khoản: <strong className="text-emerald-300">{teacherProfile?.displayName || 'Giáo viên'}</strong>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          {/* Interactive School Year Selector */}
          <div className="bg-amber-400/15 backdrop-blur-md px-3 py-1.5 rounded-2xl border border-amber-400/40 flex items-center gap-2">
            <Calendar className="w-4 h-4 text-amber-300 shrink-0" />
            <span className="text-amber-200 font-bold whitespace-nowrap">Năm học:</span>
            <select
              value={activeSchoolYear}
              onChange={(e) => handleSelectSchoolYear(e.target.value)}
              className="bg-white text-stone-900 font-extrabold text-xs px-2.5 py-1 rounded-xl outline-none focus:ring-2 focus:ring-amber-400 cursor-pointer"
              aria-label="Chọn năm học cho giáo viên"
            >
              {availableSchoolYears.map(year => (
                <option key={year} value={year}>
                  {year}{year === DEFAULT_USER_SCHOOL_YEAR ? ' (Mặc định)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="bg-white/10 backdrop-blur-md px-3 py-2 rounded-2xl border border-white/10 flex items-center gap-2">
            <Users className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="text-stone-300 font-medium">Lớp ({activeSchoolYear}):</span>
            <span className="font-bold text-white">
              {teacherProfile?.allowedClassIds && teacherProfile.allowedClassIds.length > 0
                ? (assignedClasses.length > 0 ? assignedClasses.map(c => c.name).join(', ') : `Chưa có lớp năm ${activeSchoolYear}`)
                : (assignedClasses.length > 0 ? `${assignedClasses.length} lớp` : `Chưa có lớp năm ${activeSchoolYear}`)}
            </span>
          </div>
          <div className="bg-white/10 backdrop-blur-md px-3 py-2 rounded-2xl border border-white/10 flex items-center gap-2">
            <Languages className="w-4 h-4 text-blue-400 shrink-0" />
            <span className="text-stone-300 font-medium">Môn được phân công:</span>
            <span className="font-bold text-white">
              {teacherProfile?.allowedSubjects && teacherProfile.allowedSubjects.length > 0
                ? teacherProfile.allowedSubjects.join(', ')
                : 'Tất cả các môn'}
            </span>
          </div>
        </div>
      </div>

      {activeTab === 'CLASSES' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Classes List */}
          <div className="lg:col-span-1 space-y-6">
            <div className="bg-white p-6 rounded-2xl border border-stone-200 shadow-sm">
              <div className="flex items-center justify-between mb-6">
                <h3 className="text-lg font-bold text-stone-900 flex items-center gap-2">
                  <Users className="w-5 h-5 text-emerald-600" />
                  Danh sách lớp học ({assignedClasses.length})
                </h3>
              </div>

              <div className="space-y-2">
                {assignedClasses.length === 0 ? (
                  <div className="text-center py-8 border border-dashed border-stone-100 rounded-xl">
                    <p className="text-xs text-stone-400 italic">Bạn chưa được phân công lớp học nào.</p>
                    <p className="text-[10px] text-stone-400 mt-1">Vui lòng liên hệ Admin để được phân công lớp.</p>
                  </div>
                ) : (
                  assignedClasses.map(cls => (
                    <motion.div 
                      whileHover={{ scale: 1.02, x: 5 }}
                      key={cls.id} 
                      className="p-4 rounded-xl border border-indigo-100 bg-indigo-50/30 hover:bg-white hover:shadow-md transition-all group"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shadow-sm">
                            <Users className="w-4 h-4" />
                          </div>
                          <p className="font-bold text-stone-900 group-hover:text-indigo-600 transition-colors">{cls.name}</p>
                        </div>
                        <span className="text-[10px] font-mono text-indigo-600 bg-indigo-100 px-2 py-0.5 rounded uppercase font-bold">Mã: {cls.id}</span>
                      </div>
                    </motion.div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Assignments List */}
          <div className="lg:col-span-2 space-y-6">
            <div className="bg-white p-8 rounded-2xl border border-stone-200 shadow-sm">
              <h3 className="text-xl font-bold text-stone-900 mb-8 flex items-center gap-2">
                <FileText className="w-6 h-6 text-blue-600" />
                Đề thi đã giao
              </h3>

              <div className="space-y-4">
                {assignments.length === 0 ? (
                  <div className="text-center py-12 border-2 border-dashed border-stone-100 rounded-2xl">
                    <p className="text-stone-400 italic">Bạn chưa giao đề thi nào.</p>
                    <button onClick={() => setActiveTab('CREATE_QUIZ')} className="mt-4 text-indigo-600 font-bold hover:underline flex items-center gap-2 mx-auto">
                      <Plus className="w-4 h-4" />
                      Tạo đề ngay
                    </button>
                  </div>
                ) : (
                  assignments.map(as => (
                    <motion.div 
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      whileHover={{ y: -2, boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1)' }}
                      key={as.id} 
                      className="flex items-center justify-between p-6 bg-white border border-stone-100 rounded-2xl hover:border-indigo-200 transition-all group overflow-hidden gap-4"
                    >
                      <div className="flex items-center gap-4 min-w-0 flex-1">
                        <div className="w-14 h-14 shrink-0 rounded-2xl bg-indigo-50 flex items-center justify-center text-indigo-600 group-hover:bg-indigo-600 group-hover:text-white transition-all shadow-sm">
                          <FileText className="w-7 h-7" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 mb-1 flex-wrap">
                            <span className="text-[10px] font-mono text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded uppercase tracking-widest font-bold">{as.subject}</span>
                            <span className="text-[10px] font-mono text-blue-600 bg-blue-50 px-2 py-0.5 rounded font-bold">Lớp: {classes.find(c => c.id === as.classId)?.name || 'N/A'}</span>
                          </div>
                          <h4 className="font-bold text-stone-900 group-hover:text-indigo-600 transition-colors break-all line-clamp-2" title={as.title}>{as.title}</h4>
                          <p className="text-xs text-stone-500 mt-1 flex items-center gap-2">
                            <Clock className="w-3 h-3" />
                            {as.questions.length} câu hỏi • {as.createdAt ? parseDate(as.createdAt).toLocaleDateString('vi-VN') : 'Đang xử lý...'}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 relative z-10">
                        {(() => {
                          const shareId = getAssignmentShareId(as);
                          return (
                            <button
                              type="button"
                              onClick={() => handleCopyShareLink(shareId, as.title, undefined, 'exam')}
                              className={`p-3 rounded-xl transition-all hover:scale-110 active:scale-95 shadow-sm border cursor-pointer ${
                                copiedTemplateId === shareId
                                  ? 'bg-emerald-100 text-emerald-700 border-emerald-200'
                                  : 'text-indigo-600 hover:bg-indigo-50 bg-white border-stone-50'
                              }`}
                              title="Sao chép link đề thi gửi học sinh"
                            >
                              {copiedTemplateId === shareId ? <Check className="w-5 h-5" /> : <Share2 className="w-5 h-5" />}
                            </button>
                          );
                        })()}
                        <button 
                          type="button"
                          onClick={() => openQuizViewer(as.questions, as.title, as.id, 'assignment', as.subject, false)}
                          className="p-3 text-emerald-600 hover:bg-emerald-50 rounded-xl transition-all hover:scale-110 active:scale-95 shadow-sm bg-white border border-stone-50 cursor-pointer"
                          title="Xem & sửa nội dung đề"
                        >
                          <Eye className="w-5 h-5" />
                        </button>
                        <button 
                          type="button"
                          onClick={() => openQuizViewer(as.questions, as.title, as.id, 'assignment', as.subject, true)}
                          className="p-3 text-sky-600 hover:bg-sky-50 rounded-xl transition-all hover:scale-110 active:scale-95 shadow-sm bg-white border border-stone-50 cursor-pointer"
                          title="Sửa câu hỏi & đáp án đề thi"
                        >
                          <Pencil className="w-5 h-5" />
                        </button>
                        <button 
                          onClick={() => {
                            setReassigningAssignment(as);
                            setReassignToClasses([]);
                          }}
                          className="p-3 text-amber-600 hover:bg-amber-50 rounded-xl transition-all hover:scale-110 active:scale-95 shadow-sm bg-white border border-stone-50"
                          title="Giao lại cho lớp khác"
                        >
                          <Copy className="w-5 h-5" />
                        </button>
                        <button 
                          onClick={() => {
                            setSelectedAssignment(as.id);
                            setActiveTab('RESULTS');
                          }}
                          className="p-3 text-blue-600 hover:bg-blue-50 rounded-xl transition-all hover:scale-110 active:scale-95 shadow-sm bg-white border border-stone-50"
                          title="Xem kết quả"
                        >
                          <BarChart3 className="w-5 h-5" />
                        </button>
                        <button 
                          onClick={(e) => handleDeleteAssignment(as.id, e)}
                          className="p-3 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-xl transition-all hover:scale-110 active:scale-95 shadow-sm bg-white border border-stone-50"
                          title="Xóa đề thi"
                        >
                          <Trash2 className="w-5 h-5" />
                        </button>
                      </div>
                    </motion.div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {(activeTab === 'CREATE_QUIZ' || activeTab === 'TRANG_NGUYEN') && (() => {
        const isTrangNguyenTab = activeTab === 'TRANG_NGUYEN';
        const subjectChoices = isTrangNguyenTab ? TRANG_NGUYEN_SUBJECTS : teacherAllowedSubjects;
        const trangNguyenTemplates = quizTemplates.filter((t) => isTrangNguyenSubject(t.subject));
        const adminClassTopicsForSubject = Array.from(
          new Set(
            [
              ...assignedClasses,
              ...(activeSchoolYear === '2026-2027'
                ? classes.filter((c) => (c.schoolYear || DEFAULT_SCHOOL_YEAR) === '2025-2026')
                : [])
            ].flatMap((cls) => cls.customTopics?.[selectedSubject] || [])
          )
        );
        const suggestedTopics = Array.from(
          new Set([
            ...adminClassTopicsForSubject,
            ...(PREDEFINED_TOPICS[selectedSubject] || [])
          ])
        );

        return (
        <div className="max-w-4xl mx-auto space-y-6">
          <div className={`bg-white p-6 sm:p-10 rounded-[28px] border shadow-sm space-y-8 ${
            isTrangNguyenTab ? 'border-rose-200/80' : 'border-stone-200/80'
          }`}>
            {/* Header Banner */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-stone-100">
              <div className="flex items-center gap-4">
                <div className={`w-14 h-14 rounded-2xl border flex items-center justify-center shrink-0 shadow-xs ${
                  isTrangNguyenTab
                    ? 'bg-rose-50 border-rose-200 text-rose-600'
                    : 'bg-[#E6F7F0] border-[#CCF0E1] text-[#00A66C]'
                }`}>
                  {isTrangNguyenTab ? <Award className="w-7 h-7" /> : <Sparkles className="w-7 h-7" />}
                </div>
                <div>
                  <h3 className="text-2xl sm:text-3xl font-extrabold text-stone-900 tracking-tight">
                    {isTrangNguyenTab ? 'Ôn thi Trạng Nguyên Tiếng Việt' : 'Thiết kế đề thi tự động'}
                  </h3>
                  <p className="text-xs sm:text-sm text-stone-500 mt-1">
                    {isTrangNguyenTab
                      ? 'Ra đề ôn thi Trạng Nguyên Tiếng Việt Lớp 1 – Lớp 5 (từ tệp, chủ đề chuẩn cuộc thi hoặc văn bản) và giao cho lớp ngay'
                      : 'Tạo đề thi phù hợp với nhu cầu học tập của bạn'}
                  </p>
                </div>
              </div>

              {isTrangNguyenTab ? (
                <div className="flex items-center gap-3 text-xs text-stone-500 font-semibold shrink-0">
                  <span>{trangNguyenTemplates.length} đề trong thư viện</span>
                  <span aria-hidden="true">·</span>
                  <span>{assignments.filter((a) => isTrangNguyenSubject(a.subject)).length} đề đã giao</span>
                </div>
              ) : (
                <div className="hidden sm:flex items-center justify-center relative w-28 h-20 shrink-0 select-none">
                  <div className="absolute top-1 right-2 w-14 h-16 bg-[#E6F7F0] border border-[#CCF0E1] rounded-xl p-2 shadow-xs transform rotate-6">
                    <div className="space-y-1.5 pt-1">
                      <div className="w-full h-1 bg-[#00A66C] rounded-full" />
                      <div className="w-3/4 h-1 bg-[#00A66C]/40 rounded-full" />
                      <div className="w-4/5 h-1 bg-[#00A66C]/40 rounded-full" />
                    </div>
                  </div>
                  <div className="relative z-10 w-11 h-11 bg-white border-2 border-stone-200 rounded-2xl shadow-md flex items-center justify-center -rotate-3">
                    <div className="w-7 h-5 bg-stone-900 rounded-md flex items-center justify-center gap-1">
                      <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-ping" />
                      <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full" />
                    </div>
                  </div>
                  <div className="absolute bottom-1 left-2 w-10 h-2.5 bg-amber-400 rounded-full border border-amber-500 rotate-45 shadow-xs" />
                </div>
              )}
            </div>

            {isTrangNguyenTab && (
              <div className="space-y-2.5">
                <span className="text-xs font-bold text-stone-700 block">Chọn nhanh khối lớp Trạng Nguyên Tiếng Việt</span>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                  {TRANG_NGUYEN_SUBJECTS.map((tnSubj, idx) => {
                    const active = selectedSubject === tnSubj;
                    return (
                      <button
                        key={tnSubj}
                        type="button"
                        onClick={() => {
                          setSelectedSubject(tnSubj);
                          setEnglishPercent(0);
                        }}
                        className={`py-2.5 px-3 rounded-xl border text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                          active
                            ? 'bg-rose-600 border-rose-600 text-white shadow-sm'
                            : 'bg-stone-50 border-stone-200 text-stone-700 hover:border-rose-300 hover:bg-rose-50/50'
                        }`}
                      >
                        Lớp {idx + 1}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-8">
              {/* Subject & Question Count Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* MÔN HỌC */}
                <div className="bg-white border border-stone-200/90 rounded-2xl p-5 space-y-3 shadow-xs">
                  <div className="flex items-center gap-2.5">
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                      isTrangNguyenTab ? 'bg-rose-50 text-rose-600' : 'bg-[#E6F7F0] text-[#00A66C]'
                    }`}>
                      {isTrangNguyenTab ? <Award className="w-4 h-4" /> : <BookOpen className="w-4 h-4" />}
                    </div>
                    <span className="text-xs font-bold uppercase tracking-wider text-stone-800">
                      {isTrangNguyenTab ? 'KHỐI LỚP ÔN THI' : 'MÔN HỌC'}
                    </span>
                  </div>
                  <div className="relative">
                    <select 
                      value={selectedSubject}
                      onChange={(e) => setSelectedSubject(e.target.value as Subject)}
                      className="w-full p-3.5 pr-10 rounded-xl border border-stone-200 outline-none focus:border-[#00A66C] focus:ring-1 focus:ring-[#00A66C] appearance-none bg-stone-50/50 font-bold text-stone-800 text-sm transition-all cursor-pointer"
                    >
                      {subjectChoices.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <div className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none text-stone-400">
                      <ChevronRight className="w-4 h-4 rotate-90" />
                    </div>
                  </div>
                  {isTrangNguyenTab && (
                    <div className="pt-1 flex items-center gap-2 flex-wrap">
                      {[
                        { value: 'All', label: 'Tất cả vòng thi' },
                        { value: 'Easy', label: 'Sơ khảo (Dễ)' },
                        { value: 'Medium', label: 'Vòng Hương (Vừa)' },
                        { value: 'Hard', label: 'Vòng Hội / Đình (Khó)' }
                      ].map((d) => (
                        <button
                          key={d.value}
                          type="button"
                          onClick={() => setSelectedDifficulty(d.value)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                            selectedDifficulty === d.value
                              ? 'bg-rose-600 text-white border-rose-600'
                              : 'bg-stone-50 text-stone-600 border-stone-200 hover:border-rose-300'
                          }`}
                        >
                          {d.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* SỐ LƯỢNG CÂU HỎI */}
                <div className="bg-white border border-stone-200/90 rounded-2xl p-5 space-y-3 shadow-xs">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-full bg-[#EBF5FF] flex items-center justify-center text-[#2563EB] shrink-0">
                      <FileText className="w-4 h-4" />
                    </div>
                    <span className="text-xs font-bold uppercase tracking-wider text-stone-800">SỐ LƯỢNG CÂU HỎI</span>
                  </div>
                  <div className="relative">
                    <select 
                      value={useSourceQuestionCount && creationMode !== 'topic' ? 'source' : String(questionCount)}
                      onChange={(e) => {
                        if (e.target.value === 'source') {
                          setUseSourceQuestionCount(true);
                        } else {
                          setUseSourceQuestionCount(false);
                          setQuestionCount(Number(e.target.value));
                        }
                      }}
                      className="w-full p-3.5 pr-10 rounded-xl border border-stone-200 outline-none focus:border-[#00A66C] focus:ring-1 focus:ring-[#00A66C] appearance-none bg-stone-50/50 font-bold text-stone-800 text-sm transition-all cursor-pointer"
                    >
                      {creationMode !== 'topic' && (
                        <option value="source">Theo đúng số câu hỏi trong file tài liệu</option>
                      )}
                      {[5, 10, 15, 20, 30].map(n => <option key={n} value={String(n)}>{n} câu trắc nghiệm</option>)}
                    </select>
                    <div className="absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none text-stone-400">
                      <ChevronRight className="w-4 h-4 rotate-90" />
                    </div>
                  </div>
                  <p className="text-[11px] text-stone-500 pt-0.5">
                    {useSourceQuestionCount && creationMode !== 'topic' ? (
                      <>Đang chọn <strong className="text-amber-700 font-bold">giữ nguyên số câu hỏi trong tài liệu gửi lên</strong>.</>
                    ) : (
                      <>Gợi ý: Chọn <strong className={isTrangNguyenTab ? 'text-rose-600 font-bold' : 'text-[#00A66C] font-bold'}>10</strong> hoặc <strong className={isTrangNguyenTab ? 'text-rose-600 font-bold' : 'text-[#00A66C] font-bold'}>20</strong> câu hỏi để tạo đề ôn thi nhanh chóng và hiệu quả!</>
                    )}
                  </p>
                </div>
              </div>

              {/* TỈ LỆ CÂU HỎI TIẾNG ANH (SONG NGỮ) - KHÔNG HIỂN THỊ VỚI TIẾNG ANH & TRẠNG NGUYÊN TIẾNG VIỆT */}
              {!isEnglishSubject && !isTrangNguyenSelected && (
                <div className="bg-white border border-stone-200/90 rounded-2xl p-5 space-y-4 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full bg-indigo-50 flex items-center justify-center text-indigo-600 shrink-0">
                        <Languages className="w-4 h-4" />
                      </div>
                      <div>
                        <span className="text-xs font-bold uppercase tracking-wider text-stone-800">TỈ LỆ CÂU HỎI TIẾNG ANH (SONG NGỮ)</span>
                        <p className="text-[11px] text-stone-500">Tùy chỉnh tỷ lệ câu hỏi song ngữ hoặc tiếng Anh trong đề thi tự động</p>
                      </div>
                    </div>
                    <span className="text-xs font-bold px-3 py-1 rounded-full bg-emerald-50 text-[#00A66C] border border-emerald-200">
                      {englishPercent}% Tiếng Anh {englishPercent === 0 ? '(100% Tiếng Việt)' : ''}
                    </span>
                  </div>

                  {/* Quick Selection Buttons (0% to 100%) */}
                  <div className="grid grid-cols-4 sm:grid-cols-6 lg:grid-cols-11 gap-1.5">
                    {[0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((pct) => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => setEnglishPercent(pct)}
                        className={`py-2 px-1 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                          englishPercent === pct
                            ? 'bg-[#00A66C] border-[#00A66C] text-white shadow-xs scale-[1.02]'
                            : 'bg-stone-50 border-stone-200 text-stone-600 hover:border-emerald-300 hover:bg-emerald-50/50'
                        }`}
                      >
                        {pct}%
                      </button>
                    ))}
                  </div>

                  {/* Range Slider & Live Count Breakdown */}
                  <div className="bg-emerald-50/30 border border-emerald-100 rounded-xl p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-bold text-stone-500">
                      <span className="text-stone-600">0% (Thuần Việt)</span>
                      <span className="text-emerald-700 font-extrabold">50% (Song ngữ)</span>
                      <span className="text-emerald-800 font-extrabold">100% (Hoàn toàn TA)</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="10"
                      value={englishPercent}
                      onChange={(e) => setEnglishPercent(Number(e.target.value))}
                      className="w-full accent-[#00A66C] cursor-pointer h-2 bg-stone-200 rounded-lg"
                    />
                    <div className="flex flex-wrap items-center justify-between text-xs text-stone-700 font-medium gap-2">
                      <span className="flex items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full bg-[#00A66C]" />
                        Dự kiến: <strong className="text-[#00A66C]">{Math.round(questionCount * (englishPercent / 100))} câu Tiếng Anh</strong>
                        {englishPercent === 0 && <span className="text-emerald-700 font-bold ml-1">(Thuần Tiếng Việt)</span>}
                      </span>
                      <span className="text-stone-500">
                        {englishPercent === 0
                          ? '100% câu hỏi bằng Tiếng Việt'
                          : englishPercent === 100
                            ? '100% câu hỏi bằng Tiếng Anh'
                            : `${questionCount - Math.round(questionCount * (englishPercent / 100))} câu Tiếng Việt (Tổng: ${questionCount} câu)`}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* CHỌN NGUỒN TÀI LIỆU */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 text-stone-800 font-bold text-xs uppercase tracking-wider">
                  <Folder className="w-4 h-4 text-amber-700 fill-amber-100" />
                  CHỌN NGUỒN TÀI LIỆU
                </div>

                {/* Segmented Pills Bar */}
                <div className="bg-[#F3F4F6] p-1.5 rounded-full flex items-center gap-1.5 w-full">
                  <button 
                    onClick={() => setCreationMode('file')}
                    className={`px-6 py-2.5 rounded-full text-xs font-bold transition-all flex items-center justify-center gap-2 flex-1 sm:flex-initial cursor-pointer ${
                      creationMode === 'file' 
                        ? 'bg-white text-[#00A66C] border-2 border-[#00A66C] shadow-xs' 
                        : 'text-stone-600 hover:text-stone-900'
                    }`}
                  >
                    <Upload className="w-4 h-4" />
                    Tải tệp lên
                  </button>
                  <button 
                    onClick={() => setCreationMode('topic')}
                    className={`px-6 py-2.5 rounded-full text-xs font-bold transition-all flex items-center justify-center gap-2 flex-1 sm:flex-initial cursor-pointer ${
                      creationMode === 'topic' 
                        ? 'bg-white text-[#00A66C] border-2 border-[#00A66C] shadow-xs' 
                        : 'text-stone-600 hover:text-stone-900'
                    }`}
                  >
                    <Pencil className="w-4 h-4" />
                    Nhập chủ đề
                  </button>
                  <button 
                    onClick={() => setCreationMode('content')}
                    className={`px-6 py-2.5 rounded-full text-xs font-bold transition-all flex items-center justify-center gap-2 flex-1 sm:flex-initial cursor-pointer ${
                      creationMode === 'content' 
                        ? 'bg-white text-[#00A66C] border-2 border-[#00A66C] shadow-xs' 
                        : 'text-stone-600 hover:text-stone-900'
                    }`}
                  >
                    <FileText className="w-4 h-4" />
                    Nhập văn bản
                  </button>
                </div>

                {/* Mode Content */}
                {creationMode === 'file' ? (
                  <div key="creation-mode-file" className="space-y-4 pt-1">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      {/* Upload Files Option */}
                      <div className="relative group">
                        <input 
                          type="file" 
                          id="file-upload"
                          multiple
                          accept=".doc,.docx,.pdf,.xlsx,.xls,.txt,image/*"
                          onChange={handleFileChange}
                          className="hidden"
                        />
                        <label 
                          htmlFor="file-upload" 
                          className="cursor-pointer flex flex-col items-center justify-center text-center p-6 bg-[#E6F7F0]/40 border-2 border-[#00A66C] rounded-2xl hover:bg-[#E6F7F0] transition-all min-h-[170px]"
                        >
                          <div className="w-12 h-12 rounded-full bg-[#E6F7F0] text-[#00A66C] flex items-center justify-center mb-3 shadow-xs">
                            <Upload className="w-6 h-6" />
                          </div>
                          <p className="text-sm font-extrabold text-[#00A66C] mb-1">Upload Files</p>
                          <p className="text-[11px] text-stone-500 leading-tight">Tải lên PDF, Word, Excel, ảnh (không giới hạn dung lượng)</p>
                        </label>
                      </div>

                      {/* Camera Option */}
                      <div 
                        onClick={startCamera}
                        className="cursor-pointer flex flex-col items-center justify-center text-center p-6 bg-[#F3E8FF]/30 border-2 border-[#D8B4FE] hover:border-[#A855F7] rounded-2xl hover:bg-[#F3E8FF]/60 transition-all min-h-[170px]"
                      >
                        <div className="w-12 h-12 rounded-full bg-[#F3E8FF] text-[#A855F7] flex items-center justify-center mb-3 shadow-xs">
                          <Camera className="w-6 h-6" />
                        </div>
                        <p className="text-sm font-extrabold text-[#9333EA] mb-1">Camera</p>
                        <p className="text-[11px] text-stone-500 leading-tight">Mở camera chụp ảnh tài liệu trực tiếp</p>
                      </div>

                      {/* Drag & Drop Area */}
                      <div className="relative border-2 border-dashed border-stone-200 rounded-2xl p-6 text-center flex flex-col items-center justify-center min-h-[170px] bg-stone-50/50 hover:border-stone-300 transition-all">
                        <input 
                          type="file" 
                          id="file-upload-drag"
                          multiple
                          accept=".doc,.docx,.pdf,.xlsx,.xls,.txt,image/*"
                          onChange={handleFileChange}
                          className="hidden"
                        />
                        <label htmlFor="file-upload-drag" className="cursor-pointer flex flex-col items-center justify-center text-center w-full h-full">
                          <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-500 border border-amber-200/80 flex items-center justify-center mb-2.5">
                            <Folder className="w-5 h-5 fill-amber-100" />
                          </div>
                          <p className="text-xs font-bold text-stone-700 mb-1">Hoặc kéo thả tệp tài liệu vào đây</p>
                          <p className="text-[10px] text-stone-400">Hỗ trợ: Word, PDF, Excel, TXT, ảnh — Tự động chia nhỏ tệp lớn khi tải lên</p>
                        </label>
                      </div>
                    </div>

                    {/* Hidden Native Camera Input */}
                    <input 
                      type="file" 
                      id="native-camera-input"
                      accept="image/*"
                      capture="environment"
                      onChange={handleNativeCameraCapture}
                      className="hidden"
                    />

                    {/* File List if files exist */}
                    {uploadedFiles.length > 0 && (
                      <div className="space-y-2 mt-3 p-4 bg-stone-50 rounded-2xl border border-stone-200/80">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-stone-700">Danh sách tệp/ảnh đã chọn ({uploadedFiles.length}):</span>
                          <button onClick={() => setUploadedFiles([])} className="text-[10px] text-red-500 font-bold hover:underline">Xóa tất cả</button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {uploadedFiles.map((file, idx) => (
                            <div key={idx} className="flex items-center justify-between p-3 bg-white rounded-xl border border-stone-200 shadow-xs">
                              <div className="flex items-center gap-2 overflow-hidden">
                                {file.type?.startsWith('image/') ? (
                                  <Camera className="w-4 h-4 text-purple-600 shrink-0" />
                                ) : (
                                  <FileUp className="w-4 h-4 text-[#00A66C] shrink-0" />
                                )}
                                <span className="text-xs font-bold text-stone-800 truncate max-w-[160px]">{file.name}</span>
                                <span className="text-[10px] text-stone-400 shrink-0">({formatFileSize(file.size)})</span>
                              </div>
                              <button 
                                onClick={() => setUploadedFiles(prev => prev.filter((_, i) => i !== idx))} 
                                className="text-stone-400 hover:text-red-500 p-1 hover:bg-stone-100 rounded transition-colors"
                                title="Xóa tệp này"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : creationMode === 'topic' ? (
                  <div key="creation-mode-topic" className="space-y-3 pt-1">
                    <label className="text-xs font-bold text-stone-700">
                      {isTrangNguyenSelected ? 'Chủ đề / Chuyên đề Ôn thi Trạng Nguyên Tiếng Việt' : 'Chủ đề bài học / Nội dung kiến thức'}
                    </label>
                    <input 
                      key="topic-text-input"
                      type="text" 
                      placeholder={
                        isTrangNguyenSelected
                          ? 'VD: Ca dao tục ngữ, Câu đố dân gian, Từ đồng âm - nhiều nghĩa, Thi thử Vòng Hương...'
                          : 'VD: Phương trình bậc hai, Câu bị động, Thì hiện tại đơn...'
                      }
                      value={topic ?? ''}
                      onChange={(e) => setTopic(e.target.value)}
                      className={`w-full p-4 rounded-2xl border-2 outline-none bg-white text-sm font-medium text-stone-800 shadow-xs ${
                        isTrangNguyenTab ? 'border-rose-500 focus:ring-2 focus:ring-rose-200' : 'border-[#00A66C]'
                      }`}
                    />
                    {suggestedTopics.length > 0 && (
                      <div className="space-y-2 pt-1">
                        <p className="text-[11px] font-bold text-stone-500">
                          Chọn nhanh chuyên đề gợi ý cho {selectedSubject}:
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {suggestedTopics.map((suggested) => {
                            const isPicked = topic === suggested;
                            return (
                              <button
                                key={suggested}
                                type="button"
                                onClick={() => setTopic(suggested)}
                                className={`text-left px-3.5 py-2.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                                  isPicked
                                    ? isTrangNguyenTab
                                      ? 'bg-rose-600 border-rose-600 text-white shadow-xs'
                                      : 'bg-[#00A66C] border-[#00A66C] text-white shadow-xs'
                                    : 'bg-stone-50 border-stone-200 text-stone-700 hover:border-rose-300 hover:bg-rose-50/40'
                                }`}
                              >
                                {suggested}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div key="creation-mode-content" className="space-y-2 pt-1">
                    <label className="text-xs font-bold text-stone-700">Nội dung văn bản (Hệ thống sẽ tạo câu hỏi từ đây)</label>
                    <textarea 
                      rows={5}
                      placeholder="Dán nội dung bài học, đoạn văn hoặc kiến thức cần kiểm tra vào đây..."
                      value={manualContent ?? ''}
                      onChange={(e) => setManualContent(e.target.value)}
                      className="w-full p-4 rounded-2xl border-2 border-[#00A66C] outline-none bg-white text-sm font-medium text-stone-800 shadow-xs resize-none"
                    />
                  </div>
                )}
              </div>

              {/* TIÊU ĐỀ ĐỀ THI (TÙY CHỌN) */}
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-stone-800 font-bold text-xs uppercase tracking-wider">
                  <div className="w-4 h-4 rounded bg-indigo-100 text-indigo-600 flex items-center justify-center font-mono text-[10px] font-bold shrink-0">
                    <FileText className="w-3 h-3" />
                  </div>
                  TIÊU ĐỀ ĐỀ THI (TÙY CHỌN)
                </div>
                <div className="relative flex items-center border-2 border-[#00A66C] rounded-2xl bg-white p-1 transition-all">
                  <input 
                    type="text" 
                    placeholder="Nhập tên đề thi hoặc để trống để hệ thống tự đặt tên..."
                    value={assignmentTitle}
                    onChange={(e) => setAssignmentTitle(e.target.value)}
                    className="w-full px-4 py-3 bg-transparent text-sm font-medium text-stone-800 placeholder-stone-400 outline-none"
                  />
                  <span className="px-2.5 py-1 mr-2 rounded-lg bg-[#E6F7F0] text-[#00A66C] text-xs font-bold font-mono shrink-0 select-none">
                    Aa
                  </span>
                </div>
              </div>

              {/* CHỌN DẠNG CÂU HỎI TIẾNG VIỆT & TRẠNG NGUYÊN TIẾNG VIỆT (20 DẠNG) */}
              {isVietnameseOrTrangNguyenSubject(selectedSubject) && (
                <VietnameseFormatSelector
                  selectedFormats={selectedQuestionFormats}
                  onChange={setSelectedQuestionFormats}
                  accent={isTrangNguyenTab ? 'rose' : 'emerald'}
                  title={
                    isTrangNguyenTab
                      ? 'DẠNG CÂU HỎI TRẠNG NGUYÊN TIẾNG VIỆT (20 DẠNG)'
                      : 'DẠNG CÂU HỎI TIẾNG VIỆT (20 DẠNG)'
                  }
                />
              )}

              {/* YÊU CẦU BỔ SUNG (TÙY CHỌN) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 text-stone-800 font-bold text-xs uppercase tracking-wider">
                    <Target className="w-4 h-4 text-amber-600 shrink-0" />
                    YÊU CẦU BỔ SUNG (TÙY CHỌN)
                  </div>
                  {creationMode === 'topic' && (preserveSourceQuestions || useSourceQuestionCount) && (
                    <span className="text-[11px] font-semibold text-amber-700">
                      Tùy chọn giữ nguyên tài liệu áp dụng khi tải tệp hoặc nhập văn bản
                    </span>
                  )}
                </div>

                {/* Quick Document Preservation Options */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label
                    className={`flex items-start gap-3 p-3.5 rounded-2xl border-2 cursor-pointer transition-all select-none ${
                      preserveSourceQuestions
                        ? 'bg-emerald-50/70 border-emerald-500 shadow-xs'
                        : 'bg-stone-50/60 border-stone-200 hover:border-stone-300'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={preserveSourceQuestions}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setPreserveSourceQuestions(checked);
                        if (checked) {
                          setUseSourceQuestionCount(true);
                        }
                      }}
                      className="mt-0.5 w-4 h-4 accent-[#00A66C] rounded shrink-0 cursor-pointer"
                    />
                    <div className="space-y-0.5 min-w-0">
                      <p className={`text-xs font-extrabold leading-snug ${preserveSourceQuestions ? 'text-emerald-900' : 'text-stone-800'}`}>
                        Giữ nguyên câu hỏi trong file tài liệu gửi lên
                      </p>
                      <p className="text-[11px] text-stone-500 leading-relaxed">
                        Giữ nguyên số lượng câu hỏi, cấu trúc phần/mục, nội dung đáp án và tự động trích xuất hình ảnh gốc từ Word, PDF hoặc ảnh tải lên.
                      </p>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-3 p-3.5 rounded-2xl border-2 cursor-pointer transition-all select-none ${
                      useSourceQuestionCount
                        ? 'bg-amber-50/70 border-amber-500 shadow-xs'
                        : 'bg-stone-50/60 border-stone-200 hover:border-stone-300'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={useSourceQuestionCount}
                      onChange={(e) => setUseSourceQuestionCount(e.target.checked)}
                      className="mt-0.5 w-4 h-4 accent-amber-600 rounded shrink-0 cursor-pointer"
                    />
                    <div className="space-y-0.5 min-w-0">
                      <p className={`text-xs font-extrabold leading-snug ${useSourceQuestionCount ? 'text-amber-900' : 'text-stone-800'}`}>
                        Giữ nguyên số câu hỏi trong file tài liệu
                      </p>
                      <p className="text-[11px] text-stone-500 leading-relaxed">
                        Lấy đúng toàn bộ số lượng câu hỏi hiện có trong tài liệu, không giới hạn theo số câu chọn ở trên.
                      </p>
                    </div>
                  </label>
                </div>

                <div className="relative border border-stone-200 rounded-2xl bg-white p-4 hover:border-stone-300 transition-all">
                  <textarea 
                    rows={3}
                    placeholder="VD: Tập trung vào từ vựng, độ khó nâng cao, có câu hỏi về ngữ pháp..."
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    className="w-full bg-transparent text-sm text-stone-800 placeholder-stone-400 outline-none resize-none font-sans pr-6"
                  />
                  <Pencil className="w-4 h-4 text-stone-400 absolute bottom-3 right-3 pointer-events-none" />
                </div>
              </div>

              {/* CTA Button & Live Generating / Error Notifications */}
              <div className="space-y-3 pt-2">
                <button 
                  type="button"
                  onClick={handleGenerate}
                  disabled={
                    isGenerating ||
                    (creationMode === 'topic'
                      ? (!isTrangNguyenTab && !topic.trim())
                      : creationMode === 'content'
                        ? !manualContent.trim()
                        : uploadedFiles.length === 0)
                  }
                  className={`w-full py-4 sm:py-4.5 font-extrabold text-base sm:text-lg rounded-2xl transition-all flex items-center justify-center gap-2.5 shadow-lg active:scale-[0.99] cursor-pointer ${
                    isGenerating
                      ? isTrangNguyenTab
                        ? 'bg-rose-500 text-white shadow-rose-500/20 cursor-wait'
                        : 'bg-[#00A66C]/90 text-white shadow-[#00A66C]/20 cursor-wait'
                      : isTrangNguyenTab
                        ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-rose-600/20 disabled:bg-stone-200 disabled:text-stone-400 disabled:shadow-none disabled:cursor-not-allowed'
                        : 'bg-[#00A66C] hover:bg-[#00905D] text-white shadow-[#00A66C]/20 disabled:bg-stone-200 disabled:text-stone-400 disabled:shadow-none disabled:cursor-not-allowed'
                  }`}
                >
                  {isGenerating ? (
                    <>
                      <Loader2 className="w-6 h-6 animate-spin" />
                      <span>Đang tạo đề thi... ({generatingSeconds}s)</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-5 h-5 text-white" />
                      <span>Tạo đề thi tự động</span>
                    </>
                  )}
                </button>

                {/* Live Generating Status Banner */}
                {isGenerating && (
                  <div
                    role="status"
                    aria-live="polite"
                    className={`p-4 sm:p-5 rounded-2xl border-2 flex items-start gap-3.5 shadow-sm ${
                      isTrangNguyenTab
                        ? 'bg-rose-50/90 border-rose-200 text-rose-900'
                        : 'bg-emerald-50/90 border-emerald-200 text-emerald-900'
                    }`}
                  >
                    <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      isTrangNguyenTab ? 'bg-rose-600 text-white' : 'bg-[#00A66C] text-white'
                    }`}>
                      <Loader2 className="w-5 h-5 animate-spin" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <p className="text-sm font-extrabold">
                          {generatingStage ||
                            (isTrangNguyenTab
                              ? 'Đang tạo đề Ôn thi Trạng Nguyên Tiếng Việt...'
                              : 'Đang tạo đề thi tự động...')}
                        </p>
                        <span className={`text-xs font-mono font-bold px-2.5 py-0.5 rounded-full ${
                          isTrangNguyenTab ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                        }`}>
                          {generatingSeconds}s
                        </span>
                      </div>
                      <p className="text-xs opacity-85 leading-relaxed">
                        Hệ thống đang biên soạn bộ câu hỏi và tạo sẵn hình ảnh minh họa cho <strong>{selectedSubject}</strong>
                        {creationMode === 'topic'
                          ? ` — chủ đề "${topic.trim() || 'Tổng hợp Trạng Nguyên Tiếng Việt'}"`
                          : creationMode === 'file'
                            ? ` từ ${uploadedFiles.length} tệp tài liệu đã tải lên`
                            : ' từ nội dung văn bản đã nhập'}
                        . Đề thi kèm đầy đủ tranh vẽ sẽ tự động hiển thị ngay khi hoàn tất.
                      </p>
                    </div>
                  </div>
                )}

                {/* Inline Error Banner */}
                {generateError && !isGenerating && (
                  <div
                    role="alert"
                    className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-800 flex items-start justify-between gap-3"
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                      <div className="text-xs leading-relaxed">
                        <p className="font-extrabold text-red-900">Không thể tạo đề thi</p>
                        <p className="mt-0.5">{generateError}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setGenerateError(null)}
                      className="text-red-500 hover:text-red-700 p-1 rounded-lg hover:bg-red-100 shrink-0 cursor-pointer"
                      aria-label="Đóng thông báo lỗi"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {!isGenerating && (
                  <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
                    <p className="text-xs text-stone-500 flex items-center justify-center gap-1.5 font-medium text-center">
                      <CheckCircle2 className={`w-4 h-4 shrink-0 ${isTrangNguyenTab ? 'text-rose-600' : 'text-[#00A66C]'}`} />
                      {isTrangNguyenTab && creationMode === 'topic' && !topic.trim()
                        ? 'Thầy/cô có thể chọn một chuyên đề ở trên hoặc bấm "Tạo đề thi tự động" ngay để tạo đề tổng hợp'
                        : 'Hệ thống sẽ phân tích tài liệu và tạo đề thi phù hợp nhất cho bạn'}
                    </p>
                    {generatedQuestions.length === 0 && (
                      <button
                        type="button"
                        onClick={() => handleAddGeneratedQuestion(selectedSubject)}
                        className={`shrink-0 px-3.5 py-1.5 rounded-xl text-xs font-bold border transition-all flex items-center gap-1.5 cursor-pointer ${
                          isTrangNguyenTab
                            ? 'border-rose-200 text-rose-700 bg-rose-50 hover:bg-rose-100'
                            : 'border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100'
                        }`}
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Tự soạn câu hỏi
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {generatedQuestions.length > 0 && (
            <motion.div
              ref={generatedPreviewRef}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className={`bg-white p-6 sm:p-8 rounded-3xl border-2 shadow-lg space-y-8 scroll-mt-24 ${
                isTrangNguyenTab ? 'border-rose-300' : 'border-emerald-300'
              }`}
            >
              <div className="flex items-center justify-between gap-3 border-b border-stone-100 pb-6 flex-wrap">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-xl font-extrabold text-stone-900">Xem trước, Chỉnh sửa & Giao bài</h4>
                    <span className={`px-3 py-1 rounded-full text-xs font-extrabold ${
                      isTrangNguyenTab ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                    }`}>
                      {generatedQuestions.length} câu hỏi
                    </span>
                  </div>
                  <p className="text-xs font-semibold text-stone-500">
                    Môn / Chuyên mục: <strong className="text-stone-700">{generatedSubjectLabel || selectedSubject}</strong> · Bấm nút <strong>Sửa</strong> trên từng câu để chỉnh nội dung, đáp án và đáp án đúng
                  </p>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handleAddGeneratedQuestion(selectedSubject)}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                      isTrangNguyenTab
                        ? 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                        : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                    }`}
                  >
                    <Plus className="w-4 h-4" />
                    Thêm câu hỏi
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setInteractiveQuizPreview({
                        questions: generatedQuestions,
                        subject: generatedSubjectLabel || selectedSubject,
                        title: assignmentTitle || `Đề ${generatedSubjectLabel || selectedSubject}`
                      })
                    }
                    className="px-3.5 py-2 rounded-xl bg-indigo-50 text-indigo-700 hover:bg-indigo-100 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Play className="w-4 h-4" />
                    Làm thử đề
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setGeneratedQuestions([]);
                      setEditingGeneratedIndex(null);
                    }}
                    className="text-red-500 hover:bg-red-50 p-2 rounded-xl transition-colors cursor-pointer"
                    title="Xóa bản xem trước"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <label className="text-xs font-mono uppercase tracking-widest text-stone-400 ml-2">Tiêu đề đề thi</label>
                  <input 
                    type="text" 
                    value={assignmentTitle}
                    onChange={(e) => setAssignmentTitle(e.target.value)}
                    className="w-full p-4 rounded-2xl border border-stone-200 outline-none focus:ring-2 focus:ring-emerald-500 font-bold"
                  />
                </div>
                <div className="space-y-2">
                  <label className="text-xs font-mono uppercase tracking-widest text-stone-400 ml-2">Giao cho lớp</label>
                  <select 
                    value={selectedClass}
                    onChange={(e) => setSelectedClass(e.target.value)}
                    className="w-full p-4 rounded-2xl border border-stone-200 outline-none focus:ring-2 focus:ring-emerald-500 font-bold"
                  >
                    <option value="">-- Chọn lớp học --</option>
                    {assignedClasses.map(cls => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                  </select>
                </div>
              </div>

              <div className="max-h-[38rem] overflow-y-auto space-y-4 p-4 sm:p-6 bg-stone-50 rounded-2xl border border-stone-100">
                {generatedQuestions.map((q, i) => {
                  const prevSection = i > 0 ? generatedQuestions[i - 1]?.sectionTitle : undefined;
                  const showSectionHeader = Boolean(q.sectionTitle && q.sectionTitle !== prevSection);
                  const isEditingThis = editingGeneratedIndex === i;
                  const correctKey = normalizeOptionKey(q.correctAnswer);

                  return (
                    <React.Fragment key={q.id || i}>
                      {showSectionHeader && !isEditingThis && (
                        <div className="px-4 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-extrabold uppercase tracking-wide">
                          {q.sectionTitle}
                        </div>
                      )}
                      {isEditingThis ? (
                        <QuestionEditorCard
                          question={q}
                          index={i}
                          accent={isTrangNguyenTab ? 'rose' : 'emerald'}
                          onSave={(updated) => handleUpdateGeneratedQuestion(i, updated)}
                          onCancel={() => {
                            if (!q.question.trim() && !q.options?.A?.trim()) {
                              handleDeleteGeneratedQuestion(i);
                            } else {
                              setEditingGeneratedIndex(null);
                            }
                          }}
                        />
                      ) : (() => {
                        const qType = getEffectiveQuestionType(q);
                        const formatMeta = getVietnameseQuestionFormatMeta(q.questionFormat);
                        const multiCorrectSet = new Set(q.correctAnswers || []);
                        return (
                          <div className="p-4 bg-white rounded-xl border border-stone-100 hover:border-stone-300 shadow-sm transition-colors">
                            <div className="flex items-start justify-between gap-3 mb-2">
                              <div className="font-bold text-stone-800 flex gap-2 flex-1 min-w-0">
                                <span className={isTrangNguyenTab ? 'text-rose-600 shrink-0' : 'text-emerald-600 shrink-0'}>{i + 1}.</span>
                                <div className="flex-1 space-y-2.5 whitespace-pre-line min-w-0">
                                  {formatMeta && (
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-extrabold border ${
                                        isTrangNguyenTab
                                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                                          : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                      }`}>
                                        {formatMeta.shortLabel}
                                      </span>
                                    </div>
                                  )}
                                  <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>{formatMathSymbols(q.question)}</Markdown>
                                  <LazyQuestionImage 
                                    imagePrompt={q.imagePrompt} 
                                    questionText={q.question} 
                                    initialImage={q.image} 
                                    onImageLoaded={(url) => handleImageLoaded(i, url)} 
                                  />
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => setEditingGeneratedIndex(i)}
                                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer ${
                                    isTrangNguyenTab
                                      ? 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                                      : 'bg-sky-50 text-sky-700 hover:bg-sky-100'
                                  }`}
                                  title="Sửa câu hỏi, đáp án và đáp án đúng"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                  <span>Sửa</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteGeneratedQuestion(i)}
                                  className="p-1.5 rounded-lg text-stone-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                                  title="Xóa câu hỏi này"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            {(qType === 'single_choice' || qType === 'multiple_choice') && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-stone-600 mb-2 ml-6">
                                {getOrderedOptionEntries(q.options).map(([key, value]) => {
                                  const isCorrect = qType === 'multiple_choice' ? multiCorrectSet.has(key) : key === correctKey;
                                  return (
                                    <div
                                      key={key}
                                      className={`flex gap-2 px-2.5 py-1.5 rounded-lg border ${
                                        isCorrect
                                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800 font-bold'
                                          : 'bg-stone-50/70 border-stone-100 text-stone-600'
                                      }`}
                                    >
                                      <span translate="no" aria-label={`Đáp án ${key}`} className={`notranslate option-letter-dot-${key} font-bold shrink-0`} />
                                      <span className="flex-1 min-w-0">
                                        <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>{formatMathSymbols(value)}</Markdown>
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            {qType === 'matching' && q.matchingPairs && q.matchingPairs.length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs mb-2 ml-6">
                                {q.matchingPairs.map((pair, pIdx) => (
                                  <div key={pIdx} className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-50/60 border border-emerald-200/70 text-stone-700">
                                    <span className="font-bold text-stone-800">{pair.left}</span>
                                    <span className="text-emerald-600 font-extrabold">→</span>
                                    <span className="font-semibold text-emerald-800">{pair.right}</span>
                                  </div>
                                ))}
                              </div>
                            )}

                            {qType === 'categorize' && q.categories && q.categories.length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs mb-2 ml-6">
                                {q.categories.map((cat, cIdx) => (
                                  <div key={cIdx} className="p-2.5 rounded-lg bg-stone-50 border border-stone-200 space-y-1">
                                    <p className="font-extrabold text-stone-800">{cat.name}</p>
                                    <div className="flex flex-wrap gap-1">
                                      {cat.items.map((item, itIdx) => (
                                        <span key={itIdx} className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold">
                                          {item}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}

                            {qType === 'ordering' && q.orderedItems && q.orderedItems.length > 0 && (
                              <div className="flex flex-wrap items-center gap-1.5 text-xs mb-2 ml-6">
                                {q.orderedItems.map((item, oIdx) => (
                                  <span key={oIdx} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 font-semibold">
                                    <span className="text-[10px] font-extrabold text-emerald-600">{oIdx + 1}.</span>
                                    <span>{item}</span>
                                  </span>
                                ))}
                              </div>
                            )}

                            <div className="ml-6 flex flex-wrap items-center justify-between gap-2">
                              {qType === 'single_choice' ? (
                                <p className="text-emerald-600 text-xs font-bold flex items-center gap-1">
                                  <span>Đáp án đúng:</span>
                                  <span translate="no" aria-label={correctKey} className={`notranslate option-letter-${correctKey}`} />
                                </p>
                              ) : (
                                <p className="text-emerald-700 text-xs font-bold">
                                  Đáp án đúng: <span className="font-extrabold">{formatQuestionCorrectSummary(q)}</span>
                                </p>
                              )}
                            </div>
                            {q.explanation && q.explanation.trim() && (
                              <div className="mt-2 ml-6 px-3 py-2 rounded-lg bg-indigo-50/70 border border-indigo-100 text-[11px] text-indigo-800">
                                <span className="font-bold">Giải thích: </span>
                                <span className="inline">
                                  <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>{formatMathSymbols(q.explanation)}</Markdown>
                                </span>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </React.Fragment>
                  );
                })}
              </div>

              <button 
                onClick={handleSendToClass}
                disabled={!selectedClass || !assignmentTitle || editingGeneratedIndex !== null}
                className="w-full py-5 bg-emerald-600 text-white font-bold rounded-2xl hover:bg-emerald-700 disabled:bg-stone-200 transition-all flex items-center justify-center gap-3 shadow-xl cursor-pointer disabled:cursor-not-allowed"
              >
                <Send className="w-6 h-6" />
                Giao bài cho lớp ngay
              </button>

              <button 
                onClick={handleSaveToLibrary}
                disabled={editingGeneratedIndex !== null}
                className="w-full py-4 border-2 border-stone-900 text-stone-900 font-bold rounded-2xl hover:bg-stone-50 disabled:opacity-50 transition-all flex items-center justify-center gap-3 cursor-pointer disabled:cursor-not-allowed"
              >
                <Library className="w-6 h-6" />
                Lưu vào thư viện đề thi
              </button>
            </motion.div>
          )}

          {isTrangNguyenTab && (
            <div className="bg-white p-6 sm:p-8 rounded-[28px] border border-stone-200/80 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-stone-100">
                <div>
                  <h4 className="text-lg font-extrabold text-stone-900">
                    Kho đề Ôn thi Trạng Nguyên Tiếng Việt đã lưu
                  </h4>
                  <p className="text-xs text-stone-500 mt-0.5">
                    Xem lại, sao chép link chia sẻ hoặc giao nhanh cho các lớp học
                  </p>
                </div>
                <span className="text-xs font-semibold text-stone-500">
                  {trangNguyenTemplates.length} đề thi
                </span>
              </div>

              {trangNguyenTemplates.length === 0 ? (
                <div className="text-center py-10 border border-dashed border-stone-200 rounded-2xl bg-stone-50/50">
                  <Award className="w-10 h-10 text-rose-300 mx-auto mb-2" />
                  <p className="text-sm font-bold text-stone-600">Chưa có đề Ôn thi Trạng Nguyên Tiếng Việt nào trong thư viện</p>
                  <p className="text-xs text-stone-400 mt-1">
                    Thầy/cô hãy tạo đề ở khung phía trên rồi bấm "Lưu vào thư viện đề thi" hoặc "Giao bài cho lớp ngay".
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {trangNguyenTemplates.map((template) => (
                    <div key={template.id} className="p-5 bg-white border border-stone-200 rounded-2xl hover:border-rose-300 hover:shadow-md transition-all space-y-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-rose-700 flex items-center gap-2 flex-wrap">
                            <span>{template.subject}</span>
                            <span aria-hidden="true">·</span>
                            <span className="text-stone-500">{template.questions.length} câu hỏi</span>
                          </div>
                          <h5 className="text-base font-bold text-stone-900 mt-1 line-clamp-2" title={template.title}>
                            {template.title}
                          </h5>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleCopyShareLink(template.id!, template.title)}
                            className={`p-2 rounded-xl transition-all cursor-pointer ${
                              copiedTemplateId === template.id ? 'bg-emerald-100 text-emerald-700' : 'text-indigo-600 hover:bg-indigo-50'
                            }`}
                            title="Sao chép link chia sẻ"
                          >
                            {copiedTemplateId === template.id ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => openQuizViewer(template.questions, template.title, template.id!, 'template', template.subject, false)}
                            className="p-2 text-emerald-600 hover:bg-emerald-50 rounded-xl transition-all cursor-pointer"
                            title="Xem & sửa nội dung đề"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openQuizViewer(template.questions, template.title, template.id!, 'template', template.subject, true)}
                            className="p-2 text-sky-600 hover:bg-sky-50 rounded-xl transition-all cursor-pointer"
                            title="Sửa câu hỏi & đáp án đề thi"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => handleDeleteTemplate(template.id!, e)}
                            className="p-2 text-rose-500 hover:bg-rose-50 rounded-xl transition-all cursor-pointer"
                            title="Xóa đề thi"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>

                      <div className="space-y-2.5 pt-3 border-t border-stone-100">
                        <div className="flex flex-wrap gap-1.5">
                          {assignedClasses.map((cls) => {
                            const selectedForTemplate = template.id ? (assignClassesByTemplate[template.id] || []) : [];
                            const isSelected = selectedForTemplate.includes(cls.id!);
                            return (
                              <button
                                key={cls.id}
                                type="button"
                                onClick={() => {
                                  if (!template.id) return;
                                  setAssignClassesByTemplate((prev) => {
                                    const current = prev[template.id!] || [];
                                    const next = current.includes(cls.id!)
                                      ? current.filter((id) => id !== cls.id)
                                      : [...current, cls.id!];
                                    return { ...prev, [template.id!]: next };
                                  });
                                }}
                                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                  isSelected
                                    ? 'bg-rose-600 text-white shadow-xs'
                                    : 'bg-stone-100 text-stone-600 hover:bg-rose-50 hover:text-rose-700'
                                }`}
                              >
                                {cls.name}
                              </button>
                            );
                          })}
                        </div>
                        <button
                          type="button"
                          disabled={isAssigningFromLibrary || !template.id || (assignClassesByTemplate[template.id] || []).length === 0}
                          onClick={() => handleAssignFromLibrary(template)}
                          className="w-full py-2.5 px-4 bg-rose-600 hover:bg-rose-700 disabled:bg-stone-200 disabled:text-stone-400 text-white text-xs font-bold rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Giao đề thi đã chọn & Lấy link
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        );
      })()}

      {activeTab === 'LIBRARY' && (
        <div className="space-y-8">
          <div className="bg-white p-8 rounded-3xl border border-stone-200 shadow-sm">
            <h3 className="text-2xl font-bold text-stone-900 mb-8 flex items-center gap-3">
              <Library className="w-8 h-8 text-indigo-600" />
              Thư viện đề thi của bạn
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {quizTemplates.length === 0 ? (
                <div className="col-span-full text-center py-20 border-2 border-dashed border-stone-100 rounded-3xl">
                  <Library className="w-12 h-12 text-stone-200 mx-auto mb-4" />
                  <p className="text-stone-400 italic">Thư viện của bạn đang trống.</p>
                  <button onClick={() => setActiveTab('CREATE_QUIZ')} className="mt-4 text-indigo-600 font-bold hover:underline">Tạo đề thi mới</button>
                </div>
              ) : (
                quizTemplates.map(template => (
                  <div key={template.id} className="p-6 bg-white border border-stone-100 rounded-2xl hover:shadow-xl hover:border-amber-200 transition-all space-y-4 group overflow-hidden">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex gap-4 min-w-0 flex-1">
                        <div className="w-12 h-12 shrink-0 rounded-xl bg-amber-50 flex items-center justify-center text-amber-600 group-hover:bg-amber-500 group-hover:text-white transition-colors">
                          <BookOpen className="w-6 h-6" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <span className="text-[10px] font-mono text-amber-600 bg-amber-50 px-2 py-0.5 rounded uppercase tracking-widest font-bold">{template.subject}</span>
                          <h4 className="text-lg font-bold text-stone-900 mt-1 break-all line-clamp-2" title={template.title}>{template.title}</h4>
                          <p className="text-xs text-stone-500 mt-1">{template.questions.length} câu hỏi • {template.createdAt ? parseDate(template.createdAt).toLocaleDateString('vi-VN') : 'N/A'}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0 relative z-10">
                        <button
                          type="button"
                          onClick={() => handleCopyShareLink(template.id!, template.title)}
                          className={`p-2 rounded-xl transition-all cursor-pointer ${
                            copiedTemplateId === template.id
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'text-indigo-600 hover:bg-indigo-50'
                          }`}
                          title="Chia sẻ / Copy link gửi học sinh"
                        >
                          {copiedTemplateId === template.id ? <Check className="w-5 h-5" /> : <Share2 className="w-5 h-5" />}
                        </button>
                        <button 
                          type="button"
                          onClick={() => openQuizViewer(template.questions, template.title, template.id!, 'template', template.subject, false)}
                          className="p-2 text-emerald-600 hover:bg-emerald-50 rounded-xl transition-all cursor-pointer"
                          title="Xem & sửa nội dung"
                        >
                          <Eye className="w-5 h-5" />
                        </button>
                        <button 
                          type="button"
                          onClick={() => openQuizViewer(template.questions, template.title, template.id!, 'template', template.subject, true)}
                          className="p-2 text-sky-600 hover:bg-sky-50 rounded-xl transition-all cursor-pointer"
                          title="Sửa câu hỏi & đáp án"
                        >
                          <Pencil className="w-5 h-5" />
                        </button>
                        <button 
                          type="button"
                          onClick={(e) => handleDeleteTemplate(template.id!, e)}
                          className="text-rose-500 hover:text-rose-700 hover:bg-rose-50 p-2 rounded-xl transition-all cursor-pointer"
                          title="Xóa mẫu đề"
                        >
                          <Trash2 className="w-5 h-5" />
                        </button>
                      </div>
                    </div>

                    {/* Quick Share Link Box */}
                    <div className="flex items-center justify-between gap-2 p-3 bg-indigo-50/70 border border-indigo-100 rounded-xl">
                      <div className="flex items-center gap-2 min-w-0">
                        <Link2 className="w-4 h-4 text-indigo-600 shrink-0" />
                        <span className="text-xs font-semibold text-indigo-900 truncate">
                          Gửi link để học sinh đăng nhập làm bài
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCopyShareLink(template.id!, template.title)}
                        className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-sm ${
                          copiedTemplateId === template.id
                            ? 'bg-emerald-600 text-white'
                            : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                        }`}
                      >
                        {copiedTemplateId === template.id ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            <span>Đã copy link</span>
                          </>
                        ) : (
                          <>
                            <Share2 className="w-3.5 h-3.5" />
                            <span>Chia sẻ link</span>
                          </>
                        )}
                      </button>
                    </div>

                    <div className="space-y-3 pt-4 border-t border-stone-50">
                      <p className="text-xs font-bold text-stone-400 uppercase tracking-widest flex items-center gap-2">
                        <Users className="w-3 h-3" />
                        Giao cho lớp:
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {assignedClasses.map(cls => {
                          const selectedForTemplate = template.id ? (assignClassesByTemplate[template.id] || []) : [];
                          const isSelected = selectedForTemplate.includes(cls.id!);
                          return (
                            <button
                              key={cls.id}
                              type="button"
                              onClick={() => {
                                if (!template.id) return;
                                setAssignClassesByTemplate(prev => {
                                  const current = prev[template.id!] || [];
                                  const next = current.includes(cls.id!)
                                    ? current.filter(id => id !== cls.id)
                                    : [...current, cls.id!];
                                  return { ...prev, [template.id!]: next };
                                });
                              }}
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                isSelected
                                  ? 'bg-amber-500 text-white shadow-md shadow-amber-100' 
                                  : 'bg-stone-100 text-stone-500 hover:bg-amber-50 hover:text-amber-600'
                              }`}
                            >
                              {cls.name}
                            </button>
                          );
                        })}
                      </div>
                      <button 
                        type="button"
                        onClick={() => handleAssignFromLibrary(template)}
                        disabled={isAssigningFromLibrary || !(template.id && (assignClassesByTemplate[template.id]?.length || 0) > 0)}
                        className="w-full py-3 bg-stone-900 text-white font-bold rounded-xl hover:bg-stone-800 disabled:bg-stone-100 disabled:text-stone-400 transition-all flex items-center justify-center gap-2 mt-2 shadow-lg cursor-pointer"
                      >
                        {isAssigningFromLibrary ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                        Giao đề thi đã chọn
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'STUDENTS' && (
        <div className="space-y-8">
          <div className="bg-white p-8 rounded-3xl border border-stone-200 shadow-sm">
            <div className="flex flex-col gap-6 mb-8">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <h3 className="text-2xl font-bold text-stone-900 flex items-center gap-3">
                    <Users className="w-8 h-8 text-emerald-600" />
                    Danh sách học sinh
                  </h3>
                  {allStudents.length > 0 && (
                    <button 
                      onClick={() => {
                        const filtered = allStudents.filter(s => {
                          const isStudentInAssignedClass = assignedClassIds.length === 0 || (s.classId && assignedClassIds.includes(s.classId));
                          const matchesClass = selectedClassForStudents 
                            ? s.classId === selectedClassForStudents 
                            : isStudentInAssignedClass;
                          const searchLower = studentSearchTerm.toLowerCase().trim();
                          const username = s.email ? s.email.replace(/@(lightedu|tuanlo)\.vn$/i, '') : '';
                          const matchesSearch = !searchLower || (
                            (s.displayName && s.displayName.toLowerCase().includes(searchLower)) ||
                            s.email.toLowerCase().includes(searchLower) ||
                            username.toLowerCase().includes(searchLower)
                          );
                          return matchesClass && matchesSearch;
                        });
                        if (selectedStudents.length === filtered.length) {
                          setSelectedStudents([]);
                        } else {
                          setSelectedStudents(filtered.map(s => s.uid));
                        }
                      }}
                      className="flex items-center gap-2 text-xs font-bold text-stone-500 hover:text-stone-900 transition-colors"
                    >
                      {selectedStudents.length === allStudents.filter(s => {
                        const isStudentInAssignedClass = assignedClassIds.length === 0 || (s.classId && assignedClassIds.includes(s.classId));
                        return selectedClassForStudents ? s.classId === selectedClassForStudents : isStudentInAssignedClass;
                      }).length ? <CheckSquare className="w-4 h-4" /> : <Square className="w-4 h-4" />}
                      Chọn tất cả
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                  <button
                    onClick={handleExportStudentAccountsForTeacher}
                    className="px-4 py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl transition-all flex items-center gap-2 shadow-md shadow-emerald-100 text-sm"
                    title="Xuất danh sách tài khoản và mật khẩu học sinh ra Excel"
                  >
                    <Download className="w-4 h-4" />
                    <span>Xuất Excel tài khoản</span>
                  </button>
                  <button 
                    onClick={handleBatchAnalyze}
                    disabled={selectedStudents.length === 0 || isBatchAnalyzing}
                    className="px-6 py-3 bg-rose-600 text-white font-bold rounded-xl hover:bg-rose-700 disabled:bg-stone-100 disabled:text-stone-400 transition-all flex items-center gap-2 shadow-lg shadow-rose-100 text-sm"
                  >
                    {isBatchAnalyzing ? <Loader2 className="w-4 h-4 animate-spin" /> : <BrainCircuit className="w-4 h-4" />}
                    Phân tích ({selectedStudents.length})
                  </button>
                </div>
              </div>

              {/* Class & Search Filter Bar */}
              <div className="flex flex-wrap items-center gap-4 pt-4 border-t border-stone-100">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-stone-500">Lớp:</span>
                  <select 
                    value={selectedClassForStudents || ''}
                    onChange={(e) => {
                      setSelectedClassForStudents(e.target.value || null);
                      setSelectedStudents([]);
                    }}
                    className="p-2.5 rounded-xl border border-stone-200 outline-none focus:ring-2 focus:ring-emerald-500 min-w-[180px] font-bold text-sm bg-white"
                  >
                    <option value="">-- Tất cả các lớp --</option>
                    {assignedClasses.map(cls => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
                  </select>
                </div>

                <div className="relative flex-1 min-w-[200px]">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-stone-400" />
                  <input
                    type="text"
                    placeholder="Tìm theo tên học sinh, tài khoản..."
                    value={studentSearchTerm}
                    onChange={(e) => setStudentSearchTerm(e.target.value)}
                    className="pl-9 pr-4 py-2.5 rounded-xl border border-stone-200 text-sm outline-none focus:ring-2 focus:ring-emerald-500 w-full bg-white"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {allStudents
                .filter(s => {
                  const isStudentInAssignedClass = assignedClassIds.length === 0 || (s.classId && assignedClassIds.includes(s.classId));
                  const matchesClass = selectedClassForStudents 
                    ? s.classId === selectedClassForStudents 
                    : isStudentInAssignedClass;
                  const searchLower = studentSearchTerm.toLowerCase().trim();
                  const username = s.email ? s.email.replace(/@(lightedu|tuanlo)\.vn$/i, '') : '';
                  const matchesSearch = !searchLower || (
                    (s.displayName && s.displayName.toLowerCase().includes(searchLower)) ||
                    s.email.toLowerCase().includes(searchLower) ||
                    username.toLowerCase().includes(searchLower)
                  );
                  return matchesClass && matchesSearch;
                })
                .map(student => {
                  const studentResults = results.filter(r => r.uid === student.uid);
                  const avgScore = studentResults.length > 0 
                    ? (studentResults.reduce((acc, curr) => acc + (curr.score / curr.totalQuestions), 0) / studentResults.length * 10).toFixed(1)
                    : '---';
                  const isSelected = selectedStudents.includes(student.uid);

                  return (
                    <div 
                      key={student.uid} 
                      className={`p-6 rounded-2xl border transition-all relative cursor-pointer group ${isSelected ? 'border-rose-500 bg-rose-50/30 shadow-md shadow-rose-50' : 'border-stone-100 bg-stone-50 hover:shadow-lg hover:border-rose-200'}`}
                      onClick={() => {
                        setSelectedStudents(prev => 
                          prev.includes(student.uid) ? prev.filter(id => id !== student.uid) : [...prev, student.uid]
                        );
                      }}
                    >
                      <div className="absolute top-4 right-4">
                        {isSelected ? <CheckSquare className="w-5 h-5 text-rose-600" /> : <Square className="w-5 h-5 text-stone-300 group-hover:text-rose-300" />}
                      </div>
                      <div className="flex items-center gap-4 mb-3">
                        <div className={`w-12 h-12 rounded-full flex items-center justify-center transition-colors ${isSelected ? 'bg-rose-600 text-white' : 'bg-white text-stone-400 border border-stone-100 group-hover:text-rose-500'}`}>
                          <User className="w-6 h-6" />
                        </div>
                        <div>
                          <h4 className="font-bold text-stone-900">{student.displayName}</h4>
                          <p className="text-[10px] font-mono text-stone-400 uppercase tracking-widest">
                            {classes.find(c => c.id === student.classId)?.name || 'Chưa xếp lớp'}
                          </p>
                        </div>
                      </div>

                      {/* Account Credentials Badge */}
                      <div className="bg-stone-100/80 p-2.5 rounded-xl text-xs font-mono text-stone-600 space-y-1 mb-4 border border-stone-200/50">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-stone-400 font-sans font-medium">Tên đăng nhập:</span>
                          <span className="font-bold text-stone-800">{student.email ? student.email.replace(/@(lightedu|tuanlo)\.vn$/i, '') : '---'}</span>
                        </div>
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-stone-400 font-sans font-medium">Mật khẩu:</span>
                          <span className="font-bold text-emerald-700 font-sans bg-emerald-50 px-1.5 py-0.5 rounded flex items-center gap-1">
                            <Key className="w-3 h-3 text-emerald-600 inline" />
                            {(student as any).password || '123456'}
                          </span>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-4 pt-4 border-t border-stone-200 mb-4">
                        <div className="text-center">
                          <p className="text-[10px] font-mono text-stone-400 uppercase tracking-widest mb-1">Bài đã làm</p>
                          <p className="text-lg font-bold text-stone-900">{studentResults.length}</p>
                        </div>
                        <div className="text-center">
                          <p className="text-[10px] font-mono text-stone-400 uppercase tracking-widest mb-1">Điểm TB (10)</p>
                          <p className="text-lg font-bold text-rose-600">{avgScore}</p>
                        </div>
                      </div>
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          handleAnalyze(student);
                        }}
                        disabled={studentResults.length === 0}
                        className="w-full py-2 bg-stone-900 text-white text-xs font-bold rounded-xl hover:bg-stone-800 disabled:bg-stone-100 disabled:text-stone-400 transition-all flex items-center justify-center gap-2 shadow-md"
                      >
                        <BrainCircuit className="w-4 h-4" />
                        Phân tích chi tiết
                      </button>
                    </div>
                  );
                })}
            </div>
          </div>

          {batchAnalysisResults.length > 0 && (
            <motion.div 
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              className="bg-white p-8 rounded-3xl border border-stone-200 shadow-sm space-y-6"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xl font-bold text-stone-900 flex items-center gap-3">
                  <BarChart3 className="w-6 h-6 text-emerald-600" />
                  Kết quả phân tích hàng loạt
                </h3>
                <button 
                  onClick={exportToExcel}
                  className="flex items-center gap-2 px-6 py-3 bg-emerald-600 text-white font-bold rounded-xl hover:bg-emerald-700 transition-all shadow-lg"
                >
                  <Download className="w-5 h-5" />
                  Xuất Excel
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-stone-100">
                      <th className="py-4 px-4 text-xs font-mono uppercase tracking-widest text-stone-400">Học sinh</th>
                      <th className="py-4 px-4 text-xs font-mono uppercase tracking-widest text-stone-400">Lớp</th>
                      <th className="py-4 px-4 text-xs font-mono uppercase tracking-widest text-stone-400">Kết quả phân tích</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batchAnalysisResults.map((res, idx) => (
                      <tr key={idx} className="border-b border-stone-50 hover:bg-stone-50 transition-colors">
                        <td className="py-4 px-4">
                          <p className="font-bold text-stone-900">{res.name}</p>
                          <p className="text-[10px] text-stone-400">{res.email?.replace(/@(lightedu|tuanlo)\.vn$/i, '')}</p>
                        </td>
                        <td className="py-4 px-4">
                          <span className="text-xs font-bold text-stone-600">{res.class}</span>
                        </td>
                        <td className="py-4 px-4">
                          <div className="max-w-md">
                            <p className="text-xs text-stone-600 line-clamp-3">{res.analysis}</p>
                            <button 
                              onClick={() => {
                                setAnalyzingStudent(res.name);
                                setAnalysisResult(res.analysis);
                              }}
                              className="text-[10px] text-blue-600 font-bold hover:underline mt-1"
                            >
                              Xem chi tiết
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </motion.div>
          )}
        </div>
      )}

      {activeTab === 'RESULTS' && (
        <div className="space-y-8">
          <div className="bg-white p-8 rounded-3xl border border-stone-200 shadow-sm">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
              <h3 className="text-2xl font-bold text-stone-900 flex items-center gap-3">
                <div className="w-12 h-12 rounded-2xl bg-blue-100 flex items-center justify-center text-blue-600 shadow-sm">
                  <BarChart3 className="w-7 h-7" />
                </div>
                Kết quả học tập
              </h3>
              {resultsSubTab === 'quiz' && (
                <div className="flex items-center gap-3">
                  <label className="text-xs font-bold text-stone-400 uppercase tracking-widest hidden md:block">Lọc theo đề thi:</label>
                  <select 
                    value={selectedAssignment || ''}
                    onChange={(e) => setSelectedAssignment(e.target.value || null)}
                    className="p-3 rounded-xl border border-stone-200 outline-none focus:ring-2 focus:ring-blue-500 min-w-[250px] font-bold text-sm bg-stone-50 transition-all"
                  >
                    <option value="">Tất cả đề thi</option>
                    {assignments.length > 0 && (
                      <optgroup label="Bài giao cho lớp">
                        {assignments.map(as => <option key={as.id} value={as.id}>{as.title}</option>)}
                      </optgroup>
                    )}
                    {quizTemplates.length > 0 && (
                      <optgroup label="Đề chia sẻ từ Thư viện">
                        {quizTemplates.map(t => (
                          <option key={`tpl_${t.id}`} value={`template_${t.id}`}>
                            [Link chia sẻ] {t.title}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
              )}
            </div>

            {/* Sub-tabs toggle */}
            <div className="flex items-center p-1.5 bg-stone-100 rounded-2xl mb-6 gap-2 max-w-lg">
              <button
                onClick={() => setResultsSubTab('quiz')}
                className={`flex-1 py-2 px-4 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 ${
                  resultsSubTab === 'quiz'
                    ? 'bg-white text-stone-900 shadow-sm border border-stone-200/60'
                    : 'text-stone-500 hover:text-stone-800'
                }`}
              >
                <FileText className="w-4 h-4" />
                <span>Đề thi trắc nghiệm ({filteredResults.length})</span>
              </button>
              <button
                onClick={() => setResultsSubTab('pronunciation')}
                className={`flex-1 py-2 px-4 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 ${
                  resultsSubTab === 'pronunciation'
                    ? 'bg-emerald-600 text-white shadow-md shadow-emerald-600/20'
                    : 'text-stone-500 hover:text-stone-800'
                }`}
              >
                <Volume2 className="w-4 h-4" />
                <span>Luyện phát âm Tiếng Anh ({pronunciationResults.length})</span>
              </button>
            </div>

            {resultsSubTab === 'quiz' ? (
              <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-stone-100 bg-stone-50/50">
                    <th className="py-4 px-6 text-xs font-bold uppercase tracking-widest text-stone-400">Học sinh</th>
                    <th className="py-4 px-6 text-xs font-bold uppercase tracking-widest text-stone-400">Đề thi</th>
                    <th className="py-4 px-6 text-xs font-bold uppercase tracking-widest text-stone-400 text-center">Điểm số</th>
                    <th className="py-4 px-6 text-xs font-bold uppercase tracking-widest text-stone-400 text-center">Thời gian</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredResults.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-12 text-center text-stone-400 italic">Chưa có kết quả nào được ghi nhận.</td>
                    </tr>
                  ) : (
                    filteredResults.map((res) => (
                      <motion.tr 
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        key={res.id} 
                        className="border-b border-stone-50 hover:bg-blue-50/30 transition-colors group"
                      >
                        <td className="py-4 px-6">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-full bg-white border border-stone-100 flex items-center justify-center text-stone-400 group-hover:text-blue-500 group-hover:border-blue-200 transition-all shadow-sm">
                              <User className="w-5 h-5" />
                            </div>
                            <div>
                              <p className="font-bold text-stone-900 group-hover:text-blue-600 transition-colors">
                                {allStudents.find(s => s.uid === res.uid)?.displayName || `ID: ${res.uid.substring(0, 5)}`}
                              </p>
                              <p className="text-[10px] text-stone-400 font-mono">{res.uid.substring(0, 8)}</p>
                            </div>
                          </div>
                        </td>
                        <td className="py-4 px-6">
                          <p className="text-sm font-bold text-stone-800 group-hover:text-blue-600 transition-colors">{res.topic}</p>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1">
                            <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded uppercase tracking-widest">{res.subject}</span>
                            {(res.sharedTemplateId || res.assignmentId?.startsWith('template_')) && (
                              <span className="text-[10px] font-bold text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">Link chia sẻ</span>
                            )}
                          </div>
                        </td>
                        <td className="py-4 px-6 text-center">
                          <div className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-sm shadow-sm border border-emerald-100">
                            <Award className="w-4 h-4" />
                            {res.score}/{res.totalQuestions}
                          </div>
                        </td>
                        <td className="py-4 px-6 text-center">
                          <div className="flex flex-col items-center justify-center gap-1 text-xs text-stone-400">
                            <div className="flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {res.timestamp ? parseDate(res.timestamp).toLocaleDateString('vi-VN') : 'N/A'}
                            </div>
                            <span className="text-[10px] font-mono opacity-60">{res.timestamp ? parseDate(res.timestamp).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''}</span>
                          </div>
                        </td>
                      </motion.tr>
                    )))}
                  </tbody>
                </table>
              </div>
            ) : (
              /* Pronunciation Results Table for Teachers */
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-stone-100 bg-stone-50/50">
                      <th className="py-4 px-6 text-xs font-bold uppercase tracking-widest text-stone-400">Học sinh</th>
                      <th className="py-4 px-6 text-xs font-bold uppercase tracking-widest text-stone-400">Từ vựng luyện đọc</th>
                      <th className="py-4 px-6 text-xs font-bold uppercase tracking-widest text-stone-400">Giọng đọc nhận diện</th>
                      <th className="py-4 px-6 text-xs font-bold uppercase tracking-widest text-stone-400 text-center">Điểm số</th>
                      <th className="py-4 px-6 text-xs font-bold uppercase tracking-widest text-stone-400 text-center">Thời gian</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pronunciationResults.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-12 text-center text-stone-400 italic">Chưa có lượt luyện phát âm nào được ghi nhận.</td>
                      </tr>
                    ) : (
                      pronunciationResults.map((pRes) => {
                        const studentName = allStudents.find(s => s.uid === pRes.uid)?.displayName || pRes.studentName || 'Học sinh';
                        return (
                          <motion.tr 
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            key={pRes.id} 
                            className="border-b border-stone-50 hover:bg-emerald-50/30 transition-colors group"
                          >
                            <td className="py-4 px-6">
                              <div className="flex items-center gap-3">
                                <div className="w-10 h-10 rounded-full bg-white border border-stone-100 flex items-center justify-center text-emerald-600 group-hover:border-emerald-200 transition-all shadow-sm">
                                  <User className="w-5 h-5" />
                                </div>
                                <div>
                                  <p className="font-bold text-stone-900 group-hover:text-emerald-700 transition-colors">
                                    {studentName}
                                  </p>
                                  <p className="text-[10px] text-stone-400 font-mono">{pRes.uid ? pRes.uid.substring(0, 8) : '---'}</p>
                                </div>
                              </div>
                            </td>
                            <td className="py-4 px-6">
                              <p className="text-sm font-bold text-emerald-800">{pRes.word}</p>
                              {pRes.meaning && <p className="text-[10px] text-stone-400">{pRes.meaning}</p>}
                            </td>
                            <td className="py-4 px-6 font-mono text-xs text-stone-600 italic">
                              "{pRes.userSpeech || '---'}"
                            </td>
                            <td className="py-4 px-6 text-center">
                              <div className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-emerald-50 text-emerald-700 font-bold text-sm shadow-sm border border-emerald-100">
                                🌟 {pRes.score}%
                              </div>
                            </td>
                            <td className="py-4 px-6 text-center">
                              <div className="flex flex-col items-center justify-center gap-1 text-xs text-stone-400">
                                <div className="flex items-center gap-1">
                                  <Clock className="w-3 h-3" />
                                  {pRes.timestamp ? parseDate(pRes.timestamp).toLocaleDateString('vi-VN') : 'N/A'}
                                </div>
                                <span className="text-[10px] font-mono opacity-60">{pRes.timestamp ? parseDate(pRes.timestamp).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : ''}</span>
                              </div>
                            </td>
                          </motion.tr>
                        );
                      }))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'GAMES' && (
        <TeacherEducationalGames 
          classes={classes}
          allStudents={allStudents}
          assignments={assignments}
          quizTemplates={quizTemplates}
          currentTeacherUid={currentTeacherUid}
          userProfile={teacherProfile}
          onBackToDashboard={() => setActiveTab('CLASSES')}
        />
      )}

      {activeTab === 'SCAN_GRADING' && (
        <TeacherEducationalGames 
          classes={classes}
          allStudents={allStudents}
          assignments={assignments}
          quizTemplates={quizTemplates}
          currentTeacherUid={currentTeacherUid}
          userProfile={teacherProfile}
          initialGame="scan"
          onBackToDashboard={() => setActiveTab('CLASSES')}
        />
      )}

      {/* Floating Live Generating Notification */}
      {isGenerating && (
        <motion.div
          initial={{ opacity: 0, y: 40 }}
          animate={{ opacity: 1, y: 0 }}
          className={`fixed bottom-8 left-1/2 -translate-x-1/2 sm:left-auto sm:translate-x-0 sm:right-8 z-[101] px-5 py-3.5 rounded-2xl shadow-2xl flex items-center gap-3 border text-white ${
            activeTab === 'TRANG_NGUYEN'
              ? 'bg-rose-600 border-rose-500'
              : 'bg-[#00A66C] border-emerald-500'
          }`}
        >
          <Loader2 className="w-5 h-5 animate-spin shrink-0" />
          <div className="text-sm font-bold whitespace-nowrap">
            Đang tạo đề thi{activeTab === 'TRANG_NGUYEN' ? ' Trạng Nguyên TV' : ''}... ({generatingSeconds}s)
          </div>
        </motion.div>
      )}

      {/* Toast Notification */}
      {toast && !isGenerating && (
        <motion.div 
          initial={{ opacity: 0, y: 50 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 50 }}
          className={`fixed bottom-8 right-8 z-[100] px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-3 border ${
            toast.type === 'success' ? 'bg-emerald-600 border-emerald-500 text-white' : 'bg-red-600 border-red-500 text-white'
          }`}
        >
          {toast.type === 'success' ? <CheckCircle className="w-5 h-5" /> : <X className="w-5 h-5" />}
          <span className="font-bold text-sm">{toast.message}</span>
        </motion.div>
      )}

      {/* AI Analysis Modal */}
      <AnimatePresence>
        {(isAnalyzing || analysisResult) && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-900/40 backdrop-blur-md"
          >
            <motion.div 
              initial={{ scale: 0.9, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.9, y: 20 }}
              className="bg-white w-full max-w-2xl rounded-[40px] shadow-2xl overflow-hidden flex flex-col max-h-[90vh] border border-stone-100"
            >
              <div className="p-6 md:p-8 border-b border-purple-200/50 flex items-center justify-between bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500 text-white relative overflow-hidden">
                <div className="flex items-center gap-4 relative z-10">
                  <div className="w-14 h-14 bg-white/20 backdrop-blur-md rounded-2xl flex items-center justify-center text-white border border-white/30 shadow-lg shadow-purple-500/20 shrink-0">
                    <Bot className="w-8 h-8 text-white animate-bounce" />
                  </div>
                  <div>
                    <h3 className="text-2xl font-bold flex items-center gap-2">
                      <span>Phân tích học tập</span>
                      <Sparkles className="w-5 h-5 text-amber-300" />
                    </h3>
                    <p className="text-xs text-purple-100 font-bold uppercase tracking-widest flex items-center gap-2 mt-0.5">
                      <User className="w-3.5 h-3.5 text-pink-200" />
                      Học sinh: {analyzingStudent}
                    </p>
                  </div>
                </div>
                <button 
                  onClick={() => {
                    setAnalysisResult(null);
                    setAnalyzingStudent(null);
                  }}
                  className="p-3 hover:bg-white/20 rounded-2xl transition-all text-white/90 hover:text-white backdrop-blur-sm"
                >
                  <X className="w-6 h-6" />
                </button>
              </div>

              <div className="p-6 md:p-8 overflow-y-auto custom-scrollbar flex-1 bg-gradient-to-b from-indigo-50/50 via-purple-50/20 to-pink-50/20">
                {isAnalyzing ? (
                  <div className="py-20 text-center space-y-6">
                    <div className="relative w-20 h-20 mx-auto">
                      <div className="absolute inset-0 border-4 border-purple-100 rounded-full"></div>
                      <div className="absolute inset-0 border-4 border-purple-600 rounded-full border-t-transparent animate-spin"></div>
                      <Bot className="absolute inset-0 m-auto w-8 h-8 text-purple-600 animate-bounce" />
                    </div>
                    <div className="space-y-2">
                      <p className="text-stone-900 font-bold text-lg">Đang xử lý dữ liệu...</p>
                      <p className="text-purple-600 text-xs font-bold uppercase tracking-widest animate-pulse">Hệ thống đang phân tích kết quả học tập</p>
                    </div>
                  </div>
                ) : (
                  <div className="prose prose-stone max-w-none">
                    <div className="markdown-body p-6 md:p-8 bg-white/95 backdrop-blur-sm rounded-3xl border border-purple-100 shadow-lg shadow-purple-500/5 leading-relaxed">
                      <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>{formatMathSymbols(analysisResult || '')}</Markdown>
                    </div>
                  </div>
                )}
              </div>

              <div className="p-6 md:p-8 border-t border-purple-100/60 bg-white flex justify-end gap-3">
                <button 
                  onClick={() => {
                    setAnalysisResult(null);
                    setAnalyzingStudent(null);
                  }}
                  className="px-10 py-4 bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-600 hover:from-indigo-700 hover:to-pink-700 text-white font-extrabold text-xs rounded-2xl transition-all shadow-lg shadow-purple-500/25 active:scale-95 flex items-center gap-2"
                >
                  <X className="w-4 h-4" />
                  <span>Đóng cửa sổ</span>
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Quiz Preview & Edit Modal */}
      <AnimatePresence>
        {viewingQuiz && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-stone-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ scale: 0.9, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.9, y: 20 }}
              className="bg-white w-full max-w-4xl max-h-[90vh] rounded-[40px] shadow-2xl overflow-hidden flex flex-col border border-stone-100"
            >
              <div className={`p-6 sm:p-8 text-white flex items-center justify-between gap-4 ${
                isTrangNguyenSubject(viewingQuizSubject) ? 'bg-rose-600' : 'bg-emerald-600'
              }`}>
                <div className="flex items-center gap-4 min-w-0 flex-1">
                  <div className="w-12 h-12 shrink-0 bg-white/20 rounded-2xl flex items-center justify-center">
                    <Pencil className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-lg sm:text-xl font-bold">Xem & Chỉnh sửa đề thi</h3>
                      <span className="px-2.5 py-0.5 rounded-full bg-white/20 text-[11px] font-bold">
                        {viewingQuiz.length} câu hỏi
                      </span>
                      {viewingQuizDirty && (
                        <span className="px-2.5 py-0.5 rounded-full bg-amber-400 text-amber-950 text-[11px] font-extrabold">
                          Chưa lưu thay đổi
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      value={viewingQuizTitle}
                      onChange={(e) => {
                        setViewingQuizTitle(e.target.value);
                        setViewingQuizDirty(true);
                      }}
                      placeholder="Nhập tiêu đề đề thi..."
                      className="w-full max-w-xl px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/20 focus:bg-white focus:text-stone-900 text-white placeholder-white/70 text-xs sm:text-sm font-bold outline-none transition-all"
                    />
                  </div>
                </div>
                <button 
                  type="button"
                  onClick={closeQuizViewer}
                  className="p-2 hover:bg-white/10 rounded-xl transition-all shrink-0 cursor-pointer"
                >
                  <X className="w-6 h-6" />
                </button>
              </div>

              <div className="p-6 sm:p-8 overflow-y-auto custom-scrollbar flex-1 bg-stone-50">
                <div className="space-y-5">
                  {viewingQuiz.map((q, i) => {
                    const prevSection = i > 0 ? viewingQuiz[i - 1]?.sectionTitle : undefined;
                    const showSectionHeader = Boolean(q.sectionTitle && q.sectionTitle !== prevSection);
                    const isEditingThis = editingViewingIndex === i;
                    const correctKey = normalizeOptionKey(q.correctAnswer);
                    return (
                      <React.Fragment key={q.id || i}>
                        {showSectionHeader && !isEditingThis && (
                          <div className="px-4 py-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-900 text-xs font-extrabold uppercase tracking-wide">
                            {q.sectionTitle}
                          </div>
                        )}
                        {isEditingThis ? (
                          <QuestionEditorCard
                            question={q}
                            index={i}
                            accent={isTrangNguyenSubject(viewingQuizSubject) ? 'rose' : 'emerald'}
                            onSave={(updated) => handleUpdateViewingQuestion(i, updated)}
                            onCancel={() => {
                              if (!q.question.trim() && !q.options?.A?.trim()) {
                                handleDeleteViewingQuestion(i);
                              } else {
                                setEditingViewingIndex(null);
                              }
                            }}
                          />
                        ) : (() => {
                          const qType = getEffectiveQuestionType(q);
                          const formatMeta = getVietnameseQuestionFormatMeta(q.questionFormat);
                          const multiCorrectSet = new Set(q.correctAnswers || []);
                          return (
                            <div className="p-5 sm:p-6 bg-white rounded-2xl border border-stone-200 hover:border-stone-300 shadow-sm transition-colors">
                              <div className="flex items-start justify-between gap-3 mb-4">
                                <div className="font-bold text-stone-900 flex gap-3 flex-1 min-w-0">
                                  <span className={isTrangNguyenSubject(viewingQuizSubject) ? 'text-rose-600 shrink-0' : 'text-emerald-600 shrink-0'}>Câu {i + 1}.</span>
                                  <div className="flex-1 space-y-2.5 whitespace-pre-line min-w-0">
                                    {formatMeta && (
                                      <div>
                                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-extrabold border ${
                                          isTrangNguyenSubject(viewingQuizSubject)
                                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                                            : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                        }`}>
                                          {formatMeta.shortLabel}
                                        </span>
                                      </div>
                                    )}
                                    <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>{formatMathSymbols(q.question)}</Markdown>
                                    <LazyQuestionImage 
                                      imagePrompt={q.imagePrompt} 
                                      questionText={q.question} 
                                      initialImage={q.image} 
                                      onImageLoaded={(url) => {
                                        setViewingQuiz((prev) =>
                                          prev ? prev.map((item, idx) => (idx === i ? { ...item, image: url } : item)) : prev
                                        );
                                        setViewingQuizDirty(true);
                                      }}
                                    />
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => setEditingViewingIndex(i)}
                                    className="px-3 py-1.5 rounded-xl bg-sky-50 text-sky-700 hover:bg-sky-100 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                                    title="Sửa nội dung câu hỏi, đáp án và đáp án đúng"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                    <span>Sửa</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteViewingQuestion(i)}
                                    className="p-1.5 rounded-xl text-stone-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer"
                                    title="Xóa câu hỏi này"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              </div>

                              {(qType === 'single_choice' || qType === 'multiple_choice') && (
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 ml-0 sm:ml-10">
                                  {getOrderedOptionEntries(q.options).map(([key, value]) => {
                                    const isCorrect = qType === 'multiple_choice' ? multiCorrectSet.has(key) : key === correctKey;
                                    return (
                                      <div key={key} className={`p-3 rounded-xl border text-sm flex gap-3 ${isCorrect ? 'bg-emerald-50 border-emerald-200 text-emerald-700 font-bold' : 'bg-stone-50 border-stone-100 text-stone-600'}`}>
                                        <span translate="no" aria-label={`Đáp án ${key}`} className={`notranslate option-letter-dot-${key} opacity-60 shrink-0`} />
                                        <div className="flex-1 min-w-0">
                                          <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>{formatMathSymbols(value)}</Markdown>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}

                              {qType === 'matching' && q.matchingPairs && q.matchingPairs.length > 0 && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 ml-0 sm:ml-10 text-xs">
                                  {q.matchingPairs.map((pair, pIdx) => (
                                    <div key={pIdx} className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-50/70 border border-emerald-200 text-stone-700">
                                      <span className="font-bold text-stone-800">{pair.left}</span>
                                      <span className="text-emerald-600 font-extrabold">→</span>
                                      <span className="font-bold text-emerald-800">{pair.right}</span>
                                    </div>
                                  ))}
                                </div>
                              )}

                              {qType === 'categorize' && q.categories && q.categories.length > 0 && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 ml-0 sm:ml-10 text-xs">
                                  {q.categories.map((cat, cIdx) => (
                                    <div key={cIdx} className="p-3 rounded-xl bg-stone-50 border border-stone-200 space-y-1.5">
                                      <p className="font-extrabold text-stone-800">{cat.name}</p>
                                      <div className="flex flex-wrap gap-1.5">
                                        {cat.items.map((item, itIdx) => (
                                          <span key={itIdx} className="px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold">
                                            {item}
                                          </span>
                                        ))}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}

                              {qType === 'ordering' && q.orderedItems && q.orderedItems.length > 0 && (
                                <div className="flex flex-wrap items-center gap-2 ml-0 sm:ml-10 text-xs">
                                  {q.orderedItems.map((item, oIdx) => (
                                    <span key={oIdx} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 font-semibold">
                                      <span className="text-[10px] font-extrabold text-emerald-600">{oIdx + 1}.</span>
                                      <span>{item}</span>
                                    </span>
                                  ))}
                                </div>
                              )}

                              {qType === 'single_choice' ? (
                                <p className="mt-3 ml-0 sm:ml-10 text-xs font-bold text-emerald-700 flex items-center gap-1.5">
                                  <span>Đáp án đúng:</span>
                                  <span translate="no" aria-label={correctKey} className={`notranslate option-letter-${correctKey}`} />
                                </p>
                              ) : (
                                <p className="mt-3 ml-0 sm:ml-10 text-xs font-bold text-emerald-700">
                                  Đáp án đúng: <span className="font-extrabold">{formatQuestionCorrectSummary(q)}</span>
                                </p>
                              )}

                              {q.explanation && q.explanation.trim() && (
                                <div className="mt-3 ml-0 sm:ml-10 p-4 bg-indigo-50 rounded-xl border border-indigo-100 text-xs text-indigo-700 leading-relaxed">
                                  <p className="font-bold mb-1 flex items-center gap-2">
                                    <HelpCircle className="w-3 h-3" />
                                    Giải thích:
                                  </p>
                                  <Markdown remarkPlugins={[remarkMath]} rehypePlugins={[rehypeKatex]}>{formatMathSymbols(q.explanation)}</Markdown>
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </React.Fragment>
                    );
                  })}

                  <button
                    type="button"
                    onClick={handleAddViewingQuestion}
                    className="w-full py-3.5 rounded-2xl border-2 border-dashed border-stone-300 hover:border-emerald-400 hover:bg-emerald-50/40 text-stone-600 hover:text-emerald-700 text-sm font-bold flex items-center justify-center gap-2 transition-all cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    Thêm câu hỏi mới vào đề thi
                  </button>
                </div>
              </div>

              <div className="p-6 border-t border-stone-100 bg-white flex flex-wrap justify-between items-center gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {viewingQuizId && (
                    <button 
                      type="button"
                      onClick={() => {
                        if (viewingQuizType === 'assignment') {
                          handleDeleteAssignment(viewingQuizId);
                        } else {
                          handleDeleteTemplate(viewingQuizId);
                        }
                      }}
                      className="px-4 py-3 bg-rose-50 text-rose-600 font-bold rounded-xl hover:bg-rose-100 transition-all flex items-center gap-2 cursor-pointer text-sm"
                    >
                      <Trash2 className="w-4 h-4" />
                      Xóa đề thi này
                    </button>
                  )}
                  {viewingQuizId && (() => {
                    const viewingShareId =
                      viewingQuizType === 'assignment'
                        ? (() => {
                            const found = assignments.find(a => a.id === viewingQuizId);
                            return found ? getAssignmentShareId(found) : viewingQuizId;
                          })()
                        : viewingQuizId;
                    return (
                      <button
                        type="button"
                        onClick={() => handleCopyShareLink(viewingShareId, viewingQuizTitle, undefined, 'exam')}
                        className={`px-4 py-3 font-bold rounded-xl transition-all flex items-center gap-2 cursor-pointer text-sm ${
                          copiedTemplateId === viewingShareId
                            ? 'bg-emerald-600 text-white'
                            : 'bg-indigo-600 hover:bg-indigo-700 text-white shadow-md shadow-indigo-200'
                        }`}
                      >
                        {copiedTemplateId === viewingShareId ? <Check className="w-4 h-4" /> : <Share2 className="w-4 h-4" />}
                        {copiedTemplateId === viewingShareId ? 'Đã copy link chia sẻ' : 'Copy link chia sẻ'}
                      </button>
                    );
                  })()}
                </div>
                <div className="flex items-center gap-2">
                  {viewingQuizId && viewingQuizDirty && (
                    <button
                      type="button"
                      disabled={isSavingViewingQuiz || editingViewingIndex !== null}
                      onClick={handleSaveViewingQuizChanges}
                      className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:bg-stone-300 text-white font-bold rounded-xl transition-all flex items-center gap-2 shadow-md cursor-pointer disabled:cursor-not-allowed text-sm"
                    >
                      {isSavingViewingQuiz ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                      {isSavingViewingQuiz ? 'Đang lưu...' : 'Lưu thay đổi'}
                    </button>
                  )}
                  <button 
                    type="button"
                    onClick={closeQuizViewer}
                    className="px-7 py-3 bg-stone-900 text-white font-bold rounded-xl hover:bg-stone-800 transition-all cursor-pointer text-sm"
                  >
                    Đóng
                  </button>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Reassign Modal */}
      <AnimatePresence>
        {reassigningAssignment && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-stone-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
          >
            <motion.div 
              initial={{ scale: 0.9, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.9, y: 20 }}
              className="bg-white w-full max-w-md rounded-[40px] shadow-2xl overflow-hidden border border-stone-100"
            >
              <div className="p-8 bg-amber-500 text-white flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <div className="w-12 h-12 bg-white/20 rounded-2xl flex items-center justify-center">
                    <Copy className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-xl font-bold">Giao lại đề thi</h3>
                    <p className="text-xs text-amber-100 font-bold uppercase tracking-widest">Chọn lớp để giao lại</p>
                  </div>
                </div>
                <button 
                  onClick={() => setReassigningAssignment(null)}
                  className="p-2 hover:bg-white/10 rounded-xl transition-all"
                >
                  <X className="w-6 h-6" />
                </button>
              </div>

              <div className="p-8 space-y-6">
                <div className="p-4 bg-amber-50 rounded-2xl border border-amber-100">
                  <p className="text-xs text-amber-700 font-bold uppercase tracking-widest mb-1">Đang chọn đề:</p>
                  <p className="font-bold text-stone-900">{reassigningAssignment.title}</p>
                </div>

                <div className="space-y-3">
                  <label className="text-xs font-bold text-stone-400 uppercase tracking-widest ml-2">Chọn lớp học:</label>
                  <div className="grid grid-cols-1 gap-2">
                    {assignedClasses.map(cls => (
                      <button
                        key={cls.id}
                        onClick={() => {
                          setReassignToClasses(prev => 
                            prev.includes(cls.id!) ? prev.filter(id => id !== cls.id) : [...prev, cls.id!]
                          );
                        }}
                        className={`flex items-center justify-between p-4 rounded-2xl border-2 transition-all ${
                          reassignToClasses.includes(cls.id!) 
                            ? 'bg-amber-50 border-amber-500 text-amber-700' 
                            : 'bg-white border-stone-100 text-stone-600 hover:border-stone-200'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <Users className="w-4 h-4" />
                          <span className="font-bold">{cls.name}</span>
                        </div>
                        {reassignToClasses.includes(cls.id!) && <CheckCircle className="w-5 h-5" />}
                      </button>
                    ))}
                  </div>
                </div>

                <button 
                  onClick={handleReassign}
                  disabled={isReassigning || reassignToClasses.length === 0}
                  className="w-full py-5 bg-stone-900 text-white font-bold rounded-2xl hover:bg-stone-800 disabled:bg-stone-100 disabled:text-stone-400 transition-all flex items-center justify-center gap-3 shadow-xl"
                >
                  {isReassigning ? <Loader2 className="w-6 h-6 animate-spin" /> : <Send className="w-6 h-6" />}
                  Giao đề thi ngay
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Confirmation Modal */}
      <AnimatePresence>
        {confirmDeleteModal && confirmDeleteModal.isOpen && (
          <div className="fixed inset-0 bg-stone-900/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl border border-stone-100 space-y-6"
            >
              <div className="flex items-start gap-4">
                <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                  <Trash2 className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-stone-900">{confirmDeleteModal.title}</h3>
                  <p className="text-xs text-stone-500 mt-1 leading-relaxed">{confirmDeleteModal.message}</p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-stone-100">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteModal(null)}
                  className="px-5 py-2.5 rounded-xl border border-stone-200 text-stone-600 font-bold hover:bg-stone-50 transition-all text-sm cursor-pointer"
                >
                  Không
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const action = confirmDeleteModal.onConfirm;
                    setConfirmDeleteModal(null);
                    action();
                  }}
                  className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold transition-all shadow-md hover:shadow-lg text-sm cursor-pointer"
                >
                  Có, xóa ngay
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
      {/* Live Camera Capture Modal */}
      <AnimatePresence>
        {isCameraOpen && (
          <div className="fixed inset-0 z-[120] bg-black/80 backdrop-blur-md flex items-center justify-center p-4">
            <motion.div 
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-white w-full max-w-lg rounded-3xl overflow-hidden shadow-2xl flex flex-col border border-stone-100"
            >
              <div className="p-4 bg-stone-900 text-white flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Camera className="w-5 h-5 text-emerald-400" />
                  <span className="font-bold text-sm">Chụp ảnh tài liệu / Bài tập</span>
                </div>
                <button 
                  onClick={stopCamera} 
                  className="p-1 rounded-full hover:bg-stone-800 text-stone-400 hover:text-white transition-colors"
                  title="Đóng camera"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="relative bg-black flex items-center justify-center min-h-[320px] overflow-hidden">
                {cameraError ? (
                  <div className="p-6 text-center space-y-4 max-w-xs">
                    <p className="text-xs text-stone-300 font-medium leading-relaxed">{cameraError}</p>
                    <label 
                      htmlFor="native-camera-input" 
                      onClick={() => stopCamera()}
                      className="inline-flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl cursor-pointer shadow-lg transition-all"
                    >
                      <Camera className="w-4 h-4" />
                      Dùng máy ảnh thiết bị
                    </label>
                  </div>
                ) : (
                  <>
                    <video 
                      ref={videoRef} 
                      autoPlay 
                      playsInline 
                      className="w-full h-[360px] object-cover"
                    />
                    <div className="absolute top-3 left-3 bg-black/60 backdrop-blur-md px-3 py-1 rounded-full text-[10px] text-emerald-400 font-mono font-bold flex items-center gap-1.5">
                      <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                      Camera Trực Tiếp
                    </div>
                  </>
                )}
              </div>

              <div className="p-4 bg-stone-50 border-t border-stone-200 flex items-center justify-between">
                <label 
                  htmlFor="native-camera-input"
                  onClick={() => stopCamera()}
                  className="text-xs text-stone-600 font-bold hover:text-emerald-600 flex items-center gap-1.5 cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-stone-400" />
                  Mở camera hệ thống
                </label>

                {!cameraError && (
                  <button 
                    onClick={capturePhoto}
                    className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-lg hover:shadow-emerald-200 transition-all flex items-center gap-2 cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    Chụp ảnh ngay
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Share Link Floating Box */}
      <AnimatePresence>
        {shareLinkPopup && (
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 24, scale: 0.96 }}
            className="fixed bottom-5 right-5 z-[60] w-[calc(100%-2.5rem)] max-w-md bg-white border-2 border-indigo-200 rounded-2xl shadow-2xl p-4 space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-600 flex items-center justify-center shrink-0">
                  <Share2 className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-extrabold text-indigo-700 uppercase tracking-wider">Link chia sẻ đề thi</p>
                  <p className="text-sm font-bold text-stone-900 truncate">{shareLinkPopup.title}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShareLinkPopup(null)}
                className="p-1.5 text-stone-400 hover:text-stone-700 hover:bg-stone-100 rounded-lg cursor-pointer"
                title="Đóng"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={shareLinkPopup.url}
                  onFocus={(e) => e.target.select()}
                  className="flex-1 text-xs font-mono bg-stone-50 border border-stone-200 rounded-xl px-3 py-2 text-stone-700 outline-none focus:border-indigo-400"
                />
                <button
                  type="button"
                  onClick={() => handleCopyShareLink(shareLinkPopup.id, shareLinkPopup.title, undefined, shareLinkPopup.paramType || 'exam')}
                  className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors"
                >
                  {copiedTemplateId === shareLinkPopup.id ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedTemplateId === shareLinkPopup.id ? 'Đã copy' : 'Copy link'}</span>
                </button>
              </div>

              {/* Exam Code Row */}
              <div className="flex items-center justify-between gap-2 px-3 py-2 bg-stone-50 border border-stone-200 rounded-xl">
                <div className="text-[11px] text-stone-600 truncate">
                  <span className="font-bold text-stone-500">Mã đề thi: </span>
                  <span className="font-mono font-bold text-indigo-700 select-all">{shareLinkPopup.id}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopyExamCode(shareLinkPopup.id)}
                  className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  {copiedCodeId === shareLinkPopup.id ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedCodeId === shareLinkPopup.id ? 'Đã copy mã' : 'Copy mã'}</span>
                </button>
              </div>
            </div>

            {shareLinkPopup.convertedFromDev && (
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800 leading-relaxed space-y-1">
                <p className="font-bold">Lưu ý để tài khoản Gmail khác mở được link:</p>
                <p>
                  Link đã tự động chuyển từ link riêng tư (<span className="font-mono">ais-dev</span>) sang link chia sẻ công khai (<span className="font-mono">ais-pre</span>) để tránh lỗi 404. Chủ ứng dụng cần bật <strong>Share</strong> (chia sẻ công khai) hoặc <strong>Publish</strong> trên AI Studio.
                </p>
              </div>
            )}

            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => setShowCustomDomainInput(prev => !prev)}
                className="text-[11px] font-bold text-indigo-600 hover:underline cursor-pointer"
              >
                {showCustomDomainInput ? 'Ẩn cài đặt tên miền riêng' : 'Đã Publish lên tên miền riêng? Bấm để đổi link gốc'}
              </button>

              {showCustomDomainInput && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    placeholder="https://ten-mien-cua-ban.run.app"
                    value={customShareBaseUrl}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCustomShareBaseUrl(val);
                      try {
                        localStorage.setItem('customShareBaseUrl', val);
                      } catch {}
                      const { url, convertedFromDev } = buildPublicShareUrl(shareLinkPopup.id, val, shareLinkPopup.paramType || 'exam');
                      setShareLinkPopup(prev => prev ? { ...prev, url, convertedFromDev } : null);
                    }}
                    className="flex-1 text-xs bg-white border border-indigo-200 rounded-lg px-2.5 py-1.5 text-stone-700 outline-none focus:border-indigo-500"
                  />
                  {customShareBaseUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setCustomShareBaseUrl('');
                        try {
                          localStorage.removeItem('customShareBaseUrl');
                        } catch {}
                        const { url, convertedFromDev } = buildPublicShareUrl(shareLinkPopup.id, '', shareLinkPopup.paramType || 'exam');
                        setShareLinkPopup(prev => prev ? { ...prev, url, convertedFromDev } : null);
                      }}
                      className="text-[11px] font-bold text-stone-500 hover:text-rose-600 px-2 py-1 cursor-pointer"
                    >
                      Mặc định
                    </button>
                  )}
                </div>
              )}
            </div>

            <p className="text-[11px] text-stone-500 leading-relaxed">
              Gửi đường link hoặc mã đề cho học sinh. Học sinh đăng nhập bằng tài khoản được cấp để làm bài và tự động lưu vào tiến độ học tập.
            </p>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Assigned Success Modal with Unified Copyable Share Link */}
      <AnimatePresence>
        {assignedSuccessModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-stone-900/60 backdrop-blur-sm z-[70] flex items-center justify-center p-4"
          >
            <motion.div
              initial={{ scale: 0.92, y: 20 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.92, y: 20 }}
              className="bg-white w-full max-w-xl max-h-[90vh] rounded-[32px] shadow-2xl overflow-hidden flex flex-col border border-stone-100"
            >
              <div className="p-6 sm:p-7 bg-gradient-to-r from-emerald-600 via-teal-600 to-indigo-600 text-white flex items-start justify-between gap-4">
                <div className="flex items-start gap-3.5 min-w-0">
                  <div className="w-12 h-12 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                    <CheckCircle2 className="w-7 h-7" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-widest text-emerald-100">Giao đề thi thành công!</p>
                    <h3 className="text-lg sm:text-xl font-extrabold leading-snug mt-0.5 line-clamp-2">{assignedSuccessModal.title}</h3>
                    <p className="text-xs text-emerald-100 font-semibold mt-1">
                      {assignedSuccessModal.subject} • {assignedSuccessModal.questionCount} câu hỏi • Đã giao cho {assignedSuccessModal.classNames.length} lớp
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAssignedSuccessModal(null)}
                  className="p-2 hover:bg-white/15 rounded-xl transition-all cursor-pointer shrink-0"
                  title="Đóng"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 sm:p-7 overflow-y-auto space-y-5 flex-1">
                {/* Assigned Classes Badges */}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-stone-500 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-emerald-600" />
                    Đã giao cho lớp:
                  </span>
                  {assignedSuccessModal.classNames.map((clsName, idx) => (
                    <span
                      key={`${clsName}_${idx}`}
                      className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-extrabold"
                    >
                      {clsName}
                    </span>
                  ))}
                </div>

                {/* Unified Share Link Box (identical to the link outside next to each exam title) */}
                <div className="p-4 bg-indigo-50/70 border border-indigo-200 rounded-2xl space-y-3">
                  <p className="text-xs font-extrabold text-indigo-800 uppercase tracking-wider flex items-center gap-1.5">
                    <Link2 className="w-4 h-4 text-indigo-600" />
                    <span>Link đề thi gửi học sinh:</span>
                  </p>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={assignedSuccessModal.shareUrl}
                      onFocus={(e) => e.target.select()}
                      className="flex-1 text-xs font-mono bg-white border border-indigo-200 rounded-xl px-3 py-2.5 text-stone-700 outline-none focus:border-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopyModalLink('main_link', assignedSuccessModal.shareUrl, 'link đề thi')}
                      className={`px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-1.5 shrink-0 cursor-pointer transition-all shadow-sm ${
                        copiedModalKey === 'main_link'
                          ? 'bg-emerald-600 text-white'
                          : 'bg-indigo-600 hover:bg-indigo-700 text-white'
                      }`}
                    >
                      {copiedModalKey === 'main_link' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                      <span>{copiedModalKey === 'main_link' ? 'Đã sao chép' : 'Sao chép link'}</span>
                    </button>
                  </div>

                  {/* Exam Code Row */}
                  <div className="flex items-center justify-between gap-2 px-3 py-2 bg-white border border-indigo-100 rounded-xl">
                    <div className="text-[11px] text-stone-600 truncate">
                      <span className="font-bold text-stone-500">Mã đề thi: </span>
                      <span className="font-mono font-bold text-indigo-700 select-all">{assignedSuccessModal.shareId}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopyModalLink('main_code', assignedSuccessModal.shareId, 'mã đề thi')}
                      className="text-[11px] font-bold text-indigo-600 hover:text-indigo-800 flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      {copiedModalKey === 'main_code' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedModalKey === 'main_code' ? 'Đã copy mã' : 'Copy mã'}</span>
                    </button>
                  </div>
                </div>

                {assignedSuccessModal.convertedFromDev && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800 leading-relaxed">
                    <strong>Lưu ý:</strong> Đường link đã tự động dùng địa chỉ công khai (<span className="font-mono">ais-pre</span>) để học sinh mở bằng tài khoản Gmail khác không bị lỗi 404.
                  </div>
                )}

                <div className="space-y-1.5">
                  <button
                    type="button"
                    onClick={() => setShowCustomDomainInput(prev => !prev)}
                    className="text-[11px] font-bold text-indigo-600 hover:underline cursor-pointer"
                  >
                    {showCustomDomainInput ? 'Ẩn cài đặt tên miền riêng' : 'Đã Publish lên tên miền riêng? Bấm để đổi link gốc'}
                  </button>

                  {showCustomDomainInput && (
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        placeholder="https://ten-mien-cua-ban.run.app"
                        value={customShareBaseUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          setCustomShareBaseUrl(val);
                          try {
                            localStorage.setItem('customShareBaseUrl', val);
                          } catch {}
                          const { url, convertedFromDev } = buildPublicShareUrl(assignedSuccessModal.shareId, val, 'exam');
                          setAssignedSuccessModal(prev => prev ? { ...prev, shareUrl: url, convertedFromDev } : null);
                        }}
                        className="flex-1 text-xs bg-white border border-indigo-200 rounded-lg px-2.5 py-1.5 text-stone-700 outline-none focus:border-indigo-500"
                      />
                      {customShareBaseUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomShareBaseUrl('');
                            try {
                              localStorage.removeItem('customShareBaseUrl');
                            } catch {}
                            const { url, convertedFromDev } = buildPublicShareUrl(assignedSuccessModal.shareId, '', 'exam');
                            setAssignedSuccessModal(prev => prev ? { ...prev, shareUrl: url, convertedFromDev } : null);
                          }}
                          className="text-[11px] font-bold text-stone-500 hover:text-rose-600 px-2 py-1 cursor-pointer"
                        >
                          Mặc định
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <p className="text-xs text-stone-500 leading-relaxed">
                  Gửi đường link hoặc mã đề trên cho học sinh (Zalo, nhóm lớp...). Học sinh đăng nhập bằng tài khoản được cấp để làm bài; kết quả sẽ tự động lưu vào <strong>Tiến độ học tập</strong> của học sinh và <strong>Kết quả học tập</strong> của lớp.
                </p>
              </div>

              <div className="p-5 bg-stone-50 border-t border-stone-100 flex flex-wrap items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setAssignedSuccessModal(null)}
                  className="px-5 py-2.5 bg-white hover:bg-stone-100 text-stone-700 font-bold text-xs rounded-xl border border-stone-200 transition-all cursor-pointer"
                >
                  Đóng
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAssignedSuccessModal(null);
                    setActiveTab('CLASSES');
                  }}
                  className="px-6 py-2.5 bg-stone-900 hover:bg-stone-800 text-white font-bold text-xs rounded-xl shadow-md transition-all cursor-pointer flex items-center gap-2"
                >
                  <span>Xem bài đã giao trong Lớp học</span>
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
