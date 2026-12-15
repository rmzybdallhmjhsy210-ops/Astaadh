import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import {
  computeRecoveryStats,
  filterMessages,
  parseWhatsAppChatExport,
} from './whatsappParser';
import {
  decryptPayload,
  encryptPayload,
  generateSaltBase64,
} from './cryptoVault';
import { scanMsgstoreBuffer } from './sqliteScanner';
import { parseSmsFileOrText, scanMmssmsBuffer } from './smsParser';
import { extractWhatsAppZipArchive, isZipBuffer } from './zipChatExtractor';
import { RecoveredMessage } from '../types/recovery';

test('parseWhatsAppChatExport detects Arabic deleted markers, audio, and image attachments', () => {
  const sample = [
    '\u200e14/12/2026, 9:15 ص - خالد: مرحباً، كيف الحال؟',
    '14/12/2026, 9:16 ص - خالد: تم حذف هذه الرسالة',
    '14/12/2026, 9:17 ص - خالد: <مرفق: PTT-20261214-WA0001.opus>',
    '14/12/2026, 9:18 ص - سارة: <attached: IMG-20261214-WA0002.jpg>',
  ].join('\n');

  const report = parseWhatsAppChatExport(sample, 'دردشة واتساب مع خالد.txt');
  assert.equal(report.chatName, 'خالد');
  assert.equal(report.entries.length, 4);
  assert.equal(report.deletedMarkersFound, 1);
  assert.equal(report.mediaAttachmentsFound, 2);
  assert.equal(report.entries[1].isDeletedMarker, true);
  assert.equal(report.entries[2].type, 'audio');
  assert.equal(report.entries[2].attachmentFileName, 'PTT-20261214-WA0001.opus');
  assert.equal(report.entries[3].type, 'image');
  assert.equal(report.entries[3].attachmentFileName, 'IMG-20261214-WA0002.jpg');
});

test('parseWhatsAppChatExport handles iOS bracket format and multi-line messages', () => {
  const sample = [
    '[12/14/26, 8:30:15 PM] Omar: First line of deleted note',
    'Second line continuation',
    '[12/14/26, 8:31:00 PM] Omar: This message was deleted',
  ].join('\n');

  const report = parseWhatsAppChatExport(sample, 'WhatsApp Chat with Omar.txt');
  assert.equal(report.chatName, 'Omar');
  assert.equal(report.entries.length, 2);
  assert.match(report.entries[0].body, /Second line continuation/);
  assert.equal(report.entries[1].isDeletedMarker, true);
});

test('encryptPayload and decryptPayload round-trip via AES-256-GCM and reject wrong PIN', async () => {
  const salt = generateSaltBase64();
  const payload = [{ id: 'm1', content: 'رسالة سرية مسترجعة' }];

  const encrypted = await encryptPayload(payload, '2026', salt);
  assert.ok(encrypted.ivBase64.length > 0);
  assert.ok(encrypted.ciphertextBase64.length > 0);

  const decrypted = await decryptPayload<typeof payload>(
    encrypted.ivBase64,
    encrypted.ciphertextBase64,
    '2026',
    salt
  );
  assert.deepEqual(decrypted, payload);

  await assert.rejects(() =>
    decryptPayload(encrypted.ivBase64, encrypted.ciphertextBase64, '9999', salt)
  );
});

test('scanMsgstoreBuffer identifies .crypt14 encrypted files and unencrypted SQLite3 text', () => {
  const cryptBuf = new Uint8Array([1, 2, 3, 4]).buffer;
  const cryptRes = scanMsgstoreBuffer(cryptBuf, 'msgstore.db.crypt14');
  assert.equal(cryptRes.format, 'whatsapp_crypt14_15');
  assert.equal(cryptRes.extractedSnippets.length, 0);

  const fakeSqlite =
    'SQLite format 3\0CREATE TABLE messages (id INTEGER)\0com.whatsapp\0رسالة نصية مهمة مسترجعة من القاعدة\0\0PTT-20261214-WA0011.opus\0';
  const sqliteBytes = new TextEncoder().encode(fakeSqlite).buffer;
  const sqlRes = scanMsgstoreBuffer(sqliteBytes, 'msgstore.db');
  assert.equal(sqlRes.format, 'sqlite3_unencrypted');
  assert.ok(sqlRes.extractedSnippets.length >= 2);
  assert.equal(sqlRes.extractedSnippets[0].isArabic, true);
  assert.equal(
    sqlRes.extractedSnippets.some((s) => s.text.includes('CREATE TABLE') || s.text === 'com.whatsapp'),
    false
  );
});

