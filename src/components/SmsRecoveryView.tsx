import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Database,
  FileText,
  Mail,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Upload,
} from 'lucide-react';
import { RecoveredMessage } from '../types/recovery';
import { sha256Hex } from '../utils/cryptoVault';
import {
  isNativeAndroidRuntime,
  requestAndroidSmsPermission,
  scanAndroidDeviceSms,
} from '../utils/nativeBridge';
import { parseSmsFileOrText, scanMmssmsBuffer } from '../utils/smsParser';

interface SmsRecoveryViewProps {
  onImportRecoveredBatch: (newMessages: RecoveredMessage[]) => Promise<void>;
  onNavigateToFeed: () => void;
}

interface SmsScanLog {
  title: string;
  count: number;
  deletedCount: number;
  details: string;
}

export const SmsRecoveryView: React.FC<SmsRecoveryViewProps> = ({
  onImportRecoveredBatch,
  onNavigateToFeed,
}) => {
  const [pastedSms, setPastedSms] = useState('');
  const [candidates, setCandidates] = useState<RecoveredMessage[]>([]);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [searchQuery, setSearchQuery] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [savedNotice, setSavedNotice] = useState('');
  const [scanLogs, setScanLogs] = useState<SmsScanLog[]>([]);
  const [importAsDeleted, setImportAsDeleted] = useState(true);

  const isApkRuntime = isNativeAndroidRuntime();

  const filteredCandidates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter((c) =>
      `${c.sender} ${c.phoneNumber || ''} ${c.content}`.toLowerCase().includes(q)
    );
  }, [candidates, searchQuery]);

  const selectedCount = useMemo(
    () => candidates.filter((c) => selectedIds[c.id]).length,
    [candidates, selectedIds]
  );

  const stageItems = (items: RecoveredMessage[]) => {
    setCandidates((prev) => [...items, ...prev]);
    setSelectedIds((prev) => {
      const next = { ...prev };
      for (const it of items) next[it.id] = true;
      return next;
    });
    setSavedNotice('');
  };

  const handleSaveSelected = async () => {
    const chosen = candidates.filter((c) => selectedIds[c.id]);
    if (chosen.length === 0) {
      setErrorMsg('حدّد رسالة SMS واحدة على الأقل لحفظها في الخزنة المشفرة.');
      return;
    }
    await onImportRecoveredBatch(chosen);
    setSavedNotice(`تم حفظ ${chosen.length} رسالة نصية SMS مشفرة في الخزنة.`);
    setCandidates([]);
    setSelectedIds({});
  };

  const handleAnalyzePastedSms = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setSavedNotice('');
    if (!pastedSms.trim()) {
      setErrorMsg('الصق نص رسائل SMS أو محتوى ملف النسخة الاحتياطية (XML / JSON / نص) أولاً.');
      return;
    }

    const report = parseSmsFileOrText(pastedSms, 'sms_pasted.txt');
    if (report.entries.length === 0) {
      setErrorMsg('لم يتم العثور على رسائل SMS صالحة داخل النص.');
      return;
    }

    const out: RecoveredMessage[] = [];
    for (let i = 0; i < report.entries.length; i++) {
      const entry = report.entries[i];
      const id = `sms-paste-${Date.now()}-${i}`;
      const hash = await sha256Hex(`${id}:${entry.address}:${entry.body}`);
      out.push({
        id,
        channel: 'sms',
        chatName: entry.contactName,
        sender: entry.contactName,
        phoneNumber: entry.address,
        type: 'text',
        content: entry.body,
        sentAt: entry.dateIso,
        deletedAt: new Date().toISOString(),
        source: 'sms_backup',
        isDeletedBySender: importAsDeleted,
        isStarred: false,
        sha256Hash: hash.slice(0, 16),
      });
    }

    stageItems(out);
    setScanLogs((prev) => [
      {
        title: 'تحليل نص / XML لرسائل SMS',
        count: out.length,
        deletedCount: importAsDeleted ? out.length : 0,
        details: report.diagnosticMessage,
      },
      ...prev,
    ]);
  };

  const handleSmsFiles = async (fileList: File[] | FileList | null) => {
    const selectedFiles = fileList ? Array.from(fileList) : [];
    if (selectedFiles.length === 0) return;
    setIsScanning(true);
    setErrorMsg('');
    setSavedNotice('');
    try {
      const staged: RecoveredMessage[] = [];
      const logs: SmsScanLog[] = [];

      for (const file of selectedFiles) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.db') || lower.endsWith('.sqlite') || lower.includes('mmssms')) {
          const buf = await file.arrayBuffer();
          const report = scanMmssmsBuffer(buf, file.name);
          for (let i = 0; i < report.entries.length; i++) {
            const entry = report.entries[i];
            const id = `mmssms-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
            const hash = await sha256Hex(`${id}:${entry.body}`);
            staged.push({
              id,
              channel: 'sms',
              chatName: entry.contactName,
              sender: entry.contactName,
              phoneNumber: entry.address,
              type: 'text',
              content: entry.body,
              sentAt: entry.dateIso,
              deletedAt: new Date().toISOString(),
              source: 'sms_backup',
              isDeletedBySender: true,
              isStarred: false,
              sha256Hash: hash.slice(0, 16),
            });
          }
          logs.push({
            title: file.name,
            count: report.entries.length,
            deletedCount: report.entries.length,
            details: report.diagnosticMessage,
          });
        } else {
          const text = await file.text();
          const report = parseSmsFileOrText(text, file.name);
          for (let i = 0; i < report.entries.length; i++) {
            const entry = report.entries[i];
            const id = `smsf-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
            const hash = await sha256Hex(`${id}:${entry.address}:${entry.body}`);
            staged.push({
              id,
              channel: 'sms',
              chatName: entry.contactName,
              sender: entry.contactName,
              phoneNumber: entry.address,
              type: 'text',
              content: entry.body,
              sentAt: entry.dateIso,
              deletedAt: new Date().toISOString(),
              source: 'sms_backup',
              isDeletedBySender: importAsDeleted,
              isStarred: false,
              sha256Hash: hash.slice(0, 16),
            });
          }
          logs.push({
            title: file.name,
            count: report.entries.length,
            deletedCount: importAsDeleted ? report.entries.length : 0,
            details: report.diagnosticMessage,
          });
        }
      }

      if (staged.length > 0) {
        stageItems(staged);
      } else {
        setErrorMsg('لم يتم العثور على رسائل SMS مقروءة داخل الملف المحدد.');
      }
      setScanLogs((prev) => [...logs, ...prev]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر قراءة ملف رسائل SMS.');
    } finally {
      setIsScanning(false);
    }
  };

  const handleSyncPhoneSms = async () => {
    setIsScanning(true);
    setErrorMsg('');
    setSavedNotice('');
    try {
      const granted = await requestAndroidSmsPermission();
      if (!granted) {
        setErrorMsg('يرجى منح صلاحية قراءة الرسائل النصية (READ_SMS) لفحص صندوق الرسائل ومراقبة حذفها.');
        return;
      }
      const { deletedMessages, activeMessages } = await scanAndroidDeviceSms();
      const combined = [...deletedMessages, ...activeMessages];
      if (combined.length > 0) {
        stageItems(combined);
      }
      setScanLogs((prev) => [
        {
          title: 'فحص صندوق رسائل SMS على الهاتف',
          count: combined.length,
          deletedCount: deletedMessages.length,
          details:
            deletedMessages.length > 0
              ? `تم اكتشاف ${deletedMessages.length} رسالة SMS محذوفة واستخراج ${activeMessages.length} رسالة حالية للنسخ الاحتياطي الوقائي.`
              : `تمت أرشفة ${activeMessages.length} رسالة SMS حالية على الجهاز لمراقبتها واسترجاع أي رسالة تُحذف لاحقاً فوراً.`,
        },
        ...prev,
      ]);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر الوصول إلى رسائل SMS على الهاتف.');
    } finally {
      setIsScanning(false);
    }
  };

  const loadSampleSmsBackup = async () => {
    const sampleXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<smses count="2">',
      '  <sms address="+966501234567" contact_name="مصرف الراجحي" date="1765702800000" type="1" body="تم خصم مبلغ 450.00 ريال، رمز التحقق الخاص بك: 7193" />',
      '  <sms address="+966559876543" contact_name="أبو فهد" date="1765706400000" type="1" body="لا تنسَ إحضار رقم الصك العقاري 44019283 غداً صباحاً" />',
      '</smses>',
    ].join('\n');
    const report = parseSmsFileOrText(sampleXml, 'sms-sample.xml');
    const items: RecoveredMessage[] = [];
    for (let i = 0; i < report.entries.length; i++) {
      const e = report.entries[i];
      const id = `sms-sample-${Date.now()}-${i}`;
      const hash = await sha256Hex(`${id}:${e.address}:${e.body}`);
      items.push({
        id,
        channel: 'sms',
        chatName: e.contactName,
        sender: e.contactName,
        phoneNumber: e.address,
        type: 'text',
        content: e.body,
        sentAt: e.dateIso,
        deletedAt: new Date().toISOString(),
        source: 'sms_backup',
        isDeletedBySender: true,
        isStarred: false,
        sha256Hash: hash.slice(0, 16),
      });
    }
    stageItems(items);
    setScanLogs((prev) => [
      {
        title: 'عينة نسخة SMS XML',
        count: items.length,
        deletedCount: items.length,
        details: 'تم استخراج رسائل SMS التجريبية للمراجعة قبل الحفظ.',
      },
      ...prev,
    ]);
  };

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#0D7A5F]/10 text-[#0D7A5F]">
              <Mail className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-lg font-bold text-slate-900">
                استعادة الرسائل النصية القصيرة (SMS)
              </h1>
              <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-slate-600">
                واجهة متخصصة لاسترجاع وحفظ رسائل SMS النصية على الهاتف. داخل تطبيق الأندرويد يراقب «أثر» صندوق الرسائل وإشعارات تطبيق الرسائل الافتراضي لاكتشاف أي رسالة SMS يتم حذفها، كما يدعم فحص قاعدة بيانات النظام <span className="font-mono-num" dir="ltr">mmssms.db</span> وملفات النسخ الاحتياطي <span className="font-mono-num" dir="ltr">.xml / .json</span>.
              </p>
            </div>
          </div>

          {isApkRuntime && (
            <button
              type="button"
              disabled={isScanning}
              onClick={() => void handleSyncPhoneSms()}
              className="flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl bg-[#0D7A5F] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#0A624C] disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${isScanning ? 'animate-spin' : ''}`} />
              <span>فحص ومزامنة رسائل SMS من الهاتف</span>
            </button>
          )}
        </div>

        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 text-xs leading-relaxed text-slate-600">
          <span className="font-bold text-slate-800">الوصول إلى ملفات النظام (<span className="font-mono-num" dir="ltr">/data/data/com.android.providers.telephony/databases/mmssms.db</span>):</span>{' '}
          يقوم نظام أندرويد بعزل مجلد النظام الجذري عن التطبيقات إلا في الأجهزة ذات صلاحيات Root (حيث يحاول التطبيق فحصه تلقائياً عند توفرها). أما في الأجهزة العادية، فيمكنك هنا قراءة رسائل SMS وحفظ نسخة وقائية فورية داخل الخزنة أو استيراد ملف <span className="font-mono-num" dir="ltr">mmssms.db</span> / <span className="font-mono-num" dir="ltr">sms-backup.xml</span> لاستخراج الرسائل المحذوفة منه.
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <form onSubmit={handleAnalyzePastedSms} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-[#0D7A5F]" />
            <h2 className="font-display text-base font-bold text-slate-900">
              لصق نص رسائل SMS أو مقتطف XML لاسترجاعها
            </h2>
          </div>

          <div>
            <label htmlFor="sms-paste-box" className="block text-xs font-medium text-slate-700">
              الصق رسائل SMS (صيغة المرسل: النص أو وسوم XML)
            </label>
            <textarea
              id="sms-paste-box"
              rows={5}
              value={pastedSms}
              onChange={(e) => setPastedSms(e.target.value)}
              placeholder={'+966501234567: رمز التحقق البنكي 884210\nمصرف الإنماء: تم إيداع مبلغ 2500 ريال'}
              className="mt-1 w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0D7A5F] focus:outline-none"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={importAsDeleted}
              onChange={(e) => setImportAsDeleted(e.target.checked)}
              className="h-4 w-4 accent-[#0D7A5F]"
            />
            <span>تصنيف المستخرج كـ «رسائل محذوفة مسترجعة» (لإظهارها مباشرة في تبويب المحذوفات)</span>
          </label>

          <button
            type="submit"
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#0D7A5F] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#0A624C]"
          >
            <Search className="h-4 w-4" />
            <span>استخراج رسائل SMS الآن</span>
          </button>
        </form>

        <section className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-slate-50/60 px-6 py-8 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0D7A5F]/10 text-[#0D7A5F]">
              <Upload className="h-6 w-6" />
            </div>
            <h2 className="mt-4 font-display text-base font-bold text-slate-900">
              رفع ملف قاعدة بيانات mmssms.db أو نسخة SMS
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              يدعم <span className="font-mono-num" dir="ltr">mmssms.db / .sqlite / .xml / .json / .txt</span>
            </p>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
              <label className="flex min-h-[46px] cursor-pointer items-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white hover:bg-slate-800">
                <Database className="h-4 w-4" />
                <span>{isScanning ? 'جاري الفحص...' : 'اختيار ملف SMS / قاعدة نظام'}</span>
                <input
                  type="file"
                  multiple
                  accept="*/*"
                  onChange={(e) => {
                    const snapshot = Array.from(e.target.files || []);
                    e.target.value = '';
                    if (snapshot.length > 0) {
                      void handleSmsFiles(snapshot);
                    }
                  }}
                  disabled={isScanning}
                  className="sr-only"
                />
              </label>

              <button
                type="button"
                onClick={() => void loadSampleSmsBackup()}
                className="flex min-h-[46px] items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                <Smartphone className="h-4 w-4 text-[#0D7A5F]" />
                <span>تجربة استعادة SMS</span>
              </button>
            </div>
          </div>
        </section>
      </div>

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
          <button type="button" onClick={onNavigateToFeed} className="font-bold underline">
            عرض الرسائل في السجل ←
          </button>
        </div>
      )}

      {candidates.length > 0 && (
        <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6" data-testid="staged-sms-list">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-display text-base font-bold text-slate-900">
                رسائل SMS المستخرجة للمراجعة ({candidates.length})
              </h2>
              <p className="text-xs text-slate-500">
                حدّد الرسائل المهمة لحفظها في خزنتك المحلية المشفرة.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const all = selectedCount === candidates.length;
                  const next: Record<string, boolean> = {};
                  for (const c of candidates) next[c.id] = !all;
                  setSelectedIds(next);
                }}
                className="min-h-[40px] rounded-xl border border-slate-300 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {selectedCount === candidates.length ? 'إلغاء تحديد الكل' : 'تحديد الكل'}
              </button>
              <button
                type="button"
                onClick={() => void handleSaveSelected()}
                className="min-h-[40px] rounded-xl bg-[#0D7A5F] px-5 py-2 text-xs font-semibold text-white hover:bg-[#0A624C]"
              >
                حفظ المحدد في الخزنة ({selectedCount})
              </button>
            </div>
          </div>

          <div className="relative">
            <label htmlFor="search-staged-sms" className="sr-only">
              البحث داخل رسائل SMS المستخرجة
            </label>
            <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              id="search-staged-sms"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث برقم الهاتف أو نص الرسالة..."
              className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-slate-50/70 pr-10 pl-4 text-sm text-slate-900 focus:border-[#0D7A5F] focus:bg-white focus:outline-none"
            />
          </div>

          <div className="max-h-96 divide-y divide-slate-200 overflow-y-auto rounded-xl border border-slate-200">
            {filteredCandidates.map((item) => (
              <label key={item.id} className="flex cursor-pointer items-start gap-3 p-3.5 hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={Boolean(selectedIds[item.id])}
                  onChange={() =>
                    setSelectedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                  }
                  className="mt-1 h-4 w-4 accent-[#0D7A5F]"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-bold text-slate-900">{item.sender}</span>
                    {item.phoneNumber && item.phoneNumber !== item.sender && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num" dir="ltr">{item.phoneNumber}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className={item.isDeletedBySender ? 'font-semibold text-rose-700' : 'text-[#0D7A5F]'}>
                      {item.isDeletedBySender ? 'محذوفة / مسترجعة' : 'نسخة وقائية'}
                    </span>
                  </div>
                  <p className="mt-1 text-sm leading-relaxed text-slate-800 whitespace-pre-wrap">
                    {item.content}
                  </p>
                </div>
              </label>
            ))}
          </div>
        </section>
      )}

      {scanLogs.length > 0 && (
        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-6">
          <h3 className="font-display text-sm font-bold text-slate-900">سجل فحص رسائل SMS</h3>
          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {scanLogs.map((log, idx) => (
              <div key={`${log.title}-${idx}`} className="flex items-start justify-between gap-3 p-4">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#0D7A5F]" />
                  <div>
                    <div className="text-xs font-bold text-slate-900">{log.title}</div>
                    <p className="mt-0.5 text-xs text-slate-600">{log.details}</p>
                  </div>
                </div>
                <div className="shrink-0 font-mono-num text-xs text-slate-600">
                  {log.count} رسالة
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
