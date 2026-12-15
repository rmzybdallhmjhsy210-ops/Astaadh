import { scanMsgstoreBuffer } from './sqliteScanner';

export interface ParsedSmsEntry {
  id: string;
  address: string;
  contactName: string;
  body: string;
  dateIso: string;
  direction: 'inbox' | 'sent' | 'unknown';
}

export interface SmsParseReport {
  format: 'sms_backup_xml' | 'sms_json' | 'sms_csv' | 'mmssms_sqlite' | 'plain_text';
  entries: ParsedSmsEntry[];
  diagnosticMessage: string;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#10;/g, '\n')
    .replace(/&#13;/g, '')
    .replace(/&amp;/g, '&');
}

function extractXmlAttr(tag: string, attr: string): string {
  const re = new RegExp(`\\b${attr}="([^"]*)"`, 'i');
  const m = tag.match(re);
  if (m) return decodeXmlEntities(m[1]);
  const reSingle = new RegExp(`\\b${attr}='([^']*)'`, 'i');
  const m2 = tag.match(reSingle);
  return m2 ? decodeXmlEntities(m2[1]) : '';
}

export function parseSmsBackupXml(xmlText: string): ParsedSmsEntry[] {
  const entries: ParsedSmsEntry[] = [];
  const smsTags = xmlText.match(/<sms\b[^>]*>/gi) || [];

  for (let i = 0; i < smsTags.length; i++) {
    const tag = smsTags[i];
    const address = extractXmlAttr(tag, 'address').trim() || 'مرسل غير معروف';
    const contactName = extractXmlAttr(tag, 'contact_name').trim() || address;
    const body = extractXmlAttr(tag, 'body').trim();
    const rawDate = extractXmlAttr(tag, 'date');
    const rawType = extractXmlAttr(tag, 'type');

    if (!body) continue;

    const ms = Number(rawDate);
    const dateIso = !Number.isNaN(ms) && ms > 0 ? new Date(ms).toISOString() : new Date().toISOString();
    const direction: ParsedSmsEntry['direction'] =
      rawType === '1' ? 'inbox' : rawType === '2' ? 'sent' : 'unknown';

    entries.push({
      id: `sms-xml-${i}-${ms || Date.now()}`,
      address,
      contactName: contactName === '(Unknown)' ? address : contactName,
      body,
      dateIso,
      direction,
    });
  }

  return entries;
}

export function parseSmsJson(jsonText: string): ParsedSmsEntry[] {
  try {
    const parsed = JSON.parse(jsonText);
    const list: Array<Record<string, unknown>> = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.messages)
        ? parsed.messages
        : Array.isArray(parsed?.sms)
          ? parsed.sms
          : [];

    const entries: ParsedSmsEntry[] = [];
    for (let i = 0; i < list.length; i++) {
      const row = list[i];
      const body = String(row.body ?? row.text ?? row.message ?? row.content ?? '').trim();
      if (!body) continue;
      const address = String(row.address ?? row.phone ?? row.phoneNumber ?? row.sender ?? 'SMS').trim();
      const contactName = String(row.contactName ?? row.contact_name ?? row.name ?? address).trim();
      const rawDate = row.date ?? row.timestamp ?? row.sentAt;
      let dateIso = new Date().toISOString();
      if (typeof rawDate === 'number' && rawDate > 0) {
        dateIso = new Date(rawDate > 1e12 ? rawDate : rawDate * 1000).toISOString();
      } else if (typeof rawDate === 'string' && !Number.isNaN(Date.parse(rawDate))) {
        dateIso = new Date(rawDate).toISOString();
      }

      entries.push({
        id: `sms-json-${i}-${Date.now()}`,
        address,
        contactName,
        body,
        dateIso,
        direction: row.type === 2 || row.direction === 'sent' ? 'sent' : 'inbox',
      });
    }
    return entries;
  } catch {
    return [];
  }
}

export function parseSmsFileOrText(rawText: string, fileName = 'sms.txt'): SmsParseReport {
  const trimmed = rawText.trim();
  const lowerName = fileName.toLowerCase();

  if (lowerName.endsWith('.xml') || trimmed.includes('<smses') || trimmed.includes('<sms ')) {
    const entries = parseSmsBackupXml(trimmed);
    return {
      format: 'sms_backup_xml',
      entries,
      diagnosticMessage:
        entries.length > 0
          ? `تم استخراج ${entries.length} رسالة نصية SMS من ملف النسخة الاحتياطية XML.`
          : 'لم يتم العثور على وسوم <sms> صالحة داخل ملف XML.',
    };
  }

  if (lowerName.endsWith('.json') || trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const entries = parseSmsJson(trimmed);
    if (entries.length > 0) {
      return {
        format: 'sms_json',
        entries,
        diagnosticMessage: `تم تحليل ${entries.length} رسالة نصية SMS من ملف JSON.`,
      };
    }
  }

  // Fallback: line-by-line SMS paste or CSV ("sender,body" or "sender: body")
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 1);

  const entries: ParsedSmsEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const colonMatch = line.match(/^([+\d\w\u0600-\u06FF\s.-]{2,32})[:\t|]\s*(.+)$/);
    if (colonMatch) {
      entries.push({
        id: `sms-txt-${i}-${Date.now()}`,
        address: colonMatch[1].trim(),
        contactName: colonMatch[1].trim(),
        body: colonMatch[2].trim(),
        dateIso: new Date().toISOString(),
        direction: 'inbox',
      });
    } else {
      entries.push({
        id: `sms-txt-${i}-${Date.now()}`,
        address: 'رسالة SMS',
        contactName: 'رسالة نصية SMS',
        body: line,
        dateIso: new Date().toISOString(),
        direction: 'inbox',
      });
    }
  }

  return {
    format: 'plain_text',
    entries,
    diagnosticMessage: `تم استخراج ${entries.length} رسالة نصية SMS من النص المُدخل.`,
  };
}

export function scanMmssmsBuffer(buffer: ArrayBuffer, fileName: string): SmsParseReport {
  const scan = scanMsgstoreBuffer(buffer, fileName);
  const entries: ParsedSmsEntry[] = scan.extractedSnippets
    .filter((s) => s.detectedType === 'text')
    .map((s, idx) => ({
      id: `mmssms-${idx}-${Date.now()}`,
      address: 'mmssms.db',
      contactName: 'قاعدة بيانات SMS بالنظام',
      body: s.text,
      dateIso: new Date().toISOString(),
      direction: 'inbox',
    }));

  return {
    format: 'mmssms_sqlite',
    entries,
    diagnosticMessage:
      entries.length > 0
        ? `تم مسح قاعدة بيانات النظام ${fileName} (بما فيها الصفحات المحذوفة غير المفرّغة) واستخراج ${entries.length} رسالة نصية.`
        : scan.diagnosticMessage,
  };
}