test('filterMessages and computeRecoveryStats separate confirmed deleted messages from buffered non-deleted ones', () => {
  const sample: RecoveredMessage[] = [
    {
      id: '1',
      chatName: 'خالد',
      sender: 'خالد',
      type: 'text',
      content: 'موعد الاجتماع الساعة 4',
      sentAt: '2026-12-14T08:00:00Z',
      deletedAt: '2026-12-14T08:05:00Z',
      source: 'live_notification',
      isDeletedBySender: true,
      isStarred: false,
      sha256Hash: 'abc1',
    },
    {
      id: '2',
      chatName: 'سارة',
      sender: 'سارة',
      type: 'audio',
      content: 'ملف صوتي قديم',
      sentAt: '2026-12-10T08:00:00Z',
      deletedAt: '2026-12-10T08:05:00Z',
      source: 'backup_archive',
      isDeletedBySender: true,
      isStarred: true,
      sha256Hash: 'abc2',
    },
    {
      id: '3',
      chatName: 'فهد',
      sender: 'فهد',
      type: 'text',
      content: 'رسالة مستلمة عادية لم تُحذف',
      sentAt: '2026-12-14T09:00:00Z',
      deletedAt: '2026-12-14T09:00:00Z',
      source: 'live_notification',
      isDeletedBySender: false,
      isStarred: false,
      sha256Hash: 'abc3',
    },
  ];

  const stats = computeRecoveryStats(sample);
  assert.equal(stats.total, 3);
  assert.equal(stats.deletedTotal, 2);
  assert.equal(stats.bufferedTotal, 1);
  assert.equal(stats.preInstallCount, 1);
  assert.equal(stats.liveCount, 1);

  const defaultDeletedOnly = filterMessages(sample, {
    query: '',
    type: 'all',
    sourceGroup: 'all',
    chatName: 'all',
  });
  assert.equal(defaultDeletedOnly.length, 2);
  assert.equal(defaultDeletedOnly.some((m) => m.id === '3'), false);

  const onlyBuffered = filterMessages(sample, {
    query: '',
    type: 'all',
    sourceGroup: 'all',
    chatName: 'all',
    deletionScope: 'buffered_only',
  });
  assert.equal(onlyBuffered.length, 1);
  assert.equal(onlyBuffered[0].id, '3');

  const onlyPreInstallAudio = filterMessages(sample, {
    query: 'صوتي',
    type: 'audio',
    sourceGroup: 'pre_install',
    chatName: 'سارة',
    deletionScope: 'deleted_only',
  });
  assert.equal(onlyPreInstallAudio.length, 1);
  assert.equal(onlyPreInstallAudio[0].id, '2');
});

test('parseSmsFileOrText parses SMS Backup XML, plain SMS lines, and mmssms.db SQLite buffers', () => {
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<smses count="1">',
    '  <sms address="+966501112233" contact_name="البنك الأهلي" date="1765702800000" type="1" body="رمز التفعيل السري 4910" />',
    '</smses>',
  ].join('\n');

  const xmlReport = parseSmsFileOrText(xml, 'sms-backup.xml');
  assert.equal(xmlReport.format, 'sms_backup_xml');
  assert.equal(xmlReport.entries.length, 1);
  assert.equal(xmlReport.entries[0].contactName, 'البنك الأهلي');
  assert.equal(xmlReport.entries[0].address, '+966501112233');

  const plainReport = parseSmsFileOrText('+966500000000: موعد تسليم المعاملة غداً', 'sms.txt');
  assert.equal(plainReport.entries.length, 1);
  assert.equal(plainReport.entries[0].address, '+966500000000');

  const mmssmsBuf = new TextEncoder().encode(
    'SQLite format 3\0\0رسالة قصيرة محذوفة من قاعدة النظام\0\0'
  ).buffer;
  const dbReport = scanMmssmsBuffer(mmssmsBuf, 'mmssms.db');
  assert.equal(dbReport.format, 'mmssms_sqlite');
  assert.equal(dbReport.entries.length, 1);
  assert.match(dbReport.entries[0].body, /رسالة قصيرة محذوفة/);
});

