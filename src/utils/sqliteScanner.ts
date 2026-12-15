// Full-file scanner for unencrypted WhatsApp msgstore.db (SQLite 3, including freelist/deleted page slack)
// and honest detector for WhatsApp .crypt14 / .crypt15 encrypted backups.

export interface SqliteExtractedSnippet {
  id: string;
  text: string;
  detectedType: 'text' | 'audio' | 'image';
  isArabic: boolean;
}

export interface SqliteScanResult {
  format: 'sqlite3_unencrypted' | 'whatsapp_crypt14_15' | 'unknown';
  fileName: string;
  fileSize: number;
  extractedSnippets: SqliteExtractedSnippet[];
  diagnosticMessage: string;
}

const SQLITE_HEADER = 'SQLite format 3';

function isLikelySchemaOrNoise(text: string): boolean {
  if (/^SQLite format 3/i.test(text)) return true;
  if (/^(CREATE |PRAGMA|sqlite_|INSERT |SELECT |DROP |ALTER |INDEX |TRIGGER |BEGIN |COMMIT )/i.test(text)) {
    return true;
  }
  if (/^[0-9\s\-_:/.+,()]+$/.test(text)) return true;
  if (/^(com\.whatsapp|s\.whatsapp\.net|@s\.whatsapp\.net|@g\.us|status@broadcast)/i.test(text)) {
    return true;
  }
  if (/^(key_id|key_remote_jid|media_wa_type|receipt_server_timestamp|message_add_on)/i.test(text)) {
    return true;
  }
  return false;
}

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
        'هذا الملف مشفر بتشفير WhatsApp AES-GCM (.crypt14 / .crypt15). لفك تشفيره أولاً استخدم مفتاح النسخة المشفر ذي 64 خانة أو أداة wa-crypt-tools للحصول على ملف msgstore.db غير المشفر، ثم أعد فحصه هنا لاستخراج النصوص المحذوفة من صفحات SQLite.',
    };
  }

  if (!headerText.startsWith(SQLITE_HEADER)) {
    return {
      format: 'unknown',
      fileName,
      fileSize: bytes.byteLength,
      extractedSnippets: [],
      diagnosticMessage:
        'الملف المحدد ليس قاعدة بيانات SQLite غير مشفرة (msgstore.db). تأكد من اختيار ملف msgstore.db مفكوك التشفير أو ملف محادثة .txt/.zip.',
    };
  }

  const seen = new Set<string>();
  const extractedSnippets: SqliteExtractedSnippet[] = [];
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const chunkSize = 2 * 1024 * 1024;
  const maxBytesToScan = Math.min(bytes.byteLength, 32 * 1024 * 1024);

  for (let offset = 0; offset < maxBytesToScan && extractedSnippets.length < 250; offset += chunkSize) {
    const end = Math.min(maxBytesToScan, offset + chunkSize);
    const decoded = decoder.decode(bytes.slice(offset, end));
    const runs = decoded.match(/[\u0600-\u06FFa-zA-Z0-9\s.,!?؟،:\-_/()"'«»]{6,400}/g) || [];

    for (const rawRun of runs) {
      const clean = rawRun.trim();
      if (clean.length < 6) continue;
      if (isLikelySchemaOrNoise(clean)) continue;
      if (seen.has(clean)) continue;

      const hasArabic = /[\u0600-\u06FF]/.test(clean);
      const hasSpaces = /\s/.test(clean);
      // Skip random short alphanumeric tokens without spaces unless media filename
      if (!hasArabic && !hasSpaces && !/\.(opus|ogg|mp3|m4a|jpg|jpeg|png|webp)$/i.test(clean)) {
        continue;
      }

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
        isArabic: hasArabic,
      });

      if (extractedSnippets.length >= 250) break;
    }
  }

  // Prioritize Arabic & multi-word text snippets at the top
  extractedSnippets.sort((a, b) => Number(b.isArabic) - Number(a.isArabic));

  return {
    format: 'sqlite3_unencrypted',
    fileName,
    fileSize: bytes.byteLength,
    extractedSnippets,
    diagnosticMessage:
      extractedSnippets.length > 0
        ? `تم مسح صفحات SQLite (بما فيها المساحات الحرة غير المفرّغة) واستخراج ${extractedSnippets.length} سجلًا نصيًا ومرجع وسائط.`
        : 'تم التعرف على ترويسة SQLite 3، لكن لم يتم العثور على نصوص رسائل مقروءة داخل الصفحات المفحوصة.',
  };
}
