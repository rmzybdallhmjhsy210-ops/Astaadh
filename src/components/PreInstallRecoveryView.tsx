import React, { useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Database,
  FileAudio,
  FileText,
  FolderSearch,
  Loader2,
  MessageSquarePlus,
  Search,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { RecoveredMessage } from '../types/recovery';
import { createVoiceNoteWavDataUrl } from '../utils/audioSynth';
import { sha256Hex } from '../utils/cryptoVault';
import {
  isNativeAndroidRuntime,
  requestAndroidAllFilesAccess,
  requestAndroidStorageAccess,
  scanAndroidPreInstallMedia,
  scanAndroidWhatsAppAndSystemFiles,
  SystemFileScanReport,
} from '../utils/nativeBridge';
import { scanMsgstoreBuffer } from '../utils/sqliteScanner';
import { formatBytesArabic, parseWhatsAppChatExport } from '../utils/whatsappParser';
import { extractWhatsAppZipArchive, isZipBuffer } from '../utils/zipChatExtractor';

interface PreInstallRecoveryViewProps {
  onImportRecoveredBatch: (newMessages: RecoveredMessage[]) => Promise<void>;
  onNavigateToFeed: () => void;
}

interface ScanLogSummary {
  fileName: string;
  recoveredCount: number;
  deletedMarkersCount: number;
  mediaRecoveredCount: number;
  details: string;
}

function fileToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('تعذر قراءة الملف المحدد.'));
    reader.readAsDataURL(blob);
  });
}

async function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') {
    try {
      return await file.arrayBuffer();
    } catch {
      // Fallback to FileReader for older Android WebViews
    }
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error(`تعذر قراءة بيانات الملف: ${file.name}`));
      }
    };
    reader.onerror = () => reject(reader.error || new Error(`فشل فتح الملف: ${file.name}`));
    reader.readAsArrayBuffer(file);
  });
}

