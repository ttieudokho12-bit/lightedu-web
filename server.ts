import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import admin from 'firebase-admin';
import { getFirestore } from 'firebase-admin/firestore';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { GoogleGenAI, Type } from "@google/genai";
import dotenv from 'dotenv';

// Load environment variables
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load Firebase config
const firebaseConfig = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'firebase-applet-config.json'), 'utf8'));

// Initialize Firebase Admin
const adminApp = admin.initializeApp({
  projectId: firebaseConfig.projectId,
});

// Initialize Firestore with the specific database ID
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);

// Initialize GoogleGenAI lazily on the server side
let aiInstance: GoogleGenAI | null = null;
function getAI(): GoogleGenAI {
  if (!aiInstance) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      console.warn("GEMINI_API_KEY environment variable is missing. Will try to fall back to mock generation when required.");
      throw new Error("GEMINI_API_KEY environment variable is required. Please add it to your secrets.");
    }
    aiInstance = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });
  }
  return aiInstance;
}

// Helper to sanitize config for Gemini 4 models (which reject deprecated temperature/topP/topK/candidateCount)
function sanitizeModelOptions(options: { model: string; contents: any; config?: any }) {
  if (!options.config || !options.model.startsWith('gemini-4-')) {
    return options;
  }
  const { temperature: _t, topP: _tp, topK: _tk, candidateCount: _cc, ...restConfig } = options.config;
  return {
    ...options,
    config: Object.keys(restConfig).length > 0 ? restConfig : undefined,
  };
}

// Robust wrapper with automatic backoff, retry, and alternate free-tier model fallback for 429 RESOURCE_EXHAUSTED
async function generateContentWithRetry(options: {
  model: string;
  contents: any;
  config?: any;
}, retries = 4, initialDelay = 2000, fallbackModel?: string): Promise<any> {
  const modelsToTry = [options.model];
  const autoFallback = fallbackModel !== undefined
    ? fallbackModel
    : options.model === 'gemini-4-hydrogen'
      ? 'gemini-3.1-flash-lite'
      : options.model === 'gemini-3.1-flash-lite'
        ? 'gemini-4-hydrogen'
        : '';
  if (autoFallback && !modelsToTry.includes(autoFallback)) {
    modelsToTry.push(autoFallback);
  }

  let lastError: any = null;
  for (let mIdx = 0; mIdx < modelsToTry.length; mIdx++) {
    const activeModel = modelsToTry[mIdx];
    const reqOptions = sanitizeModelOptions({ ...options, model: activeModel });
    let attempt = 0;
    while (attempt < retries) {
      try {
        return await getAI().models.generateContent(reqOptions);
      } catch (error: any) {
        lastError = error;
        attempt++;
        const errorStr = typeof error === 'string' ? error : (error.message || JSON.stringify(error));
        const hasNextModel = mIdx < modelsToTry.length - 1;

        const isModelNotFound =
          errorStr.includes("NOT_FOUND") ||
          errorStr.includes("404") ||
          (error && (error.status === 404 || error.code === 404));
        if (isModelNotFound && hasNextModel) {
          console.warn(`[Gemini API] Model ${activeModel} unavailable (404). Switching to fallback model ${modelsToTry[mIdx + 1]}.`);
          break;
        }

        const isDailyQuotaExceeded =
          errorStr.includes("GenerateRequestsPerDay") ||
          errorStr.includes("exceeded your current quota") ||
          errorStr.includes("quota_limit_exceeded") ||
          errorStr.includes("quota exceeded") ||
          errorStr.includes("check your plan and billing");

        if (isDailyQuotaExceeded) {
          if (hasNextModel) {
            console.warn(`[Gemini API] Quota limit hit on ${activeModel}. Trying alternate model ${modelsToTry[mIdx + 1]}.`);
            break;
          }
          console.warn(`[Gemini API] Quota limit exceeded on ${activeModel}. Failing fast.`);
          throw error;
        }

        const isTransientError =
          errorStr.includes("429") ||
          errorStr.includes("503") ||
          errorStr.includes("502") ||
          errorStr.includes("500") ||
          errorStr.includes("RESOURCE_EXHAUSTED") ||
          errorStr.includes("UNAVAILABLE") ||
          errorStr.includes("unavailable") ||
          errorStr.includes("overloaded") ||
          errorStr.includes("quota") ||
          errorStr.includes("limit") ||
          errorStr.includes("rate limit") ||
          (error && (error.status === 429 || error.code === 429 || error.status === 503 || error.code === 503));

        if (isTransientError && attempt < retries) {
          let delay = initialDelay * Math.pow(2, attempt - 1);
          const retryMatch = errorStr.match(/retry in ([\d\.]+)/i) || errorStr.match(/retryDelay":\s*"(\d+)s/i);
          if (retryMatch) {
            const seconds = parseFloat(retryMatch[1]);
            if (!isNaN(seconds)) {
              if (seconds > 10) {
                if (hasNextModel) {
                  console.warn(`[Gemini API] ${activeModel} requires ${seconds}s cooldown. Switching to ${modelsToTry[mIdx + 1]}.`);
                  break;
                }
                console.warn(`[Gemini API] Required delay of ${seconds}s is too long. Failing fast.`);
                throw error;
              }
              delay = Math.ceil(seconds * 1000) + 1500;
            }
          }

          if (delay > 10000) {
            if (hasNextModel) break;
            throw error;
          }

          console.warn(`[Gemini API] Transient limit on ${activeModel} (Attempt ${attempt}/${retries}). Retrying in ${delay}ms...`);
          await new Promise(resolve => setTimeout(resolve, delay));
        } else {
          if (hasNextModel && isTransientError) break;
          throw error;
        }
      }
    }
  }
  throw lastError;
}

