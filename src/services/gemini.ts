import { Question, Subject, VietnameseQuestionFormatId } from "../types";
import * as mammoth from "mammoth";
import * as XLSX from "xlsx";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

export async function generateQuestions(
  subject: Subject,
  topic: string,
  count: number,
  customInstructions?: string,
  difficulty?: string,
  englishPercent?: number,
  questionFormats?: VietnameseQuestionFormatId[]
): Promise<Question[]> {
  try {
    const response = await fetch('/api/gemini/generate-questions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subject,
        topic,
        count,
        customInstructions,
        difficulty,
        englishPercent,
        questionFormats: questionFormats && questionFormats.length > 0 ? questionFormats : undefined,
      }),
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || "Không thể tạo câu hỏi. Vui lòng thử lại.");
    }
    
    return await response.json();
  } catch (error: any) {
    console.error("Error in generateQuestions:", error);
    throw new Error(error.message || "Không thể kết nối tới máy chủ.");
  }
}

export interface TiltQuestionItem {
  id: string;
  subject: 'math' | 'vietnamese' | 'english' | 'general';
  question: string;
  optionA: string;
  optionB: string;
  correctOption: 'A' | 'B';
  explanation?: string;
}

export async function generateTiltQuestions(params: {
  topic: string;
  subject?: string;
  grade?: string;
  count?: number;
  difficulty?: string;
}): Promise<TiltQuestionItem[]> {
  try {
    const response = await fetch('/api/gemini/generate-tilt-questions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || "Không thể tạo bộ câu hỏi nghiêng người. Vui lòng thử lại.");
    }

    return await response.json();
  } catch (error: any) {
    console.error("Error in generateTiltQuestions:", error);
    throw new Error(error.message || "Không thể kết nối tới máy chủ.");
  }
}

export interface SourceExtractionOptions {
  preserveSourceQuestions?: boolean;
  useSourceQuestionCount?: boolean;
  questionFormats?: VietnameseQuestionFormatId[];
  onProgress?: (statusText: string) => void;
}

const DIRECT_INLINE_THRESHOLD = 8 * 1024 * 1024; // Files <= 8MB use fast inlineData; larger files stream via chunked upload + Gemini Files API
const UPLOAD_CHUNK_SIZE = 4 * 1024 * 1024; // 4MB chunks bypass HTTP proxy body limits cleanly

