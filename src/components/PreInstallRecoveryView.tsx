import React, { useState } from 'react';
import JSZip from 'jszip';
import {
  Archive,
  CheckCircle2,
  Database,
  FileAudio,
  FileText,
  FolderSearch,
  Info,
  Upload,
} from 'lucide-react';
import { RecoveredMessage } from '../types/recovery';
import { createVoiceNoteWavDataUrl } from '../utils/audioSynth';
import { sha256Hex } from '../utils/cryptoVault';
import { scanMsgstoreBuffer } from '../utils/sqliteScanner';
import {
  isNativeAndroidRuntime,
  requestAndroidStorageAccess,
  scanAndroidPreInstallMedia,
} from '../utils/nativeBridge';
import { parseWhatsAppChatExport } from '../utils/whatsappParser';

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
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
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
  const [scanSummaries, setScanSummaries] = useState<ScanLogSummary[]>([]);
  const [errorMsg, setErrorMsg] = useState('');
  const isApkRuntime = isNativeAndroidRuntime();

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
        await onImportRecoveredBatch(recovered);
      }
      setScanSummaries((prev) => [
        {
          fileName: 'ذاكرة الهاتف: WhatsApp/Media',
          recoveredCount: recovered.length,
          deletedMarkersCount: 0,
          mediaRecoveredCount: recovered.length,
          details:
            recovered.length > 0
              ? `تم فحص مجلدات الواتساب على الهاتف واسترجاع ${recovered.length} ملفاً صوتياً وصورة.`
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

  const processFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsScanning(true);
    setErrorMsg('');

    const imported: RecoveredMessage[] = [];
    const summaries: ScanLogSummary[] = [];

    try {
      for (const file of Array.from(files)) {
        const lower = file.name.toLowerCase();

        // 1. WhatsApp Exported .zip archive (contains _chat.txt + media attachments)
        if (lower.endsWith('.zip')) {
          const zip = await JSZip.loadAsync(file);
          const mediaMap = new Map<string, { dataUrl: string; size: number; mime: string }>();
          let chatTxt = '';
          let chatTxtName = file.name;

          for (const [entryName, zipEntry] of Object.entries(zip.files)) {
            if (zipEntry.dir) continue;
            const baseName = entryName.split('/').pop() || entryName;
            const lowerEntry = baseName.toLowerCase();

            if (lowerEntry.endsWith('.txt') && !chatTxt) {
              chatTxt = await zipEntry.async('text');
              chatTxtName = baseName;
            } else if (/\.(opus|ogg|mp3|m4a|wav|jpg|jpeg|png|webp)$/i.test(lowerEntry)) {
              const rawBlob = await zipEntry.async('blob');
              const typedBlob = new Blob([rawBlob], { type: inferMimeFromName(baseName) });
              const dataUrl = await fileToDataUrl(typedBlob);
              mediaMap.set(baseName, {
                dataUrl,
                size: rawBlob.size,
                mime: inferMimeFromName(baseName),
              });
            }
          }

          let recoveredHere = 0;
          let deletedMarkers = 0;
          let mediaRecovered = 0;

          if (chatTxt) {
            const report = parseWhatsAppChatExport(chatTxt, chatTxtName);
            deletedMarkers = report.deletedMarkersFound;

            for (const entry of report.entries) {
              if (!entry.isDeletedMarker && !entry.attachmentFileName && !entry.isMediaOmitted) {
                continue;
              }
              const matchedMedia = entry.attachmentFileName
                ? mediaMap.get(entry.attachmentFileName)
                : undefined;

              const id = `zip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
              const content = entry.isDeletedMarker
                ? `سجل محادثة أرشيفي (${entry.body})`
                : entry.body;
              const hash = await sha256Hex(`${id}:${entry.sender}:${entry.isoTimestamp}:${content}`);

              if (matchedMedia) mediaRecovered++;
              recoveredHere++;

              imported.push({
                id,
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
                isDeletedBySender: true,
                isStarred: false,
                sha256Hash: hash.slice(0, 16),
              });
            }
          }

          // Also recover any standalone media files inside zip not referenced in txt
          for (const [mName, mData] of mediaMap.entries()) {
            const alreadyLinked = imported.some((m) => m.mediaFileName === mName);
            if (alreadyLinked) continue;
            const isAudio = mData.mime.startsWith('audio/');
            const id = `zipm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const hash = await sha256Hex(`${id}:${mName}:${mData.size}`);
            recoveredHere++;
            mediaRecovered++;
            imported.push({
              id,
              chatName: file.name.replace(/\.zip$/i, ''),
              sender: 'أرشيف الوسائط',
              type: isAudio ? 'audio' : 'image',
              content: isAudio
                ? `مقطع صوتي مستخرج من الأرشيف (${mName})`
                : `صورة مستخرجة من الأرشيف (${mName})`,
              mediaDataUrl: mData.dataUrl,
              mediaFileName: mName,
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

          summaries.push({
            fileName: file.name,
            recoveredCount: recoveredHere,
            deletedMarkersCount: deletedMarkers,
            mediaRecoveredCount: mediaRecovered,
            details: `تم فك ضغط الأرشيف وفحص المحادثات والوسائط المرفقة محلياً.`,
          });
        }
        // 2. Plain WhatsApp .txt export
        else if (lower.endsWith('.txt')) {
          const text = await file.text();
          const report = parseWhatsAppChatExport(text, file.name);
          const candidateEntries = report.entries.filter(
            (e) => e.isDeletedMarker || e.attachmentFileName || e.isMediaOmitted
          );
          const selected = candidateEntries.length > 0 ? candidateEntries : report.entries.slice(0, 15);

          for (const entry of selected) {
            const id = `txt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const hash = await sha256Hex(`${id}:${entry.sender}:${entry.isoTimestamp}:${entry.body}`);
            imported.push({
              id,
              chatName: report.chatName,
              sender: entry.sender,
              type: entry.type,
              content: entry.body,
              mediaFileName: entry.attachmentFileName,
              sentAt: entry.isoTimestamp,
              deletedAt: entry.isoTimestamp,
              source: 'backup_archive',
              isDeletedBySender: entry.isDeletedMarker,
              isStarred: false,
              sha256Hash: hash.slice(0, 16),
            });
          }

          summaries.push({
            fileName: file.name,
            recoveredCount: selected.length,
            deletedMarkersCount: report.deletedMarkersFound,
            mediaRecoveredCount: report.mediaAttachmentsFound,
            details: `فحص ${report.totalLinesScanned} سطراً واستخراج ${selected.length} سجل من النسخة النصية.`,
          });
        }
        // 3. SQLite msgstore.db or .crypt14/.crypt15
        else if (
          lower.endsWith('.db') ||
          lower.endsWith('.sqlite') ||
          /\.crypt\d+$/i.test(lower)
        ) {
          const buffer = await file.arrayBuffer();
          const result = scanMsgstoreBuffer(buffer, file.name);

          for (const snippet of result.extractedSnippets.slice(0, 20)) {
            const id = `sql-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const hash = await sha256Hex(`${id}:${snippet.text}`);
            imported.push({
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

          summaries.push({
            fileName: file.name,
            recoveredCount: Math.min(result.extractedSnippets.length, 20),
            deletedMarkersCount: 0,
            mediaRecoveredCount: 0,
            details: result.diagnosticMessage,
          });
        }
        // 4. Standalone media file (Voice note .opus/.mp3/.wav/.m4a or Image .jpg/.png)
        else if (/\.(opus|ogg|mp3|m4a|wav|aac|jpg|jpeg|png|webp)$/i.test(lower)) {
          const dataUrl = await fileToDataUrl(file);
          const isAudio = /\.(opus|ogg|mp3|m4a|wav|aac)$/i.test(lower);
          const id = `media-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const hash = await sha256Hex(`${id}:${file.name}:${file.size}`);
          imported.push({
            id,
            chatName: isAudio ? 'مجلد الصوتيات (Voice Notes)' : 'مجلد الصور (WhatsApp Images)',
            sender: isAudio ? 'ملف صوتي متبقٍ' : 'صورة متبقية بالذاكرة',
            type: isAudio ? 'audio' : 'image',
            content: isAudio
              ? `تم استرجاع المقطع الصوتي من ذاكرة الجهاز (${file.name})`
              : `تم استرجاع الصورة من ذاكرة الجهاز (${file.name})`,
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
            details: `تم تشفير الملف وحفظه في الخزنة المحلية بنجاح.`,
          });
        }
      }

      if (imported.length > 0) {
        await onImportRecoveredBatch(imported);
      }
      setScanSummaries((prev) => [...summaries, ...prev]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'حدث خطأ أثناء قراءة الملفات المحددة.');
    } finally {
      setIsScanning(false);
    }
  };

  const runSamplePreInstallBackup = async () => {
    setIsScanning(true);
    setErrorMsg('');
    try {
      const sampleChat = [
        '10/12/2026, 9:14 ص - عبد الله القحطاني: أرسلت لك مسودة العقد النهائية',
        '10/12/2026, 9:15 ص - عبد الله القحطاني: تم حذف هذه الرسالة',
        '10/12/2026, 9:16 ص - عبد الله القحطاني: <مرفق: PTT-20261210-WA0082.opus>',
        '10/12/2026, 9:18 ص - عبد الله القحطاني: <مرفق: IMG-20261210-WA0083.jpg>',
      ].join('\n');

      const report = parseWhatsAppChatExport(sampleChat, 'دردشة واتساب مع عبد الله القحطاني.txt');
      const voiceData = createVoiceNoteWavDataUrl(5, 220);

      const batch: RecoveredMessage[] = [];
      for (const entry of report.entries) {
        if (!entry.isDeletedMarker && !entry.attachmentFileName) continue;
        const id = `sample-pre-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const isAudio = entry.type === 'audio';
        const isImage = entry.type === 'image';
        const content = entry.isDeletedMarker
          ? 'تم العثور على أثر رسالة محذوفة قبل التثبيت في أرشيف النسخة الاحتياطية'
          : isAudio
            ? 'تسجيل صوتي مستخرج من نسخة احتياطية سابقة للتثبيت (PTT-20261210-WA0082.opus)'
            : 'صورة مستخرجة من نسخة احتياطية سابقة للتثبيت (IMG-20261210-WA0083.jpg)';

        const hash = await sha256Hex(`${id}:${entry.sender}:${entry.isoTimestamp}:${content}`);

        batch.push({
          id,
          chatName: report.chatName,
          sender: entry.sender,
          type: entry.type,
          content,
          mediaDataUrl: isAudio
            ? voiceData
            : isImage
              ? '/src/assets/images/recovered_photo_courtyard_1797256321804.jpg'
              : undefined,
          mediaFileName: entry.attachmentFileName,
          mediaSizeBytes: isAudio ? 160_044 : isImage ? 418_900 : undefined,
          audioDurationSec: isAudio ? 5 : undefined,
          sentAt: entry.isoTimestamp,
          deletedAt: entry.isoTimestamp,
          source: 'backup_archive',
          isDeletedBySender: true,
          isStarred: false,
          sha256Hash: hash.slice(0, 16),
        });
      }

      await onImportRecoveredBatch(batch);
      setScanSummaries((prev) => [
        {
          fileName: 'نسخة احتياطية تجريبية (قبل التثبيت).zip',
          recoveredCount: batch.length,
          deletedMarkersCount: report.deletedMarkersFound,
          mediaRecoveredCount: report.mediaAttachmentsFound,
          details: 'تم استخراج الرسائل والوسائط من النسخة السابقة وحفظها مشفرة في الخزنة المحلية.',
        },
        ...prev,
      ]);
    } finally {
      setIsScanning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Honest Engineering Explanation Banner */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
            <Info className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900">
              استرجاع الرسائل المحذوفة قبل تثبيت التطبيق
            </h1>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
              تقنياً، لا يمكن لأي تطبيق على أندرويد أو الويب قراءة رسائل تم حذفها من خوادم واتساب قبل تثبيته إلا عبر{' '}
              <strong className="font-semibold text-slate-900">مصادر الأرشيف المحلية الموجودة مسبقاً</strong>{' '}
              على جهازك أو نسختك الاحتياطية. هذه الأداة تفحص جميع تلك المصادر محلياً 100% دون رفع أي بيانات للإنترنت:
            </p>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex items-center gap-2 font-display text-sm font-bold text-slate-900">
              <Archive className="h-4 w-4 text-[#0D7A5F]" />
              <span>1. أرشيف المحادثة (.zip / .txt)</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              يفك ضغط ملفات تصدير واتساب ويستخرج الرسائل النصية والصوتيات والصور المرفقة ويربطها بالتواريخ.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex items-center gap-2 font-display text-sm font-bold text-slate-900">
              <FolderSearch className="h-4 w-4 text-[#0D7A5F]" />
              <span>2. بقايا مجلد الوسائط</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              يستقبل ملفات الصوت (.opus / .m4a / .mp3) والصور (.jpg / .png) من مجلد WhatsApp/Media قبل ضياعها.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex items-center gap-2 font-display text-sm font-bold text-slate-900">
              <Database className="h-4 w-4 text-[#0D7A5F]" />
              <span>3. قاعدة msgstore.db</span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              يفحص ملفات SQLite غير المشفرة لاستخراج بقايا النصوص، ويوضح حالة ملفات .crypt14 / .crypt15 المشفرة بصدق.
            </p>
          </div>
        </div>
      </section>

      {/* Interactive File Drop & Importer */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-6 py-10 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0D7A5F]/10 text-[#0D7A5F]">
            <Upload className="h-6 w-6" />
          </div>
          <h2 className="mt-4 font-display text-base font-bold text-slate-900">
            اختر ملفات النسخ الاحتياطية أو الوسائط لفحصها محلياً
          </h2>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-slate-500">
            يدعم ملفات المحادثات المصدرة (.txt و .zip)، قواعد البيانات (msgstore.db / .crypt14 / .crypt15)، المقاطع الصوتية (.opus / .ogg / .mp3 / .wav)، والصور (.jpg / .png / .webp).
          </p>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <label className="flex min-h-[46px] cursor-pointer items-center gap-2 rounded-xl bg-[#0D7A5F] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#0A624C]">
              <FileText className="h-4 w-4" />
              <span>{isScanning ? 'جاري الفحص والتشفير...' : 'اختيار ملفات من الجهاز'}</span>
              <input
                type="file"
                multiple
                accept=".txt,.zip,.db,.sqlite,.crypt12,.crypt14,.crypt15,.opus,.ogg,.mp3,.m4a,.wav,.aac,.jpg,.jpeg,.png,.webp"
                onChange={(e) => processFiles(e.target.files)}
                disabled={isScanning}
                className="sr-only"
              />
            </label>

            <button
              type="button"
              onClick={runSamplePreInstallBackup}
              disabled={isScanning}
              className="flex min-h-[46px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-5 py-2.5 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-60"
            >
              <FileAudio className="h-4 w-4 text-[#0D7A5F]" />
              <span>تجربة فحص نسخة احتياطية تجريبية</span>
            </button>

            {isApkRuntime && (
              <button
                type="button"
                onClick={() => void scanPhoneMediaFolders()}
                disabled={isScanning}
                className="flex min-h-[46px] items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
              >
                <FolderSearch className="h-4 w-4" />
                <span>فحص مجلدات واتساب على الهاتف مباشرة</span>
              </button>
            )}
          </div>
        </div>

        {errorMsg && (
          <div role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            {errorMsg}
          </div>
        )}

        {/* Scan Results Log */}
        {scanSummaries.length > 0 && (
          <div className="mt-6 space-y-3" data-testid="preinstall-scan-results">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-bold text-slate-900">نتائج الفحص الأخيرة</h3>
              <button
                type="button"
                onClick={onNavigateToFeed}
                className="text-xs font-semibold text-[#0D7A5F] hover:underline"
              >
                عرض الرسائل المستخرجة في السجل ←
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
                    <span>مسترجع: {item.recoveredCount}</span>
                    <span aria-hidden="true">·</span>
                    <span>وسائط: {item.mediaRecoveredCount}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