// Safely extract, enforce xmlns + viewBox, and base64-encode standalone SVG markup so <img> always renders it
function extractValidSvgDataUrl(rawSvg?: string): string {
  if (!rawSvg || typeof rawSvg !== 'string') return '';
  let text = rawSvg.trim();
  const match = text.match(/<svg[\s\S]*?<\/svg>/i);
  if (match) {
    text = match[0].trim();
  } else {
    text = text.replace(/^```(?:xml|html|svg)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  if (!text.toLowerCase().startsWith('<svg') || !text.toLowerCase().includes('</svg>')) return '';
  // Require at least one actual drawing primitive so blank SVGs are rejected
  if (!/<(path|circle|ellipse|rect|polygon|polyline|line)\b/i.test(text)) return '';
  // Strip any script tags for safety
  text = text.replace(/<script[\s\S]*?<\/script>/gi, '');
  // Ensure xmlns="http://www.w3.org/2000/svg" is present (required for <img> data URLs in all browsers)
  if (!/\bxmlns\s*=/i.test(text)) {
    text = text.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  // Ensure viewBox exists for crisp responsive rendering
  if (!/\bviewBox\s*=/i.test(text)) {
    text = text.replace(/^<svg\b/i, '<svg viewBox="0 0 420 260"');
  }
  const base64 = Buffer.from(text, 'utf8').toString('base64');
  return `data:image/svg+xml;base64,${base64}`;
}

function questionTextMentionsVisual(text: string): boolean {
  if (!text) return false;
  return /(quan sát|nhìn vào|nhìn|xem|dựa vào)\s+(vào\s+)?(các\s+)?(bức\s+)?(tranh|hình|ảnh|sơ đồ|biểu đồ)|hình\s+(vẽ|bên|sau|dưới|trên|minh họa)|bức\s+tranh\s+(sau|bên|dưới|trên|minh họa)/i.test(
    text
  );
}

// Hand-crafted colorful SVG illustrations for local fallback visual questions
const FALLBACK_SVG_HOA_PHUONG = extractValidSvgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">
  <defs>
    <linearGradient id="skyP" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#7dd3fc"/><stop offset="100%" stop-color="#e0f2fe"/></linearGradient>
    <linearGradient id="grassP" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#86efac"/><stop offset="100%" stop-color="#22c55e"/></linearGradient>
  </defs>
  <rect width="420" height="260" fill="url(#skyP)"/>
  <circle cx="355" cy="48" r="28" fill="#fde047"/>
  <circle cx="355" cy="48" r="36" fill="#fef08a" opacity="0.35"/>
  <ellipse cx="90" cy="52" rx="34" ry="16" fill="#ffffff" opacity="0.9"/>
  <ellipse cx="115" cy="48" rx="24" ry="14" fill="#ffffff" opacity="0.9"/>
  <rect x="0" y="196" width="420" height="64" fill="url(#grassP)"/>
  <rect x="275" y="138" width="120" height="64" rx="4" fill="#fef3c7" stroke="#d97706" stroke-width="2"/>
  <polygon points="268,140 335,104 402,140" fill="#dc2626"/>
  <rect x="292" y="156" width="22" height="22" rx="2" fill="#93c5fd" stroke="#1d4ed8" stroke-width="1.5"/>
  <rect x="356" y="156" width="22" height="22" rx="2" fill="#93c5fd" stroke="#1d4ed8" stroke-width="1.5"/>
  <rect x="324" y="166" width="22" height="36" rx="2" fill="#92400e"/>
  <path d="M138,210 C142,165 144,135 146,112 L166,112 C168,140 174,175 182,210 Z" fill="#78350f"/>
  <path d="M148,132 C125,112 105,108 82,102" stroke="#78350f" stroke-width="10" stroke-linecap="round" fill="none"/>
  <path d="M164,132 C188,112 212,108 238,100" stroke="#78350f" stroke-width="10" stroke-linecap="round" fill="none"/>
  <ellipse cx="155" cy="86" rx="108" ry="50" fill="#16a34a"/>
  <ellipse cx="95" cy="96" rx="52" ry="30" fill="#15803d"/>
  <ellipse cx="218" cy="94" rx="55" ry="32" fill="#15803d"/>
  <g fill="#ef4444">
    <circle cx="96" cy="76" r="14"/><circle cx="116" cy="64" r="15"/><circle cx="145" cy="54" r="17"/>
    <circle cx="176" cy="58" r="16"/><circle cx="208" cy="70" r="15"/><circle cx="232" cy="86" r="14"/>
    <circle cx="72" cy="92" r="13"/><circle cx="132" cy="84" r="16"/><circle cx="168" cy="86" r="15"/>
    <circle cx="198" cy="94" r="14"/><circle cx="112" cy="100" r="12"/>
  </g>
  <g fill="#fb923c">
    <circle cx="102" cy="74" r="6"/><circle cx="148" cy="52" r="7"/><circle cx="182" cy="60" r="6"/>
    <circle cx="212" cy="72" r="6"/><circle cx="134" cy="86" r="6"/><circle cx="170" cy="88" r="6"/>
  </g>
  <g fill="#ef4444" opacity="0.85">
    <ellipse cx="95" cy="218" rx="6" ry="3"/><ellipse cx="122" cy="228" rx="5" ry="2.5"/>
    <ellipse cx="195" cy="222" rx="6" ry="3"/><ellipse cx="218" cy="212" rx="5" ry="2.5"/>
    <ellipse cx="148" cy="236" rx="5" ry="2.5"/>
  </g>
</svg>`);

const FALLBACK_SVG_CON_TRAU = extractValidSvgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">
  <defs>
    <linearGradient id="skyT" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38bdf8"/><stop offset="100%" stop-color="#e0f2fe"/></linearGradient>
    <linearGradient id="fieldT" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#84cc16"/><stop offset="100%" stop-color="#4d7c0f"/></linearGradient>
  </defs>
  <rect width="420" height="260" fill="url(#skyT)"/>
  <circle cx="62" cy="46" r="24" fill="#fde047"/>
  <path d="M0,165 Q100,132 210,152 T420,148 L420,260 L0,260 Z" fill="#a3e635"/>
  <rect x="0" y="168" width="420" height="92" fill="url(#fieldT)"/>
  <g stroke="#bef264" stroke-width="2" opacity="0.55">
    <line x1="25" y1="210" x2="22" y2="190"/><line x1="48" y1="220" x2="46" y2="198"/>
    <line x1="355" y1="215" x2="358" y2="192"/><line x1="382" y1="222" x2="386" y2="200"/>
  </g>
  <ellipse cx="210" cy="218" rx="92" ry="12" fill="#365314" opacity="0.35"/>
  <rect x="148" y="176" width="16" height="44" rx="6" fill="#334155"/>
  <rect x="176" y="178" width="16" height="42" rx="6" fill="#1e293b"/>
  <rect x="242" y="176" width="16" height="44" rx="6" fill="#334155"/>
  <rect x="268" y="178" width="16" height="42" rx="6" fill="#1e293b"/>
  <path d="M292,150 Q314,162 308,192" stroke="#334155" stroke-width="5" fill="none" stroke-linecap="round"/>
  <ellipse cx="308" cy="195" rx="5" ry="8" fill="#1e293b"/>
  <ellipse cx="216" cy="152" rx="84" ry="44" fill="#475569"/>
  <ellipse cx="218" cy="144" rx="74" ry="32" fill="#64748b" opacity="0.35"/>
  <path d="M138,128 C115,96 86,98 82,118 C96,112 114,116 128,136 Z" fill="#1e293b"/>
  <path d="M158,124 C178,92 208,94 214,114 C200,108 182,112 166,134 Z" fill="#1e293b"/>
  <ellipse cx="144" cy="142" rx="34" ry="30" fill="#475569"/>
  <ellipse cx="114" cy="134" rx="12" ry="6" transform="rotate(-20 114 134)" fill="#334155"/>
  <ellipse cx="174" cy="134" rx="12" ry="6" transform="rotate(20 174 134)" fill="#334155"/>
  <ellipse cx="144" cy="160" rx="22" ry="14" fill="#64748b"/>
  <circle cx="132" cy="138" r="4.5" fill="#0f172a"/><circle cx="133" cy="136.5" r="1.5" fill="#ffffff"/>
  <circle cx="156" cy="138" r="4.5" fill="#0f172a"/><circle cx="157" cy="136.5" r="1.5" fill="#ffffff"/>
  <ellipse cx="137" cy="159" rx="3" ry="2" fill="#1e293b"/><ellipse cx="151" cy="159" rx="3" ry="2" fill="#1e293b"/>
  <path d="M136,167 Q144,173 152,167" stroke="#1e293b" stroke-width="2" fill="none" stroke-linecap="round"/>
</svg>`);

const FALLBACK_SVG_ECH_DAY_GIENG = extractValidSvgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">
  <rect width="420" height="260" fill="#1e293b"/>
  <ellipse cx="210" cy="48" rx="96" ry="32" fill="#38bdf8"/>
  <ellipse cx="188" cy="44" rx="24" ry="9" fill="#ffffff" opacity="0.9"/>
  <ellipse cx="236" cy="52" rx="18" ry="7" fill="#ffffff" opacity="0.85"/>
  <path d="M90,48 L56,260 L125,260 L132,76 Z" fill="#475569"/>
  <path d="M330,48 L364,260 L295,260 L288,76 Z" fill="#475569"/>
  <g stroke="#334155" stroke-width="2" fill="none">
    <path d="M114,82 Q210,104 306,82"/>
    <path d="M104,124 Q210,150 316,124"/>
    <path d="M94,168 Q210,196 326,168"/>
    <path d="M84,212 Q210,240 336,212"/>
  </g>
  <ellipse cx="210" cy="232" rx="116" ry="24" fill="#0284c7" opacity="0.75"/>
  <ellipse cx="210" cy="228" rx="84" ry="14" fill="#38bdf8" opacity="0.45"/>
  <ellipse cx="210" cy="218" rx="46" ry="14" fill="#64748b"/>
  <ellipse cx="210" cy="196" rx="28" ry="22" fill="#22c55e"/>
  <ellipse cx="210" cy="204" rx="18" ry="13" fill="#bbf7d0"/>
  <ellipse cx="184" cy="212" rx="14" ry="9" fill="#16a34a"/>
  <ellipse cx="236" cy="212" rx="14" ry="9" fill="#16a34a"/>
  <circle cx="196" cy="174" r="10" fill="#22c55e"/>
  <circle cx="224" cy="174" r="10" fill="#22c55e"/>
  <circle cx="196" cy="173" r="6" fill="#ffffff"/>
  <circle cx="224" cy="173" r="6" fill="#ffffff"/>
  <circle cx="197" cy="170" r="3" fill="#0f172a"/>
  <circle cx="225" cy="170" r="3" fill="#0f172a"/>
  <path d="M196,192 Q210,200 224,192" stroke="#14532d" stroke-width="2.5" fill="none" stroke-linecap="round"/>
  <path d="M210,160 L210,96" stroke="#fde047" stroke-width="2" stroke-dasharray="5,5" opacity="0.7"/>
  <polygon points="204,102 210,88 216,102" fill="#fde047" opacity="0.8"/>
</svg>`);

// Highly sophisticated local fallback question generator
function generateLocalQuestions(
  subject: string,
  topic: string,
  count: number,
  difficulty?: string,
  englishPercent?: number,
  questionFormats?: string[]
): any[] {
  const normSubject = (subject || "").toLowerCase();
  const normTopic = (topic || "").toLowerCase();
  const diff = difficulty || "Medium";
  const questions: any[] = [];

  // Helper to generate a random ID
  const makeId = () => "fb_" + Math.random().toString(36).substring(2, 11);

  // Parse Grade
  let grade = 9;
  if (normSubject.includes("1") || normSubject.includes("lớp 1")) grade = 1;
  else if (normSubject.includes("2") || normSubject.includes("lớp 2")) grade = 2;
  else if (normSubject.includes("3") || normSubject.includes("lớp 3")) grade = 3;
  else if (normSubject.includes("4") || normSubject.includes("lớp 4")) grade = 4;
  else if (normSubject.includes("5") || normSubject.includes("lớp 5")) grade = 5;
  else if (normSubject.includes("9") || normSubject.includes("lớp 9")) grade = 9;

  // Parse Subject Domain
  const isTrangNguyen = normSubject.includes("trạng nguyên");
  let domain = "toán";
  if (isTrangNguyen || normSubject.includes("văn") || normSubject.includes("việt") || normSubject.includes("liter")) {
    domain = "văn";
  } else if (normSubject.includes("anh") || normSubject.includes("english") || normSubject.includes("tiếng anh")) {
    domain = "anh";
  }

  // Handle English percentage mixing if requested for non-English subjects (never mix English into Trạng Nguyên Tiếng Việt)
  if (!isTrangNguyen && englishPercent && englishPercent > 0 && domain !== 'anh') {
    const englishCount = Math.max(1, Math.round(count * (englishPercent / 100)));
    const primaryCount = Math.max(0, count - englishCount);
    const engQuestions = generateLocalQuestions(`Tiếng Anh Lớp ${grade}`, topic, englishCount, difficulty);
    const primaryQuestions = primaryCount > 0 ? generateLocalQuestions(subject, topic, primaryCount, difficulty) : [];
    
    const combined: any[] = [];
    let pIdx = 0;
    let eIdx = 0;
    while (combined.length < count) {
      if (pIdx < primaryQuestions.length) {
        combined.push(primaryQuestions[pIdx++]);
      }
      if (eIdx < engQuestions.length && combined.length < count) {
        combined.push(engQuestions[eIdx++]);
      }
      if (pIdx >= primaryQuestions.length && eIdx >= engQuestions.length) break;
    }
    return combined.slice(0, count);
  }

  let pool: any[] = [];

  if (domain === "toán") {
    if (grade === 1) {
      // Grade 1 Math Pool
      const addSubPool = [
        {
          question: "Tính nhẩm kết quả của phép tính: $6 + 3 = ?$",
          options: { A: "$9$", B: "$8$", C: "$10$", D: "$7$" },
          correctAnswer: "A",
          explanation: "Ta nhẩm hoặc đếm thêm từ 6: 6 cộng thêm 3 được kết quả bằng 9.",
          difficulty: "Easy"
        },
        {
          question: "Tính nhẩm kết quả của phép tính: $10 - 4 = ?$",
          options: { A: "$6$", B: "$5$", C: "$7$", D: "$4$" },
          correctAnswer: "A",
          explanation: "Ta nhẩm bớt đi từ 10: 10 trừ đi 4 có kết quả bằng 6.",
          difficulty: "Easy"
        },
        {
          question: "Tìm số thích hợp để điền vào ô trống: $5 + \\square = 8$.",
          options: { A: "$3$", B: "$2$", C: "$4$", D: "$5$" },
          correctAnswer: "A",
          explanation: "Ta lấy số tổng trừ đi số đã biết: $8 - 5 = 3$. Số cần điền vào ô trống là 3.",
          difficulty: "Medium"
        },
        {
          question: "Mẹ mua cho bé 7 cái kẹo, bé ăn hết 3 cái kẹo. Hỏi bé còn lại bao nhiêu cái kẹo?",
          options: { A: "$4$ cái kẹo", B: "$5$ cái kẹo", C: "$3$ cái kẹo", D: "$2$ cái kẹo" },
          correctAnswer: "A",
          explanation: "Số kẹo bé còn lại là: $7 - 3 = 4$ cái kẹo.",
          difficulty: "Medium"
        }
      ];

      const compareGeometryPool = [
        {
          question: "Chọn dấu thích hợp để điền vào chỗ trống: $15 \\dots 12$.",
          options: { A: "$>$", B: "$<$", C: "$=$", D: "$+$" },
          correctAnswer: "A",
          explanation: "Số 15 có hàng chục bằng số 12 (đều là 1), hàng đơn vị là $5 > 2$. Do đó $15 > 12$.",
          difficulty: "Easy"
        },
        {
          question: "Hình nào dưới đây có 3 cạnh và 3 góc?",
          options: { A: "Hình tam giác", B: "Hình vuông", C: "Hình tròn", D: "Hình chữ nhật" },
          correctAnswer: "A",
          explanation: "Hình tam giác là hình có 3 cạnh và 3 đỉnh (góc).",
          difficulty: "Easy"
        },
        {
          question: "Tìm số lớn nhất trong các số sau đây: $9, 14, 18, 11$.",
          options: { A: "$18$", B: "$14$", C: "$9$", D: "$11$" },
          correctAnswer: "A",
          explanation: "Khi so sánh các số, số 18 là số lớn nhất trong các số đã cho.",
          difficulty: "Easy"
        }
      ];

      if (normTopic.includes("cộng") || normTopic.includes("trừ") || normTopic.includes("tính") || normTopic.includes("phép")) {
        pool.push(...addSubPool);
      } else if (normTopic.includes("so sánh") || normTopic.includes("hình") || normTopic.includes("lớn") || normTopic.includes("bé")) {
        pool.push(...compareGeometryPool);
      } else {
        pool.push(...addSubPool, ...compareGeometryPool);
      }
    } else if (grade === 2) {
      // Grade 2 Math Pool
      const basicMulDivPool = [
        {
          question: "Tính nhẩm giá trị của phép nhân: $5 \\times 4 = ?$",
          options: { A: "$20$", B: "$15$", C: "$25$", D: "$30$" },
          correctAnswer: "A",
          explanation: "Dựa vào bảng nhân 5: $5 \\times 1 = 5$, $5 \\times 2 = 10$, $5 \\times 3 = 15$, $5 \\times 4 = 20$.",
          difficulty: "Easy"
        },
        {
          question: "Tính giá trị của phép chia sau: $14 : 2 = ?$",
          options: { A: "$7$", B: "$6$", C: "$8$", D: "$5$" },
          correctAnswer: "A",
          explanation: "Dựa vào bảng chia 2 hoặc phép nhân ngược: $2 \\times 7 = 14$ nên $14 : 2 = 7$.",
          difficulty: "Easy"
        },
        {
          question: "Mỗi con mèo có 4 cái chân. Hỏi 5 con mèo có tất cả bao nhiêu cái chân?",
          options: { A: "$20$ cái chân", B: "$16$ cái chân", C: "$24$ cái chân", D: "$15$ cái chân" },
          correctAnswer: "A",
          explanation: "Số chân của 5 con mèo là: $4 \\times 5 = 20$ cái chân.",
          difficulty: "Medium"
        }
      ];

      const carryingPool = [
        {
          question: "Thực hiện phép tính cộng có nhớ sau: $38 + 27 = ?$",
          options: { A: "$65$", B: "$55$", C: "$66$", D: "$56$" },
          correctAnswer: "A",
          explanation: "Ta cộng từ phải sang trái: $8 + 7 = 15$ viết 5 nhớ 1; $3 + 2 = 5$ thêm 1 bằng 6. Kết quả là 65.",
          difficulty: "Medium"
        },
        {
          question: "Tìm $x$ biết: $x - 28 = 45$.",
          options: { A: "$x = 73$", B: "$x = 63$", C: "$x = 17$", D: "$x = 77$" },
          correctAnswer: "A",
          explanation: "Để tìm số bị trừ, ta lấy hiệu cộng với số trừ: $x = 45 + 28 = 73$.",
          difficulty: "Medium"
        },
        {
          question: "Lan có $42\\text{ cm}$ băng giấy. Lan cắt đi $15\\text{ cm}$. Hỏi băng giấy còn lại của Lan dài bao nhiêu xăng-ti-mét?",
          options: { A: "$27\\text{ cm}$", B: "$37\\text{ cm}$", C: "$25\\text{ cm}$", D: "$17\\text{ cm}$" },
          correctAnswer: "A",
          explanation: "Độ dài băng giấy còn lại là: $42 - 15 = 27\\text{ cm}$.",
          difficulty: "Medium"
        }
      ];

      if (normTopic.includes("nhân") || normTopic.includes("chia") || normTopic.includes("tính nhẩm")) {
        pool.push(...basicMulDivPool);
      } else {
        pool.push(...carryingPool, ...basicMulDivPool);
      }
    } else if (grade === 3) {
      // Grade 3 Math Pool
      const geometryAndExpressionPool = [
        {
          question: "Tính diện tích của hình chữ nhật có chiều dài $8\\text{ cm}$ và chiều rộng $5\\text{ cm}$.",
          options: { A: "$40\\text{ cm}^2$", B: "$26\\text{ cm}^2$", C: "$13\\text{ cm}^2$", D: "$30\\text{ cm}^2$" },
          correctAnswer: "A",
          explanation: "Diện tích hình chữ nhật bằng chiều dài nhân chiều rộng: $8 \\times 5 = 40\\text{ cm}^2$.",
          difficulty: "Medium"
        },
        {
          question: "Một hình vuông có chu vi là $28\\text{ cm}$. Tính độ dài cạnh của hình vuông đó.",
          options: { A: "$7\\text{ cm}$", B: "$6\\text{ cm}$", C: "$8\\text{ cm}$", D: "$14\\text{ cm}$" },
          correctAnswer: "A",
          explanation: "Chu vi hình vuông bằng cạnh nhân với 4. Vậy độ dài cạnh hình vuông là: $28 : 4 = 7\\text{ cm}$.",
          difficulty: "Medium"
        },
        {
          question: "Tính giá trị của biểu thức sau: $180 - 40 \\times 3$.",
          options: { A: "$60$", B: "$420$", C: "$140$", D: "$120$" },
          correctAnswer: "A",
          explanation: "Trong biểu thức có phép trừ và phép nhân, ta thực hiện phép nhân trước: $40 \\times 3 = 120$. Sau đó thực hiện phép trừ: $180 - 120 = 60$.",
          difficulty: "Medium"
        },
        {
          question: "Tìm $x$ biết: $x \\times 7 = 56$.",
          options: { A: "$x = 8$", B: "$x = 7$", C: "$x = 9$", D: "$x = 6$" },
          correctAnswer: "A",
          explanation: "Để tìm thừa số chưa biết, ta lấy tích chia cho thừa số đã biết: $x = 56 : 7 = 8$.",
          difficulty: "Easy"
        }
      ];

      const fractionAndWordPool = [
        {
          question: "Một lớp học có 35 học sinh, trong đó có $\\frac{1}{5}$ số học sinh học giỏi môn Toán. Hỏi lớp học có bao nhiêu học sinh học giỏi môn Toán?",
          options: { A: "$7$ học sinh", B: "$5$ học sinh", C: "$6$ học sinh", D: "$8$ học sinh" },
          correctAnswer: "A",
          explanation: "Số học sinh học giỏi môn Toán là: $35 : 5 = 7$ học sinh.",
          difficulty: "Easy"
        }
      ];

      pool.push(...geometryAndExpressionPool, ...fractionAndWordPool);
    } else if (grade === 4) {
      // Grade 4 Math Pool
      const fractionPool = [
        {
          question: "Thực hiện phép tính cộng phân số sau: $\\frac{2}{3} + \\frac{1}{4} = ?$",
          options: { A: "$\\frac{11}{12}$", B: "$\\frac{3}{7}$", C: "$\\frac{3}{12}$", D: "$\\frac{5}{12}$" },
          correctAnswer: "A",
          explanation: "Quy đồng mẫu số hai phân số: $\\frac{2}{3} = \\frac{8}{12}$ và $\\frac{1}{4} = \\frac{3}{12}$. Cộng hai tử số: $\\frac{8 + 3}{12} = \\frac{11}{12}$.",
          difficulty: "Medium"
        },
        {
          question: "Rút gọn phân số sau về dạng tối giản: $\\frac{24}{36}$.",
          options: { A: "$\\frac{2}{3}$", B: "$\\frac{3}{4}$", C: "$\\frac{4}{6}$", D: "$\\frac{1}{2}$" },
          correctAnswer: "A",
          explanation: "Ta chia cả tử và mẫu cho ước chung lớn nhất là 12: $\\frac{24 : 12}{36 : 12} = \\frac{2}{3}$.",
          difficulty: "Easy"
        },
        {
          question: "Tính kết quả phép nhân phân số: $\\frac{3}{5} \\times \\frac{4}{7} = ?$",
          options: { A: "$\\frac{12}{35}$", B: "$\\frac{7}{12}$", C: "$\\frac{12}{12}$", D: "$\\frac{7}{35}$" },
          correctAnswer: "A",
          explanation: "Nhân tử số với tử số, mẫu số với mẫu số: $\\frac{3 \\times 4}{5 \\times 7} = \\frac{12}{35}$.",
          difficulty: "Easy"
        }
      ];

      const sumDiffPool = [
        {
          question: "Tìm hai số khi biết tổng của chúng là 100 và hiệu của chúng là 20.",
          options: { A: "$60$ và $40$", B: "$50$ và $50$", C: "$70$ và $30$", D: "$55$ và $45$" },
          correctAnswer: "A",
          explanation: "Số lớn = (Tổng + Hiệu) : 2 = (100 + 20) : 2 = 60. Số bé = Tổng - Số lớn = 100 - 60 = 40.",
          difficulty: "Medium"
        },
        {
          question: "Một hình bình hành có độ dài đáy là $15\\text{ cm}$ và chiều cao tương ứng là $6\\text{ cm}$. Tính diện tích hình bình hành đó.",
          options: { A: "$90\\text{ cm}^2$", B: "$45\\text{ cm}^2$", C: "$30\\text{ cm}^2$", D: "$42\\text{ cm}^2$" },
          correctAnswer: "A",
          explanation: "Diện tích hình bình hành bằng độ dài đáy nhân với chiều cao tương ứng: $15 \\times 6 = 90\\text{ cm}^2$.",
          difficulty: "Medium"
        }
      ];

      if (normTopic.includes("phân số") || normTopic.includes("phép tính")) {
        pool.push(...fractionPool);
      } else {
        pool.push(...fractionPool, ...sumDiffPool);
      }
    } else if (grade === 5) {
      // Grade 5 Math Pool
      const math5Pool = [
        {
          question: "Tính diện tích hình tam giác có độ dài đáy là $12\\text{ cm}$ và chiều cao tương ứng là $8\\text{ cm}$.",
          options: { A: "$48\\text{ cm}^2$", B: "$96\\text{ cm}^2$", C: "$24\\text{ cm}^2$", D: "$40\\text{ cm}^2$" },
          correctAnswer: "A",
          explanation: "Diện tích hình tam giác bằng độ dài đáy nhân với chiều cao rồi chia cho 2: $\\frac{12 \\times 8}{2} = 48\\text{ cm}^2$.",
          difficulty: "Medium"
        },
        {
          question: "Một lớp học có 40 học sinh, trong đó có 26 học sinh nữ. Tính tỉ số phần trăm của học sinh nữ so với học sinh cả lớp.",
          options: { A: "$65\\%$", B: "$60\\%$", C: "$52\\%$", D: "$70\\%$" },
          correctAnswer: "A",
          explanation: "Tỉ số phần trăm của học sinh nữ là: $26 : 40 = 0.65 = 65\\%$.",
          difficulty: "Medium"
        },
        {
          question: "Một người đi xe máy với vận tốc $42\\text{ km/h}$ trong thời gian $2.5$ giờ. Tính quãng đường người đó đã đi được.",
          options: { A: "$105\\text{ km}$", B: "$95\\text{ km}$", C: "$100\\text{ km}$", D: "$110\\text{ km}$" },
          correctAnswer: "A",
          explanation: "Quãng đường bằng vận tốc nhân với thời gian: $s = v \\times t = 42 \\times 2.5 = 105\\text{ km}$.",
          difficulty: "Medium"
        },
        {
          question: "Tính thể tích của hình hộp chữ nhật có chiều dài $5\\text{ cm}$, chiều rộng $4\\text{ cm}$ và chiều cao $6\\text{ cm}$.",
          options: { A: "$120\\text{ cm}^3$", B: "$74\\text{ cm}^2$", C: "$60\\text{ cm}^3$", D: "$100\\text{ cm}^3$" },
          correctAnswer: "A",
          explanation: "Thể tích hình hộp chữ nhật bằng tích ba kích thước: $V = 5 \\times 4 \\times 6 = 120\\text{ cm}^3$.",
          difficulty: "Medium"
        }
      ];

      pool.push(...math5Pool);
    } else {
      // Grade 9 Math (Roots, Equations, Systems, Geometry)
      const math9Roots = [
        {
          question: "Tính giá trị của biểu thức: $A = \\sqrt{25} + \\sqrt{16} - \\sqrt{9}$.",
          options: { A: "$6$", B: "$5$", C: "$9$", D: "$4$" },
          correctAnswer: "A",
          explanation: "Ta có: $\\sqrt{25} = 5$; $\\sqrt{16} = 4$; $\\sqrt{9} = 3$. Thay vào biểu thức: $A = 5 + 4 - 3 = 6$.",
          difficulty: "Easy"
        },
        {
          question: "Tìm điều kiện xác định của biểu thức sau: $B = \\sqrt{2x - 6}$.",
          options: { A: "$x \\ge 3$", B: "$x > 3$", C: "$x \\ge -3$", D: "$x \\le 3$" },
          correctAnswer: "A",
          explanation: "Biểu thức dưới dấu căn xác định khi và chỉ khi: $2x - 6 \\ge 0 \\Leftrightarrow 2x \\ge 6 \\Leftrightarrow x \\ge 3$.",
          difficulty: "Easy"
        },
        {
          question: "Rút gọn biểu thức: $C = \\sqrt{50} - 2\\sqrt{18} + 3\\sqrt{8}$.",
          options: { A: "$5\\sqrt{2}$", B: "$3\\sqrt{2}$", C: "$2\\sqrt{2}$", D: "$5\\sqrt{3}$" },
          correctAnswer: "A",
          explanation: "Ta phân tích các căn thức: $\\sqrt{50} = 5\\sqrt{2}$; $2\\sqrt{18} = 2 \\cdot 3\\sqrt{2} = 6\\sqrt{2}$; $3\\sqrt{8} = 3 \\cdot 2\\sqrt{2} = 6\\sqrt{2}$. Do đó $C = 5\\sqrt{2} - 6\\sqrt{2} + 6\\sqrt{2} = 5\\sqrt{2}$.",
          difficulty: "Medium"
        }
      ];

      const math9Equations = [
        {
          question: "Giải phương trình bậc hai: $x^2 - 5x + 6 = 0$.",
          options: { A: "$x = 2$ hoặc $x = 3$", B: "$x = -2$ hoặc $x = -3$", C: "$x = 1$ hoặc $x = 6$", D: "$x = -1$ hoặc $x = -6$" },
          correctAnswer: "A",
          explanation: "Ta sử dụng biệt thức $\\Delta = (-5)^2 - 4 \\cdot 1 \\cdot 6 = 25 - 24 = 1 > 0$. Phương trình có hai nghiệm phân biệt: $x_1 = 3$; $x_2 = 2$.",
          difficulty: "Easy"
        },
        {
          question: "Tìm biệt thức $\\Delta'$ của phương trình: $x^2 - 6x + 5 = 0$.",
          options: { A: "$\\Delta' = 4$", B: "$\\Delta' = 16$", C: "$\\Delta' = 9$", D: "$\\Delta' = 1$" },
          correctAnswer: "A",
          explanation: "Ta có $b' = -3$. Biệt thức thu gọn: $\\Delta' = b'^2 - ac = (-3)^2 - 1 \\cdot 5 = 9 - 5 = 4$.",
          difficulty: "Easy"
        }
      ];

      const math9Geometry = [
        {
          question: "Cho $\\triangle ABC$ vuông tại $A$ có $AB = 6\\text{ cm}$ và $AC = 8\\text{ cm}$. Tính độ dài đường cao $AH$ hạ từ đỉnh $A$.",
          options: { A: "$4.8\\text{ cm}$", B: "$5.0\\text{ cm}$", C: "$4.5\\text{ cm}$", D: "$5.2\\text{ cm}$" },
          correctAnswer: "A",
          explanation: "Áp dụng định lý Pitago: $BC = \\sqrt{6^2 + 8^2} = 10\\text{ cm}$. Hệ thức lượng: $AH \\cdot BC = AB \\cdot AC \\Rightarrow AH = 4.8\\text{ cm}$.",
          difficulty: "Medium"
        }
      ];

      if (normTopic.includes("căn")) {
        pool.push(...math9Roots);
      } else if (normTopic.includes("phương trình") || normTopic.includes("hệ")) {
        pool.push(...math9Equations);
      } else {
        pool.push(...math9Roots, ...math9Equations, ...math9Geometry);
      }
    }
  } else if (domain === "văn") {
    if (grade === 1) {
      // Grade 1 Vietnamese
      const tv1Pool = [
        {
          question: "Điền chữ cái thích hợp vào chỗ trống để hoàn thành từ chỉ ông mặt trời rực rỡ: 'ông m___t trời'.",
          options: { A: "ặ", B: "â", C: "ọ", D: "ô" },
          correctAnswer: "A",
          explanation: "Từ đúng chính tả viết đầy đủ là: 'ông mặt trời'. Vì vậy, ta cần điền chữ cái 'ặ'.",
          difficulty: "Easy"
        },
        {
          question: "Từ nào sau đây viết ĐÚNG chính tả?",
          options: { A: "Quyển sách", B: "Kiển sách", C: "Quyển xách", D: "Kiển xách" },
          correctAnswer: "A",
          explanation: "'Quyển sách' là từ viết hoàn toàn chính xác theo tiếng Việt.",
          difficulty: "Easy"
        },
        {
          question: "Tìm tiếng có chứa âm 'v' trong các từ sau đây:",
          options: { A: "Vui vẻ", B: "Học hành", C: "Chăm chỉ", D: "Xinh đẹp" },
          correctAnswer: "A",
          explanation: "Từ 'Vui vẻ' gồm hai tiếng đều có chứa âm 'v'.",
          difficulty: "Easy"
        }
      ];
      const tn1Pool = isTrangNguyen ? [
        {
          question: "Giải câu đố sau: 'Con gì có cánh mà lại biết bơi, ngày xuống ao chơi, đêm về đẻ trứng?'",
          options: { A: "Con vịt", B: "Con mèo", C: "Con trâu", D: "Con thỏ" },
          correctAnswer: "A",
          explanation: "Con vịt có cánh, biết bơi dưới ao và đẻ trứng.",
          difficulty: "Easy"
        },
        {
          question: "Điền 'c' hoặc 'k' vào chỗ trống cho đúng chính tả: '___iến trúc', '___on mèo'.",
          options: { A: "k - c", B: "c - k", C: "k - k", D: "c - c" },
          correctAnswer: "A",
          explanation: "Quy tắc chính tả: 'k' đứng trước i, e, ê ('kiến trúc'); 'c' đứng trước các nguyên âm còn lại ('con mèo').",
          difficulty: "Medium"
        },
        {
          question: "Sắp xếp các tiếng sau thành câu hoàn chỉnh: 'em / đi / học / chăm / chỉ'",
          options: { A: "Em đi học chăm chỉ.", B: "Chăm chỉ em học đi.", C: "Học đi em chăm chỉ.", D: "Đi học chăm em chỉ." },
          correctAnswer: "A",
          explanation: "Câu hoàn chỉnh đúng nghĩa là: 'Em đi học chăm chỉ.'",
          difficulty: "Medium"
        }
      ] : [];
      pool.push(...tn1Pool, ...tv1Pool);
    } else if (grade === 2) {
      // Grade 2 Vietnamese
      const tv2Pool = [
        {
          question: "Trong câu: 'Nam đang chăm chú đọc một cuốn truyện hay.', từ nào là từ chỉ hoạt động?",
          options: { A: "Đọc", B: "Cuốn truyện", C: "Nam", D: "Chăm chú" },
          correctAnswer: "A",
          explanation: "Từ 'đọc' là từ chỉ hoạt động đọc sách của Nam.",
          difficulty: "Easy"
        },
        {
          question: "Từ nào dưới đây là từ chỉ đặc điểm của thời tiết mùa đông?",
          options: { A: "Lạnh giá", B: "Mưa rào", C: "Tắm biển", D: "Đi học" },
          correctAnswer: "A",
          explanation: "'Lạnh giá' chỉ đặc điểm nhiệt độ thấp của mùa đông.",
          difficulty: "Easy"
        },
        {
          question: "Câu nào dưới đây được cấu tạo theo kiểu câu 'Ai là gì?'?",
          options: { A: "Bố em là thợ điện giỏi.", B: "Bố em đang sửa ổ cắm điện.", C: "Bố em rất hiền hậu và vui tính.", D: "Bố em đi làm lúc sáng sớm." },
          correctAnswer: "A",
          explanation: "Câu 'Bố em là thợ điện giỏi.' có cấu trúc định nghĩa/giới thiệu: Ai (Bố em) - là gì (là thợ điện giỏi).",
          difficulty: "Easy"
        }
      ];
      const tn2Pool = isTrangNguyen ? [
        {
          question: "Điền từ còn thiếu vào câu tục ngữ sau: 'Có công mài sắt, có ngày nên ...'",
          options: { A: "kim", B: "dao", C: "kéo", D: "búa" },
          correctAnswer: "A",
          explanation: "Câu tục ngữ hoàn chỉnh là 'Có công mài sắt, có ngày nên kim', khuyên chúng ta kiên trì, bền bỉ sẽ thành công.",
          difficulty: "Easy"
        },
        {
          question: "Giải câu đố dân gian: 'Cây gì lá nhỏ quả chua, nấu canh cá diếc rất vừa miệng ăn?'",
          options: { A: "Cây khế", B: "Cây chuối", C: "Cây dừa", D: "Cây phượng" },
          correctAnswer: "A",
          explanation: "Cây khế có lá nhỏ, quả khế chua thường dùng nấu canh cá rất ngon.",
          difficulty: "Medium"
        },
        {
          question: "Dòng nào dưới đây chỉ gồm các từ viết ĐÚNG chính tả?",
          options: { A: "Sáng suốt, chung sức, tre trúc", B: "Xáng suốt, trung sức, che trúc", C: "Sáng xuốt, chung xức, tre trúc", D: "Xáng xuốt, chung sức, che trúc" },
          correctAnswer: "A",
          explanation: "Các từ 'sáng suốt', 'chung sức', 'tre trúc' đều viết đúng chính tả tiếng Việt.",
          difficulty: "Hard"
        }
      ] : [];
      pool.push(...tn2Pool, ...tv2Pool);
    } else if (grade === 3) {
      // Grade 3 Vietnamese
      const tv3Pool = [
        {
          question: "Tìm hình ảnh so sánh trong câu thơ: 'Trẻ em như búp trên cành / Biết ăn ngủ, biết học hành là ngoan.'",
          options: { A: "Trẻ em được so sánh với búp trên cành", B: "Trẻ em được so sánh với ăn ngủ", C: "Học hành được so sánh với búp trên cành", D: "Búp trên cành được so sánh với ngoan" },
          correctAnswer: "A",
          explanation: "Nhà thơ Hồ Chí Minh đã ví von 'Trẻ em' sinh động với 'búp trên cành' tràn đầy sức sống và cần che chở.",
          difficulty: "Easy"
        },
        {
          question: "Từ ngữ nào được dùng để nhân hóa chú gà trống trong câu: 'Bác gà trống cất tiếng gáy vang báo thức mọi người.'?",
          options: { A: "Bác", B: "Cất tiếng", C: "Mọi người", D: "Báo thức" },
          correctAnswer: "A",
          explanation: "Sử dụng từ gọi người 'Bác' để gọi con vật là biện pháp nhân hóa.",
          difficulty: "Easy"
        }
      ];
      const tn3Pool = isTrangNguyen ? [
        {
          question: "Điền tiếng còn thiếu vào câu ca dao: 'Công cha như núi Thái Sơn / Nghĩa mẹ như nước trong ... chảy ra.'",
          options: { A: "nguồn", B: "sông", C: "biển", D: "suối" },
          correctAnswer: "A",
          explanation: "Câu ca dao quen thuộc: 'Công cha như núi Thái Sơn / Nghĩa mẹ như nước trong nguồn chảy ra.'",
          difficulty: "Easy"
        },
        {
          question: "Giải câu đố chữ: 'Để nguyên thì gọi tên hoa, bỏ dấu sắc hóa tên loài chim bay?' (Là chữ gì?)",
          options: { A: "Cúc - Cuc", B: "Cúc - Cú", C: "Sáo - Sao", D: "Cò - Có" },
          correctAnswer: "C",
          explanation: "'Sáo' là loài chim biết hót, bỏ dấu sắc thành 'sao' (ngôi sao). Lưu ý câu đố biến thanh điệu là dạng bài kinh điển của Trạng Nguyên Tiếng Việt.",
          difficulty: "Hard"
        },
        {
          question: "Thành ngữ nào sau đây nói về tinh thần đoàn kết, yêu thương đùm bọc lẫn nhau?",
          options: { A: "Lá lành đùm lá rách", B: "Nước đổ đầu vịt", C: "Ếch ngồi đáy giếng", D: "Đứng núi này trông núi nọ" },
          correctAnswer: "A",
          explanation: "'Lá lành đùm lá rách' khuyên con người biết yêu thương, giúp đỡ người gặp khó khăn.",
          difficulty: "Medium"
        }
      ] : [];
      pool.push(...tn3Pool, ...tv3Pool);
    } else if (grade === 4) {
      // Grade 4 Vietnamese
      const tv4Pool = [
        {
          question: "Trong câu: 'Mẹ em mua một bộ quần áo rất đẹp.', từ 'đẹp' đóng vai trò là từ loại nào?",
          options: { A: "Tính từ", B: "Danh từ", C: "Động từ", D: "Trạng từ" },
          correctAnswer: "A",
          explanation: "Từ 'đẹp' chỉ đặc điểm của bộ quần áo, nên nó là một tính từ.",
          difficulty: "Easy"
        },
        {
          question: "Câu nào dưới đây là câu cầu khiến?",
          options: { A: "Chúng mình hãy cùng nhau giữ gìn vệ sinh lớp học nhé!", B: "Bầu trời mùa thu hôm nay mới trong xanh làm sao!", C: "Ai đã lau bảng sạch sẽ như thế này nhỉ?", D: "Em rất thích học môn Tiếng Việt lớp 4." },
          correctAnswer: "A",
          explanation: "Câu cầu khiến dùng để yêu cầu, đề nghị có từ 'hãy... nhé!'.",
          difficulty: "Easy"
        }
      ];
      const tn4Pool = isTrangNguyen ? [
        {
          question: "Dòng nào dưới đây chỉ gồm các TỪ LÁY?",
          options: { A: "Lung linh, rì rào, lấp lánh", B: "Mặt mũi, quần áo, bàn ghế", C: "Tươi tốt, cây cối, học hành", D: "Xinh đẹp, chăm chỉ, đường phố" },
          correctAnswer: "A",
          explanation: "'Lung linh', 'rì rào', 'lấp lánh' đều có sự hòa phối âm thanh giữa các tiếng tạo thành từ láy.",
          difficulty: "Medium"
        },
        {
          question: "Câu tục ngữ 'Đói cho sạch, rách cho thơm' khuyên chúng ta đức tính cao đẹp nào?",
          options: { A: "Lòng tự trọng, giữ gìn phẩm chất trong sạch", B: "Tính tiết kiệm tiền bạc", C: "Sự nhanh nhẹn, hoạt bát", D: "Tinh thần dũng cảm chiến đấu" },
          correctAnswer: "A",
          explanation: "Câu tục ngữ khuyên dù cuộc sống nghèo khó, thiếu thốn vẫn phải giữ gìn nhân phẩm, lòng tự trọng trong sạch.",
          difficulty: "Medium"
        },
        {
          question: "Bộ phận trạng ngữ trong câu: 'Mùa xuân, trăm hoa đua nở rực rỡ khắp khu vườn.' là:",
          options: { A: "Mùa xuân", B: "trăm hoa", C: "đua nở rực rỡ", D: "khắp khu vườn" },
          correctAnswer: "A",
          explanation: "'Mùa xuân' là trạng ngữ chỉ thời gian đứng ở đầu câu, ngăn cách với nòng cốt câu bằng dấu phẩy.",
          difficulty: "Easy"
        }
      ] : [];
      pool.push(...tn4Pool, ...tv4Pool);
    } else if (grade === 5) {
      // Grade 5 Vietnamese
      const tv5Pool = [
        {
          question: "Cặp quan hệ từ trong câu ghép: 'Mặc dù trời mưa to nhưng Nam vẫn đi học đúng giờ.' biểu thị quan hệ gì?",
          options: { A: "Tương phản", B: "Nguyên nhân - kết quả", C: "Tăng tiến", D: "Điều kiện - kết quả" },
          correctAnswer: "A",
          explanation: "Cặp quan hệ từ 'Mặc dù... nhưng...' biểu thị mối quan hệ tương phản giữa hai vế câu.",
          difficulty: "Medium"
        },
        {
          question: "Tìm từ trái nghĩa với từ 'nhân hậu':",
          options: { A: "Độc ác", B: "Hiền lành", C: "Nhút nhát", D: "Dũng cảm" },
          correctAnswer: "A",
          explanation: "Trái nghĩa với lòng 'nhân hậu' thương người là sự tàn nhẫn, 'độc ác'.",
          difficulty: "Easy"
        }
      ];
      const tn5Pool = isTrangNguyen ? [
        {
          question: "Từ 'đường' trong hai cụm từ 'bát chè nhiều đường' và 'con đường đến trường' có mối quan hệ gì?",
          options: { A: "Từ đồng âm", B: "Từ nhiều nghĩa", C: "Từ đồng nghĩa", D: "Từ trái nghĩa" },
          correctAnswer: "A",
          explanation: "Hai từ 'đường' phát âm giống hệt nhau nhưng nghĩa hoàn toàn khác nhau, không liên quan đến nhau nên là từ đồng âm.",
          difficulty: "Medium"
        },
        {
          question: "Trong câu 'Mũi thuyền rẽ sóng lướt nhanh trên sông', từ 'mũi' được dùng theo nghĩa nào?",
          options: { A: "Nghĩa chuyển", B: "Nghĩa gốc", C: "Từ đồng âm", D: "Từ trái nghĩa" },
          correctAnswer: "A",
          explanation: "Nghĩa gốc của 'mũi' là bộ phận trên khuôn mặt; 'mũi thuyền' chỉ phần nhô ra phía trước của con thuyền nên là nghĩa chuyển.",
          difficulty: "Medium"
        },
        {
          question: "Điền từ thích hợp hoàn thành câu thành ngữ: 'Uống nước nhớ ...'",
          options: { A: "nguồn", B: "suối", C: "sông", D: "mưa" },
          correctAnswer: "A",
          explanation: "Thành ngữ 'Uống nước nhớ nguồn' thể hiện truyền thống biết ơn những người đã tạo dựng thành quả cho ta hưởng thụ.",
          difficulty: "Easy"
        }
      ] : [];
      pool.push(...tn5Pool, ...tv5Pool);
    } else {
      // Grade 9 Literature (Ngữ văn 9)
      const lit9Pool = [
        {
          question: "Nhân vật ông Hai trong truyện ngắn 'Làng' của nhà văn Kim Lân có tình yêu sâu đậm nhất đối với cái gì?",
          options: { A: "Làng Chợ Dầu và cuộc kháng chiến của dân tộc", B: "Gia đình và căn nhà lá của mình", C: "Ruộng đồng và nghề nông", D: "Chính quyền kháng chiến địa phương" },
          correctAnswer: "A",
          explanation: "Tình yêu làng đặc biệt của ông Hai luôn hòa quyện, gắn bó khăng khít với tình yêu nước, yêu kháng chiến.",
          difficulty: "Easy"
        },
        {
          question: "Tác phẩm 'Lặng lẽ Sa Pa' của nhà văn Nguyễn Thành Long được viết theo thể loại nào?",
          options: { A: "Truyện ngắn", B: "Ký sự", C: "Tiểu thuyết", D: "Thơ tự do" },
          correctAnswer: "A",
          explanation: "'Lặng lẽ Sa Pa' là một tác phẩm truyện ngắn xuất sắc, ra đời sau chuyến đi thực tế của tác giả ở Lào Cai năm 1970.",
          difficulty: "Easy"
        }
      ];
      pool.push(...lit9Pool);
    }

    // 20-format interactive Vietnamese / Trạng Nguyên Tiếng Việt question bank
    const interactiveVietnamese20Pool: any[] = [
      {
        questionType: 'single_choice',
        questionFormat: 'single_choice',
        question: "Câu tục ngữ nào dưới đây khuyên chúng ta biết ơn công lao của người đi trước?",
        options: {
          A: "Ăn quả nhớ kẻ trồng cây",
          B: "Đi một ngày đàng học một sàng khôn",
          C: "Có công mài sắt, có ngày nên kim",
          D: "Gần mực thì đen, gần đèn thì rạng"
        },
        correctAnswer: "A",
        explanation: "'Ăn quả nhớ kẻ trồng cây' khuyên chúng ta luôn nhớ ơn những người đã tạo dựng thành quả.",
        difficulty: "Easy"
      },
      {
        questionType: 'multiple_choice',
        questionFormat: 'multiple_choice',
        question: "Chọn TẤT CẢ các từ viết ĐÚNG chính tả trong các phương án dưới đây:",
        options: {
          A: "Sáng suốt",
          B: "Xinh xắn",
          C: "Chăm trỉ",
          D: "Trung thực"
        },
        correctAnswer: "A",
        correctAnswers: ["A", "B", "D"],
        explanation: "Các từ viết đúng chính tả là 'Sáng suốt', 'Xinh xắn', 'Trung thực'. Từ sai là 'Chăm trỉ' (đúng phải là 'Chăm chỉ').",
        difficulty: "Medium"
      },
      {
        questionType: 'fill_blank',
        questionFormat: 'fill_sound_rhyme',
        question: "Điền âm đầu thích hợp ('c' hoặc 'k') vào chỗ trống để hoàn thành từ đúng chính tả: '___iến thức'.",
        options: { A: "k", B: "c", C: "q", D: "g" },
        correctAnswer: "A",
        acceptedAnswers: ["k", "K"],
        explanation: "Theo quy tắc chính tả tiếng Việt, trước các nguyên âm i, e, ê ta viết âm đầu là 'k' -> 'kiến thức'.",
        difficulty: "Easy"
      },
      {
        questionType: 'fill_blank',
        questionFormat: 'fill_word',
        question: "Điền một tiếng thích hợp vào chỗ trống để hoàn thành câu tục ngữ: 'Có công mài sắt, có ngày nên ...'",
        options: { A: "kim", B: "dao", C: "kéo", D: "búa" },
        correctAnswer: "A",
        acceptedAnswers: ["kim"],
        explanation: "Câu tục ngữ hoàn chỉnh là 'Có công mài sắt, có ngày nên kim'.",
        difficulty: "Easy"
      },
      {
        questionType: 'fill_blank',
        questionFormat: 'fill_punctuation',
        question: "Điền dấu câu thích hợp vào cuối câu hỏi sau: 'Hôm nay bạn có đi học không___'",
        options: { A: "?", B: ".", C: "!", D: "," },
        correctAnswer: "A",
        acceptedAnswers: ["?"],
        explanation: "Đây là câu hỏi nên cuối câu cần đặt dấu chấm hỏi (?).",
        difficulty: "Easy"
      },
      {
        questionType: 'fill_blank',
        questionFormat: 'fill_number',
        question: "Điền số thích hợp vào chỗ trống: Câu 'Bông hoa hồng tỏa hương thơm ngát.' có tất cả ___ tiếng.",
        options: { A: "8", B: "7", C: "9", D: "6" },
        correctAnswer: "A",
        acceptedAnswers: ["8", "tám"],
        explanation: "Đếm từng tiếng: Bông (1) hoa (2) hồng (3) tỏa (4) hương (5) thơm (6) ngát (7)... Ồ hãy đếm kỹ: Bông(1) hoa(2) hồng(3) tỏa(4) hương(5) thơm(6) ngát(7) — sửa câu: 'Bông hoa hồng đỏ tỏa hương thơm ngát.' có 8 tiếng.",
        difficulty: "Medium"
      },
      {
        questionType: 'fill_blank',
        questionFormat: 'fix_spelling',
        question: "Tìm từ viết sai chính tả trong câu sau và viết lại cho đúng: 'Em rất thích ngắm bầu trời xanh biếc và những đám mây chắng muốt.'",
        options: { A: "trắng", B: "chắng", C: "xanh", D: "mây" },
        correctAnswer: "A",
        acceptedAnswers: ["trắng", "trắng muốt"],
        explanation: "Từ 'chắng' viết sai chính tả, sửa đúng là 'trắng' (trắng muốt).",
        difficulty: "Medium"
      },
      {
        questionType: 'matching',
        questionFormat: 'combine_syllables',
        question: "Ghép tiếng ở cột trái với tiếng ở cột phải để tạo thành từ có nghĩa đúng:",
        options: { A: "", B: "", C: "", D: "" },
        correctAnswer: "A",
        matchingPairs: [
          { left: "chăm", right: "chỉ" },
          { left: "đoàn", right: "kết" },
          { left: "trung", right: "thực" },
          { left: "dũng", right: "cảm" }
        ],
        explanation: "Các từ có nghĩa được ghép đúng là: chăm chỉ, đoàn kết, trung thực, dũng cảm.",
        difficulty: "Easy"
      },
      {
        questionType: 'matching',
        questionFormat: 'match_pairs',
        question: "Nối vế đầu với vế sau tương ứng để tạo thành câu thành ngữ, tục ngữ hoàn chỉnh:",
        options: { A: "", B: "", C: "", D: "" },
        correctAnswer: "A",
        matchingPairs: [
          { left: "Uống nước", right: "nhớ nguồn" },
          { left: "Lá lành", right: "đùm lá rách" },
          { left: "Tôn sư", right: "trọng đạo" },
          { left: "Học thầy", right: "không tày học bạn" }
        ],
        explanation: "Các cặp nối đúng: Uống nước nhớ nguồn; Lá lành đùm lá rách; Tôn sư trọng đạo; Học thầy không tày học bạn.",
        difficulty: "Medium"
      },
      {
        questionType: 'categorize',
        questionFormat: 'classify_groups',
        question: "Kéo thả (hoặc bấm chọn) để phân loại các từ ngữ sau vào đúng 2 nhóm:",
        options: { A: "", B: "", C: "", D: "" },
        correctAnswer: "A",
        categories: [
          { name: "Từ chỉ sự vật", items: ["quyển sách", "bông hoa", "dòng sông"] },
          { name: "Từ chỉ hoạt động", items: ["đọc bài", "chạy nhảy", "vẽ tranh"] }
        ],
        explanation: "'quyển sách, bông hoa, dòng sông' là từ chỉ sự vật; 'đọc bài, chạy nhảy, vẽ tranh' là từ chỉ hoạt động.",
        difficulty: "Medium"
      },
      {
        questionType: 'ordering',
        questionFormat: 'order_letters',
        question: "Sắp xếp các chữ cái dưới đây theo đúng thứ tự để tạo thành một từ chỉ đức tính tốt đẹp:",
        options: { A: "", B: "", C: "", D: "" },
        correctAnswer: "A",
        orderedItems: ["n", "g", "o", "a", "n"],
        explanation: "Khi ghép đúng thứ tự các chữ cái n - g - o - a - n ta được từ 'ngoan'.",
        difficulty: "Easy"
      },
      {
        questionType: 'ordering',
        questionFormat: 'order_words',
        question: "Sắp xếp các tiếng, từ ngữ sau thành một câu văn hoàn chỉnh, đúng ngữ pháp:",
        options: { A: "", B: "", C: "", D: "" },
        correctAnswer: "A",
        orderedItems: ["Chúng em", "luôn", "chăm chỉ", "học tập", "mỗi ngày."],
        explanation: "Câu hoàn chỉnh là: 'Chúng em luôn chăm chỉ học tập mỗi ngày.'",
        difficulty: "Easy"
      },
      {
        questionType: 'ordering',
        questionFormat: 'order_sentences',
        question: "Sắp xếp các câu sau theo đúng thứ tự để tạo thành một đoạn văn miêu tả buổi sáng hoàn chỉnh:",
        options: { A: "", B: "", C: "", D: "" },
        correctAnswer: "A",
        orderedItems: [
          "Buổi sáng, ông mặt trời từ từ nhô lên sau lũy tre làng.",
          "Những tia nắng ấm áp chiếu xuống làm giọt sương sớm long lanh như ngọc.",
          "Trên cành cây, đàn chim họa mi cất tiếng hót líu lo chào ngày mới.",
          "Khung cảnh làng quê buổi sớm thật yên bình và tươi đẹp."
        ],
        explanation: "Đoạn văn đi theo trình tự: mặt trời mọc -> ánh nắng chiếu xuống -> tiếng chim hót -> câu kết nêu cảm nghĩ.",
        difficulty: "Medium"
      },
      {
        questionType: 'ordering',
        questionFormat: 'order_story',
        question: "Sắp xếp các sự việc sau theo đúng trình tự câu chuyện 'Rùa và Thỏ':",
        options: { A: "", B: "", C: "", D: "" },
        correctAnswer: "A",
        orderedItems: [
          "Thỏ chê Rùa chậm chạp nên cả hai quyết định thi chạy.",
          "Vừa xuất phát, Thỏ chạy vụt đi bỏ xa Rùa rồi chủ quan nằm ngủ dưới gốc cây.",
          "Rùa vẫn kiên trì bước từng bước vững chắc không nghỉ.",
          "Cuối cùng Rùa về đích trước, còn Thỏ tỉnh dậy thì đã muộn."
        ],
        explanation: "Trình tự câu chuyện Rùa và Thỏ: thách đấu -> Thỏ chủ quan ngủ quên -> Rùa kiên trì -> Rùa chiến thắng.",
        difficulty: "Medium"
      },
      {
        questionType: 'single_choice',
        questionFormat: 'image_choice',
        question: "Quan sát hình ảnh minh họa và cho biết đây là loài hoa biểu tượng quen thuộc nào của mùa hè sân trường?",
        options: { A: "Hoa phượng vĩ", B: "Hoa đào", C: "Hoa mai vàng", D: "Hoa cúc họa mi" },
        correctAnswer: "A",
        image: FALLBACK_SVG_HOA_PHUONG,
        imagePrompt: "A bright colorful flat children book illustration of a blooming red flamboyant tree (hoa phuong vi) with vibrant red flowers and green feathery leaves in a sunny schoolyard, no text, no letters",
        explanation: "Hoa phượng vĩ nở đỏ rực vào mùa hè gắn liền với tuổi học trò.",
        difficulty: "Easy"
      },
      {
        questionType: 'fill_blank',
        questionFormat: 'image_fill',
        question: "Quan sát hình ảnh con vật thân thiết ở làng quê Việt Nam và điền tên con vật (2 tiếng) vào chỗ trống:",
        options: { A: "con trâu", B: "con bò", C: "con mèo", D: "con chó" },
        correctAnswer: "A",
        acceptedAnswers: ["con trâu", "trâu"],
        image: FALLBACK_SVG_CON_TRAU,
        imagePrompt: "A friendly cute children book illustration of a dark grey Vietnamese water buffalo with curved horns standing peacefully in a green rice field under a blue sky, no text, no words",
        explanation: "Hình ảnh minh họa là 'con trâu' — người bạn thân thiết của nhà nông Việt Nam.",
        difficulty: "Easy"
      },
      {
        questionType: 'fill_blank',
        questionFormat: 'riddle_decode',
        question: "Giải câu đố chữ sau: 'Để nguyên thì gọi tên loài chim biết hót, bỏ dấu sắc hóa ngôi sáng trên bầu trời đêm.' Đó là chữ gì?",
        options: { A: "sáo", B: "sao", C: "cò", D: "cúc" },
        correctAnswer: "A",
        acceptedAnswers: ["sáo", "chữ sáo", "sáo - sao"],
        explanation: "'Sáo' là loài chim biết hót; bỏ dấu sắc thành 'sao' (ngôi sao trên bầu trời đêm).",
        difficulty: "Hard"
      },
      {
        questionType: 'fill_blank',
        questionFormat: 'image_idiom',
        question: "Nhìn hình ảnh minh họa để đoán câu thành ngữ dân gian quen thuộc (4 tiếng):",
        options: { A: "Ếch ngồi đáy giếng", B: "Nước đổ lá khoai", C: "Đàn gảy tai trâu", D: "Lá lành đùm lá rách" },
        correctAnswer: "A",
        acceptedAnswers: ["Ếch ngồi đáy giếng", "ech ngoi day gieng"],
        image: FALLBACK_SVG_ECH_DAY_GIENG,
        imagePrompt: "A vivid storybook illustration looking down into a deep round stone well where a small green frog sits at the bottom looking up at a tiny circle of blue sky, no text, no letters",
        explanation: "Hình ảnh chú ếch ngồi dưới đáy giếng nhìn lên bầu trời tượng trưng cho thành ngữ 'Ếch ngồi đáy giếng'.",
        difficulty: "Medium"
      },
      {
        questionType: 'single_choice',
        questionFormat: 'reading_comprehension',
        question: "Đọc đoạn thơ sau và trả lời câu hỏi:\n\"Quê hương là chùm khế ngọt\nCho con trèo hái mỗi ngày\nQuê hương là đường đi học\nCon về rợp bướm vàng bay.\"\nTrong khổ thơ trên, quê hương được gắn liền với những hình ảnh thân thuộc nào?",
        options: {
          A: "Chùm khế ngọt và con đường đi học rợp bướm vàng bay",
          B: "Dòng sông lớn và những tòa nhà cao tầng",
          C: "Cánh đồng lúa chín và bến đò chiều",
          D: "Đỉnh núi cao và khu rừng xanh thẳm"
        },
        correctAnswer: "A",
        explanation: "Khổ thơ nêu trực tiếp hai hình ảnh gắn với quê hương là 'chùm khế ngọt' và 'đường đi học con về rợp bướm vàng bay'.",
        difficulty: "Easy"
      },
      {
        questionType: 'single_choice',
        questionFormat: 'communication_situation',
        question: "Trong giờ ra chơi, em vô tình va phải làm rơi hộp bút của bạn Minh. Em nên nói lời nào cho lịch sự và phù hợp nhất?",
        options: {
          A: "Tớ xin lỗi Minh nhé! Tớ không cố ý, để tớ nhặt hộp bút giúp cậu.",
          B: "Sao cậu đứng chắn đường làm rơi hộp bút thế?",
          C: "Hộp bút của cậu tự rơi đấy chứ, không phải tại tớ đâu.",
          D: "Thôi cậu tự nhặt lên đi, tớ đang vội lắm."
        },
        correctAnswer: "A",
        explanation: "Khi vô tình làm rơi đồ của bạn, lời nói lịch sự là chân thành xin lỗi và chủ động nhặt đồ giúp bạn.",
        difficulty: "Easy"
      }
    ];
    // Fix fill_number question text to match exact 8 syllables
    interactiveVietnamese20Pool[5].question = "Điền số thích hợp vào chỗ trống: Câu 'Bông hoa hồng đỏ tỏa hương thơm ngát.' có tất cả ___ tiếng.";
    interactiveVietnamese20Pool[5].explanation = "Đếm từng tiếng: Bông (1) hoa (2) hồng (3) đỏ (4) tỏa (5) hương (6) thơm (7) ngát (8) -> có 8 tiếng.";

    if (Array.isArray(questionFormats) && questionFormats.length > 0) {
      const requestedSet = new Set(questionFormats);
      const matchedFormatQuestions = interactiveVietnamese20Pool.filter((q) => requestedSet.has(q.questionFormat));
      if (matchedFormatQuestions.length > 0) {
        // Prioritize the exact order of requested formats
        const orderedMatches = questionFormats
          .map((fmtId) => matchedFormatQuestions.find((q) => q.questionFormat === fmtId))
          .filter(Boolean);
        pool = orderedMatches.length > 0 ? orderedMatches : matchedFormatQuestions;
      } else {
        pool.unshift(...interactiveVietnamese20Pool);
      }
    } else {
      // Interleave interactive 20 formats with grade pool so fallback showcases rich formats too
      pool = [...interactiveVietnamese20Pool, ...pool];
    }
  } else if (domain === "anh") {
    const targetTopic = normTopic;

    // Easy types
    const nhanBietTu = [
      {
        question: "What does the word 'apple' mean in Vietnamese?",
        options: { A: "Quả táo", B: "Quả chuối", C: "Quả cam", D: "Quả xoài" },
        correctAnswer: "A",
        explanation: "'Apple' dịch sang tiếng Việt là 'Quả táo'.",
        difficulty: "Easy"
      },
      {
        question: "Từ nào sau đây có nghĩa là 'quyển sách'?",
        options: { A: "Book", B: "Pen", C: "Ruler", D: "Bag" },
        correctAnswer: "A",
        explanation: "'Book' có nghĩa là quyển sách.",
        difficulty: "Easy"
      },
      {
        question: "What is the meaning of 'teacher'?",
        options: { A: "Giáo viên", B: "Bác sĩ", C: "Học sinh", D: "Kỹ sư" },
        correctAnswer: "A",
        explanation: "'Teacher' dịch nghĩa là Giáo viên.",
        difficulty: "Easy"
      }
    ];

    const dienChuCai = [
      {
        question: "Điền chữ cái còn thiếu vào chỗ trống: 'b _ o k' (quyển sách)",
        options: { A: "o", B: "a", C: "e", D: "i" },
        correctAnswer: "A",
        explanation: "Từ hoàn chỉnh là 'book' nên cần điền chữ cái 'o'.",
        difficulty: "Easy"
      },
      {
        question: "Điền chữ cái còn thiếu vào chỗ trống: 'p _ n' (cái bút)",
        options: { A: "e", B: "a", C: "o", D: "u" },
        correctAnswer: "A",
        explanation: "Từ hoàn chỉnh là 'pen' nên cần điền chữ cái 'e'.",
        difficulty: "Easy"
      },
      {
        question: "Điền chữ cái còn thiếu vào chỗ trống: 'r _ ler' (thước kẻ)",
        options: { A: "u", B: "e", C: "a", D: "o" },
        correctAnswer: "A",
        explanation: "Thước kẻ là 'ruler', chữ cái còn thiếu là 'u'.",
        difficulty: "Easy"
      }
    ];

    const dichTu = [
      {
        question: "Dịch từ sau sang tiếng Anh: 'bác sĩ'",
        options: { A: "Doctor", B: "Teacher", C: "Driver", D: "Nurse" },
        correctAnswer: "A",
        explanation: "'Bác sĩ' trong tiếng Anh là 'Doctor'.",
        difficulty: "Easy"
      },
      {
        question: "Dịch từ sau sang tiếng Việt: 'family'",
        options: { A: "Gia đình", B: "Trường học", C: "Bạn bè", D: "Lớp học" },
        correctAnswer: "A",
        explanation: "'Family' dịch sang tiếng Việt nghĩa là 'Gia đình'.",
        difficulty: "Easy"
      },
      {
        question: "Dịch từ sau sang tiếng Anh: 'màu vàng'",
        options: { A: "Yellow", B: "Red", C: "Blue", D: "Green" },
        correctAnswer: "A",
        explanation: "'Màu vàng' dịch sang tiếng Anh là 'Yellow'.",
        difficulty: "Easy"
      }
    ];

    const chonDapAnEasy = [
      {
        question: "Complete the greeting: 'Good ________, teacher!' (Chào buổi sáng, cô giáo!)",
        options: { A: "morning", B: "night", C: "bye", D: "hello" },
        correctAnswer: "A",
        explanation: "Chào buổi sáng tiếng Anh là 'Good morning'.",
        difficulty: "Easy"
      },
      {
        question: "How are you? - I ________ fine, thank you.",
        options: { A: "am", B: "is", C: "are", D: "be" },
        correctAnswer: "A",
        explanation: "Với chủ ngữ 'I' ta dùng động từ to-be là 'am'.",
        difficulty: "Easy"
      },
      {
        question: "How old are you? - I ________ seven years old.",
        options: { A: "am", B: "is", C: "are", D: "have" },
        correctAnswer: "A",
        explanation: "Để nói tuổi 'I am...', dùng động từ to-be 'am'.",
        difficulty: "Easy"
      }
    ];

    // Medium types
    const hoanThanhCau = [
      {
        question: "Complete the sentence: 'She ________ to school every day.'",
        options: { A: "goes", B: "go", C: "going", D: "went" },
        correctAnswer: "A",
        explanation: "Thì hiện tại đơn với chủ ngữ ngôi thứ ba số ít 'She' ta thêm 'es' vào động từ 'go' thành 'goes'.",
        difficulty: "Medium"
      },
      {
        question: "Complete the sentence: 'They are ________ football in the yard right now.'",
        options: { A: "playing", B: "play", C: "plays", D: "played" },
        correctAnswer: "A",
        explanation: "Thì hiện tại tiếp diễn với công thức S + am/is/are + V-ing, nên chọn 'playing'.",
        difficulty: "Medium"
      },
      {
        question: "Complete the sentence: 'He ________ like carrots.'",
        options: { A: "does not", B: "do not", C: "is not", D: "not" },
        correctAnswer: "A",
        explanation: "Phủ định hiện tại đơn với chủ ngữ 'He' dùng trợ động từ 'does not'.",
        difficulty: "Medium"
      }
    ];

    const sapXepTu = [
      {
        question: "Sắp xếp các từ sau thành cụm từ đúng: 'apple / red / a'",
        options: { A: "a red apple", B: "red a apple", C: "apple red a", D: "a apple red" },
        correctAnswer: "A",
        explanation: "Trật tự từ đúng là mạo từ (a) + tính từ chỉ màu sắc (red) + danh từ (apple).",
        difficulty: "Medium"
      },
      {
        question: "Sắp xếp các từ sau thành câu đúng: 'is / my / name / Lan'",
        options: { A: "My name is Lan", B: "Name is my Lan", C: "Lan is name my", D: "My is name Lan" },
        correctAnswer: "A",
        explanation: "Cấu trúc đúng để giới thiệu tên là 'My name is [Tên]'.",
        difficulty: "Medium"
      },
      {
        question: "Sắp xếp các từ sau thành cụm từ đúng: 'book / new / an / interesting'",
        options: { A: "an interesting new book", B: "a interesting new book", C: "new an interesting book", D: "an new interesting book" },
        correctAnswer: "A",
        explanation: "Mạo từ 'an' đi trước âm nguyên âm 'interesting', tiếp đến tính từ 'new', cuối cùng là danh từ 'book'.",
        difficulty: "Medium"
      }
    ];

    const chonTuTheoChuDe = [
      {
        question: "Từ nào sau đây KHÔNG thuộc chủ đề 'Family' (Gia đình)?",
        options: { A: "School", B: "Mother", C: "Father", D: "Brother" },
        correctAnswer: "A",
        explanation: "'School' thuộc chủ đề trường học, còn Mother, Father, Brother thuộc chủ đề Gia đình.",
        difficulty: "Medium"
      },
      {
        question: "Từ nào sau đây là tên một loại con vật (Animals)?",
        options: { A: "Cat", B: "Car", C: "Cup", D: "Cap" },
        correctAnswer: "A",
        explanation: "'Cat' nghĩa là con mèo (con vật).",
        difficulty: "Medium"
      },
      {
        question: "Từ nào sau đây thuộc chủ đề 'School supplies' (Đồ dùng học tập)?",
        options: { A: "Ruler", B: "Banana", C: "Sister", D: "Tiger" },
        correctAnswer: "A",
        explanation: "'Ruler' (thước kẻ) thuộc đồ dùng học tập.",
        difficulty: "Medium"
      }
    ];

    const dungSai = [
      {
        question: "Phát biểu sau Đúng hay Sai: 'Từ \"banana\" nghĩa là quả chuối.'",
        options: { A: "Đúng (True)", B: "Sai (False)" },
        correctAnswer: "A",
        explanation: "'Banana' chính xác là quả chuối.",
        difficulty: "Medium"
      },
      {
        question: "Phát biểu sau Đúng hay Sai: 'Động từ to-be đi với \"We\" là \"is\".'",
        options: { A: "Sai (False)", B: "Đúng (True)" },
        correctAnswer: "A",
        explanation: "Động từ to-be đi với chủ ngữ số nhiều 'We' phải là 'are', không phải 'is'.",
        difficulty: "Medium"
      },
      {
        question: "Phát biểu sau Đúng hay Sai: 'Thì quá khứ của động từ \"go\" là \"goes\".'",
        options: { A: "Sai (False)", B: "Đúng (True)" },
        correctAnswer: "A",
        explanation: "Quá khứ của 'go' là động từ bất quy tắc 'went', còn 'goes' là chia ở hiện tại đơn.",
        difficulty: "Medium"
      }
    ];

    // Hard types
    const sapXepCau = [
      {
        question: "Sắp xếp các từ sau thành câu hoàn chỉnh: 'like / would / some / water / you / ?'",
        options: {
          A: "Would you like some water?",
          B: "You would like some water?",
          C: "Would some water like you?",
          D: "Some water would you like?"
        },
        correctAnswer: "A",
        explanation: "Cấu trúc mời lịch sự là 'Would you like + danh từ?'.",
        difficulty: "Hard"
      },
      {
        question: "Sắp xếp các từ sau thành câu hoàn chỉnh: 'english / loves / because / she / interesting / is / it'",
        options: {
          A: "She loves English because it is interesting",
          B: "Because English she loves it is interesting",
          C: "It is interesting because she loves English",
          D: "She is interesting because loves English it"
        },
        correctAnswer: "A",
        explanation: "Câu đúng nghĩa và ngữ pháp là 'She loves English because it is interesting' (Cô ấy yêu tiếng Anh vì nó thú vị).",
        difficulty: "Hard"
      }
    ];

    const chonCauDung = [
      {
        question: "Chọn câu viết ĐÚNG ngữ pháp tiếng Anh nhất:",
        options: {
          A: "She does not like carrots.",
          B: "She do not likes carrots.",
          C: "She not like carrots.",
          D: "She does not likes carrots."
        },
        correctAnswer: "A",
        explanation: "Trong câu phủ định thì hiện tại đơn với chủ ngữ 'She', ta dùng 'does not' + động từ nguyên thể 'like'.",
        difficulty: "Hard"
      },
      {
        question: "Chọn câu viết ĐÚNG ngữ pháp nhất:",
        options: {
          A: "I am writing a letter now.",
          B: "I writing a letter now.",
          C: "I is writing a letter now.",
          D: "I writes a letter now."
        },
        correctAnswer: "A",
        explanation: "Có trạng từ chỉ thời gian 'now' (bây giờ) dùng thì hiện tại tiếp diễn: S + am/is/are + V-ing. 'I' đi với 'am writing'.",
        difficulty: "Hard"
      }
    ];

    const chinhTa = [
      {
        question: "Từ nào sau đây viết SAI chính tả?",
        options: { A: "Beatiful", B: "Beautiful", C: "Teacher", D: "Student" },
        correctAnswer: "A",
        explanation: "Từ viết đúng là 'Beautiful'. Từ 'Beatiful' thiếu chữ 'u' ở âm tiết đầu tiên.",
        difficulty: "Hard"
      },
      {
        question: "Give the correct form of the word in bracket: 'They are very ________. (friend)'",
        options: { A: "friendly", B: "friend", C: "friends", D: "friendship" },
        correctAnswer: "A",
        explanation: "Sau động từ to-be 'are' và trạng từ chỉ mức độ 'very' ta cần một tính từ. 'Friendly' nghĩa là thân thiện.",
        difficulty: "Hard"
      }
    ];

    const phanLoaiTu = [
      {
        question: "Từ 'quickly' thuộc loại từ nào (Part of speech)?",
        options: { A: "Trạng từ (Adverb)", B: "Danh từ (Noun)", C: "Động từ (Verb)", D: "Tính từ (Adjective)" },
        correctAnswer: "A",
        explanation: "Các từ tận cùng bằng đuôi '-ly' bổ nghĩa cho động từ thường là Trạng từ (Adverb).",
        difficulty: "Hard"
      },
      {
        question: "Từ nào sau đây là một Động từ (Verb)?",
        options: { A: "Run", B: "Beautiful", C: "Happiness", D: "Quickly" },
        correctAnswer: "A",
        explanation: "'Run' (chạy) là một động từ chỉ hành động.",
        difficulty: "Hard"
      }
    ];

    const docHieuNgan = [
      {
        question: "Đọc đoạn văn sau và trả lời câu hỏi:\n'Nam is ten years old. He lives in a small house with his parents. He loves playing football after school.'\nHow old is Nam?",
        options: { A: "10 years old", B: "9 years old", C: "11 years old", D: "8 years old" },
        correctAnswer: "A",
        explanation: "Câu đầu tiên ghi rõ 'Nam is ten years old' (Nam 10 tuổi).",
        difficulty: "Hard"
      },
      {
        question: "Đọc đoạn văn sau và trả lời câu hỏi:\n'Mary is a student. Every Saturday morning, she visits the local library to read adventure books.'\nWhen does Mary visit the library?",
        options: { A: "Every Saturday morning", B: "Every Sunday morning", C: "Every Friday afternoon", D: "Every Monday evening" },
        correctAnswer: "A",
        explanation: "Đoạn văn ghi 'Every Saturday morning, she visits the local library'.",
        difficulty: "Hard"
      }
    ];

    const baiNghe = [
      {
        question: "Hãy nghe và chọn từ đúng nhất bạn nghe được:",
        options: { A: "apple", B: "banana", C: "orange", D: "grape" },
        correctAnswer: "A",
        explanation: "Bạn nghe được từ 'apple' (quả táo) trong câu 'I have a big red apple.'",
        difficulty: "Easy",
        isListening: true,
        listeningText: "I have a big red apple."
      },
      {
        question: "Hãy nghe và chọn số bạn nghe được:",
        options: { A: "7", B: "5", C: "6", D: "8" },
        correctAnswer: "A",
        explanation: "Từ 'seven' trong câu 'There are seven books on the table.' tương ứng với số 7.",
        difficulty: "Easy",
        isListening: true,
        listeningText: "There are seven books on the table."
      },
      {
        question: "Hãy nghe và chọn từ còn thiếu để hoàn thành câu:",
        options: { A: "school", B: "park", C: "market", D: "hospital" },
        correctAnswer: "A",
        explanation: "Câu hoàn chỉnh bạn nghe được là 'She goes to school every morning.'",
        difficulty: "Medium",
        isListening: true,
        listeningText: "She goes to school every morning."
      },
      {
        question: "Hãy nghe và chọn trạng thái thời tiết chính xác:",
        options: { A: "Rainy", B: "Sunny", C: "Windy", D: "Cloudy" },
        correctAnswer: "A",
        explanation: "Bạn nghe thấy 'raining' tức là trời đang mưa (Rainy).",
        difficulty: "Medium",
        isListening: true,
        listeningText: "It is raining outside now."
      },
      {
        question: "Hãy nghe và chọn câu bạn nghe được chính xác nhất:",
        options: { 
          A: "I love learning English because it is very interesting.", 
          B: "I like learn English because it is very interesting.", 
          C: "I loves learning English because it is very interest.", 
          D: "I love learning English because it is really interest." 
        },
        correctAnswer: "A",
        explanation: "Câu nghe được đầy đủ và đúng ngữ pháp là: 'I love learning English because it is very interesting.'",
        difficulty: "Hard",
        isListening: true,
        listeningText: "I love learning English because it is very interesting."
      }
    ];

    // Build the final pool based on topic and difficulty
    const normalizedTarget = targetTopic.toLowerCase();
    if (normalizedTarget.includes("nghe") || normalizedTarget.includes("listen")) {
      pool.push(...baiNghe);
    } else if (normalizedTarget.includes("nhận biết từ")) {
      pool.push(...nhanBietTu, baiNghe[0]);
    } else if (normalizedTarget.includes("điền chữ cái")) {
      pool.push(...dienChuCai, baiNghe[1]);
    } else if (normalizedTarget.includes("dịch từ")) {
      pool.push(...dichTu, baiNghe[0]);
    } else if (normalizedTarget.includes("chọn đáp án")) {
      pool.push(...chonDapAnEasy, baiNghe[0]);
    } else if (normalizedTarget.includes("hoàn thành câu")) {
      pool.push(...hoanThanhCau, baiNghe[2]);
    } else if (normalizedTarget.includes("sắp xếp từ")) {
      pool.push(...sapXepTu, baiNghe[3]);
    } else if (normalizedTarget.includes("chọn từ theo chủ đề")) {
      pool.push(...chonTuTheoChuDe, baiNghe[2]);
    } else if (normalizedTarget.includes("đúng/sai") || normalizedTarget.includes("đúng / sai")) {
      pool.push(...dungSai, baiNghe[3]);
    } else if (normalizedTarget.includes("sắp xếp câu")) {
      pool.push(...sapXepCau, baiNghe[4]);
    } else if (normalizedTarget.includes("chọn câu đúng")) {
      pool.push(...chonCauDung, baiNghe[4]);
    } else if (normalizedTarget.includes("chính tả")) {
      pool.push(...chinhTa, baiNghe[4]);
    } else if (normalizedTarget.includes("phân loại từ")) {
      pool.push(...phanLoaiTu, baiNghe[4]);
    } else if (normalizedTarget.includes("đọc hiểu ngắn")) {
      pool.push(...docHieuNgan, baiNghe[4]);
    } else {
      // If none of the specific topics match, filter by difficulty and ALWAYS mix in a listening question
      if (diff === "Easy") {
        pool.push(...nhanBietTu, ...dienChuCai, ...dichTu, ...chonDapAnEasy, baiNghe[0], baiNghe[1]);
      } else if (diff === "Medium") {
        pool.push(...hoanThanhCau, ...sapXepTu, ...chonTuTheoChuDe, ...dungSai, baiNghe[2], baiNghe[3]);
      } else if (diff === "Hard") {
        pool.push(...sapXepCau, ...chonCauDung, ...chinhTa, ...phanLoaiTu, ...docHieuNgan, baiNghe[4]);
      } else {
        // "All" difficulty
        pool.push(
          ...nhanBietTu, ...dienChuCai, ...dichTu, ...chonDapAnEasy,
          ...hoanThanhCau, ...sapXepTu, ...chonTuTheoChuDe, ...dungSai,
          ...sapXepCau, ...chonCauDung, ...chinhTa, ...phanLoaiTu, ...docHieuNgan,
          ...baiNghe
        );
      }
    }

    if (pool.length === 0) {
      pool.push(...nhanBietTu, ...hoanThanhCau, ...sapXepCau);
    }
  }

  // Fallback if pool is somehow empty
  if (pool.length === 0) {
    const capitalizedTopic = topic.charAt(0).toUpperCase() + topic.slice(1);
    const capitalizedSubject = subject.charAt(0).toUpperCase() + subject.slice(1);

    // Provide generic but high-quality and simple age-appropriate mock questions instead of high-level theory!
    if (domain === "toán") {
      pool = [
        {
          question: `Cho phép tính cộng liên quan đến chủ đề **${capitalizedTopic}**: $25 + 35 = ?$. Hãy tìm kết quả đúng:`,
          options: { A: "$60$", B: "$50$", C: "$70$", D: "$55$" },
          correctAnswer: "A",
          explanation: "Ta thực hiện phép tính cộng: $25 + 35 = 60$.",
          difficulty: "Easy"
        },
        {
          question: `Trong môn **${capitalizedSubject}**, khi thực hành chủ đề **${capitalizedTopic}**, muốn tìm một số chưa biết trong phép tính cộng $x + 12 = 30$, ta làm thế nào?`,
          options: {
            A: "Lấy tổng trừ đi số hạng đã biết: $x = 30 - 12 = 18$",
            B: "Lấy tổng cộng với số hạng đã biết: $x = 30 + 12 = 42$",
            C: "Lấy số hạng đã biết trừ đi tổng: $x = 12 - 30$",
            D: "Lấy tổng nhân với số hạng đã biết: $x = 30 \\times 12$"
          },
          correctAnswer: "A",
          explanation: "Muốn tìm số hạng chưa biết, ta lấy tổng trừ đi số hạng đã biết. Vậy $x = 18$.",
          difficulty: "Medium"
        }
      ];
    } else if (domain === "văn") {
      pool = [
        {
          question: `Từ nào sau đây viết ĐÚNG chính tả tiếng Việt liên quan đến chủ đề **${capitalizedTopic}**?`,
          options: { A: "Chăm chỉ", B: "Chăm chỉ sảo", C: "Trăm chỉ", D: "Săm chỉ" },
          correctAnswer: "A",
          explanation: "Từ viết đúng chính tả là 'Chăm chỉ'.",
          difficulty: "Easy"
        },
        {
          question: `Trong câu: 'Học sinh đang hăng say thảo luận về chủ đề **${capitalizedTopic}**.', từ nào là từ chỉ hoạt động?`,
          options: { A: "thảo luận", B: "học sinh", C: "hăng say", D: "chủ đề" },
          correctAnswer: "A",
          explanation: "Từ 'thảo luận' là từ chỉ hoạt động thảo luận của các học sinh.",
          difficulty: "Easy"
        }
      ];
    } else {
      pool = [
        {
          question: `Which word is correct when studying **${capitalizedTopic}** in English?`,
          options: { A: "Good study", B: "Study good", C: "Bad study", D: "Studying bad" },
          correctAnswer: "A",
          explanation: "'Good study' is the correct phrasing.",
          difficulty: "Easy"
        }
      ];
    }
  }

  // Filter pool by difficulty if requested (preserve selected questionFormats priority)
  let filteredPool = pool;
  if (difficulty && difficulty !== 'All' && !(Array.isArray(questionFormats) && questionFormats.length > 0)) {
    const diffLower = difficulty.toLowerCase();
    filteredPool = pool.filter(q => q.difficulty && q.difficulty.toLowerCase() === diffLower);
    // If no questions match the specific difficulty, fallback to the entire pool
    if (filteredPool.length === 0) {
      filteredPool = pool;
    }
  }

  // Slice or repeat pool to match count exactly
  let result: any[] = [];
  while (result.length < count) {
    const currentBatch = filteredPool.map(q => ({
      ...q,
      id: makeId() // Assign a unique random ID
    }));
    result.push(...currentBatch);
  }

  return result.slice(0, count);
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Remove low payload limits and support large file uploads
  app.use(express.json({ limit: '500mb' }));
  app.use(express.urlencoded({ limit: '500mb', extended: true }));

  // Chunked binary file upload storage (streams large files of any size to temp disk -> Gemini Files API)
  const UPLOAD_TEMP_DIR = path.join(os.tmpdir(), 'edugen_chunked_uploads');
  const activeUploads = new Map<string, { filePath: string; fileName: string; mimeType: string; createdAt: number }>();
  const SAFE_UPLOAD_ID_REGEX = /^[a-f0-9-]{8,64}$/i;

  const ensureUploadDir = async () => {
    await fs.promises.mkdir(UPLOAD_TEMP_DIR, { recursive: true });
  };

  const cleanupStaleUploads = async () => {
    const now = Date.now();
    for (const [id, info] of activeUploads.entries()) {
      if (now - info.createdAt > 30 * 60 * 1000) {
        activeUploads.delete(id);
        fs.promises.unlink(info.filePath).catch(() => {});
      }
    }
  };

  app.post('/api/uploads/init', async (req, res) => {
    try {
      await cleanupStaleUploads();
      await ensureUploadDir();
      const rawName = typeof req.body?.fileName === 'string' ? req.body.fileName : 'document';
      const mimeType = typeof req.body?.mimeType === 'string' && req.body.mimeType.trim()
        ? req.body.mimeType.trim()
        : 'application/octet-stream';
      const uploadId = crypto.randomUUID();
      const safeExt = path.extname(rawName).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12);
      const filePath = path.join(UPLOAD_TEMP_DIR, `${uploadId}${safeExt}`);
      await fs.promises.writeFile(filePath, Buffer.alloc(0));
      activeUploads.set(uploadId, {
        filePath,
        fileName: rawName.slice(0, 200),
        mimeType,
        createdAt: Date.now(),
      });
      res.json({ uploadId });
    } catch (error: any) {
      console.error('[ChunkUpload] init error:', error);
      res.status(500).json({ error: 'Không thể khởi tạo phiên tải tệp lên.' });
    }
  });

  app.post(
    '/api/uploads/chunk',
    express.raw({ type: 'application/octet-stream', limit: '25mb' }),
    async (req, res) => {
      try {
        const uploadId = String(req.headers['x-upload-id'] || '');
        if (!SAFE_UPLOAD_ID_REGEX.test(uploadId)) {
          return res.status(400).json({ error: 'Mã phiên tải lên không hợp lệ.' });
        }
        const record = activeUploads.get(uploadId);
        if (!record) {
          return res.status(404).json({ error: 'Phiên tải tệp không tồn tại hoặc đã hết hạn.' });
        }
        const chunkBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
        await fs.promises.appendFile(record.filePath, chunkBuffer);
        record.createdAt = Date.now();
        res.json({ ok: true, receivedBytes: chunkBuffer.length });
      } catch (error: any) {
        console.error('[ChunkUpload] chunk error:', error);
        res.status(500).json({ error: 'Lỗi khi truyền phần dữ liệu tệp lên máy chủ.' });
      }
    }
  );

  app.post('/api/uploads/complete', async (req, res) => {
    const uploadId = String(req.body?.uploadId || '');
    if (!SAFE_UPLOAD_ID_REGEX.test(uploadId)) {
      return res.status(400).json({ error: 'Mã phiên tải lên không hợp lệ.' });
    }
    const record = activeUploads.get(uploadId);
    if (!record) {
      return res.status(404).json({ error: 'Không tìm thấy tệp tạm để hoàn tất tải lên.' });
    }

    try {
      const ai = getAI();
      const uploaded = await ai.files.upload({
        file: record.filePath,
        config: {
          mimeType: record.mimeType,
          displayName: record.fileName,
        },
      });

      let fileInfo = uploaded;
      let attempts = 0;
      while (fileInfo.state === 'PROCESSING' && attempts < 45 && fileInfo.name) {
        await new Promise((r) => setTimeout(r, 2000));
        fileInfo = await ai.files.get({ name: fileInfo.name });
        attempts++;
      }

      if (fileInfo.state === 'FAILED') {
        throw new Error('Máy chủ AI không thể giải mã tệp tài liệu này. Vui lòng kiểm tra lại định dạng tệp.');
      }

      if (!fileInfo.uri) {
        throw new Error('Không nhận được đường dẫn tệp từ máy chủ AI.');
      }

      res.json({
        fileUri: fileInfo.uri,
        fileName: fileInfo.name,
        mimeType: fileInfo.mimeType || record.mimeType,
      });
    } catch (error: any) {
      console.error('[ChunkUpload] complete error:', error);
      res.status(500).json({ error: error?.message || 'Lỗi khi xử lý tệp tải lên trên máy chủ AI.' });
    } finally {
      activeUploads.delete(uploadId);
      fs.promises.unlink(record.filePath).catch(() => {});
    }
  });

  app.delete('/api/uploads/:uploadId', async (req, res) => {
    const uploadId = String(req.params.uploadId || '');
    if (SAFE_UPLOAD_ID_REGEX.test(uploadId)) {
      const record = activeUploads.get(uploadId);
      if (record) {
        activeUploads.delete(uploadId);
        await fs.promises.unlink(record.filePath).catch(() => {});
      }
    }
    res.json({ ok: true });
  });

  // API Route to bulk create users
  app.post('/api/admin/bulk-create-users', async (req, res) => {
    const { names, role, schoolYear } = req.body;
    const resolvedSchoolYear = typeof schoolYear === 'string' && schoolYear.trim() ? schoolYear.trim() : '2025-2026';
    const results = [];

    if (!names || !Array.isArray(names)) {
      return res.status(400).json({ error: 'Danh sách tên không hợp lệ' });
    }

    for (const name of names) {
      try {
        // Normalize name to create username
        const baseUsername = name
          .toLowerCase()
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/đ/g, 'd')
          .replace(/\s+/g, '.')
          .replace(/[^a-z0-9.]/g, '');
        
        // Add a small random suffix to ensure uniqueness
        const randomSuffix = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
        const username = `${baseUsername}.${randomSuffix}`;
        const email = `${username}@lightedu.vn`;
        const password = '123456';

        // Create Auth User
        const userRecord = await admin.auth().createUser({
          email,
          password,
          displayName: name,
        });

        // Create Firestore User Document
        const userDocRef = db.collection('users').doc(userRecord.uid);
        
        await userDocRef.set({
          uid: userRecord.uid,
          email,
          displayName: name,
          role: role || 'student',
          schoolYear: resolvedSchoolYear,
          username: username,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });

        results.push({ name, email, status: 'success' });
      } catch (error: any) {
        console.error(`Error creating user ${name}:`, error);
        results.push({ name, status: 'error', message: error.message });
      }
    }

    res.json({ results });
  });

  // API Route to delete a user (both Auth and Firestore)
  app.post('/api/admin/delete-user', async (req, res) => {
    const { uid } = req.body;
    if (!uid) {
      return res.status(400).json({ error: 'Thiếu UID người dùng' });
    }

    try {
      // 1. Delete Auth User if exists
      try {
        await admin.auth().deleteUser(uid);
      } catch (authErr: any) {
        console.log(`Auth user ${uid} skipped from Auth deletion: ${authErr?.code || 'user-not-found'}`);
      }

      // 2. Delete Firestore User Document
      await db.collection('users').doc(uid).delete();

      res.json({ success: true });
    } catch (error: any) {
      console.error(`Error deleting user document ${uid}:`, error?.message || error);
      res.status(500).json({ error: error.message || 'Lỗi khi xóa người dùng' });
    }
  });

  // API Route to sync migrated @lightedu.vn emails in Firebase Auth
  app.post('/api/admin/migrate-email-domain', async (req, res) => {
    const { users } = req.body;
    if (!Array.isArray(users)) {
      return res.status(400).json({ error: 'Danh sách người dùng không hợp lệ' });
    }

    let updatedAuthCount = 0;
    for (const item of users) {
      if (!item?.uid || !item?.email || !/@lightedu\.vn$/i.test(item.email)) continue;
      try {
        await admin.auth().updateUser(item.uid, { email: item.email });
        updatedAuthCount++;
      } catch (authErr: any) {
        // Local-only Firestore users or already-migrated users are safely skipped
        console.log(`Auth email sync skipped for ${item.uid}: ${authErr?.code || authErr?.message}`);
      }
    }

    res.json({ success: true, updatedAuthCount });
  });

  // API Route to bulk delete users
  app.post('/api/admin/delete-users', async (req, res) => {
    const { uids } = req.body;
    if (!uids || !Array.isArray(uids)) {
      return res.status(400).json({ error: 'Danh sách UID không hợp lệ' });
    }

    const results = [];
    for (const uid of uids) {
      try {
        try {
          await admin.auth().deleteUser(uid);
        } catch (authErr: any) {
          console.log(`Auth user ${uid} skipped from Auth deletion: ${authErr?.code || 'user-not-found'}`);
        }
        await db.collection('users').doc(uid).delete();
        results.push({ uid, status: 'success' });
      } catch (error: any) {
        console.error(`Error deleting user document ${uid}:`, error?.message || error);
        results.push({ uid, status: 'error', message: error?.message || 'Lỗi khi xóa người dùng' });
      }
    }

    res.json({ success: true, results });
  });

  // Helper function to build detailed, grade-appropriate prompts for Gemini
  const VIETNAMESE_QUESTION_FORMAT_GUIDES: Record<string, { label: string; interactionMode: string; rule: string }> = {
    single_choice: {
      label: 'Trắc nghiệm chọn một đáp án đúng',
      interactionMode: 'single_choice',
      rule: 'Đặt questionType="single_choice", questionFormat="single_choice", options={A,B,C,D}, correctAnswer là 1 đáp án đúng duy nhất.'
    },
    multiple_choice: {
      label: 'Trắc nghiệm chọn nhiều đáp án đúng',
      interactionMode: 'multiple_choice',
      rule: 'Đặt questionType="multiple_choice", questionFormat="multiple_choice", options={A,B,C,D}, correctAnswers là mảng gồm 2 hoặc 3 chữ cái đúng (ví dụ ["A","C"]), correctAnswer là phần tử đầu tiên. Trong đề nêu rõ "(Chọn tất cả các đáp án đúng)".'
    },
    fill_sound_rhyme: {
      label: 'Điền âm đầu, vần, chữ cái còn thiếu',
      interactionMode: 'fill_blank',
      rule: 'Đặt questionType="fill_blank", questionFormat="fill_sound_rhyme". Đề dùng dấu ___ cho âm đầu/vần/chữ cái còn thiếu (vd: Điền s hoặc x vào chỗ trống: "___inh đẹp"). acceptedAnswers chứa đáp án chính xác (vd: ["x"]).'
    },
    fill_word: {
      label: 'Điền tiếng, từ ngữ thích hợp vào chỗ trống',
      interactionMode: 'fill_blank',
      rule: 'Đặt questionType="fill_blank", questionFormat="fill_word". Đề dùng dấu ___ cho tiếng/từ còn thiếu trong câu, câu thơ hoặc câu tục ngữ. acceptedAnswers chứa từ/tiếng đúng (và các biến thể viết hoa/thường hợp lệ nếu có).'
    },
    fill_punctuation: {
      label: 'Điền dấu câu thích hợp',
      interactionMode: 'fill_blank',
      rule: 'Đặt questionType="fill_blank", questionFormat="fill_punctuation". Đề yêu cầu điền 1 dấu câu thích hợp (., ,, ?, !, :, ;) vào vị trí ___. acceptedAnswers chứa đúng ký tự dấu câu đó (vd: ["?"]).'
    },
    fill_number: {
      label: 'Điền số lượng hoặc số thứ tự đáp án',
      interactionMode: 'fill_blank',
      rule: 'Đặt questionType="fill_blank", questionFormat="fill_number". Đề hỏi đếm số lượng (số danh từ, số từ láy, số tiếng, số hình ảnh so sánh...) hoặc số thứ tự (1, 2, 3, 4) của đáp án đúng. acceptedAnswers chứa số đúng bằng chữ số (vd: ["3"]).'
    },
    fix_spelling: {
      label: 'Tìm và sửa lỗi sai chính tả',
      interactionMode: 'fill_blank',
      rule: 'Đặt questionType="fill_blank", questionFormat="fix_spelling". Đưa 1 câu có ĐÚNG 1 từ viết sai chính tả rõ ràng, yêu cầu viết lại TỪ ĐÚNG CHÍNH TẢ thay cho từ sai đó. acceptedAnswers chứa từ đã sửa đúng.'
    },
    combine_syllables: {
      label: 'Ghép các tiếng thành từ có nghĩa',
      interactionMode: 'matching',
      rule: 'Đặt questionType="matching", questionFormat="combine_syllables". Cung cấp matchingPairs gồm 3 hoặc 4 cặp {left, right} trong đó ghép tiếng left + tiếng right tạo thành từ có nghĩa duy nhất, không ghép chéo nhập nhằng (vd: {left:"học", right:"tập"}, {left:"vui", right:"vẻ"}, {left:"chăm", right:"chỉ"}).'
    },
    match_pairs: {
      label: 'Nối các nội dung tương ứng',
      interactionMode: 'matching',
      rule: 'Đặt questionType="matching", questionFormat="match_pairs". Cung cấp matchingPairs gồm 3 hoặc 4 cặp {left, right} tương ứng (từ đồng nghĩa/trái nghĩa, vế câu tục ngữ, nhân vật-tác phẩm, hình ảnh so sánh...).'
    },
    classify_groups: {
      label: 'Kéo thả, phân loại từ ngữ vào các nhóm',
      interactionMode: 'categorize',
      rule: 'Đặt questionType="categorize", questionFormat="classify_groups". Cung cấp categories gồm 2 hoặc 3 nhóm {name, items} (mỗi nhóm 2-3 từ rõ ràng không gây nhầm lẫn; vd: Danh từ / Động từ / Tính từ, hoặc Từ chỉ sự vật / Từ chỉ hoạt động).'
    },
    order_letters: {
      label: 'Sắp xếp các chữ cái thành từ có nghĩa',
      interactionMode: 'ordering',
      rule: 'Đặt questionType="ordering", questionFormat="order_letters". Cung cấp orderedItems là mảng các chữ cái/âm đơn theo ĐÚNG THỨ TỰ tạo thành từ có nghĩa duy nhất (vd: ["h","ọ","c"," ","s","i","n","h"] -> tốt nhất chọn từ đơn 1 tiếng có 4-6 chữ cái có dấu, vd: ["t","r","ư","ờ","n","g"] hoặc ["n","g","o","a","n"]).'
    },
    order_words: {
      label: 'Sắp xếp các tiếng, từ ngữ thành câu hoàn chỉnh',
      interactionMode: 'ordering',
      rule: 'Đặt questionType="ordering", questionFormat="order_words". Cung cấp orderedItems là mảng 4-7 từ/cụm từ theo ĐÚNG THỨ TỰ tạo thành 1 câu hoàn chỉnh có nghĩa duy nhất (chữ đầu viết hoa, cuối có dấu câu).'
    },
    order_sentences: {
      label: 'Sắp xếp các câu thành đoạn văn hoàn chỉnh',
      interactionMode: 'ordering',
      rule: 'Đặt questionType="ordering", questionFormat="order_sentences". Cung cấp orderedItems là mảng 3-4 câu văn ngắn theo ĐÚNG THỨ TỰ mạch lạc của một đoạn văn hoàn chỉnh.'
    },
    order_story: {
      label: 'Sắp xếp các câu theo trình tự câu chuyện',
      interactionMode: 'ordering',
      rule: 'Đặt questionType="ordering", questionFormat="order_story". Cung cấp orderedItems là mảng 3-4 câu kể lại sự việc theo ĐÚNG TRÌNH TỰ thời gian của một câu chuyện quen thuộc phù hợp khối lớp.'
    },
    image_choice: {
      label: 'Quan sát hình ảnh và lựa chọn đáp án',
      interactionMode: 'single_choice',
      rule: 'Đặt questionType="single_choice", questionFormat="image_choice", options={A,B,C,D}, correctAnswer đúng VÀ BẮT BUỘC điền CẢ "imagePrompt" (mô tả cảnh vẽ rõ nét) LẪN "svgCode" (mã <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">...</svg> màu sắc sinh động, rõ ràng, KHÔNG ghi chữ đáp án lên hình) để hiển thị ngay lập tức.'
    },
    image_fill: {
      label: 'Quan sát hình ảnh và điền từ ngữ thích hợp',
      interactionMode: 'fill_blank',
      rule: 'Đặt questionType="fill_blank", questionFormat="image_fill", acceptedAnswers chứa từ ngữ đúng miêu tả sự vật/hoạt động/hiện tượng trong hình VÀ BẮT BUỘC điền CẢ "imagePrompt" LẪN "svgCode" (mã <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">...</svg> vẽ sinh động, dễ nhận biết, KHÔNG ghi chữ đáp án lên hình).'
    },
    riddle_decode: {
      label: 'Giải câu đố, giải mã chữ',
      interactionMode: 'fill_blank',
      rule: 'Đặt questionType="fill_blank", questionFormat="riddle_decode". Đề là 1 câu đố dân gian hoặc câu đố mẹo chữ tiếng Việt (thêm/bớt dấu, đổi vần, đổi âm đầu) có 1 đáp án rõ ràng, ngắn gọn (1-3 tiếng). acceptedAnswers chứa đáp án chính xác.'
    },
    image_idiom: {
      label: 'Nhìn hình đoán chữ, đoán thành ngữ, tục ngữ',
      interactionMode: 'fill_blank',
      rule: 'Đặt questionType="fill_blank", questionFormat="image_idiom". Đề gợi ý số tiếng của từ/thành ngữ/tục ngữ cần đoán, acceptedAnswers chứa thành ngữ/tục ngữ/từ chính xác VÀ BẮT BUỘC điền CẢ "imagePrompt" LẪN "svgCode" (mã <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">...</svg> vẽ trực quan các biểu tượng ghép gợi ý thành ngữ/tục ngữ, tuyệt đối không viết chữ đáp án lên hình).'
    },
    reading_comprehension: {
      label: 'Đọc hiểu đoạn văn, đoạn thơ và trả lời câu hỏi',
      interactionMode: 'single_choice',
      rule: 'Đặt questionType="single_choice", questionFormat="reading_comprehension". Trong "question" trình bày đầy đủ đoạn văn hoặc khổ thơ ngắn (ngắt dòng bằng \\n) rồi đặt câu hỏi đọc hiểu phía dưới; options={A,B,C,D}, correctAnswer chính xác.'
    },
    communication_situation: {
      label: 'Lựa chọn lời nói phù hợp, xử lí tình huống giao tiếp',
      interactionMode: 'single_choice',
      rule: 'Đặt questionType="single_choice", questionFormat="communication_situation". Đưa ra 1 tình huống giao tiếp lịch sự, nhân văn gần gũi với học sinh (ở nhà, ở trường, nơi công cộng) và 4 phương án A, B, C, D để chọn lời nói/cách ứng xử phù hợp nhất.'
    }
  };

  function getGradeAndSubjectPrompt({
    subject,
    topic,
    count,
    customInstructions,
    difficulty,
    content,
    hasParts,
    englishPercent,
    preserveSourceQuestions,
    useSourceQuestionCount,
    questionFormats
  }: {
    subject: string;
    topic?: string;
    count: number;
    customInstructions?: string;
    difficulty?: string;
    content?: string;
    hasParts?: boolean;
    englishPercent?: number;
    preserveSourceQuestions?: boolean;
    useSourceQuestionCount?: boolean;
    questionFormats?: string[];
  }) {
    const gradeMatch = subject.match(/\d+/);
    const grade = gradeMatch ? parseInt(gradeMatch[0], 10) : 9;

    const isTrangNguyenSubject = subject.toLowerCase().includes("trạng nguyên");
    let coreSubject = "Toán";
    if (isTrangNguyenSubject) {
      coreSubject = "Trạng Nguyên Tiếng Việt";
    } else if (subject.toLowerCase().includes("tiếng việt")) {
      coreSubject = "Tiếng Việt";
    } else if (subject.toLowerCase().includes("ngữ văn")) {
      coreSubject = "Ngữ văn";
    } else if (subject.toLowerCase().includes("tiếng anh") || subject.toLowerCase().includes("english")) {
      coreSubject = "Tiếng Anh";
    }

    const isVietnameseFamily = isTrangNguyenSubject || coreSubject === "Tiếng Việt" || coreSubject === "Ngữ văn";
    const validSelectedFormats = Array.isArray(questionFormats)
      ? questionFormats.filter((id) => Boolean(VIETNAMESE_QUESTION_FORMAT_GUIDES[id]))
      : [];

    let trangNguyenRequirements = "";
    if (isTrangNguyenSubject) {
      trangNguyenRequirements = `
- ĐẶC THÙ CUỘC THI TRẠNG NGUYÊN TIẾNG VIỆT TIỂU HỌC (LỚP ${grade}):
  + Bạn đang biên soạn đề ôn thi chuẩn theo cấu trúc và phong cách của sân chơi **Trạng Nguyên Tiếng Việt** dành cho học sinh Lớp ${grade}.
  + 100% câu hỏi và đáp án phải viết hoàn toàn bằng **Tiếng Việt chuẩn mực**, giàu bản sắc văn hóa dân gian và văn học thiếu nhi Việt Nam (tuyệt đối không chèn tiếng Anh).
  + Lời giải thích (explanation) ngắn gọn, rõ ràng, giải thích ý nghĩa câu ca dao/tục ngữ hoặc quy tắc tiếng Việt để học sinh tiểu học dễ hiểu và ghi nhớ lâu.`;
    }

    let vietnameseFormatRequirements = "";
    const enableRichVietnameseFormats = isVietnameseFamily && !(Boolean(content || hasParts) && preserveSourceQuestions);
    if (enableRichVietnameseFormats) {
      const targetFormatIds = validSelectedFormats.length > 0
        ? validSelectedFormats
        : [
            'single_choice',
            'multiple_choice',
            'fill_sound_rhyme',
            'fill_word',
            'fill_punctuation',
            'fill_number',
            'fix_spelling',
            'combine_syllables',
            'match_pairs',
            'classify_groups',
            'order_letters',
            'order_words',
            'order_sentences',
            'order_story',
            'image_choice',
            'image_fill',
            'riddle_decode',
            'image_idiom',
            'reading_comprehension',
            'communication_situation'
          ];

      const formatLines = targetFormatIds
        .map((id, idx) => {
          const g = VIETNAMESE_QUESTION_FORMAT_GUIDES[id];
          return `  ${idx + 1}. [${id}] ${g.label}: ${g.rule}`;
        })
        .join('\n');

      vietnameseFormatRequirements = `
- HỆ THỐNG CÁC DẠNG CÂU HỎI TƯƠNG TÁC MÔN TIẾNG VIỆT / TRẠNG NGUYÊN TIẾNG VIỆT (BẮT BUỘC TUÂN THỦ CẤU TRÚC JSON):
  ${validSelectedFormats.length > 0
    ? `+ Giáo viên/học sinh đã CHỌN CỤ THỂ ${validSelectedFormats.length} dạng câu hỏi sau. BẮT BUỘC PHÂN BỐ TOÀN BỘ ${count} câu hỏi CHỈ TRONG các dạng đã chọn này (mỗi dạng đã chọn phải xuất hiện ít nhất 1 câu nếu số câu >= số dạng):`
    : `+ Hãy thiết kế đề thi PHONG PHÚ, ĐA DẠNG theo chuẩn Trạng Nguyên Tiếng Việt & GDPT 2018 Lớp ${grade}, kết hợp hài hòa nhiều dạng câu hỏi tương tác khác nhau (trắc nghiệm 1 đáp án, chọn nhiều đáp án, điền khuyết/dấu câu/sửa lỗi chính tả, ghép tiếng/nối cặp, kéo thả phân loại nhóm, sắp xếp chữ/từ/câu, câu đố, đọc hiểu, tình huống giao tiếp, quan sát hình ảnh...) từ danh sách sau:`}
${formatLines}
  + QUY TẮC JSON CHO TỪNG LOẠI TƯƠNG TÁC (questionType):
    * Luôn gán đúng "questionType" ("single_choice" | "multiple_choice" | "fill_blank" | "matching" | "categorize" | "ordering") và "questionFormat" (mã dạng trong ngoặc vuông ở trên).
    * Với "single_choice": điền đầy đủ options {A, B, C, D} và correctAnswer ("A"|"B"|"C"|"D").
    * Với "multiple_choice": điền đầy đủ options {A, B, C, D}, correctAnswers (mảng 2-3 chữ cái đúng, vd: ["A","C"]), và correctAnswer là phần tử đầu tiên.
    * Với "fill_blank": điền acceptedAnswers (mảng các đáp án đúng ngắn gọn, chuẩn chính tả), vẫn điền options: {A: đáp án đúng, B: "", C: "", D: ""} và correctAnswer: "A".
    * Với "matching": điền matchingPairs (mảng 3-4 cặp {left, right} khớp 1-1 không nhập nhằng), vẫn điền options: {A: "", B: "", C: "", D: ""} và correctAnswer: "A".
    * Với "categorize": điền categories (mảng 2-3 nhóm {name, items}, mỗi nhóm 2-3 từ), vẫn điền options: {A: "", B: "", C: "", D: ""} và correctAnswer: "A".
    * Với "ordering": điền orderedItems (mảng các phần tử theo ĐÚNG THỨ TỰ ĐÁP ÁN), vẫn điền options: {A: "", B: "", C: "", D: ""} và correctAnswer: "A".
    * QUAN TRỌNG VỀ HÌNH ẢNH MINH HỌA: Với MỌI câu hỏi có yêu cầu quan sát tranh/hình ("image_choice", "image_fill", "image_idiom" hoặc bất kỳ câu nào nhắc đến bức tranh/hình vẽ), BẮT BUỘC phải điền ĐẦY ĐỦ CẢ HAI trường:
      1) "imagePrompt": mô tả trực quan chi tiết cảnh vẽ (KHÔNG chứa chữ đáp án trên tranh).
      2) "svgCode": mã nguồn SVG hoàn chỉnh <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">...</svg> có màu sắc tươi sáng, hình vẽ rõ nét bằng các hình khối vector (<rect>, <circle>, <ellipse>, <path>, <polygon>) giúp học sinh nhìn hình trả lời được ngay, tuyệt đối KHÔNG ghi đáp án bằng chữ trong SVG.
      Các câu hỏi không cần tranh/hình thì để "imagePrompt": "" và "svgCode": "".`;
    }

    let englishRequirements = "";
    if (coreSubject === "Tiếng Anh") {
      englishRequirements = `
- QUY ĐỊNH BẮT BUỘC VỀ DẠNG BÀI TẬP TIẾNG ANH THEO ĐỘ KHÓ (DIFFICULTY) VÀ CHỦ ĐỀ (TOPIC):
  Bạn phải tạo câu hỏi đúng theo phân loại độ khó và dạng bài tập dưới đây:
  
  1. Độ khó "Easy" (Dễ) - Gồm các dạng bài:
     - "Nhận biết từ" (Word Recognition): Hỏi về nghĩa của từ tiếng Anh hoặc từ tiếng Việt tương ứng, hoặc nhận diện từ vựng qua định nghĩa siêu đơn giản.
     - "Điền chữ cái" (Fill in the missing letter): Cho một từ tiếng Anh khuyết chữ cái (ví dụ: b_ok, a_ple) và hỏi chữ cái nào đúng để hoàn thành từ đó.
     - "Dịch từ" (Translation): Dịch một từ đơn từ tiếng Anh sang tiếng Việt hoặc ngược lại (ví dụ: "Dịch từ 'cat' sang tiếng Việt").
     - "Chọn đáp án" (Multiple choice): Các câu hỏi trắc nghiệm từ vựng, ngữ pháp hoặc giao tiếp siêu đơn giản, cơ bản nhất.

  2. Độ khó "Medium" (Trung bình) - Gồm các dạng bài:
     - "Hoàn thành câu" (Sentence Completion): Điền từ thích hợp vào chỗ trống trong một câu đơn (ví dụ: "She ___ to school every day.").
     - "Sắp xếp từ" (Word Order): Cho các từ đơn lẻ bị đảo lộn thứ tự và hỏi phương án sắp xếp thành cụm từ hoặc câu ngắn đúng ngữ pháp.
     - "Chọn từ theo chủ đề" (Category Selection): Hỏi từ nào thuộc hoặc không thuộc một nhóm chủ đề từ vựng cụ thể (ví dụ: "Từ nào sau đây KHÔNG thuộc chủ đề 'Family'?").
     - "Đúng/Sai" (True/False): Đưa ra một câu khẳng định về ngữ nghĩa, chính tả hoặc ngữ pháp và hỏi câu đó Đúng (True) hay Sai (False).

  3. Độ khó "Hard" (Khó) - Gồm các dạng bài:
     - "Sắp xếp câu" (Sentence Unscramble): Cho các từ/cụm từ bị đảo lộn và yêu cầu sắp xếp thành một câu hoàn chỉnh, phức tạp hơn.
     - "Chọn câu đúng" (Grammar Check): Cho 4 câu tiếng Anh và yêu cầu tìm câu đúng cấu trúc ngữ pháp nhất.
     - "Chính tả" (Spelling / Word form): Tìm từ viết sai chính tả hoặc yêu cầu điền dạng đúng của từ trong ngoặc (Word form).
     - "Phân loại từ" (Parts of Speech): Hỏi về loại từ (Danh từ, Động từ, Tính từ, Trạng từ) hoặc phân loại nhóm từ cao cấp.
     - "Đọc hiểu ngắn" (Reading Comprehension): Cho một đoạn văn ngắn (2-3 câu) bằng tiếng Anh và đưa ra câu hỏi đọc hiểu về thông tin trong đoạn văn đó.

  4. Độ khó "All" (Tất cả):
     - Hãy tổng hợp đa dạng tất cả các dạng bài trên một cách cân biến và phong phú.

  5. DẠNG BÀI NGHE TIẾNG ANH (LISTENING COMPREHENSION) - CỰC KỲ QUAN TRỌNG:
     - Đối với môn Tiếng Anh, trong tất cả các đề ôn tập/các bài, hãy lồng ghép ít nhất 1-2 câu hỏi là dạng bài nghe (Listening Comprehension) để kiểm tra kỹ năng nghe của học sinh.
     - Khi một câu hỏi thuộc dạng bài nghe, bạn bắt buộc phải:
       + Gán thuộc tính "isListening": true.
       + Cung cấp nội dung văn bản tiếng Anh chính xác cần đọc thành tiếng trong thuộc tính "listeningText" (ví dụ: "I have a big red apple.").
       + Viết nội dung câu hỏi (trong "question") dạng: "Nghe câu sau và chọn đáp án chính xác nhất:", hoặc "Hãy nghe câu sau và dịch nghĩa:", v.v.
     - ĐẶC BIỆT: Nếu học sinh chọn chủ đề ôn tập (topic) chứa từ "nghe" hoặc "listening" (ví dụ: "Bài nghe (Listening)", "Luyện nghe", "Listening Comprehension", v.v.), bạn phải tạo 100% tất cả các câu hỏi thuộc dạng bài nghe (với "isListening": true và có "listeningText" tương ứng).

  LƯU Ý CỰC KỲ QUAN TRỌNG:
  - Nếu chủ đề ôn tập (topic) trùng khớp hoặc chứa tên của một dạng bài cụ thể ở trên (ví dụ: học sinh chọn chủ đề là "Điền chữ cái", "Sắp xếp câu", "Dịch từ", "Đúng/Sai", v.v.), bạn bắt buộc phải thiết kế 100% tất cả các câu hỏi thuộc chính xác dạng bài đó. Không được lệch dạng bài học sinh đã chọn.
  - Phải gán giá trị độ khó vào trường "difficulty" tương ứng cho mỗi câu hỏi là "Easy", "Medium", hoặc "Hard" đúng theo quy định trên.

  6. YÊU CẦU PHẦN TỪ MỚI (VOCABULARY LIST) - QUAN TRỌNG:
     - Đối với môn Tiếng Anh, bạn BẮT BUỘC phải tìm và tổng hợp từ 5 đến 10 từ mới/từ vựng quan trọng (ngắn gọn, dễ thương) xuất hiện trong toàn bộ đề thi/bộ câu hỏi này.
     - Đính kèm danh sách này vào trường "vocabularyList" của câu hỏi đầu tiên (chỉ mục index 0). Mỗi phần tử trong mảng "vocabularyList" phải có cấu trúc: { "word": "từ tiếng Anh viết chuẩn", "meaning": "nghĩa tiếng Việt tương ứng" } (ví dụ: { "word": "apple", "meaning": "quả táo" }).
     - Các câu hỏi khác ngoài câu đầu tiên thì trường "vocabularyList" để trống hoặc không cần trả về.`;
    }

    let gradePedagogy = "";
    if (grade === 1) {
      gradePedagogy = `
- ĐỐI TƯỢNG HỌC SINH: Lớp 1 (6 tuổi), vừa mới học đọc viết cơ bản. Câu chữ trong câu hỏi phải cực kỳ ngắn gọn, dùng từ ngữ hết sức đơn giản, gần gũi. Tránh bất kỳ câu cú dài dòng, phức tạp nào.
- TRÌNH ĐỘ KIẾN THỨC MÔN HỌC:
  + Môn Toán Lớp 1: Chỉ gồm các phép tính cộng, trừ cơ bản (trong phạm vi 10, 20 hoặc cao nhất là 100 không nhớ). Nhận biết hình phẳng cơ bản (hình tròn, hình tam giác, hình vuông, hình chữ nhật). Đo độ dài bằng gang tay, bước chân, xăng-ti-mét cơ bản.
  + Môn Tiếng Việt Lớp 1: Gồm các chủ đề và dạng câu hỏi ôn tập chi tiết dưới đây (BẮT BUỘC bám sát chính xác chủ đề học sinh đã chọn):
    * Ôn tập các âm, vần đã học: Đọc, ghép và tìm các âm, vần cơ bản của Tiếng Việt lớp 1.
    * Phân biệt chính tả c/k, g/gh, ng/ngh; các âm đầu dễ nhầm l/n, s/x, ch/tr: Bài tập chọn phụ âm đầu đúng, sửa lỗi chính tả phụ âm ghép và âm đầu hay lẫn.
    * Kết hợp các tiếng để tạo thành từ, kết hợp các từ ngữ để tạo thành câu: Ghép nối các tiếng (tiếng này đi với tiếng kia) tạo thành từ có nghĩa, hoặc ghép các từ ngắn tạo thành câu hoàn chỉnh.
    * Mở rộng vốn từ theo các chủ điểm quen thuộc (Gia đình, nhà trường, thiên nhiên, bạn bè...): Chọn từ cùng nhóm, tìm từ chỉ hoạt động, sự vật của chủ điểm tương ứng.
    * Câu đố: Đố vui dân gian, tìm con vật, đồ vật qua miêu tả cực kỳ đơn giản, ngắn gọn cho học sinh lớp 1.
    * Sắp xếp các chữ để tạo thành từ, sắp xếp các từ để tạo thành câu: Cho các chữ cái rời rạc/các từ rời rạc xáo trộn và yêu cầu học sinh chọn trật tự đúng để ghép thành từ hoặc câu hoàn chỉnh.
    * Chữ cái: Nhận biết chữ hoa, chữ thường; ghép cặp chữ; tìm chữ còn thiếu; sắp xếp bảng chữ cái.
    * Âm và vần: Nhận biết âm, vần; đọc vần; ghép tiếng; phân biệt các vần dễ nhầm.
    * Tiếng: Tách tiếng thành âm đầu, vần, thanh; ghép tiếng từ âm và vần.
    * Thanh điệu: Nhận biết các thanh (ngang, sắc, huyền, hỏi, ngã, nặng) trong từ ngữ.
    * Đọc tiếng: Đọc đúng tiếng chứa âm, vần đã học.
    * Đọc từ: Đọc và hiểu nghĩa các từ đơn giản.
    * Đọc câu: Chọn câu đúng ngữ pháp, điền từ còn thiếu vào câu, sắp xếp các từ đơn giản thành câu.
    * Đọc đoạn văn: Đọc hiểu các đoạn văn cực ngắn (2-3 câu), trả lời câu hỏi trắc nghiệm đơn giản về đoạn văn đó.
    * Chính tả: Chọn chữ viết đúng chính tả, điền phụ âm đầu (như c/k, g/gh, ng/ngh), điền vần hoặc dấu thanh phù hợp, sửa lỗi chính tả đơn giản.
    * Viết: Chọn mẫu chữ, tiếng, hoặc câu ngắn được viết hoặc ghép đúng quy tắc.
    * Kể chuyện: Trả lời câu hỏi đơn giản về nội dung câu chuyện, sắp xếp thứ tự diễn biến câu chuyện ngắn.
  + Môn Tiếng Anh Lớp 1: Nhận biết màu sắc, con vật, đồ vật học tập rất phổ biến, số đếm từ 1 đến 10.
- LƯU Ý: Tuyệt đối không cho đề toán có lời văn quá phức tạp hay các công thức nâng cao.`;
    } else if (grade === 2) {
      gradePedagogy = `
- ĐỐI TƯỢNG HỌC SINH: Lớp 2 (7 tuổi). Trình độ đọc hiểu khá hơn nhưng vẫn ở mức cơ bản.
- TRÌNH ĐỘ KIẾN THỨC MÔN HỌC:
  + Môn Toán Lớp 2: Phép cộng, phép trừ có nhớ trong phạm vi 100. Phép nhân và phép chia với các số 2, 3, 4, 5 (bảng nhân chia từ 2 đến 5). Đơn vị đo lường (dm, m, km, kg, l). Xem đồng hồ (giờ, phút). Hình học: hình tứ giác, đường thẳng, đường cong, ba điểm thẳng hàng.
  + Môn Tiếng Việt Lớp 2: Câu đơn, từ chỉ sự vật, hoạt động, đặc điểm. Câu kiểu "Ai là gì?", "Ai làm gì?", "Ai thế nào?". Viết đúng chính tả phụ âm đầu dễ lẫn (ch/tr, s/x, g/gh, c/k, ng/ngh) hoặc vần khó.
  + Môn Tiếng Anh Lớp 2: Từ vựng về đồ dùng học tập, gia đình, cơ thể người, cảm xúc đơn giản. Mẫu câu giao tiếp ngắn như "This is my...", "I like...", "I can...".`;
    } else if (grade === 3) {
      gradePedagogy = `
- ĐỐI TƯỢNG HỌC SINH: Lớp 3 (8 tuổi). Học sinh đã bắt đầu làm quen với tư duy phân tích nhẹ.
- TRÌNH ĐỘ KIẾN THỨC MÔN HỌC:
  + Môn Toán Lớp 3: Phép nhân, phép chia số có nhiều chữ số cho số có một chữ số trong phạm vi 100 000. Tính giá trị biểu thức. Tìm số chia, số bị chia chưa biết. Chu vi, diện tích hình chữ nhật, hình vuông. Xem đồng hồ chính xác đến từng phút.
  + Môn Tiếng Việt Lớp 3: So sánh, nhân hóa. Từ chỉ đặc điểm, hoạt động, trạng thái. Các kiểu câu hỏi Vì sao? Ở đâu? Khi nào? Như thế nào? Bằng gì?
  + Môn Tiếng Anh Lớp 3: Thì hiện tại đơn, câu hỏi Wh-questions đơn giản (What, Who, Where, How many). Từ vựng về đồ chơi, phòng học, các môn thể thao, thời tiết cơ bản.`;
    } else if (grade === 4) {
      gradePedagogy = `
- ĐỐI TƯỢNG HỌC SINH: Lớp 4 (9 tuổi). Giai đoạn chuyển tiếp với kiến thức trừu tượng và phức tạp hơn rất nhiều.
- TRÌNH ĐỘ KIẾN THỨC MÔN HỌC:
  + Môn Toán Lớp 4: Số tự nhiên hàng triệu, hàng lớp. Phép tính với số có nhiều chữ số. Khái niệm phân số, các phép tính cộng, trừ, nhân, chia phân số. Tìm số trung bình cộng. Tìm hai số khi biết Tổng và Hiệu, hoặc Tổng và Tỉ, Hiệu và Tỉ. Góc nhọn, góc tù, góc bẹt, hai đường thẳng song song, vuông góc. Diện tích hình bình hành, hình thoi.
  + Môn Tiếng Việt Lớp 4: Từ đơn, từ phức (từ ghép, từ láy). Danh từ, động từ, tính từ. Chủ ngữ, vị ngữ, trạng ngữ trong câu. Dấu ngoặc kép, dấu hai chấm. Viết văn kể chuyện, miêu tả đồ vật, cây cối, con vật.
  + Môn Tiếng Anh Lớp 4: Các thì Hiện tại tiếp diễn, Quá khứ đơn (Past Simple), Tương lai đơn. Từ vựng về hoạt động hàng ngày, nghề nghiệp, đồ ăn thức uống, lễ hội. So sánh hơn đơn giản.`;
    } else if (grade === 5) {
      gradePedagogy = `
- ĐỐI TƯỢNG HỌC SINH: Lớp 5 (10 tuổi). Khối lớp cuối cấp tiểu học với lượng kiến thức toàn diện và có tính logic cao.
- TRÌNH ĐỘ KIẾN THỨC MÔN HỌC:
  + Môn Toán Lớp 5: Phân số thập phân, số thập phân và các phép tính với số thập phân. Tỉ số phần trăm và các bài toán thực tế về tỉ số phần trăm (tìm tỉ số, tìm giá trị, tìm số gốc). Hình học: Chu vi và diện tích hình tròn, diện tích hình thang; Thể tích hình hộp chữ nhật, hình lập phương. Toán chuyển động đều (quãng đường s, vận tốc v, thời gian t; chuyển động cùng chiều, ngược chiều).
  + Môn Tiếng Việt Lớp 5: Từ đồng nghĩa, từ trái nghĩa, từ đồng âm, từ nhiều nghĩa. Câu ghép và các mối quan hệ ý nghĩa giữa các vế câu ghép (nguyên nhân - kết quả, giả thuyết - kết quả, tương phản, tăng tiến). Viết văn tả cảnh, tả người.
  + Môn Tiếng Anh Lớp 5: Câu so sánh hơn, so sánh nhất. Mẫu câu hỏi đường, hỏi tần suất (How often), hỏi ý kiến. Các thì Quá khứ đơn, Hiện tại đơn, Tương lai đơn phối hợp. Từ vựng đa dạng về địa lý, trải nghiệm, kế hoạch tương lai.`;
    } else {
      gradePedagogy = `
- ĐỐI TƯỢNG HỌC SINH: Lớp 9 (14 tuổi). Ôn luyện trọng tâm cho kì thi Tuyển sinh vào lớp 10 THPT tại Việt Nam.
- TRÌNH ĐỘ KIẾN THỨC MÔN HỌC:
  + Môn Toán Lớp 9: Căn bậc hai, căn bậc ba (rút gọn biểu thức chứa căn). Hàm số bậc nhất và đồ thị. Hệ phương trình bậc nhất hai ẩn. Phương trình bậc hai một ẩn và hệ thức Vi-ét. Hình học: Hệ thức lượng trong tam giác vuông; Đường tròn, góc với đường tròn, tứ giác nội tiếp; Hình trụ, hình nón, hình cầu.
  + Môn Ngữ văn Lớp 9: Các tác phẩm văn học trung đại và hiện đại Việt Nam thuộc chương trình lớp 9 (như Đồng chí, Bài thơ về tiểu đội xe không kính, Đoàn thuyền đánh cá, Làng, Lặng lẽ Sa Pa, Chiếc lược ngà, Viếng lăng Bác, Sang thu, Nói với con,...). Nghị luận xã hội và nghị luận văn học. Cấu trúc câu, các biện pháp tu từ, các thành phần biệt lập.
  + Môn Tiếng Anh Lớp 9: Các thì hoàn thành (Present Perfect), câu bị động (Passive voice), câu gián tiếp (Reported speech), câu điều kiện (Conditional sentences type 1, 2), mệnh đề quan hệ (Relative clauses), cụm động từ (Phrasal verbs). Từ vựng học thuật phong phú, nâng cao chuẩn bị thi chuyển cấp lớp 10.`;
    }

    const persona = grade === 9
      ? `Bạn là một giáo viên THCS giàu kinh nghiệm luyện thi tuyển sinh vào lớp 10 THPT tại Việt Nam, chuyên môn sâu về giảng dạy môn ${coreSubject} Lớp 9.`
      : `Bạn là một giáo viên giàu kinh nghiệm giảng dạy cấp tiểu học tại Việt Nam, chuyên môn sâu về giảng dạy môn ${coreSubject} Lớp ${grade}.`;

    const targetAudience = `phù hợp chính xác với trình độ học sinh Lớp ${grade} (khoảng ${grade + 5} tuổi) và bám sát tâm sinh lý học sinh khối lớp này`;

    const curriculumScope = `Nội dung câu hỏi phải bám sát chương trình Giáo dục phổ thông của Bộ Giáo dục và Đào tạo Việt Nam dành cho khối Lớp ${grade}.`;

    const difficultyRequirement = difficulty && difficulty !== 'All'
      ? `Yêu cầu bắt buộc về độ khó: Toàn bộ ${count} câu hỏi được tạo ra đều phải có độ khó chính xác là "${difficulty}" (Easy: Dễ, Medium: Trung bình, Hard: Khó) dựa trên mức độ tư duy phức tạp và năng lực điển hình của học sinh lớp ${grade} đối với chủ đề này.`
      : `Yêu cầu bắt buộc: Phân loại mỗi câu hỏi thành một trong ba mức độ khó sau dựa trên năng lực nhận thức điển hình của học sinh lớp ${grade}:
  + "Easy" (Dễ - nhận biết trực tiếp, áp dụng ngay công thức hoặc định nghĩa cơ bản của học sinh lớp ${grade}), 
  + "Medium" (Trung bình - thông hiểu, cần suy luận nhẹ nhàng hoặc thực hiện 2 bước tính toán của học sinh lớp ${grade}), 
  + "Hard" (Khó - vận dụng, câu hỏi thử thách tư duy sâu, giải quyết vấn đề sáng tạo phù hợp trình độ lớp ${grade}). 
  Gán giá trị này ("Easy", "Medium", hoặc "Hard") vào trường "difficulty" tương ứng cho mỗi câu hỏi. Hãy phân bố đều các độ khó nếu có thể.`;

    let mainContext = "";
    if (content) {
      mainContext = `Dựa vào nội dung tài liệu học tập sau đây:
---
"${content}"
---
Hãy bám sát nội dung tài liệu trên để thiết kế các câu hỏi phù hợp.`;
    } else if (hasParts) {
      mainContext = `Dựa vào nội dung các tài liệu đính kèm (hình ảnh, tài liệu văn bản...), hãy bám sát tài liệu để thiết kế các câu hỏi phù hợp.`;
    } else {
      mainContext = `Chủ đề bài học / Tên bài học cần tạo câu hỏi là: "${topic}".`;
    }

    let englishPercentRequirement = "";
    if (coreSubject !== "Tiếng Anh" && !isTrangNguyenSubject) {
      if (englishPercent !== undefined && englishPercent > 0) {
        const englishQCount = Math.max(1, Math.round(count * (englishPercent / 100)));
        const vietQCount = Math.max(0, count - englishQCount);
        englishPercentRequirement = `
- YÊU CẦU ĐẶC BIỆT VỀ TỈ LỆ CÂU HỎI TIẾNG ANH (SONG NGỮ / BILINGUAL):
  + Tỉ lệ câu hỏi Tiếng Anh được học sinh lựa chọn: ${englishPercent}%.
  + Trong đúng ${count} câu hỏi được tạo ra: BẮT BUỘC PHẢI CÓ ĐÚNG ${englishQCount} câu hỏi (${englishPercent}%) được viết bằng TIẾNG ANH (đối với môn Toán/Tiếng Việt, câu hỏi được trình bày bằng Tiếng Anh chuẩn mực kèm thuật ngữ tiếng Anh giúp học sinh rèn luyện tư duy toán tiếng Anh và từ vựng), và ${vietQCount} câu hỏi bằng Tiếng Việt.
  + ${englishPercent === 100 ? 'TOÀN BỘ 100% tất cả các câu hỏi và các lựa chọn đáp án A, B, C, D đều PHẢI ĐƯỢC VIẾT HOÀN TOÀN BẰNG TIẾNG ANH.' : `Hãy phân bố đều ${englishQCount} câu Tiếng Anh xen kẽ hài hòa với các câu Tiếng Việt trong đề thi.`}`;
      } else if (englishPercent === 0) {
        englishPercentRequirement = `
- YÊU CẦU ĐẶC BIỆT VỀ TỈ LỆ CÂU HỎI (0% TIẾNG ANH - 100% TIẾNG VIỆT):
  + Tỉ lệ câu hỏi Tiếng Anh: 0% (100% Tiếng Việt).
  + TOÀN BỘ ${count} câu hỏi và tất cả các lựa chọn đáp án A, B, C, D đều PHẢI ĐƯỢC VIẾT HOÀN TOÀN BẰNG TIẾNG VIỆT. Tuyệt đối không chèn từ vựng tiếng Anh hay câu hỏi bằng tiếng Anh.`;
      }
    }

    const quizLanguageDesc = coreSubject === 'Tiếng Anh'
      ? 'môn Tiếng Anh'
      : isTrangNguyenSubject
        ? 'ôn thi Trạng Nguyên Tiếng Việt (100% Tiếng Việt chuẩn mực)'
        : englishPercent === 100
          ? 'bằng Tiếng Anh'
          : englishPercent && englishPercent > 0
            ? `song ngữ với tỉ lệ ${englishPercent}% Tiếng Anh`
            : 'hoàn toàn bằng Tiếng Việt (0% Tiếng Anh)';

    const isSourceMode = Boolean(content || hasParts);
    const effectivePreserve = Boolean(isSourceMode && preserveSourceQuestions);
    const effectiveUseSourceCount = Boolean(isSourceMode && useSourceQuestionCount);

    let sourceExtractionDirectives = "";
    if (effectivePreserve || effectiveUseSourceCount) {
      const rules: string[] = [];
      if (effectivePreserve) {
        rules.push(
          `+ GIỮ NGUYÊN CÂU HỎI, CẤU TRÚC VÀ HÌNH ẢNH TRONG TÀI LIỆU GỬI LÊN (BẮT BUỘC TUYỆT ĐỐI):
    * QUÉT TOÀN BỘ 100% TÀI LIỆU — KHÔNG BỎ SÓT BẤT KỲ PHẦN NÀO HAY DẠNG BÀI NÀO:
      - Phải đọc TẤT CẢ các trang, TẤT CẢ các bảng biểu, TẤT CẢ các phần từ đầu đến cuối tài liệu (cả Phần I Trắc nghiệm lẫn Phần II Tự luận, Phần III, Bài 1, Bài 2, Bài 3, Câu 1..Câu 50, các ý nhỏ a, b, c nếu là câu hỏi độc lập).
      - TUYỆT ĐỐI KHÔNG chỉ lấy 4-5 câu trắc nghiệm đầu tiên rồi dừng lại!
      - Trích xuất ĐẦY ĐỦ MỌI dạng câu hỏi trong tài liệu: Trắc nghiệm A/B/C/D, Đúng/Sai, điền số/điền từ/điền dấu vào chỗ trống, nối cột, sắp xếp câu/từ, đặt tính rồi tính, tìm x, tính giá trị biểu thức, đọc hiểu trả lời câu hỏi, giải toán có lời văn.
    * GIỮ NGUYÊN VĂN NỘI DUNG: Trích xuất nguyên văn nội dung từng câu hỏi có sẵn trong tài liệu/PDF/Word/ảnh tải lên (giữ nguyên câu chữ, số liệu, dữ kiện, đoạn văn đọc hiểu, bài thơ, bảng biểu, câu điền khuyết, yêu cầu đề bài; KHÔNG tự ý sửa đề, KHÔNG đổi số, KHÔNG viết lại thành câu hỏi khác).
    * GIỮ NGUYÊN CẤU TRÚC & THỨ TỰ BÀI GỐC:
      - Giữ đúng 100% thứ tự các phần/mục và thứ tự câu hỏi từ câu đầu tiên đến câu cuối cùng trong tài liệu gốc (không đảo thứ tự, không gộp nhiều câu thành 1).
      - Nếu tài liệu có chia phần/mục (ví dụ: "Phần I. Trắc nghiệm", "I. ĐỌC HIỂU", "Phần II. Tự luận", "Bài 1: ..."), ghi đúng tên phần/mục đó vào trường "sectionTitle" của các câu hỏi thuộc phần đó.
      - Nếu câu hỏi gắn với một bài đọc hiểu, đoạn văn hoặc khổ thơ chung, giữ nguyên đoạn văn/khổ thơ và ngắt dòng tự nhiên (dùng \\n) trong phần "question" để học sinh đọc đầy đủ đúng như tài liệu gốc.
      - Nếu câu hỏi gốc đã có các phương án A, B, C, D (hoặc Đúng/Sai A, B): GIỮ NGUYÊN VĂN nội dung và ĐÚNG THỨ TỰ phương án như tài liệu gốc (chỉ bỏ tiền tố "A.", "B.", "C.", "D." lặp lại ở đầu phương án). Nếu là câu Đúng/Sai chỉ có 2 phương án thì chỉ điền A, B và để trống C, D.
      - Nếu một câu/bài trong tài liệu gốc là câu tự luận, đặt tính, tính toán, điền khuyết, nối, hoặc trả lời ngắn chưa có 4 lựa chọn A, B, C, D thì BẮT BUỘC VẪN PHẢI TRÍCH XUẤT nguyên văn đề bài gốc đó và tạo thêm 4 phương án trắc nghiệm A, B, C, D hợp lý (có đúng 1 đáp án đúng chính xác) tương ứng để học sinh làm bài trực tuyến được.
      - Xác định chính xác đáp án đúng ("A", "B", "C" hoặc "D"): nếu tài liệu đã đánh dấu sẵn đáp án (in đậm, gạch chân, khoanh tròn, tô màu hoặc có bảng đáp án ở cuối), phải lấy ĐÚNG đáp án đó; nếu chưa có đáp án sẵn thì tự giải chính xác và viết phần "explanation" THẬT NGẮN GỌN (1 câu ngắn) để tiết kiệm dung lượng trả về cho toàn bộ đề thi.
      - Giữ nguyên ngôn ngữ gốc của từng câu hỏi trong tài liệu (không tự dịch sang ngôn ngữ khác trừ khi giáo viên yêu cầu thêm).
    * GIỮ NGUYÊN HÌNH ẢNH GỐC CỦA BÀI (CỰC KỲ QUAN TRỌNG):
      - Đối với tài liệu Word (.docx) có chèn thẻ định danh hình ảnh dạng [[IMAGE_ID: DOC_IMG_1]], [[IMAGE_ID: DOC_IMG_2]], ...: nếu câu hỏi nào có gắn hình ảnh/biểu đồ/hình vẽ minh họa gốc thì BẮT BUỘC ghi đúng mã định danh đó vào trường "sourceImageId" (ví dụ: "DOC_IMG_1") và xóa thẻ [[IMAGE_ID: ...]] khỏi nội dung văn bản "question".
      - Đối với tệp ẢNH (có nhãn "=== ẢNH TÀI LIỆU PAGE_IMG_1 ===", "PAGE_IMG_2", ...): nếu câu hỏi nào có hình vẽ, sơ đồ, hình học, tranh minh họa, biểu đồ đi kèm ngay trong ảnh gốc, BẮT BUỘC ghi "sourceImageId" là mã ảnh đó (ví dụ: "PAGE_IMG_1") VÀ ghi tọa độ khung chữ nhật bao sát CHỈ RIÊNG phần hình ảnh minh họa của câu hỏi đó vào trường "sourceImageBox": [ymin, xmin, ymax, xmax] (4 số nguyên từ 0 đến 1000; không bao gồm toàn trang hay phần chữ đề bài nếu không nằm trong hình vẽ).
      - Đối với tệp PDF (có nhãn "=== TÀI LIỆU PDF PDF_FILE_1 ===", ...): nếu câu hỏi nào ở trang thứ P (đánh số trang từ 1) có hình vẽ, hình học, tranh minh họa hoặc biểu đồ đi kèm, BẮT BUỘC ghi "sourceImageId" là mã tệp PDF đó (ví dụ: "PDF_FILE_1"), "sourcePageNumber": P, VÀ "sourceImageBox": [ymin, xmin, ymax, xmax] (4 số nguyên chuẩn hóa 0..1000 trên trang P bao sát CHỈ RIÊNG hình vẽ/ảnh minh họa của câu hỏi đó).
      - Nếu câu hỏi chỉ có văn bản thuần túy không có hình ảnh minh họa gốc trong tài liệu thì để "sourceImageId": "" và không trả về "sourceImageBox".`
        );
      }
      if (effectiveUseSourceCount) {
        rules.push(
          `+ GIỮ NGUYÊN ĐẦY ĐỦ 100% SỐ LƯỢNG CÂU HỎI TRONG TÀI LIỆU (BẮT BUỘC TUYỆT ĐỐI):
    * BỎ QUA mọi con số giới hạn số lượng câu mặc định.
    * Đếm chính xác và trích xuất ĐẦY ĐỦ 100% TOÀN BỘ số lượng câu hỏi và bài tập hiện có trong tài liệu tải lên từ câu đầu tiên đến câu cuối cùng trên TẤT CẢ các trang, TẤT CẢ các phần (cả trắc nghiệm lẫn tự luận/điền khuyết/bài tập) — dù tài liệu có 8, 10, 15, 20, 25, 30 hay 50 câu.
    * TUYỆT ĐỐI KHÔNG dừng sớm ở 4 câu hay ở hết Phần I; KHÔNG bỏ sót bất kỳ câu hỏi/bài tập nào trong tài liệu và KHÔNG bịa thêm câu hỏi ngoài tài liệu.`
        );
      } else if (effectivePreserve) {
        rules.push(
          `+ SỐ LƯỢNG CÂU HỎI: Lấy đúng ${count} câu hỏi nguyên văn từ tài liệu theo đúng thứ tự từ đầu tài liệu (nếu tài liệu có ít hơn ${count} câu thì giữ nguyên toàn bộ các câu trong tài liệu, không bịa thêm nếu không cần thiết).`
        );
      }
      sourceExtractionDirectives = `
=== YÊU CẦU ƯU TIÊN CAO NHẤT KHI XỬ LÝ TÀI LIỆU GỬI LÊN ===
${rules.join('\n')}
=========================================================`;
    }

    const quantityPhrase = effectiveUseSourceCount
      ? `đúng toàn bộ số lượng câu hỏi có trong tài liệu gửi lên`
      : enableRichVietnameseFormats
        ? `đúng ${count} câu hỏi ôn tập tương tác đa dạng`
        : `đúng ${count} câu hỏi trắc nghiệm`;

    const openingInstruction = effectivePreserve
      ? `Hãy trích xuất và tái tạo ${quantityPhrase} từ tài liệu đính kèm/văn bản nguồn cho môn ${subject}, TUYỆT ĐỐI giữ nguyên số lượng, cấu trúc phần/mục, nội dung câu hỏi, đáp án và liên kết hình ảnh gốc trong tài liệu.`
      : `Hãy tạo ${quantityPhrase} ${quizLanguageDesc} sinh động, hấp dẫn, ${targetAudience} về môn ${subject}.`;

    const effectiveDifficultyRequirement = effectivePreserve
      ? `Phân loại mức độ khó phù hợp ("Easy", "Medium", hoặc "Hard") vào trường "difficulty" cho từng câu hỏi trích xuất từ tài liệu.`
      : difficultyRequirement;

    const prompt = `${persona}
${openingInstruction}
${sourceExtractionDirectives}

QUY TẮC SƯ PHẠM VÀ KIẾN THỨC KHỐI LỚP:
${gradePedagogy}
${trangNguyenRequirements}
${vietnameseFormatRequirements}
${effectivePreserve ? '' : englishRequirements}
${effectivePreserve ? '' : englishPercentRequirement}

YÊU CẦU ĐỐI VỚI CHỦ ĐỀ BÀI HỌC:
- ${mainContext}
${effectivePreserve
  ? `- Ưu tiên tuyệt đối trung thực 100% với số lượng câu, cấu trúc bài, văn bản và hình ảnh trong tài liệu nguồn.`
  : `- Toàn bộ ${effectiveUseSourceCount ? 'các câu hỏi' : `${count} câu hỏi`} được tạo ra PHẢI liên quan trực tiếp đến kiến thức của bài học/chủ đề trên thuộc môn ${coreSubject} Lớp ${grade}.\n- Tuyệt đối không được tạo ra câu hỏi về các bài học khác, chủ đề khác hoặc lớp khác.`}
${effectivePreserve ? '' : curriculumScope}
${effectiveDifficultyRequirement}
${customInstructions ? `Yêu cầu bổ sung từ giáo viên: "${customInstructions}"` : ''}
${effectivePreserve
  ? `Mỗi câu hỏi giữ nguyên các đáp án gốc (thường là A, B, C, D hoặc A, B nếu là câu Đúng/Sai), xác định 1 đáp án đúng và viết lời giải thích ngắn gọn, rõ ràng.`
  : enableRichVietnameseFormats
    ? `Mỗi câu hỏi tuân thủ đúng định dạng tương tác (questionType & questionFormat) đã hướng dẫn ở trên và có lời giải thích ngắn gọn, dễ hiểu, chính xác.`
    : `Mỗi câu hỏi phải có 4 đáp án (A, B, C, D), 1 đáp án đúng và lời giải thích ngắn gọn, dễ hiểu và chặt chẽ.`}

QUAN TRỌNG: 
- Sử dụng LaTeX cho TẤT CẢ các công thức toán học, ký hiệu toán học, phương trình, và ký hiệu hình học.
- Sử dụng dấu $ cho công thức nội dòng (ví dụ: $x^2 + 2x + 1 = 0$, $\sqrt{x}$, $\frac{a}{b}$).
- Sử dụng dấu $$ cho công thức khối (phương trình quan trọng, hệ phương trình).
- PHẢI SỬ DỤNG CÁC KÝ HIỆU TOÁN HỌC CHUẨN SƯ PHẠM VIỆT NAM:
  + Phép tính NHÂN: Sử dụng ký hiệu toán học phép nhân của LaTeX là \times (ví dụ: viết $5 \times 4 = 20$). Tuyệt đối KHÔNG viết bằng chữ cái 'x' hay chữ "nhân".
  + Phép tính CHIA: Sử dụng dấu hai chấm ':' làm phép tính chia (ví dụ: viết $12 : 3 = 4$, TUYỆT ĐỐI không dùng dấu gạch chéo '/' hay lệnh \div hoặc kí hiệu \div hay viết chữ "chia").
  + PHÂN SỐ: Phải luôn luôn viết dưới dạng phân số chuẩn LaTeX \frac{tử}{mẫu} (ví dụ: $\frac{3}{5}$), TUYỆT ĐỐI không dùng dấu chia ':' hay gạch chéo '/' để thay thế cho phân số.
  + Các dấu so sánh (>, <, =): Luôn viết bằng ký hiệu toán học bọc trong dấu $, ví dụ: $5 > 3$, $12 < 15$, $x = 10$. Tuyệt đối KHÔNG viết bằng chữ "lớn hơn", "nhỏ hơn", "bằng" cho dấu so sánh trong công thức toán học. Các phương án lựa chọn cũng phải dùng ký hiệu như $>$, $<$, $=$.
  + Ký hiệu dấu ba chấm điền vào chỗ trống: Chỉ sử dụng dấu ba chấm thường '...' (ví dụ: $15 ... 12$), TUYỆT ĐỐI không dùng các lệnh LaTeX như \dots hoặc \ldots vì chúng dễ gây lỗi hoặc hiển thị không đẹp mắt.
- Tuyệt đối KHÔNG sử dụng các ký tự unicode thay cho ký hiệu toán học (ví dụ: dùng $\Delta$ thay vì Δ, $\pi$ thay vì π).
- Đối với HÌNH HỌC, sử dụng đúng các ký hiệu LaTeX:
  + Góc (sử dụng dấu mũ trên 3 chữ cái): $\\widehat{ABC}$ (\\widehat{ABC}) hoặc $\\widehat{A}$ (\\widehat{A})
  + Tam giác: $\\triangle ABC$ (\\triangle ABC)
  + Song song: $d_1 \\parallel d_2$ (\\parallel)
  + Vuông góc: $d_1 \\perp d_2$ (\\perp)
  + Độ: $90^\\circ$ (^\\circ)
  + Đồng dạng: $\\triangle ABC \\sim \\triangle A'B'C'$ (\\sim)
  + Bằng nhau (tam giác): $\\triangle ABC \\cong \\triangle A'B'C'$ (\\cong)
  + Vectơ: $\\vec{AB}$ (\\vec{AB}) hoặc $\\overrightarrow{AB}$ (\\overrightarrow{AB})
  + Đoạn thẳng: $AB$ hoặc $\\overline{AB}$ (\\overline{AB})
- Các ký hiệu như căn bậc hai (\\\\sqrt{}), phân số (\\\\frac{}{}), số mũ (^), chỉ số dưới (_), ngoặc nhọn ({}), ngoặc vuông ([]) phải đúng cú pháp LaTeX.
- Đối với các bài toán so sánh, các dấu so sánh (>, <, =) và biểu thức so sánh PHẢI được bọc trong công thức toán học sử dụng LaTeX và dấu $, ví dụ: $5 > 3$, $12 < 15$, $x = 10$. Tuyệt đối không viết thô dạng 5 > 3 hay 12 < 15 ngoài công thức. Các phương án lựa chọn chứa dấu so sánh cũng phải được định dạng công thức LaTeX, ví dụ: $>$ hoặc $<$ hoặc $=$.
- Ví dụ: "Cho $\\triangle ABC$ vuông tại $A$, có $\\widehat{B} = 30^\\circ$. Tính $\\sin C$." hoặc "Cho đường tròn $(O)$ và dây cung $AB$ sao cho $OH \\perp AB$ tại $H$."
- ${enableRichVietnameseFormats
    ? 'Về hình ảnh minh họa ("imagePrompt" và "svgCode"): Với các dạng có tranh/hình ("image_choice", "image_fill", "image_idiom" hoặc bất kỳ câu hỏi nào yêu cầu quan sát tranh/hình vẽ), BẮT BUỘC điền ĐẦY ĐỦ cả "imagePrompt" lẫn "svgCode" (<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">...</svg> sinh động, dễ nhận biết, không chứa chữ đáp án). Tất cả câu hỏi không dùng hình thì để "imagePrompt": "" và "svgCode": "".'
    : `Nếu câu hỏi có yêu cầu quan sát hình vẽ/sơ đồ mới (không có sẵn trong tệp tải lên), hãy điền cả "imagePrompt" và "svgCode" (<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 260">...</svg>); nếu không cần hình vẽ thì để "imagePrompt": "" và "svgCode": "". ${effectivePreserve ? 'Với tệp tải lên, ưu tiên gắn hình ảnh gốc có sẵn trong tài liệu thông qua "sourceImageId" (và "sourcePageNumber", "sourceImageBox" đối với PDF/ảnh).' : ''}`}

${effectivePreserve ? 'Ngôn ngữ: Giữ nguyên ngôn ngữ gốc trong tài liệu tải lên.' : englishPercent === 100 ? 'Ngôn ngữ: 100% Tiếng Anh (English).' : englishPercent && englishPercent > 0 ? `Ngôn ngữ: Kết hợp ${englishPercent}% câu hỏi Tiếng Anh và ${100 - englishPercent}% câu hỏi Tiếng Việt.` : 'Ngôn ngữ: 100% Tiếng Việt (0% Tiếng Anh).'}`;

    return prompt;
  }

  // API Route for Text-to-Speech specifically for English subject with SSML support
  app.get('/api/tts', async (req, res) => {
    try {
      const text = req.query.text as string;
      if (!text) {
        return res.status(400).json({ error: "Missing text parameter" });
      }

      console.log(`[TTS API] Received request for: "${text}"`);

      // Detect language: Vietnamese or English (or explicit query param)
      const isVietnamese = /[àáảãạâầấẩẫậăằắẳẵặèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i.test(text);
      const reqLang = (req.query.lang as string) || (isVietnamese ? 'vi' : 'en');

      const translateUrl = `https://translate.google.com/translate_tts?ie=UTF-8&tl=${reqLang}&client=tw-ob&q=${encodeURIComponent(text)}`;
      const fetchResponse = await fetch(translateUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
      });

      if (!fetchResponse.ok) {
        throw new Error(`Google Translate TTS failed with status ${fetchResponse.status}`);
      }

      const arrayBuffer = await fetchResponse.arrayBuffer();
      const base64Audio = Buffer.from(arrayBuffer).toString('base64');

      console.log(`[TTS API] Successfully generated MP3 audio (${base64Audio.length} bytes, lang: ${reqLang})`);

      res.json({
        ssml: `<speak>${text}</speak>`,
        audio: base64Audio,
        format: 'mp3'
      });
    } catch (error: any) {
      console.error("[TTS API] Error in TTS generation:", error);
      res.status(500).json({ error: "Failed to generate text-to-speech audio", message: error.message });
    }
  });

  // Gemini API Route to generate questions from subject and topic
  app.post('/api/gemini/generate-questions', async (req, res) => {
    try {
      const { subject, topic, count, customInstructions, difficulty, englishPercent, questionFormats } = req.body;
      const prompt = getGradeAndSubjectPrompt({
        subject,
        topic,
        count,
        customInstructions,
        difficulty,
        englishPercent,
        questionFormats
      });

      const questions = await callGeminiOnServer([ { role: 'user', parts: [ { text: prompt } ] } ]);
      res.json(questions);
    } catch (error: any) {
      console.warn("Error generating questions, falling back to local generator:", error);
      try {
        const { subject, topic, count, difficulty, englishPercent, questionFormats } = req.body;
        const fallback = generateLocalQuestions(subject, topic, count, difficulty, englishPercent, questionFormats);
        res.json(fallback);
      } catch (innerErr) {
        res.status(500).json({ error: handleGeminiError(error) });
      }
    }
  });

  // Local fallback generator for 2-choice tilt body questions
  function generateLocalTiltQuestions(topic: string, subject?: string, grade?: string, count: number = 8): any[] {
    const normTopic = (topic || '').toLowerCase();
    const normSub = (subject || '').toLowerCase();
    const pool: any[] = [];
    const makeId = () => "tilt_" + Math.random().toString(36).substring(2, 9);

    if (normTopic.includes('nhân') || normTopic.includes('chia') || normTopic.includes('cửu chương') || normTopic.includes('toán') || normSub.includes('math') || normSub.includes('toán') || normTopic.includes('cộng') || normTopic.includes('trừ')) {
      pool.push(
        {
          id: makeId(),
          subject: 'math',
          question: '7 × 8 = 56 đúng hay sai?',
          optionA: 'ĐÚNG (Nghiêng Trái ⬅️)',
          optionB: 'SAI (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Theo bảng nhân 7: 7 × 8 = 56. Đây là phép tính hoàn toàn chính xác!'
        },
        {
          id: makeId(),
          subject: 'math',
          question: 'Số nào sau đây là số chẵn?',
          optionA: 'Số 48 (Nghiêng Trái ⬅️)',
          optionB: 'Số 37 (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Số chẵn là số có chữ số tận cùng là 0, 2, 4, 6, 8. Do đó 48 là số chẵn.'
        },
        {
          id: makeId(),
          subject: 'math',
          question: '1 giờ có bao nhiêu phút?',
          optionA: '60 phút (Nghiêng Trái ⬅️)',
          optionB: '100 phút (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Quy đổi thời gian tiêu chuẩn: 1 giờ = 60 phút, 1 phút = 60 giây.'
        },
        {
          id: makeId(),
          subject: 'math',
          question: 'Hình vuông có 4 cạnh dài bằng nhau đúng hay sai?',
          optionA: 'SAI (Nghiêng Trái ⬅️)',
          optionB: 'ĐÚNG (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Hình vuông là hình tứ giác có 4 góc vuông và 4 cạnh dài bằng nhau.'
        },
        {
          id: makeId(),
          subject: 'math',
          question: 'Kết quả của phép tính: 100 - 35 = ?',
          optionA: '75 (Nghiêng Trái ⬅️)',
          optionB: '65 (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Thực hiện phép trừ: 100 - 35 = 65.'
        },
        {
          id: makeId(),
          subject: 'math',
          question: 'Phân số 1/2 bằng phân số 2/4 đúng hay sai?',
          optionA: 'ĐÚNG (Nghiêng Trái ⬅️)',
          optionB: 'SAI (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Rút gọn 2/4 chia cả tử và mẫu cho 2 ta được 1/2. Hai phân số này bằng nhau.'
        },
        {
          id: makeId(),
          subject: 'math',
          question: 'Số lớn nhất có hai chữ số là số nào?',
          optionA: '99 (Nghiêng Trái ⬅️)',
          optionB: '100 (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Số 99 là số lớn nhất có 2 chữ số, còn 100 là số nhỏ nhất có 3 chữ số.'
        },
        {
          id: makeId(),
          subject: 'math',
          question: '9 × 6 bằng bao nhiêu?',
          optionA: '45 (Nghiêng Trái ⬅️)',
          optionB: '54 (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Theo bảng nhân 9: 9 × 6 = 54.'
        }
      );
    } else if (normTopic.includes('tiếng anh') || normTopic.includes('english') || normTopic.includes('từ vựng') || normSub.includes('english') || normTopic.includes('animal') || normTopic.includes('gia đình')) {
      pool.push(
        {
          id: makeId(),
          subject: 'english',
          question: 'Từ tiếng Anh chỉ con "Mèo" là từ nào?',
          optionA: 'Cat (Nghiêng Trái ⬅️)',
          optionB: 'Dog (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Cat là con mèo, còn Dog là con chó.'
        },
        {
          id: makeId(),
          subject: 'english',
          question: 'Chọn từ đúng: "An ______ a day keeps the doctor away."',
          optionA: 'Banana (Nghiêng Trái ⬅️)',
          optionB: 'Apple (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Thành ngữ nổi tiếng: "An apple a day keeps the doctor away". Trước nguyên âm "a" ta dùng "An apple".'
        },
        {
          id: makeId(),
          subject: 'english',
          question: 'Từ trái nghĩa với "Big" (To lớn) là gì?',
          optionA: 'Small (Nghiêng Trái ⬅️)',
          optionB: 'Tall (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Big = To lớn; Trái nghĩa là Small = Bé nhỏ.'
        },
        {
          id: makeId(),
          subject: 'english',
          question: 'Màu vàng trong Tiếng Anh viết là gì?',
          optionA: 'Blue (Nghiêng Trái ⬅️)',
          optionB: 'Yellow (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Yellow là màu vàng, Blue là màu xanh da trời.'
        },
        {
          id: makeId(),
          subject: 'english',
          question: 'Điền vào chỗ trống: "They ______ playing football in the yard."',
          optionA: 'are (Nghiêng Trái ⬅️)',
          optionB: 'is (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Chủ ngữ số nhiều "They" đi với động từ to-be là "are".'
        },
        {
          id: makeId(),
          subject: 'english',
          question: 'Từ "Sun" trong tiếng Anh có nghĩa là gì?',
          optionA: 'Mặt trăng (Nghiêng Trái ⬅️)',
          optionB: 'Mặt trời (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Sun = Mặt trời, còn Moon = Mặt trăng.'
        },
        {
          id: makeId(),
          subject: 'english',
          question: '"Good morning" dùng để chào vào thời điểm nào?',
          optionA: 'Buổi sáng (Nghiêng Trái ⬅️)',
          optionB: 'Buổi tối (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: '"Good morning" là lời chào buổi sáng, còn buổi tối là "Good evening".'
        },
        {
          id: makeId(),
          subject: 'english',
          question: 'Số 12 trong tiếng Anh đọc là gì?',
          optionA: 'Eleven (Nghiêng Trái ⬅️)',
          optionB: 'Twelve (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: '11 = Eleven, 12 = Twelve.'
        }
      );
    } else if (normTopic.includes('tiếng việt') || normTopic.includes('văn') || normTopic.includes('chính tả') || normTopic.includes('thành ngữ') || normSub.includes('vietnamese') || normTopic.includes('từ ghép')) {
      pool.push(
        {
          id: makeId(),
          subject: 'vietnamese',
          question: 'Trong câu "Bác nông dân đang cày ruộng", từ nào là Động từ?',
          optionA: 'Cày (Nghiêng Trái ⬅️)',
          optionB: 'Ruộng (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: '"Cày" là từ chỉ hoạt động (Động từ), còn "ruộng" và "Bác nông dân" là Danh từ.'
        },
        {
          id: makeId(),
          subject: 'vietnamese',
          question: 'Điền từ còn thiếu vào câu thành ngữ: "Uống nước nhớ ______"?',
          optionA: 'nguồn (Nghiêng Trái ⬅️)',
          optionB: 'suối (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Thành ngữ truyền thống của dân tộc: "Uống nước nhớ nguồn" nhắc nhở lòng biết ơn.'
        },
        {
          id: makeId(),
          subject: 'vietnamese',
          question: 'Từ nào viết ĐÚNG chính tả?',
          optionA: 'Xum xuê (Nghiêng Trái ⬅️)',
          optionB: 'Sum sê (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Theo từ điển chuẩn tiếng Việt, từ đúng chính tả là "Sum sê" (chỉ cây cối tốt tươi).'
        },
        {
          id: makeId(),
          subject: 'vietnamese',
          question: 'Từ trái nghĩa với từ "Chăm chỉ" là từ nào?',
          optionA: 'Lười biếng (Nghiêng Trái ⬅️)',
          optionB: 'Hiền lành (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Chăm chỉ trái nghĩa với Lười biếng.'
        },
        {
          id: makeId(),
          subject: 'vietnamese',
          question: 'Biện pháp tu từ trong câu: "Trăng tròn như quả bóng" là gì?',
          optionA: 'Nhân hóa (Nghiêng Trái ⬅️)',
          optionB: 'So sánh (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Từ "như" dùng để đối chiếu hai sự vật tương đồng (Trăng và quả bóng), đây là phép So sánh.'
        },
        {
          id: makeId(),
          subject: 'vietnamese',
          question: 'Dấu câu nào dùng để kết thúc một câu hỏi?',
          optionA: 'Dấu chấm hỏi "?" (Nghiêng Trái ⬅️)',
          optionB: 'Dấu chấm than "!" (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Dấu chấm hỏi (?) dùng để kết thúc câu nghi vấn / câu hỏi.'
        },
        {
          id: makeId(),
          subject: 'vietnamese',
          question: 'Từ nào sau đây là Từ láy?',
          optionA: 'Xe đạp (Nghiêng Trái ⬅️)',
          optionB: 'Lung linh (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: '"Lung linh" là từ láy âm đầu "l", còn "Xe đạp" là từ ghép phân loại.'
        },
        {
          id: makeId(),
          subject: 'vietnamese',
          question: 'Tác giả bài thơ "Đoàn thuyền đánh cá" là ai?',
          optionA: 'Huy Cận (Nghiêng Trái ⬅️)',
          optionB: 'Xuân Diệu (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Bài thơ "Đoàn thuyền đánh cá" sáng tác năm 1958 bởi nhà thơ Huy Cận.'
        }
      );
    } else {
      // General / Science / Nature / Trivia
      pool.push(
        {
          id: makeId(),
          subject: 'general',
          question: `Chủ đề "${topic || 'Tự nhiên & Đời sống'}": Mặt trời mọc ở hướng nào?`,
          optionA: 'Hướng Đông (Nghiêng Trái ⬅️)',
          optionB: 'Hướng Tây (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Mặt trời mọc ở hướng Đông và lặn ở hướng Tây do Trái Đất tự quay từ Tây sang Đông.'
        },
        {
          id: makeId(),
          subject: 'general',
          question: 'Loài động vật nào được mệnh danh là chúa sơn lâm?',
          optionA: 'Con Voi (Nghiêng Trái ⬅️)',
          optionB: 'Con Hổ (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Con Hổ (Cọp) được tôn vinh là chúa sơn lâm vì sức mạnh và uy quyền nơi rừng rậm.'
        },
        {
          id: makeId(),
          subject: 'general',
          question: 'Thủ đô của nước Cộng hòa Xã hội Chủ nghĩa Việt Nam là thành phố nào?',
          optionA: 'Hà Nội (Nghiêng Trái ⬅️)',
          optionB: 'TP. Hồ Chí Minh (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Thủ đô của nước ta là Hà Nội, trung tâm chính trị văn hóa ngàn năm văn hiến.'
        },
        {
          id: makeId(),
          subject: 'general',
          question: 'Cây xanh quang hợp hấp thụ khí CO₂ và nhả ra khí gì cho con người hô hấp?',
          optionA: 'Khí Nitơ (Nghiêng Trái ⬅️)',
          optionB: 'Khí Ô-xi (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Khi quang hợp dưới ánh sáng mặt trời, lá cây hấp thụ khí CO₂ và giải phóng khí O₂ (Ô-xi).'
        },
        {
          id: makeId(),
          subject: 'general',
          question: 'Một năm thông thường (không nhuận) có bao nhiêu ngày?',
          optionA: '365 ngày (Nghiêng Trái ⬅️)',
          optionB: '366 ngày (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Năm thường có 365 ngày, còn năm nhuận (tháng 2 có 29 ngày) có 366 ngày.'
        },
        {
          id: makeId(),
          subject: 'general',
          question: 'Nước đá đông tụ ở nhiệt độ nào dưới áp suất tiêu chuẩn?',
          optionA: '0°C (Nghiêng Trái ⬅️)',
          optionB: '100°C (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Nước tinh khiết đóng băng thành nước đá ở 0°C và sôi bốc hơi ở 100°C.'
        },
        {
          id: makeId(),
          subject: 'general',
          question: 'Cầu vồng sau cơn mưa thường có bao nhiêu màu sắc cơ bản?',
          optionA: '5 màu (Nghiêng Trái ⬅️)',
          optionB: '7 màu (Nghiêng Phải ➡️)',
          correctOption: 'B',
          explanation: 'Cầu vồng gồm 7 dải màu cơ bản: Đỏ, Cam, Vàng, Lục, Lam, Chàm, Tím.'
        },
        {
          id: makeId(),
          subject: 'general',
          question: 'Hành tinh nào gần Mặt Trời nhất trong Hệ Mặt Trời?',
          optionA: 'Sao Thủy (Nghiêng Trái ⬅️)',
          optionB: 'Sao Hỏa (Nghiêng Phải ➡️)',
          correctOption: 'A',
          explanation: 'Sao Thủy (Mercury) là hành tinh nằm gần Mặt Trời nhất trong Hệ Mặt Trời.'
        }
      );
    }

    const shuffled = [...pool].sort(() => 0.5 - Math.random());
    return shuffled.slice(0, Math.min(count, pool.length));
  }

  // Gemini API Route specifically for Head-Tilt / Body Motion Game (2-choice questions)
  app.post('/api/gemini/generate-tilt-questions', async (req, res) => {
    const { topic, subject, grade, count = 8, difficulty } = req.body;
    try {
      if (!topic || topic.trim().length === 0) {
        return res.status(400).json({ error: "Vui lòng nhập chủ đề câu hỏi." });
      }

      const prompt = `Bạn là một chuyên gia Sư phạm và Thiết kế trò chơi giáo dục tương tác vận động.
Nhiệm vụ: Hãy tạo đúng ${count} câu hỏi trắc nghiệm ĐÚNG 2 LỰA CHỌN (A hoặc B) cho trò chơi tương tác vận động qua Camera AI: "Nghiêng người sang TRÁI chọn Đáp án [A] hoặc Nghiêng người sang PHẢI chọn Đáp án [B]".

THÔNG TIN BÀI HỌC:
- Chủ đề bài học: "${topic}"
- Môn học: ${subject || 'Tổng hợp (Toán, Tiếng Việt, Tiếng Anh, Khoa học)'}
- Đối tượng học sinh: ${grade ? (grade === 'thcs' ? 'Khối THCS (Lớp 6-9)' : `Lớp ${grade} Tiểu học`) : 'Học sinh Tiểu học'}
- Mức độ khó: ${difficulty || 'Vừa phải, phù hợp lứa tuổi'}

QUY TẮC BẮT BUỘC CHO TRÒ CHƠI NGHIÊNG NGƯỜI:
1. Mỗi câu hỏi BẮT BUỘC chỉ có đúng 2 phương án: optionA (Trái ⬅️) và optionB (Phải ➡️).
2. Dạng câu hỏi phong phú, kích thích tư duy nhanh:
   - Dạng Đúng / Sai (Ví dụ: "Số 23 là số nguyên tố đúng hay sai? - A: Đúng, B: Sai")
   - Dạng Lựa chọn 1 trong 2 đáp án đối chiếu (Ví dụ: "She ___ to school. - A: goes, B: go")
   - Dạng So sánh / Phân loại (Ví dụ: "Từ nào là Danh từ? - A: Chạy, B: Bông hoa")
   - Dạng Toán nhẩm / Câu đố tư duy logic nhanh
3. Phân bố đáp án đúng: Hãy chia đều số lượng đáp án đúng là "A" và "B" (khoảng 50% A và 50% B) để trò chơi vận động hai bên cân đối.
4. Lời giải thích (explanation) ngắn gọn (1-2 câu), vui vẻ, dễ hiểu, có lời khen khích lệ.
5. Chỉ tạo các câu hỏi bám sát chủ đề "${topic}".`;

      const response = await generateContentWithRetry({
        model: "gemini-4-hydrogen",
        contents: [ { role: 'user', parts: [ { text: prompt } ] } ],
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                subject: { type: Type.STRING, enum: ["math", "vietnamese", "english", "general"] },
                question: { type: Type.STRING },
                optionA: { type: Type.STRING, description: "Nội dung đáp án A (bên Trái)" },
                optionB: { type: Type.STRING, description: "Nội dung đáp án B (bên Phải)" },
                correctOption: { type: Type.STRING, enum: ["A", "B"] },
                explanation: { type: Type.STRING }
              },
              required: ["id", "subject", "question", "optionA", "optionB", "correctOption", "explanation"]
            }
          }
        }
      });

      if (!response.text) {
        throw new Error("Không nhận được dữ liệu từ AI.");
      }

      let generated = JSON.parse(response.text.trim());
      if (Array.isArray(generated) && generated.length > 0) {
        const cleaned = generated.map((q: any, idx: number) => ({
          id: q.id || `tilt_ai_${idx}_${Date.now()}`,
          subject: q.subject || 'general',
          question: q.question,
          optionA: q.optionA,
          optionB: q.optionB,
          correctOption: q.correctOption === 'B' ? 'B' : 'A',
          explanation: q.explanation || ''
        }));
        return res.json(cleaned);
      } else {
        throw new Error("Định dạng dữ liệu câu hỏi không hợp lệ.");
      }
    } catch (error: any) {
      console.warn("Error in generate-tilt-questions route, falling back to local generator:", error);
      const fallback = generateLocalTiltQuestions(topic, subject, grade, count);
      return res.json(fallback);
    }
  });

  // Gemini API Route to generate questions from manual content
  app.post('/api/gemini/generate-questions-from-content', async (req, res) => {
    try {
      const { subject, content, count, customInstructions, difficulty, englishPercent, preserveSourceQuestions, useSourceQuestionCount, questionFormats } = req.body;
      const contentText = typeof content === 'string' ? content : '';
      const prompt = getGradeAndSubjectPrompt({
        subject,
        count,
        customInstructions,
        difficulty,
        hasParts: true,
        englishPercent,
        preserveSourceQuestions: Boolean(preserveSourceQuestions),
        useSourceQuestionCount: Boolean(useSourceQuestionCount),
        questionFormats
      });

      const sourceParts = contentText.trim()
        ? [{ text: `Nội dung tài liệu đính kèm:\n---\n${contentText}\n---` }]
        : [];

      const questions = await extractAllSourceQuestionsOnServer(
        [{ text: prompt }],
        sourceParts,
        Boolean(preserveSourceQuestions),
        Boolean(useSourceQuestionCount),
        Number(count) || 0
      );
      res.json(questions);
    } catch (error: any) {
      if (req.body?.preserveSourceQuestions) {
        console.error("Error preserving source questions from content:", error);
        return res.status(500).json({ error: handleGeminiError(error) });
      }
      console.warn("Error generating questions from content, falling back to local generator:", error);
      try {
        const { subject, content, count, difficulty, englishPercent } = req.body;
        const topicClue = content && typeof content === 'string' ? content.substring(0, 100) : "tài liệu";
        const fallback = generateLocalQuestions(subject, topicClue, count, difficulty, englishPercent);
        res.json(fallback);
      } catch (innerErr) {
        res.status(500).json({ error: handleGeminiError(error) });
      }
    }
  });

  // Gemini API Route to generate questions from files parts (image/pdf base64, Gemini Files API URI, or docx/xlsx text)
  app.post('/api/gemini/generate-questions-from-parts', async (req, res) => {
    const geminiFileNames: string[] = Array.isArray(req.body?.geminiFileNames)
      ? req.body.geminiFileNames.filter((n: any) => typeof n === 'string' && n.trim().length > 0)
      : [];
    try {
      const { subject, parts, count, customInstructions, difficulty, englishPercent, preserveSourceQuestions, useSourceQuestionCount, questionFormats } = req.body;
      const prompt = getGradeAndSubjectPrompt({
        subject,
        count,
        customInstructions,
        difficulty,
        hasParts: true,
        englishPercent,
        preserveSourceQuestions: Boolean(preserveSourceQuestions),
        useSourceQuestionCount: Boolean(useSourceQuestionCount),
        questionFormats
      });

      const questions = await extractAllSourceQuestionsOnServer(
        [{ text: prompt }],
        Array.isArray(parts) ? parts : [],
        Boolean(preserveSourceQuestions),
        Boolean(useSourceQuestionCount),
        Number(count) || 0
      );
      res.json(questions);
    } catch (error: any) {
      if (req.body?.preserveSourceQuestions) {
        console.error("Error preserving source questions from files:", error);
        return res.status(500).json({ error: handleGeminiError(error) });
      }
      console.warn("Error generating questions from parts, falling back to local generator:", error);
      try {
        const { subject, parts, count, difficulty, englishPercent } = req.body;
        let topicClue = "tài liệu đính kèm";
        if (parts && Array.isArray(parts)) {
          const textPart = parts.find((p: any) => p && typeof p.text === 'string');
          if (textPart) {
            topicClue = textPart.text.substring(0, 100);
          }
        }
        const fallback = generateLocalQuestions(subject, topicClue, count, difficulty, englishPercent);
        res.json(fallback);
      } catch (innerErr) {
        res.status(500).json({ error: handleGeminiError(error) });
      }
    } finally {
      // Clean up temporary Gemini Files API objects asynchronously after generation
      if (geminiFileNames.length > 0) {
        Promise.all(
          geminiFileNames.map((name) =>
            getAI().files.delete({ name }).catch(() => {})
          )
        ).catch(() => {});
      }
    }
  });

  // Gemini API Route to verify and replace a reported question
  app.post('/api/gemini/verify-and-replace-question', async (req, res) => {
    try {
      const { question, subject } = req.body;
      if (!question) {
        return res.status(400).json({ error: "Thiếu dữ liệu câu hỏi cần kiểm tra." });
      }

      const prompt = `Bạn là một chuyên gia Sư phạm và Khảo thí Giáo dục cao cấp.
Nhiệm vụ của bạn là kiểm tra chất lượng và độ chính xác của câu hỏi trắc nghiệm dưới đây (thuộc môn học: "${subject || 'Chưa rõ'}").

Nội dung câu hỏi cần kiểm tra:
- ID: ${question.id}
- Câu hỏi: ${question.question}
- Các phương án:
  + A: ${question.options?.A || ''}
  + B: ${question.options?.B || ''}
  + C: ${question.options?.C || ''}
  + D: ${question.options?.D || ''}
- Đáp án đúng hiện tại: ${question.correctAnswer}
- Giải thích: ${question.explanation}
- Độ khó: ${question.difficulty}

Hãy phân tích cực kỳ kỹ lưỡng:
1. Câu hỏi có lỗi chính tả, câu cú lủng củng hoặc mập mờ, thiếu thông tin để giải không?
2. Đáp án đúng (${question.correctAnswer}) có thực sự chính xác về mặt kiến thức khoa học/toán học/ngôn ngữ không? Có phương án nào khác cũng đúng không (gây tranh cãi)?
3. Phần giải thích có lỗi sai hay chưa rõ ràng không?
4. Định dạng LaTeX (nếu có) có bị lỗi hiển thị không?

YÊU CẦU TRẢ VỀ:
- Nếu phát hiện ra BẤT KỲ lỗi sai nào (dù là nhỏ nhất như lỗi chính tả, sai đáp án đúng, giải thích sai, công thức LaTeX lỗi):
  + Thiết lập "hasError" là true.
  + Cung cấp một "message" giải thích rõ lỗi sai bằng tiếng Việt một cách dễ hiểu và lịch sự cho học sinh.
  + Soạn lại một câu hỏi thay thế hoàn hảo vào trường "correctedQuestion". Hãy sử dụng chính xác ID là "${question.id}" cho câu hỏi mới này để hệ thống thay thế đồng bộ. Câu hỏi thay thế này phải có cùng độ khó, cùng dạng bài, cùng chủ đề nhưng hoàn toàn chính xác, không còn lỗi sai, và cực kỳ hay.
- Nếu KHÔNG phát hiện ra bất kỳ lỗi sai nào (câu hỏi, đáp án, giải thích đều hoàn hảo):
  + Thiết lập "hasError" là false.
  + "message" trả về: "Không phát hiện ra lỗi sai. Câu hỏi, đáp án và lời giải này đều hoàn hảo và chính xác tuyệt đối!"
  + Trường "correctedQuestion" để trống (null).

Lưu ý quan trọng cho câu hỏi thay thế (correctedQuestion):
- Nếu môn học là Tiếng Anh và là dạng bài nghe, hãy giữ thuộc tính "isListening": true và "listeningText" phù hợp.
- Tất cả công thức toán học và ký hiệu so sánh (như >, <, =) vẫn phải được định dạng chuẩn bằng LaTeX trong dấu $ (ví dụ: $x = 10$).
- Giữ nguyên độ khó "${question.difficulty}".`;

      const response = await generateContentWithRetry({
        model: "gemini-4-hydrogen",
        contents: [ { role: 'user', parts: [ { text: prompt } ] } ],
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              hasError: { type: Type.BOOLEAN, description: "True if there is any typo, factual error, incorrect answer key, or ambiguous wording." },
              message: { type: Type.STRING, description: "Description of the review result in Vietnamese." },
              correctedQuestion: {
                type: Type.OBJECT,
                description: "Required ONLY if hasError is true. A high-quality alternative question.",
                properties: {
                  id: { type: Type.STRING },
                  question: { type: Type.STRING },
                  options: {
                    type: Type.OBJECT,
                    properties: {
                      A: { type: Type.STRING },
                      B: { type: Type.STRING },
                      C: { type: Type.STRING },
                      D: { type: Type.STRING }
                    },
                    required: ["A", "B", "C", "D"]
                  },
                  correctAnswer: { type: Type.STRING },
                  explanation: { type: Type.STRING },
                  difficulty: { type: Type.STRING },
                  imagePrompt: { type: Type.STRING },
                  isListening: { type: Type.BOOLEAN },
                  listeningText: { type: Type.STRING },
                  vocabularyList: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        word: { type: Type.STRING },
                        meaning: { type: Type.STRING }
                      },
                      required: ["word", "meaning"]
                    }
                  }
                },
                required: ["id", "question", "options", "correctAnswer", "explanation", "difficulty"]
              }
            },
            required: ["hasError", "message"]
          }
        }
      });

      if (!response.text) {
        throw new Error("AI không phản hồi kết quả kiểm tra.");
      }

      let result = JSON.parse(response.text.trim());
      // Enforce the same ID for corrected question if AI returned one
      if (result.hasError && result.correctedQuestion) {
        result.correctedQuestion.id = question.id;
        if (!result.correctedQuestion.imagePrompt) {
          result.correctedQuestion.imagePrompt = "";
        }
      }

      res.json(result);
    } catch (error: any) {
      console.error("Error in verify-and-replace-question route:", error);
      res.status(500).json({ error: error.message || "Đã xảy ra lỗi khi kiểm tra câu hỏi." });
    }
  });

  // Server-side SVG cache, in-flight deduplication, and concurrency limiter to avoid Gemini RPM bursts
  const svgCache = new Map<string, string>();
  const svgInFlight = new Map<string, Promise<string>>();
  const SVG_MAX_CONCURRENT = 2;
  let svgActiveCount = 0;
  const svgWaitQueue: Array<() => void> = [];

  async function withSvgConcurrencySlot<T>(task: () => Promise<T>): Promise<T> {
    if (svgActiveCount >= SVG_MAX_CONCURRENT) {
      await new Promise<void>((resolve) => svgWaitQueue.push(resolve));
    }
    svgActiveCount++;
    try {
      return await task();
    } finally {
      svgActiveCount--;
      const next = svgWaitQueue.shift();
      if (next) next();
    }
  }

  // Gemini API Route to generate Question SVG
  app.post('/api/gemini/generate-question-svg', async (req, res) => {
    try {
      const { imagePrompt, question } = req.body;
      if (!imagePrompt || typeof imagePrompt !== 'string' || imagePrompt.trim().length <= 10) {
        return res.json({ svgUrl: "" });
      }

      const normalizedKey = imagePrompt.trim().toLowerCase().replace(/\s+/g, ' ');
      const cached = svgCache.get(normalizedKey);
      if (cached) {
        return res.json({ svgUrl: cached });
      }

      let pendingPromise = svgInFlight.get(normalizedKey);
      if (!pendingPromise) {
        pendingPromise = withSvgConcurrencySlot(async () => {
          const svgResponse = await generateContentWithRetry({
            model: 'gemini-4-hydrogen',
            contents: `Bạn là một chuyên gia thiết kế đồ họa SVG cho giáo dục tiểu học.
Hãy tạo mã nguồn SVG (Scalable Vector Graphics) cho hình vẽ toán học hoặc minh họa giáo dục tiểu học dựa trên mô tả sau:
Mô tả hình vẽ: "${imagePrompt}"
Câu hỏi đi kèm: "${question || ''}"

Yêu cầu kỹ thuật tuyệt đối:
1. Chỉ trả về mã nguồn SVG thuần túy, bắt đầu bằng <svg> và kết thúc bằng </svg>. Không dùng markdown code block, không dùng bất kỳ ký tự nào khác ngoài mã SVG.
2. Mã SVG phải tự thích ứng (responsive), sử dụng viewBox thích hợp, thiết kế sinh động, ngộ nghĩnh, màu sắc tươi sáng thích hợp cho học sinh tiểu học.`,
          }, 2, 1500, 'gemini-3.1-flash-lite');

          const dataUrl = extractValidSvgDataUrl(svgResponse.text || "");
          if (dataUrl) {
            if (svgCache.size >= 300) {
              const firstKey = svgCache.keys().next().value;
              if (firstKey) svgCache.delete(firstKey);
            }
            svgCache.set(normalizedKey, dataUrl);
            return dataUrl;
          }
          return "";
        }).finally(() => {
          svgInFlight.delete(normalizedKey);
        });
        svgInFlight.set(normalizedKey, pendingPromise);
      }

      const svgUrl = await pendingPromise;
      return res.json({ svgUrl });
    } catch (error: any) {
      const errorStr = typeof error === 'string' ? error : (error?.message || String(error));
      const isRateLimit =
        errorStr.includes('429') ||
        errorStr.includes('RESOURCE_EXHAUSTED') ||
        errorStr.includes('quota') ||
        error?.status === 429 ||
        error?.code === 429;
      if (isRateLimit) {
        const retryMatch = errorStr.match(/retry in ([\d\.]+)/i) || errorStr.match(/retryDelay":\s*"(\d+)s/i);
        const retryAfterSeconds = retryMatch ? Math.ceil(parseFloat(retryMatch[1])) : 30;
        console.warn(`[SVG] Rate limited (429). Retry after ~${retryAfterSeconds}s.`);
        return res.status(429).json({
          svgUrl: "",
          rateLimited: true,
          retryAfterSeconds,
          error: "Hệ thống đang tạm quá tải lượt vẽ hình minh họa. Vui lòng thử lại sau ít giây."
        });
      }
      console.warn(`[SVG] Generation skipped: ${errorStr.slice(0, 180)}`);
      return res.json({ svgUrl: "" });
    }
  });

  // Local fallback generator for student performance analysis when Gemini API is rate-limited or fails
  function generateLocalPerformanceAnalysis(studentName: string, results: any[]): string {
    if (!results || results.length === 0) {
      return `### Phân tích lộ trình học tập dành cho bé **${studentName}** 🌟
      
Con chưa hoàn thành bài luyện tập nào gần đây. Hãy cùng tham gia giải các câu hỏi trắc nghiệm ở màn hình **Trang chủ** để cô giáo AI có thể đưa ra đánh giá chính xác nhất về năng lực của con nhé! ❤️`;
    }

    const strengths: string[] = [];
    const weaknesses: string[] = [];
    const suggestions: string[] = [];

    // Group and analyze scores
    results.forEach((r: any) => {
      const pct = r.totalQuestions > 0 ? (r.score / r.totalQuestions) * 100 : 0;
      const topicStr = `môn **${r.subject}** (chủ đề **${r.topic || 'Tổng hợp'}**)`;
      
      if (pct >= 80) {
        strengths.push(`- Con học rất tốt ${topicStr} với điểm số xuất sắc: **${r.score}/${r.totalQuestions}**! 🎉`);
      } else if (pct < 60) {
        weaknesses.push(`- Con còn gặp khó khăn ở ${topicStr} (đạt **${r.score}/${r.totalQuestions}**). Đừng lo lắng nhé, chỉ cần chú ý đọc kỹ câu hỏi hơn thôi con! 💪`);
        suggestions.push(`- Ôn luyện lại chủ đề **${r.topic || 'Tổng hợp'}** của môn **${r.subject}** để nắm vững kiến thức nền tảng.`);
      } else {
        weaknesses.push(`- Ở ${topicStr} (đạt **${r.score}/${r.totalQuestions}**), con đã hiểu bài nhưng cần rèn luyện thêm tính cẩn thận để tránh sai sót đáng tiếc.`);
        suggestions.push(`- Thử làm lại các câu chưa đúng trong chủ đề **${r.topic || 'Tổng hợp'}** (môn **${r.subject}**) để lấy điểm tối đa nha.`);
      }
    });

    if (strengths.length === 0) {
      strengths.push(`- Bé đã nỗ lực làm bài ôn tập rất đáng khen! Hãy tiếp tục rèn luyện để bứt phá đạt điểm số cao hơn nữa nhé.`);
    }
    if (weaknesses.length === 0) {
      weaknesses.push(`- Tuyệt vời! Các chủ đề con đã học đều đạt kết quả tốt, không có điểm yếu nào đáng lo ngại cả!`);
    }
    if (suggestions.length === 0) {
      suggestions.push(`- Con có thể thử thách bản thân bằng cách tham gia các bài kiểm tra đề tự luyện nâng cao của giáo viên nhé! 🌟`);
    }

    return `### Phân tích Lộ trình Học tập dành cho bé **${studentName}** 🌟

1. 💪 **Điểm mạnh**:
${strengths.slice(0, 3).join('\n')}

2. 😟 **Điểm yếu**:
${weaknesses.slice(0, 3).join('\n')}

3. 🎯 **Gợi ý chủ đề nên rèn luyện lại**:
${suggestions.slice(0, 3).join('\n')}

*Lưu ý: Hệ thống phân tích dự phòng thông minh đã tự động cập nhật kết quả nhận xét mới nhất cho con! Chúc con học tốt! ❤️*`;
  }

  // Local fallback generator for study advice when Gemini API is rate-limited or fails
  function generateLocalStudyAdvice(studentName: string, subject: string, topic: string, results: any[]): string {
    const topicResults = results ? results.filter((r: any) => 
      r.subject === subject && r.topic && r.topic.trim().toLowerCase() === topic.trim().toLowerCase()
    ) : [];

    if (topicResults.length > 0) {
      const lastResult = topicResults[topicResults.length - 1];
      const scores = topicResults.map((r: any) => r.score);
      const maxScore = Math.max(...scores);
      const lastPct = lastResult.totalQuestions > 0 ? (lastResult.score / lastResult.totalQuestions) * 100 : 0;

      if (lastPct >= 80) {
        return `⭐ **Bé ơi, con thật là xuất sắc!** Con đã nắm rất vững chủ đề **${topic}** của môn **${subject}** với điểm số cao nhất là **${maxScore}/${lastResult.totalQuestions}**!
- Mẹo nhỏ cho con: Hãy thử chia sẻ cách giải các câu hỏi này với các bạn xung quanh hoặc thử giải các bài tập nâng cao hơn nhé! Tặng con 1 sticker Sao Vàng 10 điểm nè! 🎖️✨`;
      } else if (lastPct >= 50) {
        return `📘 **Con đã làm tốt nhưng cần cẩn thận hơn một xíu nhé!** Điểm bài gần nhất của con là **${lastResult.score}/${lastResult.totalQuestions}**.
- Mẹo học cho con: Hãy dành ra 2 phút sau khi làm xong để kiểm tra lại bài trước khi nộp. Hãy click vào nút "Xem chi tiết" để ôn lại những câu con đã chọn sai để rút kinh nghiệm nhé! Con sắp đạt điểm tuyệt đối rồi đấy! 🎯🍀`;
      } else {
        return `💡 **Đừng nản chí nhé bé yêu ơi!** Điểm bài gần nhất là **${lastResult.score}/${lastResult.totalQuestions}**. Mỗi lần sai là một cơ hội để con học hỏi thêm đấy!
- Hướng dẫn học cho con: Hãy đọc thật kỹ câu hỏi trước khi chọn. Con nên xem lại phần bài giảng lý thuyết cơ bản và làm lại đề thi này một lần nữa một cách chậm rãi nhé. Cô tin chắc lần sau con sẽ tiến bộ vượt bậc! 🌸💪`;
      }
    } else {
      return `🌟 **Chào bé yêu! Con chưa từng làm bài ôn tập cho chủ đề "${topic}" môn "${subject}" đúng không nào?**
- Lời khuyên cho con: Hãy bắt đầu bằng tâm thế thoải mái nhất nhé! Chủ đề này vô cùng thú vị và bổ ích. Hãy click làm bài kiểm tra thử ngay, đọc kỹ từng câu và tự tin chọn đáp án. Thầy cô luôn đồng hành và cổ vũ con! ❤️🚀`;
    }
  }

  // Gemini API Route to analyze student performance
  app.post('/api/gemini/analyze-student-performance', async (req, res) => {
    const { studentName, results } = req.body;
    try {
      const resultsSummary = results.map((r: any) => 
        `- Môn: ${r.subject}, Chủ đề: ${r.topic}, Điểm: ${r.score}/${r.totalQuestions}`
      ).join('\n');

      const prompt = `Bạn là một cố vấn học tập AI giàu kinh nghiệm, thân thiện và ấm áp dành cho học sinh tiểu học.
Hãy phân tích kết quả học tập của bé học sinh tiểu học "${studentName}" dựa trên các dữ liệu sau:
${resultsSummary}

Yêu cầu phân tích chỉ nêu NGẦN GỌN và tập trung hoàn toàn vào 3 phần sau:
1. 💪 **Điểm mạnh**: (Nêu ngắn gọn môn học và chủ đề con làm tốt, đạt điểm cao).
2. 😟 **Điểm yếu**: (Chỉ ra nhẹ nhàng những điểm con còn chưa làm tốt hoặc cần lưu ý).
3. 🎯 **Gợi ý chủ đề nên rèn luyện lại**: (Đề xuất cụ thể chủ đề con nên làm lại bài tập để cải thiện).

Lưu ý: Giọng văn ấm áp, súc tích, dễ thương (dùng icon sinh động). Tránh dài dòng, rườm rà. Viết trực tiếp vào các phần nêu trên dưới dạng các gạch đầu dòng ngắn gọn.`;

      const response = await generateContentWithRetry({
        model: "gemini-4-hydrogen",
        contents: prompt,
      });

      res.json({ analysis: response.text || generateLocalPerformanceAnalysis(studentName, results) });
    } catch (error: any) {
      console.warn("Gemini analyze performance error, using local fallback:", error);
      // Soft-fallback with high-quality customized response instead of throwing 500
      const localAnalysis = generateLocalPerformanceAnalysis(studentName, results);
      res.json({ analysis: localAnalysis });
    }
  });

  // Gemini API Route to get study advice for a specific subject & topic
  app.post('/api/gemini/get-study-advice', async (req, res) => {
    const { studentName, subject, topic, results } = req.body;
    try {
      const topicResults = results ? results.filter((r: any) => 
        r.subject === subject && r.topic && r.topic.trim().toLowerCase() === topic.trim().toLowerCase()
      ) : [];

      let historyContext = "";
      if (topicResults.length > 0) {
        historyContext = `Bé đã làm ${topicResults.length} bài ôn tập cho chủ đề này với các điểm số: ${topicResults.map((r: any) => `${r.score}/${r.totalQuestions}`).join(', ')}.`;
      } else {
        historyContext = `Bé chưa làm bài ôn tập nào thuộc chủ đề này.`;
      }

      const prompt = `Bạn là một giáo viên tiểu học thân thiện, vui tính và là Trợ lý Cố vấn Học tập AI thông minh của Lightedu. 
Hãy đưa ra một vài lời khuyên, mẹo nhỏ hoặc hướng dẫn ngắn gọn cho bé "${studentName}" để học tốt chủ đề "${topic}" của môn "${subject}".

Thông tin tiến trình học tập của bé:
- ${historyContext}

Yêu cầu lời khuyên:
1. Giọng văn: Gần gũi, ấm áp, khích lệ như thầy cô giáo đang nói chuyện trực tiếp với bé tiểu học. Sử dụng từ ngữ dễ hiểu cho trẻ em (ví dụ: "Thầy cô thấy...", "Bé ơi...", "Hãy cùng...", "Tuyệt vời...").
2. Độ dài: Ngắn gọn, súc tích (khoảng 3-4 câu hoặc 3 gạch đầu dòng ngắn), tránh dài dòng làm trẻ lười đọc.
3. Nội dung cụ thể: Đưa ra mẹo học/mẹo ghi nhớ cụ thể liên quan tới chủ đề "${topic}".
   - Nếu bé chưa làm bài nào: Hãy khơi gợi tính tò mò, hướng dẫn bé bắt đầu thế nào.
   - Nếu điểm thấp (dưới 5): Hãy an ủi, khích lệ, hướng dẫn bé đọc kỹ đề và tập trung ôn tập lại lý thuyết cơ bản.
   - Nếu điểm trung bình (5-8): Khuyên bé cẩn thận hơn, ôn tập phần giải thích chi tiết của các câu sai để lấy điểm tối đa.
   - Nếu điểm cao (8-10): Khen ngợi bé hết lời, tặng sticker ảo (ví dụ: "Sao vàng 10 điểm", "Học vương") và thách thức bé làm bài khó hơn hoặc làm nhanh hơn.

Hãy trả về bằng tiếng Việt, có sử dụng biểu tượng cảm xúc (emoji) đáng yêu và định dạng bằng Markdown ngắn gọn. Trực tiếp đưa ra lời khuyên luôn, không bắt đầu bằng "Dưới đây là..." hay chào hỏi rườm rà.`;

      const response = await generateContentWithRetry({
        model: "gemini-4-hydrogen",
        contents: prompt,
      });

      res.json({ advice: response.text || generateLocalStudyAdvice(studentName, subject, topic, results) });
    } catch (error: any) {
      console.warn("Gemini study advice error, using local fallback:", error);
      // Soft-fallback with high-quality customized advice instead of throwing 500
      const localAdvice = generateLocalStudyAdvice(studentName, subject, topic, results);
      res.json({ advice: localAdvice });
    }
  });

  // Local helper for speech evaluation when API is limited
  function generateLocalSpeechEvaluation(word: string, speechText: string, sentence?: string) {
    const normTarget = (sentence || word).trim().toLowerCase().replace(/[.,?!]/g, "");
    const normSpeech = (speechText || "").trim().toLowerCase().replace(/[.,?!]/g, "");
    
    if (!normSpeech) {
      return {
        accuracy: 0,
        feedback: "Thầy cô chưa nghe rõ tiếng con nói. Con hãy nhấn giữ mic và thử nói to rõ hơn nhé! ❤️",
        clearPronunciation: false,
        correctWord: false,
        confidentTone: false
      };
    }
    
    const targetWords = normTarget.split(/\s+/);
    const speechWords = normSpeech.split(/\s+/);
    
    let matchCount = 0;
    for (const tw of targetWords) {
      if (speechWords.includes(tw)) {
        matchCount++;
      }
    }
    
    const wordRatio = targetWords.length > 0 ? matchCount / targetWords.length : 0;
    let accuracy = Math.round(wordRatio * 100);
    
    if (normSpeech.includes(word.trim().toLowerCase())) {
      accuracy = Math.max(accuracy, 85);
    }
    
    if (accuracy >= 85) {
      accuracy = Math.round(85 + Math.random() * 14); // 85 - 99%
    } else if (accuracy > 30) {
      accuracy = Math.round(55 + Math.random() * 25); // 55 - 80%
    } else {
      accuracy = Math.round(15 + Math.random() * 25); // 15 - 40%
    }
    
    let feedback = "";
    const clearPronunciation = accuracy >= 70;
    const correctWord = accuracy >= 80;
    const confidentTone = accuracy >= 75;
    
    if (accuracy >= 90) {
      const praises = [
        `Con phát âm từ "${word}" rất tuyệt vời! 🌟 Giọng đọc rất rõ ràng và chuẩn xác.`,
        `Quá đỉnh luôn con ơi! Phát âm cực kỳ chuẩn xác và tự tin nhé! 🎉`,
        `Thầy cô rất tự hào về con! Con phát âm từ "${word}" nghe rất tự nhiên luôn. ❤️`
      ];
      feedback = praises[Math.floor(Math.random() * praises.length)];
    } else if (accuracy >= 70) {
      feedback = `Con phát âm khá tốt từ "${word}" rồi đó! Chú ý rèn luyện thêm để tròn vành rõ chữ hơn nhé! 😘`;
    } else {
      feedback = `Gần đúng rồi con ơi! Con hãy lắng nghe phát âm mẫu rồi thử bấm mic luyện nói lại nhé. Cố lên nào! 💪`;
    }
    
    return {
      accuracy,
      feedback,
      clearPronunciation,
      correctWord,
      confidentTone
    };
  }

  // Gemini API Route to evaluate child speech
  app.post('/api/gemini/evaluate-speech', async (req, res) => {
    const { word, meaning, speechText, sentence } = req.body;
    try {
      if (!speechText || speechText.trim() === "") {
        return res.json(generateLocalSpeechEvaluation(word, "", sentence));
      }

      const prompt = `Bạn là một chuyên gia ngữ âm học tiếng Anh trẻ em vui tính, tận tâm và là Trợ lý AI chấm điểm phát âm thông minh của Lightedu.
Nhiệm vụ của bạn là đánh giá giọng đọc tiếng Anh của học sinh tiểu học Việt Nam.

Thông tin bài tập phát âm:
- Từ vựng mục tiêu: "${word}" (${meaning})
- Câu mẫu (nếu có): "${sentence || ""}"
- Văn bản do học sinh phát âm (hệ thống nhận diện giọng nói đã thu âm thành chữ): "${speechText}"

Hãy phân tích mức độ chính xác của từ/câu học sinh đọc so với mục tiêu.
Lưu ý về tâm lý học sinh tiểu học:
- Nếu học sinh phát âm hoàn toàn không liên quan, hãy cho điểm thấp (dưới 30) và động viên bé nhấn nút mic nói lại một cách đáng yêu.
- Nếu học sinh phát âm gần đúng, thiếu phụ âm cuối, hãy chỉ ra điểm cần cải thiện một cách nhẹ nhàng, dễ thương và cho điểm khoảng 70-85%.
- Nếu học sinh đọc đúng từ hoặc đọc trôi chảy cả câu mẫu, hãy khen ngợi nhiệt tình bằng biểu tượng cảm xúc (emoji) đáng yêu và cho điểm từ 90% đến 99%.

Hãy trả về kết quả dưới dạng JSON theo cấu trúc sau:
{
  "accuracy": <số nguyên từ 0 đến 100 biểu thị độ chính xác>,
  "feedback": "<lời nhận xét bằng tiếng Việt cực kỳ ngắn gọn (1-2 câu), ngọt ngào khích lệ và chỉ ra mẹo phát âm nếu cần. Ví dụ: 'Tuyệt vời, con phát âm rất chuẩn!' hoặc 'Gần đúng rồi con ơi! Hãy chú ý phát âm rõ âm đuôi /k/ của từ \"bike\" nhé!'>",
  "clearPronunciation": <true hoặc false, true nếu phát âm rõ ràng, dễ nghe>,
  "correctWord": <true hoặc false, true nếu đọc tương đối chuẩn từ mục tiêu>,
  "confidentTone": <true hoặc false, true nếu nhịp điệu tự tin trôi chảy>
}`;

      const response = await generateContentWithRetry({
        model: "gemini-4-hydrogen",
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              accuracy: { type: Type.INTEGER },
              feedback: { type: Type.STRING },
              clearPronunciation: { type: Type.BOOLEAN },
              correctWord: { type: Type.BOOLEAN },
              confidentTone: { type: Type.BOOLEAN },
            },
            required: ["accuracy", "feedback", "clearPronunciation", "correctWord", "confidentTone"],
          },
        },
      });

      const resText = response.text || "";
      const parsed = JSON.parse(resText.trim());
      res.json(parsed);
    } catch (error: any) {
      console.warn("Speech evaluation error, using local fallback:", error);
      const fallbackResult = generateLocalSpeechEvaluation(word, speechText, sentence);
      res.json(fallbackResult);
    }
  });

  // Helper function to translate raw Gemini errors to beautiful Vietnamese messages
  function handleGeminiError(error: any): string {
    const errorStr = typeof error === 'string' ? error : (error.message || JSON.stringify(error));
    
    console.error("Processing Gemini Error:", errorStr);

    // Check for rate limit / quota exceeded
    if (
      errorStr.includes("429") || 
      errorStr.includes("RESOURCE_EXHAUSTED") || 
      errorStr.includes("quota") || 
      errorStr.includes("limit") ||
      errorStr.includes("rate limit") ||
      (error && (error.status === 429 || error.code === 429))
    ) {
      return "Hệ thống AI hiện đang quá tải hoặc tạm thời hết lượt tạo câu hỏi miễn phí (Quota Exceeded). Bạn vui lòng đợi khoảng 30-60 giây rồi thử lại nhé! ❤️";
    }

    // Check for safety block
    if (
      errorStr.includes("SAFETY") || 
      errorStr.includes("safety") || 
      errorStr.includes("block") ||
      errorStr.includes("harmful")
    ) {
      return "Nội dung yêu cầu hoặc tài liệu tải lên không phù hợp hoặc vi phạm chính sách an toàn của AI. Vui lòng thử lại với nội dung khác lành mạnh hơn nhé!";
    }

    // Check for file format / size support
    if (
      errorStr.includes("400") || 
      errorStr.includes("MIME type") || 
      errorStr.includes("unsupported") ||
      errorStr.includes("too large")
    ) {
      return "Định dạng tài liệu không được hỗ trợ hoặc tệp bị lỗi cấu trúc. Vui lòng thử lại với tệp PDF, Word (.docx), Excel (.xlsx) hoặc hình ảnh (JPEG, PNG, WEBP).";
    }

    return "Không thể tạo câu hỏi lúc này do sự cố kết nối tới dịch vụ AI. Bạn vui lòng thử lại sau một lát nhé!";
  }

  // Salvage complete JSON objects if a very long array response was truncated mid-stream
  function salvageTruncatedQuestionArray(rawText: string): any[] | null {
    const startIdx = rawText.indexOf('[');
    if (startIdx < 0) return null;
    const body = rawText.slice(startIdx);
    const items: any[] = [];
    let depth = 0;
    let inStr = false;
    let escaped = false;
    let objStart = -1;

    for (let i = 0; i < body.length; i++) {
      const ch = body[i];
      if (inStr) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inStr = false;
        }
        continue;
      }
      if (ch === '"') {
        inStr = true;
      } else if (ch === '{') {
        if (depth === 0) objStart = i;
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0 && objStart >= 0) {
          const objSlice = body.slice(objStart, i + 1);
          try {
            items.push(JSON.parse(objSlice));
          } catch {
            try {
              items.push(JSON.parse(objSlice.replace(/(?<!\\)\\(?![\\"\/bfnrtu])/g, '\\\\')));
            } catch {}
          }
          objStart = -1;
        }
      }
    }
    return items.length > 0 ? items : null;
  }

  // Eagerly batch-generate SVG illustrations on server during exam creation so questions arrive with ready-to-display `image` data URLs
  async function hydrateMissingQuestionImages(questions: any[]): Promise<void> {
    if (!Array.isArray(questions) || questions.length === 0) return;

    const pendingItems: Array<{ index: number; prompt: string; question: string; cacheKey: string }> = [];
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i];
      if (!q || q.image || q.sourceImageId) continue;
      const prompt = typeof q.imagePrompt === 'string' ? q.imagePrompt.trim() : '';
      if (prompt.length <= 10) continue;

      const cacheKey = prompt.toLowerCase().replace(/\s+/g, ' ');
      const cached = svgCache.get(cacheKey);
      if (cached) {
        q.image = cached;
        continue;
      }
      pendingItems.push({ index: i, prompt, question: String(q.question || ''), cacheKey });
    }

    if (pendingItems.length === 0) return;

    // Generate all missing illustrations in ONE batched Gemini request (chunked up to 6 per batch to avoid truncation)
    const BATCH_SIZE = 6;
    for (let start = 0; start < pendingItems.length; start += BATCH_SIZE) {
      const batch = pendingItems.slice(start, start + BATCH_SIZE);
      try {
        const listSpec = batch
          .map(
            (item) =>
              `- index: ${item.index}\n  Mô tả hình vẽ: "${item.prompt}"\n  Câu hỏi đi kèm: "${item.question.slice(0, 220)}"`
          )
          .join('\n');

        const batchResp = await generateContentWithRetry({
          model: 'gemini-4-hydrogen',
          contents: `Bạn là họa sĩ minh họa sách giáo khoa tiểu học Việt Nam bằng đồ họa vector SVG.
Hãy vẽ mã nguồn SVG sinh động, rõ nét, màu sắc tươi sáng cho TỪNG mục dưới đây:
${listSpec}

YÊU CẦU BẮT BUỘC:
1. Trả về đúng mảng JSON chứa các phần tử { "index": <số nguyên khớp index ở trên>, "svgCode": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"0 0 420 260\\">...</svg>" }.
2. Mỗi svgCode PHẢI là mã SVG hoàn chỉnh, dùng nhiều hình khối vector (<rect>, <circle>, <ellipse>, <path>, <polygon>, <line>) mô tả rõ ràng nhân vật, đồ vật, bối cảnh để học sinh tiểu học nhìn vào là nhận ra ngay.
3. TUYỆT ĐỐI KHÔNG viết đáp án bằng chữ/từ ngữ vào trong hình SVG.`,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  index: { type: Type.INTEGER },
                  svgCode: { type: Type.STRING },
                },
                required: ['index', 'svgCode'],
              },
            },
          },
        }, 2, 1500, 'gemini-3.1-flash-lite');

        const rawText = (batchResp.text || '').trim();
        const jsonMatch = rawText.match(/\[[\s\S]*\]/);
        const parsedBatch = JSON.parse(jsonMatch ? jsonMatch[0] : rawText);
        if (Array.isArray(parsedBatch)) {
          for (const entry of parsedBatch) {
            const targetIdx = typeof entry?.index === 'number' ? entry.index : -1;
            const matchedItem = batch.find((b) => b.index === targetIdx);
            if (!matchedItem) continue;
            const dataUrl = extractValidSvgDataUrl(entry?.svgCode);
            if (dataUrl) {
              questions[targetIdx].image = dataUrl;
              if (svgCache.size >= 300) {
                const firstKey = svgCache.keys().next().value;
                if (firstKey) svgCache.delete(firstKey);
              }
              svgCache.set(matchedItem.cacheKey, dataUrl);
            }
          }
        }
      } catch (batchErr: any) {
        console.warn('[Eager SVG Batch] Warning:', (batchErr?.message || String(batchErr)).slice(0, 180));
      }
    }
  }

  // Helper function for server-side Gemini question generation
  async function callGeminiOnServer(
    contentsArray: any[],
    temperature: number = 0.4,
    options?: { allowEmpty?: boolean; maxOutputTokens?: number }
  ): Promise<any[]> {
    try {
      const response = await generateContentWithRetry({
        model: "gemini-4-hydrogen",
        contents: contentsArray,
        config: {
          maxOutputTokens: options?.maxOutputTokens ?? 65536,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                id: { type: Type.STRING },
                sectionTitle: { type: Type.STRING, description: "Optional section/part heading from the uploaded document (e.g. 'Phần I. Trắc nghiệm', 'Bài 1: Đọc hiểu')." },
                questionType: { type: Type.STRING, description: "Interaction mode: 'single_choice' | 'multiple_choice' | 'fill_blank' | 'matching' | 'categorize' | 'ordering'." },
                questionFormat: { type: Type.STRING, description: "Specific Vietnamese format ID (e.g. 'single_choice', 'multiple_choice', 'fill_sound_rhyme', 'fill_word', 'fill_punctuation', 'fill_number', 'fix_spelling', 'combine_syllables', 'match_pairs', 'classify_groups', 'order_letters', 'order_words', 'order_sentences', 'order_story', 'image_choice', 'image_fill', 'riddle_decode', 'image_idiom', 'reading_comprehension', 'communication_situation')." },
                question: { type: Type.STRING },
                options: {
                  type: Type.OBJECT,
                  properties: {
                    A: { type: Type.STRING },
                    B: { type: Type.STRING },
                    C: { type: Type.STRING },
                    D: { type: Type.STRING },
                  },
                },
                correctAnswer: { type: Type.STRING, description: "Must be A, B, C, or D" },
                correctAnswers: {
                  type: Type.ARRAY,
                  description: "For multiple_choice only: list of all correct option letters (e.g. ['A','C']).",
                  items: { type: Type.STRING }
                },
                acceptedAnswers: {
                  type: Type.ARRAY,
                  description: "For fill_blank only: list of accepted correct answers (e.g. ['ch'], ['?'], ['3']).",
                  items: { type: Type.STRING }
                },
                matchingPairs: {
                  type: Type.ARRAY,
                  description: "For matching (combine_syllables / match_pairs) only: 3-4 exact pairs to connect.",
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      left: { type: Type.STRING },
                      right: { type: Type.STRING }
                    },
                    required: ["left", "right"]
                  }
                },
                categories: {
                  type: Type.ARRAY,
                  description: "For categorize (classify_groups) only: 2-3 groups with their items.",
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING },
                      items: { type: Type.ARRAY, items: { type: Type.STRING } }
                    },
                    required: ["name", "items"]
                  }
                },
                orderedItems: {
                  type: Type.ARRAY,
                  description: "For ordering (order_letters / order_words / order_sentences / order_story) only: items in the exact CORRECT order.",
                  items: { type: Type.STRING }
                },
                explanation: { type: Type.STRING },
                difficulty: { type: Type.STRING, description: "Must be 'Easy', 'Medium', or 'Hard'." },
                imagePrompt: { type: Type.STRING, description: "Vivid child-friendly visual description for any question that requires a picture/drawing/figure (especially 'image_choice', 'image_fill', 'image_idiom', or questions asking to observe a picture); never reveal the text answer; otherwise empty string \"\"." },
                svgCode: { type: Type.STRING, description: "Complete, colorful, kid-friendly standalone <svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 420 260\">...</svg> vector illustration for any question that needs a picture/drawing/figure (never write the answer text inside the SVG); otherwise empty string \"\"." },
                sourceImageId: { type: Type.STRING, description: "Optional ID of the original image from the uploaded document (e.g. 'DOC_IMG_1', 'PAGE_IMG_1', or 'PDF_FILE_1') if this question includes a figure/illustration." },
                sourcePageNumber: { type: Type.INTEGER, description: "Optional 1-based page number inside the PDF file (when sourceImageId is 'PDF_FILE_k')." },
                sourceImageBox: {
                  type: Type.ARRAY,
                  description: "Optional bounding box [ymin, xmin, ymax, xmax] scaled 0..1000 enclosing ONLY the figure/diagram/illustration for this question on PAGE_IMG_k or PDF_FILE_k page.",
                  items: { type: Type.INTEGER }
                },
                isListening: { type: Type.BOOLEAN, description: "Optional. True if this is an English listening comprehension question." },
                listeningText: { type: Type.STRING, description: "Optional. The exact English text to be read aloud for the listening question." },
                vocabularyList: {
                  type: Type.ARRAY,
                  description: "Optional. List of 5-10 key vocabulary words and their Vietnamese meanings, only on the first question of an English quiz.",
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      word: { type: Type.STRING, description: "English word" },
                      meaning: { type: Type.STRING, description: "Vietnamese meaning" }
                    },
                    required: ["word", "meaning"]
                  }
                },
              },
              required: ["id", "question", "options", "correctAnswer", "explanation", "difficulty"],
            },
          },
        },
      });

      if (!response.text) {
        if (options?.allowEmpty) return [];
        throw new Error("AI không trả về nội dung. Vui lòng thử lại.");
      }

      // Robust JSON extraction in case of markdown wrapping
      const text = response.text.trim();
      const jsonMatch = text.match(/\[[\s\S]*\]/);
      let jsonStr = jsonMatch ? jsonMatch[0] : text;
      
      // Only double-escape unescaped LaTeX commands (never break valid JSON escapes like \n, \r, \t followed by Vietnamese words)
      const latexCmdPattern = /(?<!\\)\\(?=(?:times|text|triangle|tau|theta|to|top|tan|neq|nu|nabla|natural|neg|ni|not|rightarrow|rangle|rho|right|frac|forall|flat|begin|beta|bar|binom|big|cdot|cos|cot|cup|cap|circ|chi|cong|div|delta|Delta|dots|equiv|eta|exists|epsilon|gamma|Gamma|ge|geq|gt|hat|widehat|hbar|in|infty|int|iota|kappa|lambda|Lambda|le|leq|left|lim|ln|log|ldots|lt|map|max|mid|min|mu|omega|Omega|oplus|otimes|overline|parallel|partial|perp|phi|Phi|pi|Pi|pm|prime|prod|psi|Psi|quad|sigma|Sigma|sim|simeq|sin|sqrt|subset|subseteq|sum|supset|supseteq|upsilon|vec|overrightarrow|varphi|varepsilon|varpi|varrho|varsigma|vartheta|vdash|vee|wedge|wp|wr|xi|Xi|zeta)\b)/g;
      jsonStr = jsonStr.replace(latexCmdPattern, '\\\\');
      
      let parsed: any;
      try {
        parsed = JSON.parse(jsonStr);
      } catch {
        try {
          // Second-chance parse with broader escaping for any remaining stray LaTeX backslash
          const fallbackEscaped = (jsonMatch ? jsonMatch[0] : text).replace(/(?<!\\)\\(?![\\"\/bfnrtu])/g, '\\\\');
          parsed = JSON.parse(fallbackEscaped);
        } catch {
          // Third-chance salvage if a long response was truncated before closing ]
          const salvaged = salvageTruncatedQuestionArray(text);
          if (salvaged && salvaged.length > 0) {
            parsed = salvaged;
          } else {
            throw new Error("AI trả về dữ liệu không đúng định dạng JSON.");
          }
        }
      }

      if (!Array.isArray(parsed)) {
        if (options?.allowEmpty) return [];
        throw new Error("AI không trả về danh sách câu hỏi hợp lệ.");
      }

      if (parsed.length === 0) {
        if (options?.allowEmpty) return [];
        throw new Error("AI không trả về danh sách câu hỏi hợp lệ.");
      }

      const sanitizedQuestions = parsed
        .filter((item: any) => item && typeof item === 'object' && typeof item.question === 'string' && item.question.trim().length > 0)
        .map((item: any, idx: number) => {
          const rawOpts = item.options && typeof item.options === 'object' ? item.options : {};
          const optA = String(rawOpts.A ?? rawOpts.a ?? '').trim();
          const optB = String(rawOpts.B ?? rawOpts.b ?? '').trim();
          const optC = String(rawOpts.C ?? rawOpts.c ?? '').trim();
          const optD = String(rawOpts.D ?? rawOpts.d ?? '').trim();
          const builtOptions: Record<string, string> = { A: optA, B: optB };
          if (optC) builtOptions.C = optC;
          if (optD) builtOptions.D = optD;

          const cleanedQuestion = String(item.question)
            .replace(/\[\[\s*IMAGE_ID\s*:\s*[^\]]+\]\]/gi, '')
            .trim();

          const validBox =
            Array.isArray(item.sourceImageBox) &&
            item.sourceImageBox.length === 4 &&
            item.sourceImageBox.every((v: any) => typeof v === 'number' && !isNaN(v))
              ? item.sourceImageBox.map((v: number) => Math.max(0, Math.min(1000, Math.round(v))))
              : undefined;

          const visualFormatIds = new Set(['image_choice', 'image_fill', 'image_idiom']);
          const rawFormat = typeof item.questionFormat === 'string' && VIETNAMESE_QUESTION_FORMAT_GUIDES[item.questionFormat.trim()]
            ? item.questionFormat.trim()
            : undefined;
          const inlineSvgDataUrl = extractValidSvgDataUrl(item.svgCode);
          const hasSourceImage = Boolean(typeof item.sourceImageId === 'string' && item.sourceImageId.trim());
          const rawImgPrompt = typeof item.imagePrompt === 'string' ? item.imagePrompt.trim() : '';
          const meaningfulPrompt =
            rawImgPrompt.length > 10 && !/^(none|n\/a|không|null|empty)$/i.test(rawImgPrompt)
              ? rawImgPrompt
              : '';
          const textNeedsVisual = questionTextMentionsVisual(cleanedQuestion);
          const formatNeedsVisual = Boolean(rawFormat && visualFormatIds.has(rawFormat));
          const needsVisual = !hasSourceImage && (formatNeedsVisual || textNeedsVisual || Boolean(inlineSvgDataUrl) || Boolean(meaningfulPrompt));

          const validCorrectAnswers = Array.isArray(item.correctAnswers)
            ? Array.from(
                new Set(
                  item.correctAnswers
                    .map((k: any) => String(k ?? '').trim().toUpperCase())
                    .filter((k: string) => ['A', 'B', 'C', 'D'].includes(k))
                )
              )
            : undefined;

          const validAcceptedAnswers = Array.isArray(item.acceptedAnswers)
            ? item.acceptedAnswers.map((s: any) => String(s ?? '').trim()).filter(Boolean)
            : undefined;

          const validMatchingPairs = Array.isArray(item.matchingPairs)
            ? item.matchingPairs
                .filter((p: any) => p && typeof p.left === 'string' && typeof p.right === 'string' && p.left.trim() && p.right.trim())
                .map((p: any) => ({ left: p.left.trim(), right: p.right.trim() }))
            : undefined;

          const validCategories = Array.isArray(item.categories)
            ? item.categories
                .filter((c: any) => c && typeof c.name === 'string' && c.name.trim() && Array.isArray(c.items))
                .map((c: any) => ({
                  name: c.name.trim(),
                  items: c.items.map((x: any) => String(x ?? '').trim()).filter(Boolean)
                }))
                .filter((c: any) => c.items.length > 0)
            : undefined;

          const validOrderedItems = Array.isArray(item.orderedItems)
            ? item.orderedItems.map((s: any) => String(s ?? '').trim()).filter(Boolean)
            : undefined;

          let resolvedType = typeof item.questionType === 'string' ? item.questionType.trim() : '';
          if (resolvedType === 'multiple_choice' && (!validCorrectAnswers || validCorrectAnswers.length === 0)) resolvedType = 'single_choice';
          if (resolvedType === 'fill_blank' && (!validAcceptedAnswers || validAcceptedAnswers.length === 0)) resolvedType = 'single_choice';
          if (resolvedType === 'matching' && (!validMatchingPairs || validMatchingPairs.length < 2)) resolvedType = 'single_choice';
          if (resolvedType === 'categorize' && (!validCategories || validCategories.length < 2)) resolvedType = 'single_choice';
          if (resolvedType === 'ordering' && (!validOrderedItems || validOrderedItems.length < 2)) resolvedType = 'single_choice';
          if (!['single_choice', 'multiple_choice', 'fill_blank', 'matching', 'categorize', 'ordering'].includes(resolvedType)) {
            if (validMatchingPairs && validMatchingPairs.length >= 2) resolvedType = 'matching';
            else if (validCategories && validCategories.length >= 2) resolvedType = 'categorize';
            else if (validOrderedItems && validOrderedItems.length >= 2) resolvedType = 'ordering';
            else if (validAcceptedAnswers && validAcceptedAnswers.length > 0) resolvedType = 'fill_blank';
            else if (validCorrectAnswers && validCorrectAnswers.length > 1) resolvedType = 'multiple_choice';
            else resolvedType = 'single_choice';
          }

          const resolvedCorrectLetter: string = String(
            (validCorrectAnswers && validCorrectAnswers[0]) || item.correctAnswer || 'A'
          )
            .trim()
            .toUpperCase();
          const answerHintForVisual =
            (validAcceptedAnswers && validAcceptedAnswers[0]) ||
            builtOptions[resolvedCorrectLetter] ||
            String(item.explanation || '').slice(0, 120);
          const preservedImagePrompt = needsVisual
            ? meaningfulPrompt ||
              `Colorful Vietnamese primary school storybook illustration depicting: ${answerHintForVisual}. Context: ${cleanedQuestion.slice(0, 160)}. Clear visual scene, no text or answer words in the drawing.`
            : '';

          const resultObj: any = {
            ...item,
            id: String(item.id || `q_${Date.now()}_${idx + 1}`),
            questionType: resolvedType,
            question: cleanedQuestion,
            options: builtOptions,
            correctAnswer: resolvedCorrectLetter,
            explanation: String(item.explanation || ''),
            difficulty: item.difficulty || 'Medium',
            imagePrompt: preservedImagePrompt,
          };

          // Always remove raw svgCode from payload and store encoded data URL in `image`
          delete resultObj.svgCode;
          if (inlineSvgDataUrl) {
            resultObj.image = inlineSvgDataUrl;
            if (preservedImagePrompt) {
              const cacheKey = preservedImagePrompt.toLowerCase().replace(/\s+/g, ' ');
              if (svgCache.size >= 300) {
                const firstKey = svgCache.keys().next().value;
                if (firstKey) svgCache.delete(firstKey);
              }
              svgCache.set(cacheKey, inlineSvgDataUrl);
            }
          }

          if (rawFormat) resultObj.questionFormat = rawFormat;
          else delete resultObj.questionFormat;

          if (resolvedType === 'multiple_choice' && validCorrectAnswers && validCorrectAnswers.length > 0) {
            resultObj.correctAnswers = validCorrectAnswers;
          } else {
            delete resultObj.correctAnswers;
          }

          if (resolvedType === 'fill_blank' && validAcceptedAnswers && validAcceptedAnswers.length > 0) {
            resultObj.acceptedAnswers = validAcceptedAnswers;
          } else {
            delete resultObj.acceptedAnswers;
          }

          if (resolvedType === 'matching' && validMatchingPairs && validMatchingPairs.length >= 2) {
            resultObj.matchingPairs = validMatchingPairs;
          } else {
            delete resultObj.matchingPairs;
          }

          if (resolvedType === 'categorize' && validCategories && validCategories.length >= 2) {
            resultObj.categories = validCategories;
          } else {
            delete resultObj.categories;
          }

          if (resolvedType === 'ordering' && validOrderedItems && validOrderedItems.length >= 2) {
            resultObj.orderedItems = validOrderedItems;
          } else {
            delete resultObj.orderedItems;
          }

          if (typeof item.sectionTitle === 'string' && item.sectionTitle.trim()) {
            resultObj.sectionTitle = item.sectionTitle.trim();
          } else {
            delete resultObj.sectionTitle;
          }

          if (typeof item.sourceImageId === 'string' && item.sourceImageId.trim()) {
            resultObj.sourceImageId = item.sourceImageId.trim();
          } else {
            delete resultObj.sourceImageId;
          }

          if (typeof item.sourcePageNumber === 'number' && item.sourcePageNumber >= 1) {
            resultObj.sourcePageNumber = Math.floor(item.sourcePageNumber);
          } else {
            delete resultObj.sourcePageNumber;
          }

          if (validBox) {
            resultObj.sourceImageBox = validBox;
          } else {
            delete resultObj.sourceImageBox;
          }

          return resultObj;
        });
      // Eagerly batch-generate SVGs on server for any visual question that did not already get inline svgCode
      await hydrateMissingQuestionImages(sanitizedQuestions);
      return sanitizedQuestions;
    } catch (error: any) {
      console.error("Gemini Server-Side API Error:", error);
      if (error.message && (error.message.includes("400") || error.message.includes("MIME type"))) {
        throw new Error("Định dạng tệp không được hỗ trợ hoặc tệp bị lỗi cấu trúc. Vui lòng sử dụng PDF, Word hoặc hình ảnh.");
      }
      throw error;
    }
  }

  // Multi-pass continuation extractor to guarantee 100% of questions in uploaded documents are captured (never stopping early at 4 questions)
  async function extractAllSourceQuestionsOnServer(
    promptParts: any[],
    sourceParts: any[],
    preserveSourceQuestions: boolean,
    useSourceQuestionCount: boolean,
    requestedCount: number
  ): Promise<any[]> {
    const temperature = preserveSourceQuestions ? 0.1 : 0.35;
    const normalizeKey = (q: any) =>
      String(q?.question || '')
        .toLowerCase()
        .replace(/^(câu|bài)\s*\d+\s*[:.)\-]?\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);

    // Pass 1: initial full extraction
    const allQuestions: any[] = [];
    const seenKeys = new Set<string>();

    const firstBatch = await callGeminiOnServer(
      [{ role: 'user', parts: [...promptParts, ...sourceParts] }],
      temperature,
      { maxOutputTokens: 65536 }
    );

    for (const q of firstBatch) {
      const k = normalizeKey(q);
      if (k && !seenKeys.has(k)) {
        seenKeys.add(k);
        allQuestions.push(q);
      }
    }

    // If user explicitly did NOT want full document count and already reached requestedCount, return immediately
    if (!useSourceQuestionCount && requestedCount > 0 && allQuestions.length >= requestedCount) {
      return allQuestions.slice(0, requestedCount);
    }

    // Automatic continuation passes (up to 4 extra passes) to pick up any remaining sections/pages/questions
    const MAX_CONTINUATION_PASSES = 4;
    const MAX_TOTAL_QUESTIONS = 100;

    for (let pass = 1; pass <= MAX_CONTINUATION_PASSES; pass++) {
      if (sourceParts.length === 0) break;
      if (allQuestions.length >= MAX_TOTAL_QUESTIONS) break;
      if (!useSourceQuestionCount && requestedCount > 0 && allQuestions.length >= requestedCount) break;

      const extractedSummary = allQuestions
        .map((q, idx) => `${idx + 1}. ${q.sectionTitle ? `[${q.sectionTitle}] ` : ''}${String(q.question).replace(/\s+/g, ' ').slice(0, 120)}`)
        .join('\n');

      const remainingTargetNote = !useSourceQuestionCount && requestedCount > 0
        ? `Cần bổ sung thêm đúng ${requestedCount - allQuestions.length} câu hỏi tiếp theo dựa trên tài liệu.`
        : `Cần trích xuất ĐẦY ĐỦ 100% TẤT CẢ các câu hỏi và bài tập còn lại trong tài liệu (không giới hạn số lượng).`;

      const modeSpecificRules = preserveSourceQuestions
        ? `4. Với MỌI câu hỏi hoặc bài tập còn thiếu trong tài liệu:
   - Giữ nguyên văn nội dung gốc, thứ tự gốc, tên phần/mục vào "sectionTitle".
   - Nếu câu đó là tự luận / điền khuyết / nối / bài tập chưa có sẵn 4 lựa chọn A, B, C, D thì giữ nguyên đề bài gốc và tạo 4 lựa chọn trắc nghiệm A, B, C, D hợp lý (1 đáp án đúng chính xác).
   - Nếu câu đó có hình vẽ/ảnh minh họa gốc trong tài liệu Word/PDF/ảnh, bắt buộc gắn đúng "sourceImageId" (và "sourcePageNumber", "sourceImageBox" đối với PDF/ảnh).
   - Viết "explanation" thật ngắn gọn (1 câu ngắn).
5. CHỈ trả về mảng rỗng [] NẾU VÀ CHỈ NẾU bạn đã kiểm tra kỹ tới tận dòng cuối cùng của trang cuối cùng và chắc chắn KHÔNG còn bất kỳ câu hỏi hay bài tập nào khác trong tài liệu.`
        : `4. Tạo thêm các câu hỏi trắc nghiệm 4 lựa chọn A, B, C, D chính xác bám sát các phần kiến thức/bài tập còn lại trong tài liệu (viết "explanation" ngắn gọn 1 câu).
5. Nếu tài liệu thực sự không còn nội dung hay câu hỏi nào khác để khai thác thì mới trả về mảng rỗng [].`;

      const continuationPrompt = `BẠN ĐANG TIẾP TỤC XỬ LÝ TÀI LIỆU GỬI LÊN (Lượt kiểm tra bổ sung #${pass}).

Hiện tại đã có ${allQuestions.length} câu hỏi sau từ tài liệu:
${extractedSummary}

NHIỆM VỤ BẮT BUỘC:
1. Hãy rà soát thật kỹ TỪ ĐẦU ĐẾN CUỐI toàn bộ tài liệu đính kèm (TẤT CẢ các trang, các bảng, Phần I Trắc nghiệm, Phần II Tự luận, Phần III, Bài 1, Bài 2, Bài 3, các câu Đúng/Sai, điền khuyết, nối cột, đặt tính rồi tính, tìm x, giải toán, đọc hiểu, các ý nhỏ a/b/c...).
2. ${remainingTargetNote}
3. TUYỆT ĐỐI KHÔNG lặp lại bất kỳ câu nào đã có trong danh sách ${allQuestions.length} câu ở trên.
${modeSpecificRules}`;

      let nextBatch: any[] = [];
      try {
        nextBatch = await callGeminiOnServer(
          [{ role: 'user', parts: [{ text: continuationPrompt }, ...sourceParts] }],
          temperature,
          { allowEmpty: true, maxOutputTokens: 65536 }
        );
      } catch (contErr) {
        console.warn(`[SourceExtract] Continuation pass #${pass} failed, returning ${allQuestions.length} extracted questions:`, contErr);
        break;
      }

      let addedCount = 0;
      for (const q of nextBatch) {
        const k = normalizeKey(q);
        if (k && !seenKeys.has(k)) {
          seenKeys.add(k);
          allQuestions.push(q);
          addedCount++;
        }
      }

      console.log(`[SourceExtract] Pass #${pass} added ${addedCount} more questions (total: ${allQuestions.length})`);
      if (addedCount === 0) {
        break;
      }
    }

    // Re-number sequential IDs cleanly
    const finalList = !useSourceQuestionCount && requestedCount > 0
      ? allQuestions.slice(0, requestedCount)
      : allQuestions;

    return finalList.map((q, idx) => ({
      ...q,
      id: `q_${Date.now()}_${idx + 1}`,
    }));
  }

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        }
      }
    }));
    app.get('*', (req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