async function uploadLargeFileInChunks(
  file: File,
  mimeType: string,
  onProgress?: (statusText: string) => void
): Promise<{ fileUri: string; fileName?: string; mimeType: string }> {
  const initRes = await fetch('/api/uploads/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fileName: file.name, mimeType }),
  });
  if (!initRes.ok) {
    const err = await initRes.json().catch(() => ({}));
    throw new Error(err.error || `Không thể khởi tạo tải tệp "${file.name}".`);
  }
  const { uploadId } = await initRes.json();

  try {
    const totalChunks = Math.max(1, Math.ceil(file.size / UPLOAD_CHUNK_SIZE));
    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const start = chunkIndex * UPLOAD_CHUNK_SIZE;
      const end = Math.min(file.size, start + UPLOAD_CHUNK_SIZE);
      const slice = file.slice(start, end);
      const pct = Math.min(99, Math.round(((chunkIndex + 1) / totalChunks) * 100));
      onProgress?.(`Đang tải lên "${file.name}" (${pct}%)...`);

      const chunkRes = await fetch('/api/uploads/chunk', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'x-upload-id': uploadId,
          'x-chunk-index': String(chunkIndex),
        },
        body: slice,
      });
      if (!chunkRes.ok) {
        const err = await chunkRes.json().catch(() => ({}));
        throw new Error(err.error || `Lỗi khi tải lên tệp "${file.name}" ở phần ${chunkIndex + 1}/${totalChunks}.`);
      }
    }

    onProgress?.(`Đang đồng bộ tài liệu "${file.name}" lên hệ thống AI...`);
    const completeRes = await fetch('/api/uploads/complete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uploadId }),
    });
    if (!completeRes.ok) {
      const err = await completeRes.json().catch(() => ({}));
      throw new Error(err.error || `Không thể xử lý tệp "${file.name}" trên máy chủ AI.`);
    }
    return await completeRes.json();
  } catch (err) {
    fetch(`/api/uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' }).catch(() => {});
    throw err;
  }
}

export async function generateQuestionsFromContent(
  subject: Subject,
  content: string,
  count: number,
  customInstructions?: string,
  difficulty?: string,
  englishPercent?: number,
  options?: SourceExtractionOptions
): Promise<Question[]> {
  try {
    const response = await fetch('/api/gemini/generate-questions-from-content', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subject,
        content,
        count,
        customInstructions,
        difficulty,
        englishPercent,
        preserveSourceQuestions: Boolean(options?.preserveSourceQuestions),
        useSourceQuestionCount: Boolean(options?.useSourceQuestionCount),
        questionFormats: options?.questionFormats && options.questionFormats.length > 0 ? options.questionFormats : undefined,
      }),
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || "Không thể tạo câu hỏi từ nội dung. Vui lòng thử lại.");
    }
    
    return await response.json();
  } catch (error: any) {
    console.error("Error in generateQuestionsFromContent:", error);
    throw new Error(error.message || "Không thể kết nối tới máy chủ.");
  }
}

async function compressDataUrlToJpeg(
  dataUrl: string,
  maxDim: number = 760,
  quality: number = 0.8
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        let width = img.naturalWidth || img.width || 0;
        let height = img.naturalHeight || img.height || 0;
        if (width <= 0 || height <= 0) {
          resolve(dataUrl);
          return;
        }
        if (width > maxDim || height > maxDim) {
          if (width > height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        // White background so transparent PNG diagrams stay legible
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function cropDataUrlByBox(
  dataUrl: string,
  box: [number, number, number, number],
  maxDim: number = 760,
  quality: number = 0.82
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (w <= 0 || h <= 0) {
          resolve(undefined);
          return;
        }
        const [rawYmin, rawXmin, rawYmax, rawXmax] = box;
        // Small 1.5% padding so diagram borders & labels are never clipped
        const pad = 15;
        const ymin = Math.max(0, rawYmin - pad) / 1000;
        const xmin = Math.max(0, rawXmin - pad) / 1000;
        const ymax = Math.min(1000, rawYmax + pad) / 1000;
        const xmax = Math.min(1000, rawXmax + pad) / 1000;

        const sx = Math.floor(xmin * w);
        const sy = Math.floor(ymin * h);
        const sw = Math.max(10, Math.ceil((xmax - xmin) * w));
        const sh = Math.max(10, Math.ceil((ymax - ymin) * h));
        if (sw < 20 || sh < 20) {
          resolve(undefined);
          return;
        }

        let dw = sw;
        let dh = sh;
        if (dw > maxDim || dh > maxDim) {
          if (dw > dh) {
            dh = Math.round((dh * maxDim) / dw);
            dw = maxDim;
          } else {
            dw = Math.round((dw * maxDim) / dh);
            dh = maxDim;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = dw;
        canvas.height = dh;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(undefined);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, dw, dh);
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch {
        resolve(undefined);
      }
    };
    img.onerror = () => resolve(undefined);
    img.src = dataUrl;
  });
}

async function cropCanvasByBox(
  sourceCanvas: HTMLCanvasElement,
  box: [number, number, number, number],
  maxDim: number = 760,
  quality: number = 0.82
): Promise<string | undefined> {
  try {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;
    if (w <= 0 || h <= 0) return undefined;
    const [rawYmin, rawXmin, rawYmax, rawXmax] = box;
    const pad = 15;
    const ymin = Math.max(0, rawYmin - pad) / 1000;
    const xmin = Math.max(0, rawXmin - pad) / 1000;
    const ymax = Math.min(1000, rawYmax + pad) / 1000;
    const xmax = Math.min(1000, rawXmax + pad) / 1000;

    const sx = Math.floor(xmin * w);
    const sy = Math.floor(ymin * h);
    const sw = Math.max(10, Math.ceil((xmax - xmin) * w));
    const sh = Math.max(10, Math.ceil((ymax - ymin) * h));
    if (sw < 20 || sh < 20) return undefined;

    let dw = sw;
    let dh = sh;
    if (dw > maxDim || dh > maxDim) {
      if (dw > dh) {
        dh = Math.round((dh * maxDim) / dw);
        dw = maxDim;
      } else {
        dw = Math.round((dw * maxDim) / dh);
        dh = maxDim;
      }
    }

    const out = document.createElement('canvas');
    out.width = dw;
    out.height = dh;
    const ctx = out.getContext('2d');
    if (!ctx) return undefined;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dw, dh);
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, dw, dh);
    return out.toDataURL('image/jpeg', quality);
  } catch {
    return undefined;
  }
}

async function fitQuestionImagesForStorage(questions: Question[]): Promise<Question[]> {
  const MAX_TOTAL_IMAGE_CHARS = 680 * 1024; // Keep well inside Firestore's 1MB per-document cap
  const totalChars = questions.reduce((acc, q) => acc + (q.image ? q.image.length : 0), 0);
  if (totalChars <= MAX_TOTAL_IMAGE_CHARS) return questions;

  const imageCount = questions.filter((q) => Boolean(q.image)).length;
  const targetDim = imageCount > 12 ? 460 : 560;
  const targetQuality = imageCount > 12 ? 0.62 : 0.7;

  return Promise.all(
    questions.map(async (q) => {
      if (!q.image || !q.image.startsWith('data:image/')) return q;
      const smaller = await compressDataUrlToJpeg(q.image, targetDim, targetQuality);
      return { ...q, image: smaller };
    })
  );
}

export async function generateQuestionsFromFiles(
  subject: Subject,
  files: File[],
  count: number,
  customInstructions?: string,
  difficulty?: string,
  englishPercent?: number,
  options?: SourceExtractionOptions
): Promise<Question[]> {
  const parts: any[] = [];
  const geminiFileNames: string[] = [];
  const onProgress = options?.onProgress;

  // Registries for faithfully mapping/cropping original document images back onto extracted questions
  const docxImageMap: Record<string, string> = {};
  const pageImageMap: Record<string, string> = {};
  const pdfFileMap: Record<string, File> = {};
  let docxImgCounter = 0;
  let pageImgCounter = 0;
  let pdfFileCounter = 0;

  for (const file of files) {
    const ext = file.name.split('.').pop()?.toLowerCase();
    let mimeType = file.type;
    
    // Fallback for missing MIME types
    if (!mimeType) {
      if (ext === 'pdf') mimeType = 'application/pdf';
      else if (['jpg', 'jpeg'].includes(ext || '')) mimeType = 'image/jpeg';
      else if (ext === 'png') mimeType = 'image/png';
      else if (ext === 'webp') mimeType = 'image/webp';
      else if (ext === 'docx') mimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      else if (ext === 'xlsx') mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      else if (['heic', 'heif'].includes(ext || '')) mimeType = 'image/heic';
      else if (ext === 'txt') mimeType = 'text/plain';
    }

    // Handle DOCX: extract text/HTML AND preserve every embedded original image with stable DOC_IMG_k IDs
    if (mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || ext === 'docx') {
      try {
        onProgress?.(`Đang đọc nội dung & trích xuất hình ảnh từ tệp Word "${file.name}"...`);
        const arrayBuffer = await file.arrayBuffer();
        const extractedDocImages: { id: string; dataUrl: string; base64: string; mimeType: string }[] = [];

        const result = await mammoth.convertToHtml(
          { arrayBuffer },
          {
            convertImage: mammoth.images.imgElement(async (image: any) => {
              docxImgCounter++;
              const imgId = `DOC_IMG_${docxImgCounter}`;
              try {
                const rawBase64 = await image.read('base64');
                const rawMime = image.contentType || 'image/png';
                const rawDataUrl = `data:${rawMime};base64,${rawBase64}`;
                const compressedUrl = await compressDataUrlToJpeg(rawDataUrl, 760, 0.82);
                docxImageMap[imgId] = compressedUrl;
                const commaIdx = compressedUrl.indexOf(',');
                extractedDocImages.push({
                  id: imgId,
                  dataUrl: compressedUrl,
                  base64: commaIdx >= 0 ? compressedUrl.slice(commaIdx + 1) : rawBase64,
                  mimeType: compressedUrl.startsWith('data:image/png') ? 'image/png' : 'image/jpeg',
                });
              } catch (imgErr) {
                console.warn(`Could not extract embedded DOCX image ${imgId}:`, imgErr);
              }
              return { src: imgId, alt: imgId };
            }),
          }
        );

        // Replace <img> tags with explicit [[IMAGE_ID: DOC_IMG_k]] tokens so Gemini maps each figure precisely
        const htmlWithImageTokens = result.value.replace(
          /<img[^>]*\bsrc="(DOC_IMG_\d+)"[^>]*>/gi,
          '\n[[IMAGE_ID: $1]]\n'
        );

        parts.push({ text: `Nội dung (HTML kèm thẻ hình ảnh) từ tệp Word ${file.name}:\n${htmlWithImageTokens}` });

        // Also send extracted DOCX images as multimodal parts (up to 24 images) so Gemini can read diagrams/math inside them
        for (const docImg of extractedDocImages.slice(0, 24)) {
          parts.push({ text: `Hình ảnh gốc [[IMAGE_ID: ${docImg.id}]] trong tệp ${file.name}:` });
          parts.push({
            inlineData: {
              data: docImg.base64,
              mimeType: docImg.mimeType,
            },
          });
        }
      } catch (err) {
        console.error(`Error extracting text from docx ${file.name}:`, err);
        throw new Error(`Không thể đọc tệp Word: ${file.name}. Vui lòng chuyển sang định dạng PDF hoặc kiểm tra lại tệp.`);
      }
      continue;
    }

    // Handle XLSX by extracting text
    if (mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' || ext === 'xlsx' || ext === 'xls') {
      try {
        onProgress?.(`Đang đọc bảng tính "${file.name}"...`);
        const arrayBuffer = await file.arrayBuffer();
        const workbook = XLSX.read(arrayBuffer, { type: 'array' });
        let excelText = `Nội dung từ tệp Excel ${file.name}:\n`;
        workbook.SheetNames.forEach(sheetName => {
          const worksheet = workbook.Sheets[sheetName];
          excelText += `Sheet: ${sheetName}\n${XLSX.utils.sheet_to_csv(worksheet)}\n`;
        });
        parts.push({ text: excelText });
      } catch (err) {
        console.error(`Error extracting text from excel ${file.name}:`, err);
        throw new Error(`Không thể đọc tệp Excel: ${file.name}. Vui lòng chuyển sang định dạng PDF.`);
      }
      continue;
    }

    // Identify if it's an image (including iOS HEIC/HEIF)
    const isImage = mimeType?.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'].includes(ext || '');

    if (isImage) {
      pageImgCounter++;
      const pageImgId = `PAGE_IMG_${pageImgCounter}`;
      try {
        onProgress?.(`Đang tối ưu hình ảnh "${file.name}"...`);
        const compressed = await compressAndConvertImage(file);
        pageImageMap[pageImgId] = `data:${compressed.mimeType};base64,${compressed.data}`;
        parts.push({ text: `=== ẢNH TÀI LIỆU ${pageImgId} (tên tệp: ${file.name}, tọa độ chuẩn hóa 0..1000) ===` });
        parts.push({
          inlineData: {
            data: compressed.data,
            mimeType: compressed.mimeType
          }
        });
        continue;
      } catch (err) {
        console.warn(`Error compressing/converting image ${file.name}, trying fallback:`, err);
        const resolvedImgMime = mimeType || (ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg');
        if (file.size <= DIRECT_INLINE_THRESHOLD) {
          try {
            const base64 = await fileToBase64(file);
            pageImageMap[pageImgId] = base64;
            parts.push({ text: `=== ẢNH TÀI LIỆU ${pageImgId} (tên tệp: ${file.name}, tọa độ chuẩn hóa 0..1000) ===` });
            parts.push({
              inlineData: {
                data: base64.split(',')[1],
                mimeType: resolvedImgMime
              }
            });
            continue;
          } catch (fallbackErr) {
            console.error("Fallback image reading failed:", fallbackErr);
          }
        }
        // Large or non-canvas-decodable image: stream via chunked upload to Gemini Files API
        const uploaded = await uploadLargeFileInChunks(file, resolvedImgMime, onProgress);
        if (uploaded.fileName) geminiFileNames.push(uploaded.fileName);
        parts.push({ text: `=== ẢNH TÀI LIỆU ${pageImgId} (tên tệp: ${file.name}, tọa độ chuẩn hóa 0..1000) ===` });
        parts.push({
          fileData: {
            fileUri: uploaded.fileUri,
            mimeType: uploaded.mimeType,
          }
        });
        continue;
      }
    }

    // Handle PDF of ANY size (inline for <= 8MB, automatic chunked upload -> Gemini Files API for > 8MB)
    if (mimeType === 'application/pdf' || ext === 'pdf') {
      pdfFileCounter++;
      const pdfId = `PDF_FILE_${pdfFileCounter}`;
      pdfFileMap[pdfId] = file;
      parts.push({ text: `=== TÀI LIỆU PDF ${pdfId} (tên tệp: ${file.name}, số trang đánh từ 1, tọa độ hình ảnh chuẩn hóa 0..1000) ===` });

      if (file.size <= DIRECT_INLINE_THRESHOLD) {
        onProgress?.(`Đang chuẩn bị tài liệu PDF "${file.name}"...`);
        const base64 = await fileToBase64(file);
        parts.push({
          inlineData: {
            data: base64.split(',')[1],
            mimeType: 'application/pdf'
          }
        });
      } else {
        const uploaded = await uploadLargeFileInChunks(file, 'application/pdf', onProgress);
        if (uploaded.fileName) geminiFileNames.push(uploaded.fileName);
        parts.push({
          fileData: {
            fileUri: uploaded.fileUri,
            mimeType: uploaded.mimeType,
          }
        });
      }
      continue;
    }

    // For large non-PDF files (> 8MB), stream via chunked upload -> Gemini Files API
    if (file.size > DIRECT_INLINE_THRESHOLD) {
      const uploaded = await uploadLargeFileInChunks(file, mimeType || 'text/plain', onProgress);
      if (uploaded.fileName) geminiFileNames.push(uploaded.fileName);
      parts.push({
        fileData: {
          fileUri: uploaded.fileUri,
          mimeType: uploaded.mimeType,
        }
      });
      continue;
    }

    // For other smaller text-based files, read as text
    try {
      const text = await file.text();
      parts.push({ text: `Nội dung từ tệp ${file.name}:\n${text}` });
    } catch (err) {
      console.warn(`File type ${mimeType} not supported for direct AI processing, and failed to read as text.`);
    }
  }

  onProgress?.('Đang phân tích tài liệu và tạo đề thi...');

  try {
    const response = await fetch('/api/gemini/generate-questions-from-parts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subject,
        parts,
        geminiFileNames,
        count,
        customInstructions,
        difficulty,
        englishPercent,
        preserveSourceQuestions: Boolean(options?.preserveSourceQuestions),
        useSourceQuestionCount: Boolean(options?.useSourceQuestionCount),
        questionFormats: options?.questionFormats && options.questionFormats.length > 0 ? options.questionFormats : undefined,
      }),
    });
    
    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || "Không thể tạo câu hỏi từ tài liệu. Vui lòng thử lại.");
    }
    
    const rawQuestions: any[] = await response.json();
    if (!Array.isArray(rawQuestions)) return [];

    // Resolve original document images (DOCX embedded images, cropped image figures, cropped PDF page figures)
    const needsPdfCropping = rawQuestions.some(
      (q) =>
        typeof q?.sourceImageId === 'string' &&
        pdfFileMap[q.sourceImageId] &&
        typeof q?.sourcePageNumber === 'number' &&
        Array.isArray(q?.sourceImageBox) &&
        q.sourceImageBox.length === 4
    );

    const pdfDocCache: Record<string, any> = {};
    const pdfPageCanvasCache: Record<string, HTMLCanvasElement> = {};

    if (needsPdfCropping) {
      try {
        onProgress?.('Đang trích xuất hình ảnh gốc từ các trang PDF...');
        const pdfjs: any = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

        for (const q of rawQuestions) {
          const pdfId = q?.sourceImageId;
          const pageNum = q?.sourcePageNumber;
          if (!pdfId || !pdfFileMap[pdfId] || typeof pageNum !== 'number' || !Array.isArray(q?.sourceImageBox)) {
            continue;
          }
          const pageKey = `${pdfId}_${pageNum}`;
          if (pdfPageCanvasCache[pageKey]) continue;

          if (!pdfDocCache[pdfId]) {
            const buf = await pdfFileMap[pdfId].arrayBuffer();
            pdfDocCache[pdfId] = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
          }
          const pdfDoc = pdfDocCache[pdfId];
          if (pageNum >= 1 && pageNum <= pdfDoc.numPages) {
            const page = await pdfDoc.getPage(pageNum);
            const viewport = page.getViewport({ scale: 2.0 });
            const canvas = document.createElement('canvas');
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            const ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.fillStyle = '#ffffff';
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              await page.render({ canvasContext: ctx, viewport }).promise;
              pdfPageCanvasCache[pageKey] = canvas;
            }
          }
        }
      } catch (pdfErr) {
        console.warn('Could not render PDF pages for image cropping:', pdfErr);
      }
    }

    const hydratedQuestions: Question[] = await Promise.all(
      rawQuestions.map(async (q) => {
        let resolvedImage: string | undefined = q.image;
        const srcId = typeof q?.sourceImageId === 'string' ? q.sourceImageId.trim() : '';
        const box =
          Array.isArray(q?.sourceImageBox) && q.sourceImageBox.length === 4
            ? (q.sourceImageBox as [number, number, number, number])
            : undefined;

        if (!resolvedImage && srcId) {
          if (docxImageMap[srcId]) {
            resolvedImage = docxImageMap[srcId];
          } else if (pageImageMap[srcId] && box) {
            resolvedImage = await cropDataUrlByBox(pageImageMap[srcId], box);
          } else if (pdfFileMap[srcId] && typeof q.sourcePageNumber === 'number' && box) {
            const pageKey = `${srcId}_${q.sourcePageNumber}`;
            if (pdfPageCanvasCache[pageKey]) {
              resolvedImage = await cropCanvasByBox(pdfPageCanvasCache[pageKey], box);
            }
          }
        }

        const { sourceImageId: _id, sourcePageNumber: _pg, sourceImageBox: _box, ...cleanQuestion } = q;
        if (resolvedImage) {
          cleanQuestion.image = resolvedImage;
        }
        return cleanQuestion as Question;
      })
    );

    // Ensure all extracted images stay safely within Firestore document size limits
    return await fitQuestionImagesForStorage(hydratedQuestions);
  } catch (error: any) {
    console.error("Error in generateQuestionsFromFiles:", error);
    throw new Error(error.message || "Không thể kết nối tới máy chủ.");
  }
}

async function fileToBase64(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = error => reject(error);
  });
}

async function loadHeic2Any(): Promise<any> {
  if (typeof window !== 'undefined' && (window as any).heic2any) {
    return (window as any).heic2any;
  }
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js';
    script.async = true;
    script.onload = () => {
      if ((window as any).heic2any) {
        resolve((window as any).heic2any);
      } else {
        reject(new Error("heic2any was not loaded correctly from CDN"));
      }
    };
    script.onerror = () => {
      reject(new Error("Lỗi tải thư viện hỗ trợ giải mã ảnh HEIC (heic2any)."));
    };
    document.head.appendChild(script);
  });
}

async function compressAndConvertImage(file: File): Promise<{ data: string; mimeType: string }> {
  // If the file is HEIC/HEIF, we convert it to JPEG first using dynamic CDN heic2any library
  let targetFile: Blob | File = file;
  const ext = file.name.split('.').pop()?.toLowerCase();
  const isHeic = ['heic', 'heif'].includes(ext || '') || file.type === 'image/heic' || file.type === 'image/heif';

  if (isHeic) {
    try {
      const heic2any = await loadHeic2Any();
      const convertedBlob = await heic2any({
        blob: file,
        toType: 'image/jpeg',
        quality: 0.8
      });
      // heic2any might return an array if it's an animated HEIC, so we take the first element if it's an array
      const blobResult = Array.isArray(convertedBlob) ? convertedBlob[0] : convertedBlob;
      targetFile = new File([blobResult], file.name.replace(/\.(heic|heif)$/i, '.jpg'), { type: 'image/jpeg' });
    } catch (err) {
      console.error("Error converting HEIC to JPEG:", err);
      throw new Error(`Tệp tin HEIC không thể chuyển đổi được: ${err instanceof Error ? err.message : 'Lỗi giải mã hình ảnh iOS'}`);
    }
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = async () => {
        try {
          if ('decode' in img) {
            await img.decode().catch((err) => {
              console.warn("Image decode failed inside onload:", err);
            });
          }
        } catch (decodeErr) {
          console.warn("Error decoding image:", decodeErr);
        }

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error("Cannot get canvas context"));
          return;
        }

        // Limit maximum dimension to 1024px for fast upload, prompt response, and API compatibility
        const MAX_DIM = 1024;
        let width = img.naturalWidth || img.width || 0;
        let height = img.naturalHeight || img.height || 0;

        if (width <= 0 || height <= 0) {
          reject(new Error("Hình ảnh không có kích thước hợp lệ (0x0)."));
          return;
        }

        if (width > MAX_DIM || height > MAX_DIM) {
          if (width > height) {
            height = Math.round((height * MAX_DIM) / width);
            width = MAX_DIM;
          } else {
            width = Math.round((width * MAX_DIM) / height);
            height = MAX_DIM;
          }
        }

        canvas.width = width;
        canvas.height = height;
        
        try {
          ctx.drawImage(img, 0, 0, width, height);
        } catch (drawErr) {
          console.error("Error drawing image onto canvas:", drawErr);
          reject(new Error("Không thể dựng hình ảnh này lên canvas."));
          return;
        }
        
        // Convert with quality for an optimal balance. Fallback to image/png if Safari's toDataURL throws
        try {
          let dataUrl: string;
          let mimeTypeResult = 'image/jpeg';
          try {
            dataUrl = canvas.toDataURL('image/jpeg', 0.75);
          } catch (e) {
            console.warn("canvas.toDataURL('image/jpeg') failed, falling back to 'image/png':", e);
            dataUrl = canvas.toDataURL('image/png');
            mimeTypeResult = 'image/png';
          }

          const base64Parts = dataUrl.split(',');
          const base64Data = base64Parts.length > 1 ? base64Parts[1] : dataUrl;
          if (!base64Data) {
            reject(new Error("Không thể giải mã dữ liệu hình ảnh."));
            return;
          }
          resolve({
            data: base64Data,
            mimeType: mimeTypeResult
          });
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = () => {
        reject(new Error("Không thể giải mã hình ảnh này."));
      };
      img.src = e.target?.result as string;
    };
    reader.onerror = () => reject(new Error("Không thể đọc tệp hình ảnh."));
    reader.readAsDataURL(targetFile);
  });
}

// Client-side SVG cache, deduplication, concurrency throttle, and 429 cooldown
const clientSvgCache = new Map<string, string>();
const clientSvgInFlight = new Map<string, Promise<{ svgUrl: string; rateLimited?: boolean; error?: string }>>();
const CLIENT_SVG_MAX_CONCURRENT = 2;
let clientSvgActiveCount = 0;
const clientSvgQueue: Array<() => void> = [];
let clientSvgCooldownUntil = 0;

async function runWithClientSvgSlot<T>(task: () => Promise<T>): Promise<T> {
  if (clientSvgActiveCount >= CLIENT_SVG_MAX_CONCURRENT) {
    await new Promise<void>((resolve) => clientSvgQueue.push(resolve));
  }
  clientSvgActiveCount++;
  try {
    return await task();
  } finally {
    clientSvgActiveCount--;
    const next = clientSvgQueue.shift();
    if (next) next();
  }
}

export async function generateQuestionSvgDetailed(
  imagePrompt: string,
  question: string,
  options?: { bypassCooldown?: boolean }
): Promise<{ svgUrl: string; rateLimited?: boolean; error?: string }> {
  if (!imagePrompt || imagePrompt.trim().length <= 10) return { svgUrl: "" };
  const key = imagePrompt.trim().toLowerCase().replace(/\s+/g, ' ');

  const cached = clientSvgCache.get(key);
  if (cached) return { svgUrl: cached };

  if (!options?.bypassCooldown && Date.now() < clientSvgCooldownUntil) {
    return {
      svgUrl: "",
      rateLimited: true,
      error: "Hệ thống đang tạm giới hạn lượt vẽ hình. Bấm Thử lại sau ít giây.",
    };
  }

  const existing = clientSvgInFlight.get(key);
  if (existing) return existing;

  const promise = runWithClientSvgSlot(async () => {
    try {
      const response = await fetch('/api/gemini/generate-question-svg', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ imagePrompt, question }),
      });

      const data = await response.json().catch(() => ({}));
      if (response.status === 429 || data?.rateLimited) {
        const retrySec = Number(data?.retryAfterSeconds) || 20;
        clientSvgCooldownUntil = Date.now() + Math.min(retrySec, 30) * 1000;
        return {
          svgUrl: "",
          rateLimited: true,
          error: data?.error || "Hệ thống đang tạm quá tải lượt vẽ hình. Vui lòng thử lại sau ít giây.",
        };
      }

      if (response.ok && data?.svgUrl) {
        clientSvgCache.set(key, data.svgUrl);
        return { svgUrl: data.svgUrl };
      }
      return { svgUrl: "" };
    } catch {
      return { svgUrl: "" };
    }
  }).finally(() => {
    clientSvgInFlight.delete(key);
  });

  clientSvgInFlight.set(key, promise);
  return promise;
}

export async function generateQuestionSvg(imagePrompt: string, question: string): Promise<string> {
  const result = await generateQuestionSvgDetailed(imagePrompt, question);
  return result.svgUrl || "";
}

// Memory caches to prevent spamming Gemini API with identical requests
const performanceCache: Record<string, string> = {};
const studyAdviceCache: Record<string, string> = {};

export async function analyzeStudentPerformance(studentName: string, results: any[]): Promise<string> {
  const resultSummary = results.map(r => `${r.score || r.correctCount || 0}_${r.timestamp?.seconds || r.createdAt || ''}`).join(',');
  const cacheKey = `${studentName}_${results.length}_${resultSummary}`;
  if (performanceCache[cacheKey]) {
    console.log("[Gemini Cache] performanceCache hit!");
    return performanceCache[cacheKey];
  }

  try {
    const response = await fetch('/api/gemini/analyze-student-performance', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ studentName, results }),
    });
    
    if (!response.ok) {
      throw new Error("Không thể thực hiện phân tích lúc này.");
    }
    
    const data = await response.json();
    const analysis = data.analysis || "Không thể thực hiện phân tích lúc này.";
    performanceCache[cacheKey] = analysis;
    return analysis;
  } catch (error) {
    console.error("Error analyzing student performance:", error);
    return "Không thể thực hiện phân tích lúc này.";
  }
}

export async function getStudyAdvice(studentName: string, subject: Subject, topic: string, results: any[]): Promise<string> {
  const resultSummary = results.map(r => `${r.score || r.correctCount || 0}_${r.timestamp?.seconds || r.createdAt || ''}`).join(',');
  const cacheKey = `${studentName}_${subject}_${topic}_${results.length}_${resultSummary}`;
  if (studyAdviceCache[cacheKey]) {
    console.log("[Gemini Cache] studyAdviceCache hit!");
    return studyAdviceCache[cacheKey];
  }

  try {
    const response = await fetch('/api/gemini/get-study-advice', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ studentName, subject, topic, results }),
    });
    
    if (!response.ok) {
      throw new Error("Không thể lấy lời khuyên lúc này.");
    }
    
    const data = await response.json();
    const advice = data.advice || "Hãy cùng bắt đầu buổi ôn tập thật bổ ích nhé! 🌟";
    studyAdviceCache[cacheKey] = advice;
    return advice;
  } catch (error) {
    console.warn("Could not fetch study advice, using local fallback:", error);
    return "Chúc con ôn tập thật tốt và đạt kết quả cao nhất! 🌟";
  }
}

export async function verifyAndReplaceQuestion(
  question: Question,
  subject?: string
): Promise<{ hasError: boolean; correctedQuestion?: Question; message: string }> {
  try {
    const response = await fetch('/api/gemini/verify-and-replace-question', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ question, subject }),
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      throw new Error(errorData.error || "Không thể kiểm tra câu hỏi. Vui lòng thử lại.");
    }

    return await response.json();
  } catch (error: any) {
    console.error("Error in verifyAndReplaceQuestion:", error);
    throw new Error(error.message || "Không thể kết nối tới máy chủ.");
  }
}


