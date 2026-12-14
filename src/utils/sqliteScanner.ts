// Best-effort client-side scanner for unencrypted WhatsApp msgstore.db (SQLite 3)
// and honest detector for WhatsApp .crypt14 / .crypt15 encrypted backups.

export interface SqliteScanResult {
  format: 'sqlite3_unencrypted' | 'whatsapp_crypt14_15' | 'unknown';
  fileName: string;
  fileSize: number;
  extractedSnippets: Array<{
    id: string;
    text: string;
    detectedType: 'text' | 'audio' | 'image';
  }>;
  diagnosticMessage: string;
}

const SQLITE_HEADER = 'SQLite format 3';

export function scanMsgstoreBuffer(buffer: ArrayBuffer, fileName: string): SqliteScanResult {
  const bytes = new Uint8Array(buffer);
  const headerText = new TextDecoder('ascii').decode(bytes.slice(0, 16));
  const lowerName = fileName.toLowerCase();

  if (lowerName.endsWith('.crypt14') || lowerName.endsWith('.crypt15') || lowerName.endsWith('.crypt12')) {
    return {
      format: 'whatsapp_crypt14_15',
      fileName,
      fileSize: bytes.byteLength,
      extractedSnippets: [],
      diagnosticMessage:
        'هذا الملف مشفر بتشفير WhatsApp AES-GCM (.crypt14 / .crypt15). لا يمكن فكه دون ملف المفتاح key من مجلد النظام المحمي أو مفتاح النسخة المشفر ذي 64 خانة.',
    };
  }

  if (!headerText.startsWith(SQLITE_HEADER)) {
    return {
      format: 'unknown',
      fileName,
      fileSize: bytes.byteLength,
      extractedSnippets: [],
      diagnosticMessage:
        'الملف المحدد ليس قاعدة بيانات SQLite غير مشفرة (msgstore.db). تأكد من اختيار ملف msgstore.db مفكوك التشفير أو أرشيف .txt/.zip.',
    };
  }

  // Scan printable UTF-8 runs inside SQLite pages (up to first 4 MB for browser responsiveness)
  const sliceLen = Math.min(bytes.byteLength, 4 * 1024 * 1024);
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, sliceLen));

  // Extract meaningful Arabic or Latin chat-like runs (>= 8 chars, avoiding SQL schema keywords)
  const runs = decoded.match(/[\u0600-\u06FFa-zA-Z0-9\s.,!?؟،:\-_/]{8,260}/g) || [];
  const seen = new Set<string>();
  const extractedSnippets: SqliteScanResult['extractedSnippets'] = [];

  for (const rawRun of runs) {
    const clean = rawRun.trim();
    if (clean.length < 8) continue;
    if (/^(CREATE TABLE|CREATE INDEX|PRAGMA|sqlite_|INSERT INTO|SELECT |DROP )/i.test(clean)) continue;
    if (/^[0-9\s\-_:/.]+$/.test(clean)) continue;
    if (seen.has(clean)) continue;
    seen.add(clean);

    const lower = clean.toLowerCase();
    let detectedType: 'text' | 'audio' | 'image' = 'text';
    if (lower.includes('.opus') || lower.includes('ptt-') || lower.includes('audio/')) {
      detectedType = 'audio';
    } else if (lower.includes('.jpg') || lower.includes('img-') || lower.includes('image/')) {
      detectedType = 'image';
    }

    extractedSnippets.push({
      id: `sql-${extractedSnippets.length + 1}`,
      text: clean,
      detectedType,
    });

    if (extractedSnippets.length >= 60) break;
  }

  return {
    format: 'sqlite3_unencrypted',
    fileName,
    fileSize: bytes.byteLength,
    extractedSnippets,
    diagnosticMessage:
      extractedSnippets.length > 0
        ? `تم فحص قاعدة بيانات SQLite بنجاح واستخراج ${extractedSnippets.length} سجلًا نصيًا ومرجع وسائط.`
        : 'تم التعرف على ترويسة SQLite 3، لكن لم يتم العثور على نصوص رسائل مقروءة داخل الصفحات المفحوصة.',
  };
}
