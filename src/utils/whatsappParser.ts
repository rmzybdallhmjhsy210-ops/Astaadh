import { MessageFilterOptions, RecoveredMessage, RecoverySource, RecoveryStats } from '../types/recovery';

const BIDI_MARKS_REGEX = /[\uFEFF\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

// Matches:
// [14/12/2026, 08:30:12] Sender: Message
// 14/12/2026, 8:30 ص - Sender: Message
// 14/12/2026، 8:30 ص - Sender: Message (Arabic comma)
// 2026-12-14, 08:30 - Sender: Message
// 14.12.2026 08:30 - Sender: Message
const LINE_PATTERNS: RegExp[] = [
  /^\[(\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4})[,،\s]+([^\]]+)\]\s+([^:]+?):\s*(.*)$/,
  /^(\d{1,4}[\/.\-]\d{1,2}[\/.\-]\d{1,4})[,،\s]+([^\-]+?)\s+-\s+([^:]+?):\s*(.*)$/,
];

const DELETED_MARKERS = [
  'تم حذف هذه الرسالة',
  'حُذفت هذه الرسالة',
  'لقد حذفت هذه الرسالة',
  'حذفت هذه الرسالة',
  'تم مسح هذه الرسالة',
  'this message was deleted',
  'you deleted this message',
  'message was deleted',
];

const MEDIA_OMITTED_MARKERS = [
  'تم استبعاد الوسائط',
  '<تم استبعاد الوسائط>',
  '<media omitted>',
  'media omitted',
];

export interface ParsedWhatsAppEntry {
  sender: string;
  rawDate: string;
  rawTime: string;
  body: string;
  type: 'text' | 'audio' | 'image';
  isDeletedMarker: boolean;
  isMediaOmitted: boolean;
  attachmentFileName?: string;
  isoTimestamp: string;
}

export interface WhatsAppParseReport {
  chatName: string;
  totalLinesScanned: number;
  entries: ParsedWhatsAppEntry[];
  deletedMarkersFound: number;
  mediaAttachmentsFound: number;
  textMessagesFound: number;
}