test('filterMessages and computeRecoveryStats filter SMS vs WhatsApp channels accurately', () => {
  const sample: RecoveredMessage[] = [
    {
      id: 'wa1',
      channel: 'whatsapp',
      chatName: 'أحمد',
      sender: 'أحمد',
      type: 'text',
      content: 'رسالة واتساب محذوفة',
      sentAt: '2026-12-15T08:00:00Z',
      deletedAt: '2026-12-15T08:02:00Z',
      source: 'live_notification',
      isDeletedBySender: true,
      isStarred: false,
      sha256Hash: 'wa1',
    },
    {
      id: 'sms1',
      channel: 'sms',
      chatName: '+966501234567',
      sender: 'مصرف الراجحي',
      phoneNumber: '+966501234567',
      type: 'text',
      content: 'رمز التحقق البنكي 1122',
      sentAt: '2026-12-15T09:00:00Z',
      deletedAt: '2026-12-15T09:05:00Z',
      source: 'sms_inbox',
      isDeletedBySender: true,
      isStarred: false,
      sha256Hash: 'sms1',
    },
  ];

  const stats = computeRecoveryStats(sample);
  assert.equal(stats.deletedTotal, 2);
  assert.equal(stats.smsCount, 1);

  const onlySms = filterMessages(sample, {
    query: '',
    type: 'all',
    channel: 'sms',
    sourceGroup: 'all',
    chatName: 'all',
    deletionScope: 'deleted_only',
  });
  assert.equal(onlySms.length, 1);
  assert.equal(onlySms[0].id, 'sms1');
});

test('parseWhatsAppChatExport handles UTF-8 BOM, Arabic comma (،), YYYY/MM/DD, and Eastern Arabic digits', () => {
  const sample = [
    '\uFEFF١٤/١٢/٢٠٢٦، ٩:١٥ ص - أحمد: مرحباً رقم العقد 5501',
    '2026/12/14، 9:16 ص - أحمد: حُذفت هذه الرسالة',
    '14.12.2026 09:18 - أحمد: تم مسح هذه الرسالة',
  ].join('\n');

  const report = parseWhatsAppChatExport(sample, '_chat.txt');
  assert.equal(report.entries.length, 3);
  assert.equal(report.deletedMarkersFound, 2);
  assert.equal(report.entries[0].sender, 'أحمد');
  assert.equal(report.entries[1].isDeletedMarker, true);
  assert.equal(report.entries[2].isDeletedMarker, true);
});

test('isZipBuffer and extractWhatsAppZipArchive extract Arabic chat exports, deleted markers, and linked media', async () => {
  const zip = new JSZip();
  zip.file(
    '_chat.txt',
    [
      '\uFEFF14/12/2026، 9:15 ص - خالد: أرسلت لك فاتورة الدفع',
      '14/12/2026، 9:16 ص - خالد: تم حذف هذه الرسالة',
      '14/12/2026، 9:17 ص - خالد: <مرفق: IMG-20261214-WA0099.jpg>',
    ].join('\n')
  );
  zip.file('IMG-20261214-WA0099.jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));

  const zipBytes = await zip.generateAsync({ type: 'uint8array' });
  const zipBuf: ArrayBuffer = new Uint8Array(zipBytes).buffer;

  // Detects ZIP by magic bytes even when Android picker omits .zip extension and MIME type
  assert.equal(isZipBuffer(zipBuf, 'document_1042', ''), true);

  const result = await extractWhatsAppZipArchive(zipBuf, 'دردشة_واتساب.zip');
  assert.equal(result.recoveredCount, 3);
  assert.equal(result.deletedMarkersCount, 1);
  assert.equal(result.mediaRecoveredCount, 1);
  assert.equal(result.recoveredMessages[0].isDeletedBySender, false);
  assert.equal(result.recoveredMessages[1].isDeletedBySender, true);
  assert.equal(result.recoveredMessages[1].isStarred, true);
  assert.equal(result.recoveredMessages[2].isDeletedBySender, false);
  assert.match(result.recoveredMessages[1].content, /أرسلت لك فاتورة الدفع/);
  assert.ok(result.recoveredMessages[2].mediaDataUrl?.startsWith('data:image/jpeg;base64,'));

  const corruptBuf = new Uint8Array([1, 2, 3, 4, 5, 6]).buffer;
  assert.equal(isZipBuffer(corruptBuf, 'broken.bin', ''), false);
  await assert.rejects(() => extractWhatsAppZipArchive(corruptBuf, 'broken.zip'));
});

