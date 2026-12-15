import JSZip from 'jszip';
import { RecoveredMessage } from '../types/recovery';
import { sha256Hex } from './cryptoVault';
import { cleanBidi, parseWhatsAppChatExport } from './whatsappParser';

export interface ZipExtractionResult {
  recoveredMessages: RecoveredMessage[];
  recoveredCount: number;
  deletedMarkersCount: number;
  mediaRecoveredCount: number;
  summaryDetails: string;
}

function inferMimeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.opus') || lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x4000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function decodeTextBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le', { fatal: false }).decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(bytes);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

export function isZipBuffer(buffer: ArrayBuffer, fileName: string, mimeType = ''): boolean {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.zip') || mimeType.toLowerCase().includes('zip')) {
    return true;
  }
  const u8 = new Uint8Array(buffer);
  return (
    u8.length >= 4 &&
    u8[0] === 0x50 &&
    u8[1] === 0x4b &&
    ((u8[2] === 0x03 && u8[3] === 0x04) || (u8[2] === 0x05 && u8[3] === 0x06))
  );
}

export async function extractWhatsAppZipArchive(
  buffer: ArrayBuffer,
  fileName: string,
  onProgress?: (msg: string) => void
): Promise<ZipExtractionResult> {
  if (!buffer || buffer.byteLength === 0) {
    throw new Error(`الملف «${fileName}» فارغ (0 بايت). تأكد من تنزيله بالكامل على ذاكرة الهاتف ثم أعد المحاولة.`);
  }

  onProgress?.(`جاري فك ضغط الملف: ${fileName}...`);

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.toLowerCase().includes('encrypted')) {
      throw new Error(`ملف ${fileName} محمي بكلمة مرور ولا يمكن فك ضغطه دون إزالة الحماية أولاً.`);
    }
    throw new Error(`تعذر قراءة ملف ZIP (${fileName}). تأكد أن الملف مكتمل التحميل وليس تالفاً.`);
  }

  const entries = Object.entries(zip.files).filter(([, z]) => !z.dir);
  if (entries.length === 0) {
    return {
      recoveredMessages: [],
      recoveredCount: 0,
      deletedMarkersCount: 0,
      mediaRecoveredCount: 0,
      summaryDetails: `ملف ${fileName} فارغ ولا يحتوي على ملفات محادثة أو وسائط.`,
    };
  }

  const txtEntries: Array<{ name: string; entry: JSZip.JSZipObject }> = [];
  const mediaEntries: Array<{ baseName: string; entry: JSZip.JSZipObject }> = [];

  for (const [entryName, zipEntry] of entries) {
    const baseName = entryName.split('/').pop() || entryName;
    const lowerEntry = baseName.toLowerCase();
    if (lowerEntry.endsWith('.txt')) {
      txtEntries.push({ name: baseName, entry: zipEntry });
    } else if (/\.(opus|ogg|mp3|m4a|wav|aac|jpg|jpeg|png|webp)$/i.test(lowerEntry)) {
      mediaEntries.push({ baseName, entry: zipEntry });
    }
  }

  // Prioritize _chat.txt or WhatsApp chat exports first
  txtEntries.sort((a, b) => {
    const aScore = a.name.toLowerCase().includes('chat') || a.name.includes('دردشة') ? 0 : 1;
    const bScore = b.name.toLowerCase().includes('chat') || b.name.includes('دردشة') ? 0 : 1;
    return aScore - bScore;
  });

  onProgress?.(`تم العثور على ${txtEntries.length} ملف نصي و${mediaEntries.length} ملف وسائط...`);

  // Cap embedded media conversion at 80 files / 6MB each to prevent Android WebView OOM
  const MAX_MEDIA_EMBED = 80;
  const MAX_MEDIA_BYTES = 6 * 1024 * 1024;
  const mediaMap = new Map<string, { dataUrl?: string; size: number; mime: string; originalName: string }>();

  for (let i = 0; i < Math.min(mediaEntries.length, MAX_MEDIA_EMBED); i++) {
    const { baseName, entry } = mediaEntries[i];
    try {
      const u8 = await entry.async('uint8array');
      const mime = inferMimeFromName(baseName);
      const dataUrl =
        u8.byteLength > 0 && u8.byteLength <= MAX_MEDIA_BYTES
          ? `data:${mime};base64,${uint8ToBase64(u8)}`
          : undefined;
      mediaMap.set(baseName.toLowerCase(), {
        dataUrl,
        size: u8.byteLength,
        mime,
        originalName: baseName,
      });
    } catch {
      // Skip corrupted media entry safely without failing entire archive
    }
  }

  const staged: RecoveredMessage[] = [];
  let deletedMarkers = 0;
  let mediaRecovered = 0;
  const MAX_ENTRIES_PER_TXT = 1500;

  for (const txt of txtEntries) {
    onProgress?.(`جاري تحليل سجل المحادثة: ${txt.name}...`);
    const rawBytes = await txt.entry.async('uint8array');
    const rawChatTxt = decodeTextBytes(rawBytes);
    if (!rawChatTxt.trim()) continue;

    const txtLabel = /^_?chat\.txt$/i.test(txt.name)
      ? fileName.replace(/\.zip$/i, '') || txt.name
      : txt.name;
    const report = parseWhatsAppChatExport(rawChatTxt, txtLabel);
    deletedMarkers += report.deletedMarkersFound;

    if (report.entries.length > 0) {
      // Keep ALL deleted markers + their immediate context, and fill up to MAX_ENTRIES_PER_TXT from newest entries
      const indicesToKeep = new Set<number>();
      if (report.entries.length <= MAX_ENTRIES_PER_TXT) {
        for (let i = 0; i < report.entries.length; i++) indicesToKeep.add(i);
      } else {
        for (let i = 0; i < report.entries.length; i++) {
          if (report.entries[i].isDeletedMarker) {
            if (i > 0) indicesToKeep.add(i - 1);
            indicesToKeep.add(i);
            if (i + 1 < report.entries.length) indicesToKeep.add(i + 1);
          }
        }
        for (let i = report.entries.length - 1; i >= 0 && indicesToKeep.size < MAX_ENTRIES_PER_TXT; i--) {
          indicesToKeep.add(i);
        }
      }

      const orderedIndices = Array.from(indicesToKeep).sort((a, b) => a - b);
      for (let idxPos = 0; idxPos < orderedIndices.length; idxPos++) {
        const i = orderedIndices[idxPos];
        if (idxPos > 0 && idxPos % 250 === 0) {
          onProgress?.(`جاري استخراج الرسائل (${idxPos} / ${orderedIndices.length})...`);
        }
        const entry = report.entries[i];
        const prevEntry = i > 0 ? report.entries[i - 1] : null;
        const matchedMedia = entry.attachmentFileName
          ? mediaMap.get(entry.attachmentFileName.toLowerCase())
          : undefined;

        const id = `zip-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
        const content = entry.isDeletedMarker
          ? [
              `أثر رسالة محذوفة (${entry.body})`,
              prevEntry ? `السياق السابق (${prevEntry.sender}): ${prevEntry.body}` : '',
            ]
              .filter(Boolean)
              .join('\n')
          : entry.body;

        const hash = await sha256Hex(`${id}:${entry.sender}:${entry.isoTimestamp}:${content}`);
        if (matchedMedia) mediaRecovered++;

        staged.push({
          id,
          channel: 'whatsapp',
          chatName: report.chatName,
          sender: entry.sender,
          type: entry.type,
          content,
          mediaDataUrl: matchedMedia?.dataUrl,
          mediaFileName: entry.attachmentFileName,
          mediaSizeBytes: matchedMedia?.size,
          audioDurationSec: entry.type === 'audio' ? 5 : undefined,
          sentAt: entry.isoTimestamp,
          deletedAt: entry.isoTimestamp,
          source: 'backup_archive',
          isDeletedBySender: entry.isDeletedMarker,
          isStarred: entry.isDeletedMarker,
          sha256Hash: hash.slice(0, 16),
        });
      }
    } else {
      // Fallback: raw lines if .txt inside ZIP doesn't follow standard WhatsApp date prefix
      const rawLines = rawChatTxt
        .split(/\r?\n/)
        .map(cleanBidi)
        .filter((l) => l.length > 1)
        .slice(0, 500);
      for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i];
        const isDel = /تم حذف|حُذفت|message was deleted/i.test(line);
        if (isDel) deletedMarkers++;
        const id = `zipraw-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
        const hash = await sha256Hex(`${id}:${line}`);
        staged.push({
          id,
          channel: 'whatsapp',
          chatName: report.chatName,
          sender: report.chatName,
          type: 'text',
          content: line,
          sentAt: new Date().toISOString(),
          deletedAt: new Date().toISOString(),
          source: 'backup_archive',
          isDeletedBySender: isDel,
          isStarred: isDel,
          sha256Hash: hash.slice(0, 16),
        });
      }
    }
  }

  for (const [, mData] of mediaMap.entries()) {
    const alreadyLinked = staged.some(
      (m) => m.mediaFileName?.toLowerCase() === mData.originalName.toLowerCase()
    );
    if (alreadyLinked) continue;
    const isAudio = mData.mime.startsWith('audio/');
    const id = `zipm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const hash = await sha256Hex(`${id}:${mData.originalName}:${mData.size}`);
    mediaRecovered++;
    staged.push({
      id,
      channel: 'whatsapp',
      chatName: fileName.replace(/\.zip$/i, ''),
      sender: 'أرشيف الوسائط',
      type: isAudio ? 'audio' : 'image',
      content: isAudio
        ? `ملف صوتي متبقٍ بالأرشيف غير مرتبط بنص المحادثة (${mData.originalName})`
        : `صورة متبقية بالأرشيف غير مرتبطة بنص المحادثة (${mData.originalName})`,
      mediaDataUrl: mData.dataUrl,
      mediaFileName: mData.originalName,
      mediaSizeBytes: mData.size,
      audioDurationSec: isAudio ? 4 : undefined,
      sentAt: new Date().toISOString(),
      deletedAt: new Date().toISOString(),
      source: 'backup_archive',
      isDeletedBySender: true,
      isStarred: false,
      sha256Hash: hash.slice(0, 16),
    });
  }

  const nonDeletedCount = staged.filter((m) => !m.isDeletedBySender).length;
  const deletedOnlyCount = staged.filter((m) => m.isDeletedBySender).length;

  return {
    recoveredMessages: staged,
    recoveredCount: staged.length,
    deletedMarkersCount: deletedMarkers,
    mediaRecoveredCount: mediaRecovered,
    summaryDetails:
      staged.length > 0
        ? `تم فك ضغط الأرشيف: ${deletedOnlyCount} علامة حذف/ملف غير مرتبط، و${nonDeletedCount} رسالة عادية غير محذوفة (مفصولة عن المحذوفات).`
        : `تم فتح ${fileName} (${entries.length} ملف)، لكنه لا يحتوي على نصوص محادثة .txt أو وسائط مدعومة.`,
  };
}