function normalizeDigits(input: string): string {
  return input.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

export function cleanBidi(input: string): string {
  return normalizeDigits(input.replace(BIDI_MARKS_REGEX, '')).trim();
}

export function parseWhatsAppTimestamp(rawDate: string, rawTime: string): string {
  const dateParts = cleanBidi(rawDate)
    .split(/[\/.\-]/)
    .map((p) => parseInt(p, 10));
  if (dateParts.length !== 3 || dateParts.some(Number.isNaN)) {
    return new Date().toISOString();
  }

  let day: number;
  let month: number;
  let year: number;

  if (dateParts[0] >= 1900) {
    // YYYY/MM/DD
    year = dateParts[0];
    month = dateParts[1];
    day = dateParts[2];
  } else {
    day = dateParts[0];
    month = dateParts[1];
    year = dateParts[2];
    if (year < 100) year += 2000;
    // Handle MM/DD/YYYY when second component > 12
    if (month > 12 && day <= 12) {
      const tmp = day;
      day = month;
      month = tmp;
    }
  }

  const normalizedTime = cleanBidi(rawTime)
    .replace('ص', 'AM')
    .replace('م', 'PM')
    .trim();

  const timeMatch = normalizedTime.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
  let hours = 12;
  let minutes = 0;
  let seconds = 0;

  if (timeMatch) {
    hours = parseInt(timeMatch[1], 10);
    minutes = parseInt(timeMatch[2], 10);
    seconds = timeMatch[3] ? parseInt(timeMatch[3], 10) : 0;
    const meridiem = timeMatch[4]?.toUpperCase();
    if (meridiem === 'PM' && hours < 12) hours += 12;
    if (meridiem === 'AM' && hours === 12) hours = 0;
  }

  const dt = new Date(year, Math.max(0, month - 1), day, hours, minutes, seconds);
  if (Number.isNaN(dt.getTime())) {
    return new Date().toISOString();
  }
  return dt.toISOString();
}

function detectAttachmentFileName(body: string): string | undefined {
  const attachedMatch = body.match(/<(?:attached|مرفق):\s*([^>]+)>/i);
  if (attachedMatch) return attachedMatch[1].trim();

  const fileMatch = body.match(/((?:PTT|AUD|IMG|VID|STK|DOC)-\d+-[A-Za-z0-9_-]+\.[a-z0-9]{2,5})/i);
  if (fileMatch) return fileMatch[1].trim();

  const genericMedia = body.match(/([^\s<>]+\.(?:opus|ogg|mp3|m4a|wav|aac|jpg|jpeg|png|webp))/i);
  if (genericMedia) return genericMedia[1].trim();

  return undefined;
}

function classifyBodyType(body: string, attachmentFileName?: string): 'text' | 'audio' | 'image' {
  const target = (attachmentFileName || body).toLowerCase();
  if (
    target.endsWith('.opus') ||
    target.endsWith('.ogg') ||
    target.endsWith('.mp3') ||
    target.endsWith('.m4a') ||
    target.endsWith('.wav') ||
    target.endsWith('.aac') ||
    target.includes('ptt-') ||
    target.includes('aud-') ||
    target.includes('رسالة صوتية') ||
    target.includes('voice note')
  ) {
    return 'audio';
  }
  if (
    target.endsWith('.jpg') ||
    target.endsWith('.jpeg') ||
    target.endsWith('.png') ||
    target.endsWith('.webp') ||
    target.includes('img-') ||
    target.includes('صورة')
  ) {
    return 'image';
  }
  return 'text';
}

export function parseWhatsAppChatExport(rawText: string, fileName = 'محادثة مستوردة'): WhatsAppParseReport {
  const lines = rawText.split(/\r?\n/);
  const entries: ParsedWhatsAppEntry[] = [];
  let current: ParsedWhatsAppEntry | null = null;

  const cleanChatName = fileName
    .replace(/\.(txt|zip)$/i, '')
    .replace(/^WhatsApp Chat with\s+/i, '')
    .replace(/^دردشة واتساب مع\s+/i, '')
    .trim() || 'محادثة واتساب';

  const finalizeCurrent = () => {
    if (!current) return;
    const lower = current.body.toLowerCase();
    current.isDeletedMarker = DELETED_MARKERS.some((marker) => lower.includes(marker));
    current.isMediaOmitted = MEDIA_OMITTED_MARKERS.some((marker) => lower.includes(marker));
    current.attachmentFileName = detectAttachmentFileName(current.body);
    current.type = classifyBodyType(current.body, current.attachmentFileName);
    entries.push(current);
    current = null;
  };

  for (const rawLine of lines) {
    const line = cleanBidi(rawLine);
    if (!line) continue;

    let matched: RegExpMatchArray | null = null;
    for (const pattern of LINE_PATTERNS) {
      matched = line.match(pattern);
      if (matched) break;
    }

    if (matched) {
      finalizeCurrent();
      const [, rawDate, rawTime, sender, body] = matched;
      current = {
        sender: cleanBidi(sender),
        rawDate: rawDate.trim(),
        rawTime: rawTime.trim(),
        body: cleanBidi(body),
        type: 'text',
        isDeletedMarker: false,
        isMediaOmitted: false,
        isoTimestamp: parseWhatsAppTimestamp(rawDate, rawTime),
      };
    } else if (current) {
      current.body = `${current.body}\n${line}`;
    }
  }
  finalizeCurrent();

  let deletedMarkersFound = 0;
  let mediaAttachmentsFound = 0;
  let textMessagesFound = 0;

  for (const entry of entries) {
    if (entry.isDeletedMarker) deletedMarkersFound++;
    if (entry.type === 'audio' || entry.type === 'image' || entry.attachmentFileName || entry.isMediaOmitted) {
      mediaAttachmentsFound++;
    } else if (!entry.isDeletedMarker) {
      textMessagesFound++;
    }
  }

  return {
    chatName: cleanChatName,
    totalLinesScanned: lines.length,
    entries,
    deletedMarkersFound,
    mediaAttachmentsFound,
    textMessagesFound,
  };
}

export function isPreInstallSource(source: RecoverySource): boolean {
  return (
    source === 'backup_archive' ||
    source === 'media_folder_scan' ||
    source === 'sqlite_msgstore' ||
    source === 'sms_backup' ||
    source === 'sms_inbox' ||
    source === 'system_file_scan'
  );
}

export function filterMessages(
  messages: RecoveredMessage[],
  options: MessageFilterOptions
): RecoveredMessage[] {
  const q = options.query.trim().toLowerCase();
  const scope = options.deletionScope || 'deleted_only';
  const channelFilter = options.channel || 'all';

  return messages.filter((msg) => {
    const msgChannel = msg.channel || (msg.source === 'sms_inbox' || msg.source === 'sms_backup' ? 'sms' : 'whatsapp');
    if (scope === 'deleted_only' && !msg.isDeletedBySender) return false;
    if (scope === 'buffered_only' && msg.isDeletedBySender) return false;
    if (channelFilter !== 'all' && msgChannel !== channelFilter) return false;
    if (options.type !== 'all' && msg.type !== options.type) return false;
    if (options.sourceGroup === 'pre_install' && !isPreInstallSource(msg.source)) return false;
    if (options.sourceGroup === 'live' && isPreInstallSource(msg.source)) return false;
    if (options.chatName !== 'all' && msg.chatName !== options.chatName) return false;

    if (q) {
      const haystack = `${msg.chatName} ${msg.sender} ${msg.phoneNumber || ''} ${msg.content} ${msg.mediaFileName || ''}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export function computeRecoveryStats(messages: RecoveredMessage[]): RecoveryStats {
  let deletedTotal = 0;
  let bufferedTotal = 0;
  let textCount = 0;
  let smsCount = 0;
  let audioCount = 0;
  let imageCount = 0;
  let preInstallCount = 0;
  let liveCount = 0;
  const chatSet = new Set<string>();

  for (const msg of messages) {
    const msgChannel = msg.channel || (msg.source === 'sms_inbox' || msg.source === 'sms_backup' ? 'sms' : 'whatsapp');
    if (msg.isDeletedBySender) {
      deletedTotal++;
      if (msgChannel === 'sms') smsCount++;
      if (msg.type === 'text') textCount++;
      if (msg.type === 'audio') audioCount++;
      if (msg.type === 'image') imageCount++;
      if (isPreInstallSource(msg.source)) preInstallCount++;
      else liveCount++;
      chatSet.add(msg.chatName);
    } else {
      bufferedTotal++;
    }
  }

  return {
    total: messages.length,
    deletedTotal,
    bufferedTotal,
    textCount,
    smsCount,
    audioCount,
    imageCount,
    preInstallCount,
    liveCount,
    uniqueChats: Array.from(chatSet),
  };
}

export function formatBytesArabic(bytes?: number): string {
  if (!bytes || bytes <= 0) return '0 بايت';
  if (bytes < 1024) return `${bytes} بايت`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} ك.ب`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} م.ب`;
}