function inferMimeFromName(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.opus') || lower.endsWith('.ogg')) return 'audio/ogg';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export const PreInstallRecoveryView: React.FC<PreInstallRecoveryViewProps> = ({
  onImportRecoveredBatch,
  onNavigateToFeed,
}) => {
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState('');
  const [scanSummaries, setScanSummaries] = useState<ScanLogSummary[]>([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [pastedText, setPastedText] = useState('');
  const [pastedChatTitle, setPastedChatTitle] = useState('محادثة نصية مستعادة');
  const [candidates, setCandidates] = useState<RecoveredMessage[]>([]);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [candidateSearch, setCandidateSearch] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const [systemScanReport, setSystemScanReport] = useState<SystemFileScanReport | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [candidateScope, setCandidateScope] = useState<'all' | 'deleted_only'>('all');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isApkRuntime = isNativeAndroidRuntime();

  const deletedCandidateCount = useMemo(
    () => candidates.filter((c) => c.isDeletedBySender).length,
    [candidates]
  );

  const filteredCandidates = useMemo(() => {
    const q = candidateSearch.trim().toLowerCase();
    return candidates.filter((c) => {
      if (candidateScope === 'deleted_only' && !c.isDeletedBySender) return false;
      if (!q) return true;
      return `${c.sender} ${c.chatName} ${c.content}`.toLowerCase().includes(q);
    });
  }, [candidates, candidateSearch, candidateScope]);

  const selectedCount = useMemo(
    () => candidates.filter((c) => selectedIds[c.id]).length,
    [candidates, selectedIds]
  );

  const stageCandidates = (items: RecoveredMessage[], autoSelectAll = true) => {
    setCandidates((prev) => [...items, ...prev]);
    const hasConfirmedDeleted = items.some((it) => it.isDeletedBySender);
    if (hasConfirmedDeleted) {
      setCandidateScope('deleted_only');
    } else {
      setCandidateScope('all');
    }
    if (autoSelectAll) {
      setSelectedIds((prev) => {
        const next = { ...prev };
        for (const it of items) {
          next[it.id] = hasConfirmedDeleted ? it.isDeletedBySender : true;
        }
        return next;
      });
    }
    setSavedNotice('');
  };

  const handleSaveSelectedToVault = async () => {
    const chosen = candidates.filter((c) => selectedIds[c.id]);
    if (chosen.length === 0) {
      setErrorMsg('حدّد رسالة واحدة على الأقل لحفظها في الخزنة المشفرة.');
      return;
    }
    await onImportRecoveredBatch(chosen);
    const delCount = chosen.filter((c) => c.isDeletedBySender).length;
    const normalCount = chosen.length - delCount;
    setSavedNotice(
      delCount > 0 && normalCount === 0
        ? `تم حفظ ${delCount} سجل حذف/استرجاع مشفر في قسم «الرسائل المحذوفة».`
        : normalCount > 0 && delCount === 0
          ? `تم حفظ ${normalCount} رسالة أرشيفية عادية في قسم «سجل الرصد الوقائي غير المحذوف».`
          : `تم حفظ ${delCount} سجل محذوف في المحذوفات و${normalCount} رسالة عادية في السجل غير المحذوف.`
    );
    setCandidates([]);
    setSelectedIds({});
  };

  const handleAnalyzePastedText = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSavedNotice('');
    if (!pastedText.trim()) {
      setErrorMsg('الصق نص محادثة واتساب المُصدّر أولاً ليتم تحليله.');
      return;
    }

    const report = parseWhatsAppChatExport(pastedText, pastedChatTitle.trim() || 'محادثة نصية');
    const extracted: RecoveredMessage[] = [];

    if (report.entries.length > 0) {
      for (let i = 0; i < report.entries.length; i++) {
        const entry = report.entries[i];
        const prevEntry = i > 0 ? report.entries[i - 1] : null;
        const nextEntry = i < report.entries.length - 1 ? report.entries[i + 1] : null;

        // Include deleted markers (with surrounding context) OR all text lines if user pasted raw important messages
        if (entry.isDeletedMarker) {
          const contextParts = [
            `أثر رسالة محذوفة (${entry.body})`,
            prevEntry ? `الرسالة السابقة (${prevEntry.sender}): ${prevEntry.body}` : '',
            nextEntry ? `الرسالة اللاحقة (${nextEntry.sender}): ${nextEntry.body}` : '',
          ].filter(Boolean);
          const content = contextParts.join('\n');
          const id = `paste-del-${Date.now()}-${i}`;
          const hash = await sha256Hex(`${id}:${entry.sender}:${entry.isoTimestamp}:${content}`);
          extracted.push({
            id,
            chatName: report.chatName,
            sender: entry.sender,
            type: 'text',
            content,
            sentAt: entry.isoTimestamp,
            deletedAt: entry.isoTimestamp,
            source: 'backup_archive',
            isDeletedBySender: true,
            isStarred: true,
            sha256Hash: hash.slice(0, 16),
          });
        } else if (entry.type === 'text') {
          const id = `paste-txt-${Date.now()}-${i}`;
          const hash = await sha256Hex(`${id}:${entry.sender}:${entry.isoTimestamp}:${entry.body}`);
          extracted.push({
            id,
            chatName: report.chatName,
            sender: entry.sender,
            type: 'text',
            content: entry.body,
            sentAt: entry.isoTimestamp,
            deletedAt: entry.isoTimestamp,
            source: 'backup_archive',
            isDeletedBySender: false,
            isStarred: false,
            sha256Hash: hash.slice(0, 16),
          });
        }
      }
    } else {
      // Fallback: raw lines without timestamps
      const lines = pastedText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l.length > 1);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const isDel = /تم حذف|حُذفت|message was deleted/i.test(line);
        const id = `raw-${Date.now()}-${i}`;
        const hash = await sha256Hex(`${id}:${line}`);
        extracted.push({
          id,
          chatName: pastedChatTitle.trim() || 'نصوص مستعادة',
          sender: pastedChatTitle.trim() || 'نص مسترجع',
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

    if (extracted.length === 0) {
      setErrorMsg('لم يتم العثور على رسائل نصية صالحة داخل النص الملصق.');
      return;
    }

    stageCandidates(extracted, true);
    setScanSummaries((prev) => [
      {
        fileName: report.chatName,
        recoveredCount: extracted.length,
        deletedMarkersCount: report.deletedMarkersFound,
        mediaRecoveredCount: 0,
        details: `تم تحليل النص واستخراج ${extracted.length} رسالة نصية (${report.deletedMarkersFound} علامة حذف). راجعها أدناه ثم اضغط حفظ.`,
      },
      ...prev,
    ]);
  };

  const scanPhoneMediaFolders = async () => {
    setIsScanning(true);
    setErrorMsg('');
    try {
      const granted = await requestAndroidStorageAccess();
      if (!granted) {
        setErrorMsg('يرجى الموافقة على صلاحية الوصول للملفات والوسائط لفحص مجلدات واتساب على الهاتف.');
        return;
      }
      const recovered = await scanAndroidPreInstallMedia();
      if (recovered.length > 0) {
        stageCandidates(recovered, true);
      }
      setScanSummaries((prev) => [
        {
          fileName: 'ذاكرة الهاتف: WhatsApp/Media',
          recoveredCount: recovered.length,
          deletedMarkersCount: 0,
          mediaRecoveredCount: recovered.length,
          details:
            recovered.length > 0
              ? `تم العثور على ${recovered.length} ملف صوتي وصورة. راجعها أدناه واضغط حفظ.`
              : 'لم يتم العثور على ملفات وسائط متبقية في مجلد WhatsApp/Media.',
        },
        ...prev,
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر فحص مجلدات الهاتف.');
    } finally {
      setIsScanning(false);
    }
  };

  const scanDeepWhatsAppAndSystem = async () => {
    setIsScanning(true);
    setErrorMsg('');
    setSavedNotice('');
    try {
      const report = await scanAndroidWhatsAppAndSystemFiles();
      setSystemScanReport(report);
      if (report.items.length > 0) {
        stageCandidates(report.items, true);
      }
      setScanSummaries((prev) => [
        {
          fileName: 'فحص مجلدات الواتساب والنظام العميق',
          recoveredCount: report.items.length,
          deletedMarkersCount: 0,
          mediaRecoveredCount: report.items.filter((i) => i.type !== 'text').length,
          details: `تم فحص ${report.directories.filter((d) => d.exists).length} مجلد واكتشاف ${report.discoveredFiles.length} ملف قاعدة بيانات/نسخة احتياطية.`,
        },
        ...prev,
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'يرجى منح صلاحية الوصول لجميع الملفات أولاً.');
    } finally {
      setIsScanning(false);
    }
  };

  const processFiles = async (fileList: File[] | FileList | null) => {
    const selectedFiles = fileList ? Array.from(fileList) : [];
    if (selectedFiles.length === 0) return;

    setIsScanning(true);
    setScanProgress('جاري قراءة الملفات المختارة...');
    setErrorMsg('');
    setSavedNotice('');

    const staged: RecoveredMessage[] = [];
    const summaries: ScanLogSummary[] = [];

    try {
      for (const file of selectedFiles) {
        const lower = file.name.toLowerCase();
        setScanProgress(`جاري فحص: ${file.name}...`);
        const buffer = await readFileAsArrayBuffer(file);

        if (buffer.byteLength === 0) {
          const emptyMsg = `الملف «${file.name}» حجمه 0 بايت. تأكد أنه مخزن محلياً على جهازك وليس مجرد اختصار سحابي ثم أعد اختياره.`;
          setErrorMsg(emptyMsg);
          summaries.push({
            fileName: file.name,
            recoveredCount: 0,
            deletedMarkersCount: 0,
            mediaRecoveredCount: 0,
            details: emptyMsg,
          });
          continue;
        }

        if (isZipBuffer(buffer, file.name, file.type)) {
          const zipRes = await extractWhatsAppZipArchive(buffer, file.name, (msg) =>
            setScanProgress(msg)
          );
          if (zipRes.recoveredMessages.length > 0) {
            staged.push(...zipRes.recoveredMessages);
          } else {
            setErrorMsg(zipRes.summaryDetails);
          }
          summaries.push({
            fileName: file.name,
            recoveredCount: zipRes.recoveredCount,
            deletedMarkersCount: zipRes.deletedMarkersCount,
            mediaRecoveredCount: zipRes.mediaRecoveredCount,
            details: zipRes.summaryDetails,
          });
        } else if (lower.endsWith('.txt') || file.type === 'text/plain') {
          const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
          const report = parseWhatsAppChatExport(text, file.name);
          for (let i = 0; i < report.entries.length; i++) {
            const entry = report.entries[i];
            const prevEntry = i > 0 ? report.entries[i - 1] : null;
            const id = `txt-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
            const content = entry.isDeletedMarker
              ? [
                  `أثر رسالة محذوفة (${entry.body})`,
                  prevEntry ? `السياق السابق (${prevEntry.sender}): ${prevEntry.body}` : '',
                ]
                  .filter(Boolean)
                  .join('\n')
              : entry.body;
            const hash = await sha256Hex(`${id}:${entry.sender}:${entry.isoTimestamp}:${content}`);
            staged.push({
              id,
              chatName: report.chatName,
              sender: entry.sender,
              type: entry.type,
              content,
              mediaFileName: entry.attachmentFileName,
              sentAt: entry.isoTimestamp,
              deletedAt: entry.isoTimestamp,
              source: 'backup_archive',
              isDeletedBySender: entry.isDeletedMarker,
              isStarred: entry.isDeletedMarker,
              sha256Hash: hash.slice(0, 16),
            });
          }

          summaries.push({
            fileName: file.name,
            recoveredCount: report.entries.length,
            deletedMarkersCount: report.deletedMarkersFound,
            mediaRecoveredCount: report.mediaAttachmentsFound,
            details:
              report.entries.length > 0
                ? `تم فحص ${report.totalLinesScanned} سطراً واستخراج ${report.entries.length} سجل نصي.`
                : 'لم يتم العثور على رسائل بنسق تصدير واتساب داخل هذا الملف النصي.',
          });
        } else if (
          lower.endsWith('.db') ||
          lower.endsWith('.sqlite') ||
          /\.crypt\d+$/i.test(lower)
        ) {
          const result = scanMsgstoreBuffer(buffer, file.name);

          for (const snippet of result.extractedSnippets) {
            const id = `sql-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const hash = await sha256Hex(`${id}:${snippet.text}`);
            staged.push({
              id,
              chatName: 'قاعدة بيانات msgstore.db',
              sender: 'مستخرج SQLite',
              type: snippet.detectedType,
              content: snippet.text,
              sentAt: new Date().toISOString(),
              deletedAt: new Date().toISOString(),
              source: 'sqlite_msgstore',
              isDeletedBySender: true,
              isStarred: false,
              sha256Hash: hash.slice(0, 16),
            });
          }

          if (result.extractedSnippets.length === 0) {
            setErrorMsg(result.diagnosticMessage);
          }

          summaries.push({
            fileName: file.name,
            recoveredCount: result.extractedSnippets.length,
            deletedMarkersCount: 0,
            mediaRecoveredCount: 0,
            details: result.diagnosticMessage,
          });
        } else if (/\.(opus|ogg|mp3|m4a|wav|aac|jpg|jpeg|png|webp)$/i.test(lower)) {
          const dataUrl = await fileToDataUrl(file);
          const isAudio = /\.(opus|ogg|mp3|m4a|wav|aac)$/i.test(lower);
          const id = `media-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const hash = await sha256Hex(`${id}:${file.name}:${file.size}`);
          staged.push({
            id,
            chatName: isAudio ? 'مجلد الصوتيات (Voice Notes)' : 'مجلد الصور (WhatsApp Images)',
            sender: isAudio ? 'ملف صوتي متبقٍ' : 'صورة متبقية بالذاكرة',
            type: isAudio ? 'audio' : 'image',
            content: isAudio
              ? `مقطع صوتي مسترجع من ذاكرة الجهاز (${file.name})`
              : `صورة مسترجعة من ذاكرة الجهاز (${file.name})`,
            mediaDataUrl: dataUrl,
            mediaFileName: file.name,
            mediaSizeBytes: file.size,
            audioDurationSec: isAudio ? 5 : undefined,
            sentAt: new Date(file.lastModified || Date.now()).toISOString(),
            deletedAt: new Date().toISOString(),
            source: 'media_folder_scan',
            isDeletedBySender: true,
            isStarred: false,
            sha256Hash: hash.slice(0, 16),
          });

          summaries.push({
            fileName: file.name,
            recoveredCount: 1,
            deletedMarkersCount: 0,
            mediaRecoveredCount: 1,
            details: 'الملف جاهز للمعاينة والحفظ في الخزنة المشفرة أدناه.',
          });
        } else {
          const msg = `صيغة الملف «${file.name}» غير مدعومة. يرجى اختيار ملف .zip أو .txt أو msgstore.db.`;
          setErrorMsg(msg);
          summaries.push({
            fileName: file.name,
            recoveredCount: 0,
            deletedMarkersCount: 0,
            mediaRecoveredCount: 0,
            details: msg,
          });
        }
      }

      if (staged.length > 0) {
        stageCandidates(staged, true);
      }
      setScanSummaries((prev) => [...summaries, ...prev]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'حدث خطأ أثناء قراءة الملفات المحددة.');
    } finally {
      setIsScanning(false);
      setScanProgress('');
    }
  };

  const runSampleTextRecovery = async () => {
    setIsScanning(true);
    setErrorMsg('');
    try {
      const sampleChat = [
        '10/12/2026, 9:14 ص - عبد الله القحطاني: أرسلت لك رقم الحوالة البنكية: SA442000000123456789',
        '10/12/2026, 9:15 ص - عبد الله القحطاني: تم حذف هذه الرسالة',
        '10/12/2026, 9:16 ص - عبد الله القحطاني: <مرفق: PTT-20261210-WA0082.opus>',
      ].join('\n');

      const report = parseWhatsAppChatExport(sampleChat, 'دردشة واتساب مع عبد الله القحطاني.txt');
      const voiceData = createVoiceNoteWavDataUrl(5, 220);

      const batch: RecoveredMessage[] = [];
      for (let i = 0; i < report.entries.length; i++) {
        const entry = report.entries[i];
        const prevEntry = i > 0 ? report.entries[i - 1] : null;
        const id = `sample-pre-${Date.now()}-${i}`;
        const isAudio = entry.type === 'audio';
        const content = entry.isDeletedMarker
          ? [
              `أثر رسالة محذوفة (${entry.body})`,
              prevEntry ? `السياق السابق (${prevEntry.sender}): ${prevEntry.body}` : '',
            ]
              .filter(Boolean)
              .join('\n')
          : entry.body;

        const hash = await sha256Hex(`${id}:${entry.sender}:${entry.isoTimestamp}:${content}`);

        batch.push({
          id,
          chatName: report.chatName,
          sender: entry.sender,
          type: entry.type,
          content,
          mediaDataUrl: isAudio ? voiceData : undefined,
          mediaFileName: entry.attachmentFileName,
          mediaSizeBytes: isAudio ? 160_044 : undefined,
          audioDurationSec: isAudio ? 5 : undefined,
          sentAt: entry.isoTimestamp,
          deletedAt: entry.isoTimestamp,
          source: 'backup_archive',
          isDeletedBySender: entry.isDeletedMarker,
          isStarred: entry.isDeletedMarker,
          sha256Hash: hash.slice(0, 16),
        });
      }

      stageCandidates(batch, true);
      setScanSummaries((prev) => [
        {
          fileName: 'عينة استعادة نصوص ومحادثة.txt',
          recoveredCount: batch.length,
          deletedMarkersCount: report.deletedMarkersFound,
          mediaRecoveredCount: report.mediaAttachmentsFound,
          details: 'تم استخراج النصوص وأثر الحذف. راجع النتائج بالأسفل واضغط «حفظ المحدد في الخزنة».',
        },
        ...prev,
      ]);
    } finally {
      setIsScanning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Explanation + Practical Steps */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0D7A5F]/10 text-[#0D7A5F]">
            <MessageSquarePlus className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900">
              استعادة الرسائل النصية المحذوفة والنسخ الاحتياطية
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              إذا كانت لديك رسائل نصية مهمة حُذفت من واتساب، يمكنك استخراجها هنا بطريقتين عمليتين حقيقيتين داخل جهازك دون رفع أي حرف للإنترنت: لصق نص أو ملف تصدير المحادثة (<span className="font-mono-num" dir="ltr">.txt / .zip</span>)، أو مسح قاعدة بيانات واتساب المحلية (<span className="font-mono-num" dir="ltr">msgstore.db</span>) لاستخراج النصوص المتبقية داخل صفحات SQLite غير المفرّغة.
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <h2 className="font-display text-sm font-bold text-slate-900">
              أولاً: لصق أو استيراد تصدير المحادثة (.txt / .zip)
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              من داخل واتساب افتح المحادثة المهمة ← المزيد ← تصدير الدردشة، ثم ارفع الملف هنا أو الصق النص لاكتشاف علامات الحذف وسياقها وحفظ النصوص المهمة.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <h2 className="font-display text-sm font-bold text-slate-900">
              ثانياً: مسح قاعدة بيانات msgstore.db
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              عند وجود ملف <span className="font-mono-num" dir="ltr">msgstore.db</span> (بعد فك تشفير <span className="font-mono-num" dir="ltr">.crypt14 / .crypt15</span> بمفتاحك الاحتياطي ذي 64 خانة)، يفحص التطبيق صفحات SQLite ويستخرج النصوص المتبقية.
            </p>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Direct Text Paste Analyzer */}
        <form onSubmit={handleAnalyzePastedText} className="rounded-2xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-[#0D7A5F]" />
            <h2 className="font-display text-base font-bold text-slate-900">
              لصق نص المحادثة مباشرة لاستعادة النصوص
            </h2>
          </div>

          <div>
            <label htmlFor="pasted-chat-title" className="block text-xs font-medium text-slate-700">
              اسم المحادثة أو المرسل
            </label>
            <input
              id="pasted-chat-title"
              type="text"
              value={pastedChatTitle}
              onChange={(e) => setPastedChatTitle(e.target.value)}
              className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0D7A5F] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="pasted-chat-body" className="block text-xs font-medium text-slate-700">
              الصق أسطر المحادثة هنا (يدعم صيغة تصدير واتساب أو النصوص المباشرة)
            </label>
            <textarea
              id="pasted-chat-body"
              rows={5}
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
              placeholder={'14/12/2026, 9:15 ص - محمد: أرسلت لك رقم الطلب\n14/12/2026, 9:16 ص - محمد: تم حذف هذه الرسالة'}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0D7A5F] focus:outline-none"
            />
          </div>

          <button
            type="submit"
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#0D7A5F] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#0A624C]"
          >
            <Search className="h-4 w-4" />
            <span>تحليل واستخراج النصوص المحذوفة</span>
          </button>
        </form>

        {/* File Upload / msgstore.db / APK Device Scan */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6 flex flex-col justify-between">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!isScanning) setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (!isScanning && e.dataTransfer?.files?.length) {
                void processFiles(Array.from(e.dataTransfer.files));
              }
            }}
            className={`flex flex-1 flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-8 text-center transition-colors ${
              isDragging
                ? 'border-[#0D7A5F] bg-[#0D7A5F]/5'
                : 'border-slate-300 bg-slate-50/60'
            }`}
          >
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0D7A5F]/10 text-[#0D7A5F]">
              <Upload className="h-6 w-6" />
            </div>
            <h2 className="mt-4 font-display text-base font-bold text-slate-900">
              رفع ملفات النسخ الاحتياطية أو قاعدة البيانات
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              يدعم ملفات <span className="font-mono-num" dir="ltr">.zip / .txt / msgstore.db / .crypt14 / .opus / .jpg</span>
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              <input
                ref={fileInputRef}
                id="whatsapp-file-upload"
                type="file"
                multiple
                accept="*/*"
                onChange={(e) => {
                  const snapshot = Array.from(e.target.files || []);
                  e.target.value = '';
                  if (snapshot.length > 0) {
                    void processFiles(snapshot);
                  }
                }}
                disabled={isScanning}
                className="sr-only"
                tabIndex={-1}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isScanning}
                className="flex min-h-[46px] cursor-pointer items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
              >
                <Database className="h-4 w-4" />
                <span>{isScanning ? 'جاري فحص الملف...' : 'اختيار ملف ZIP / TXT / DB'}</span>
              </button>

              <button
                type="button"
                onClick={runSampleTextRecovery}
                disabled={isScanning}
                className="flex min-h-[46px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-60"
              >
                <FileAudio className="h-4 w-4 text-[#0D7A5F]" />
                <span>تجربة عينة استعادة</span>
              </button>

              {isApkRuntime && (
                <>
                  <button
                    type="button"
                    onClick={() => void scanPhoneMediaFolders()}
                    disabled={isScanning}
                    className="flex min-h-[46px] items-center gap-2 rounded-xl bg-[#0D7A5F] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#0A624C] disabled:opacity-60"
                  >
                    <FolderSearch className="h-4 w-4" />
                    <span>فحص وسائط واتساب</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void scanDeepWhatsAppAndSystem()}
                    disabled={isScanning}
                    className="flex min-h-[46px] items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
                  >
                    <Database className="h-4 w-4" />
                    <span>دخول ملفات الواتساب والنظام</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void requestAndroidAllFilesAccess()}
                    className="flex min-h-[46px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    <span>منح صلاحية جميع الملفات</span>
                  </button>
                </>
              )}
            </div>
          </div>
        </section>
      </div>

      {systemScanReport && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                نتائج فحص مجلدات الواتساب والنظام على الجهاز
              </h2>
              <p className="text-xs text-slate-600">
                صلاحية جميع الملفات: {systemScanReport.allFilesAccess ? 'ممنوحة' : 'محدودة'} · صلاحيات Root للنظام:{' '}
                {systemScanReport.rootAvailable ? 'متوفرة' : 'غير متوفرة (يقوم أندرويد بحماية /data/data تلقائياً)'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {systemScanReport.directories
              .filter((d) => d.exists)
              .map((dir) => (
                <div key={dir.path} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                  <span className="truncate font-mono-num text-slate-700" dir="ltr">
                    {dir.path}
                  </span>
                  <span className="shrink-0 font-mono-num font-semibold text-[#0D7A5F]">
                    {dir.fileCount} ملف
                  </span>
                </div>
              ))}
          </div>

          {systemScanReport.discoveredFiles.length > 0 && (
            <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
              {systemScanReport.discoveredFiles.map((f) => (
                <div key={f.path} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-mono-num font-bold text-slate-900" dir="ltr">
                      {f.name}
                    </div>
                    <div className="truncate font-mono-num text-slate-500" dir="ltr">
                      {f.path}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-slate-600">
                    <span className="font-mono-num">{formatBytesArabic(f.sizeBytes)}</span>
                    <span className={f.encrypted ? 'font-semibold text-amber-700' : 'font-semibold text-[#0D7A5F]'}>
                      {f.encrypted ? 'مشفر (.crypt)' : 'قابل للقراءة'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {isScanning && scanProgress && (
        <div
          role="status"
          data-testid="zip-scan-progress"
          className="flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs font-medium text-[#0D7A5F]"
        >
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          <span>{scanProgress}</span>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
          {errorMsg}
        </div>
      )}

      {savedNotice && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-[#0D7A5F]">
          <span className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>{savedNotice}</span>
          </span>
          <button
            type="button"
            onClick={onNavigateToFeed}
            className="font-bold underline"
          >
            عرض الرسائل المحفوظة في «الرسائل المحذوفة» ←
          </button>
        </div>
      )}

      {/* Staged Extracted Text & Media Review Panel */}
      {candidates.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 space-y-4" data-testid="staged-recovery-list">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                الرسائل المستخرجة للمراجعة ({candidates.length})
              </h2>
              <p className="text-xs text-slate-500">
                تم فصل علامات الحذف عن الرسائل العادية تلقائياً لئلا تُصنّف الرسائل غير المحذوفة كمحذوفة.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const visibleIds = filteredCandidates.map((c) => c.id);
                  const allVisibleChecked = visibleIds.length > 0 && visibleIds.every((id) => selectedIds[id]);
                  const next = { ...selectedIds };
                  for (const id of visibleIds) next[id] = !allVisibleChecked;
                  setSelectedIds(next);
                }}
                className="min-h-[40px] rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {filteredCandidates.length > 0 && filteredCandidates.every((c) => selectedIds[c.id])
                  ? 'إلغاء تحديد المعروض'
                  : 'تحديد المعروض'}
              </button>
              <button
                type="button"
                onClick={() => void handleSaveSelectedToVault()}
                className="min-h-[40px] rounded-xl bg-[#0D7A5F] px-5 py-2 text-xs font-semibold text-white hover:bg-[#0A624C]"
              >
                حفظ المحدد في الخزنة ({selectedCount})
              </button>
            </div>
          </div>

          {candidates.some((c) => c.source === 'backup_archive' && c.isDeletedBySender) && (
            <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs leading-relaxed text-amber-950">
              <span className="font-bold">لماذا يظهر «تم حذف هذه الرسالة» داخل ملف التصدير (.zip)؟</span>{' '}
              لأن واتساب نفسه يستبدل النص المحذوف بهذه العبارة قبل التصدير ولا يترك النص الأصلي داخل ملف <span className="font-mono-num" dir="ltr">_chat.txt</span>. لاستعادة نصوص حُذفت قبل التثبيت يلزم نسخة قاعدة بيانات <span className="font-mono-num" dir="ltr">msgstore.db</span> سابقة للحذف، أما أي رسالة تُحذف بعد تفعيل مراقبة الإشعارات في «أثر» فيُحفظ نصها الكامل تلقائياً.
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setCandidateScope('deleted_only')}
              className={`min-h-[38px] rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                candidateScope === 'deleted_only'
                  ? 'bg-rose-700 text-white'
                  : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              علامات الحذف والملفات المفقودة ({deletedCandidateCount})
            </button>
            <button
              type="button"
              onClick={() => setCandidateScope('all')}
              className={`min-h-[38px] rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                candidateScope === 'all'
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
              }`}
            >
              كل محتوى الأرشيف ({candidates.length})
            </button>
          </div>

          <div className="relative">
            <label htmlFor="search-staged-texts" className="sr-only">
              تصفية النصوص المستخرجة
            </label>
            <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              id="search-staged-texts"
              type="search"
              value={candidateSearch}
              onChange={(e) => setCandidateSearch(e.target.value)}
              placeholder="ابحث داخل النصوص المستخرجة..."
              className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-slate-50/70 pr-10 pl-4 text-sm text-slate-900 focus:border-[#0D7A5F] focus:bg-white focus:outline-none"
            />
          </div>

          <div className="max-h-96 divide-y divide-slate-200 overflow-y-auto rounded-xl border border-slate-200">
            {filteredCandidates.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500">
                لا توجد علامات حذف مسجلة ضمن التصفية الحالية. اضغط «كل محتوى الأرشيف» لعرض الرسائل العادية.
              </div>
            ) : (
              filteredCandidates.map((item) => {
                const checked = Boolean(selectedIds[item.id]);
                return (
                  <label
                    key={item.id}
                    className="flex cursor-pointer items-start gap-3 p-3.5 hover:bg-slate-50"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setSelectedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                      }
                      className="mt-1 h-4 w-4 accent-[#0D7A5F]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <span className="font-bold text-slate-900">{item.sender}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.chatName}</span>
                        <span aria-hidden="true">·</span>
                        <span className={item.isDeletedBySender ? 'font-semibold text-rose-700' : 'font-medium text-[#0D7A5F]'}>
                          {item.isDeletedBySender ? 'أثر رسالة محذوفة / مسترجعة' : 'رسالة عادية (غير محذوفة)'}
                        </span>
                      </div>
                      <p className="mt-1 text-sm leading-relaxed text-slate-800 whitespace-pre-wrap">
                        {item.content}
                      </p>
                    </div>
                  </label>
                );
              })
            )}
          </div>
        </section>
      )}

      {/* Scan Summaries */}
      {scanSummaries.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 space-y-3" data-testid="preinstall-scan-results">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-slate-900">سجل عمليات الفحص</h3>
            <button
              type="button"
              onClick={onNavigateToFeed}
              className="text-xs font-semibold text-[#0D7A5F] hover:underline"
            >
              الانتقال إلى الرسائل المحذوفة ←
            </button>
          </div>
          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {scanSummaries.map((item, idx) => (
              <div key={`${item.fileName}-${idx}`} className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0D7A5F]" />
                  <div>
                    <div className="font-mono-num text-xs font-semibold text-slate-900" dir="ltr">
                      {item.fileName}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-600">{item.details}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3 text-xs text-slate-600 font-mono-num">
                  <span>مستخرج: {item.recoveredCount}</span>
                  <span aria-hidden="true">·</span>
                  <span>علامات حذف: {item.deletedMarkersCount}</span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
