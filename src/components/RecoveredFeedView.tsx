import React, { useMemo, useRef, useState } from 'react';
import {
  FileText,
  Image as ImageIcon,
  Mic,
  Plus,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
  Maximize2,
  ShieldCheck,
  Radio,
  CheckCircle2,
  Eye,
} from 'lucide-react';
import {
  MessageFilterOptions,
  MessageType,
  RecoveredMessage,
  RecoverySource,
  RecoveryStats,
} from '../types/recovery';
import { createVoiceNoteWavDataUrl } from '../utils/audioSynth';
import { sha256Hex } from '../utils/cryptoVault';
import { filterMessages, formatBytesArabic } from '../utils/whatsappParser';
import { AudioNotePlayer } from './AudioNotePlayer';

interface RecoveredFeedViewProps {
  messages: RecoveredMessage[];
  stats: RecoveryStats;
  onAddMessage: (msg: RecoveredMessage) => Promise<void>;
  onMarkAsDeleted: (id: string) => Promise<void>;
  onToggleStar: (id: string) => Promise<void>;
  onDeleteMessage: (id: string) => Promise<void>;
  onLoadDemoExamples: () => Promise<void>;
  onGoToTextRecovery: () => void;
  onGoToSmsRecovery: () => void;
}

const SOURCE_LABELS: Record<RecoverySource, string> = {
  live_notification: 'رصد الإشعارات الفوري',
  backup_archive: 'نسخة محادثة مستوردة',
  media_folder_scan: 'مجلد وسائط الجهاز',
  sqlite_msgstore: 'قاعدة بيانات msgstore',
  sms_inbox: 'صندوق رسائل SMS بالهاتف',
  sms_backup: 'نسخة أو قاعدة SMS',
  system_file_scan: 'فحص ملفات الواتساب والنظام',
  simulation: 'محاكاة رصد فوري',
};

const TYPE_LABELS: Record<MessageType, string> = {
  text: 'رسالة نصية',
  audio: 'رسالة صوتية',
  image: 'صورة',
};

function formatDateArabic(iso: string): string {
  try {
    return new Intl.DateTimeFormat('ar-SA', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export const RecoveredFeedView: React.FC<RecoveredFeedViewProps> = ({
  messages,
  stats,
  onAddMessage,
  onMarkAsDeleted,
  onToggleStar,
  onDeleteMessage,
  onLoadDemoExamples,
  onGoToTextRecovery,
  onGoToSmsRecovery,
}) => {
  const [filter, setFilter] = useState<MessageFilterOptions>({
    query: '',
    type: 'all',
    channel: 'all',
    sourceGroup: 'all',
    chatName: 'all',
    deletionScope: 'deleted_only',
  });

  const [showSimulator, setShowSimulator] = useState(false);
  const [simSender, setSimSender] = useState('نواف السبيعي');
  const [simType, setSimType] = useState<MessageType>('text');
  const [simText, setSimText] = useState('سأرسل لك تفاصيل الموقع ثم سأحذف الرسالة للاختبار.');
  const [simImageDataUrl, setSimImageDataUrl] = useState<string>(
    '/src/assets/images/recovered_photo_invoice_1797256321729.jpg'
  );
  const [simImageName, setSimImageName] = useState('IMG-CAPTURE-WA01.jpg');
  const [simAudioDataUrl, setSimAudioDataUrl] = useState<string>('');
  const [simAudioDuration, setSimAudioDuration] = useState(4);
  const [isRecording, setIsRecording] = useState(false);
  const [simStatus, setSimStatus] = useState('');
  const [lightboxMsg, setLightboxMsg] = useState<RecoveredMessage | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  const filteredMessages = useMemo(
    () => filterMessages(messages, filter),
    [messages, filter]
  );

  const scopeMessages = useMemo(() => {
    const scope = filter.deletionScope || 'deleted_only';
    return messages.filter((m) =>
      scope === 'deleted_only' ? m.isDeletedBySender : !m.isDeletedBySender
    );
  }, [messages, filter.deletionScope]);

  const chatCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const msg of scopeMessages) {
      map.set(msg.chatName, (map.get(msg.chatName) || 0) + 1);
    }
    return Array.from(map.entries());
  }, [scopeMessages]);

  const handleImageUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setSimImageDataUrl(reader.result);
        setSimImageName(file.name);
      }
    };
    reader.readAsDataURL(file);
  };

  const toggleMicRecord = async () => {
    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      recordedChunksRef.current = [];
      const startedAt = Date.now();

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) recordedChunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(recordedChunksRef.current, { type: 'audio/webm' });
        const duration = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        setSimAudioDuration(duration);
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') {
            setSimAudioDataUrl(reader.result);
            setSimStatus('تم تسجيل مقطع صوتي حقيقي وجاهز لمحاكاة الحذف.');
          }
        };
        reader.readAsDataURL(blob);
        stream.getTracks().forEach((t) => t.stop());
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
      setSimStatus('جاري التسجيل من الميكروفون...');
    } catch {
      const wav = createVoiceNoteWavDataUrl(4, 275);
      setSimAudioDataUrl(wav);
      setSimAudioDuration(4);
      setSimStatus('الميكروفون غير متاح هنا؛ تم توليد مقطع صوتي اختباري صالح للتشغيل.');
    }
  };

  const handleSimulateCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    const sender = simSender.trim();
    if (!sender) {
      setSimStatus('يرجى إدخال اسم المرسل.');
      return;
    }
    if (simType === 'text' && !simText.trim()) {
      setSimStatus('يرجى كتابة نص الرسالة المراد محاكاة حذفها.');
      return;
    }

    const now = new Date();
    const sentIso = new Date(now.getTime() - 12_000).toISOString();
    const deletedIso = now.toISOString();
    const id = `sim-${Date.now()}`;

    let content = simText.trim();
    let mediaDataUrl: string | undefined;
    let mediaFileName: string | undefined;
    let mediaSizeBytes: number | undefined;
    let audioDurationSec: number | undefined;

    if (simType === 'audio') {
      mediaDataUrl = simAudioDataUrl || createVoiceNoteWavDataUrl(4, 285);
      mediaFileName = `PTT-${now.getFullYear()}1214-WA${String(now.getSeconds()).padStart(4, '0')}.opus`;
      mediaSizeBytes = Math.round((mediaDataUrl.length * 3) / 4);
      audioDurationSec = simAudioDuration || 4;
      content = content || 'رسالة صوتية تم التقاطها قبل حذف المرسل';
    } else if (simType === 'image') {
      mediaDataUrl = simImageDataUrl;
      mediaFileName = simImageName || 'IMG-CAPTURED.jpg';
      mediaSizeBytes = mediaDataUrl.startsWith('data:')
        ? Math.round((mediaDataUrl.length * 3) / 4)
        : 342_180;
      content = content || 'صورة تم التقاطها من مجلد الوسائط قبل حذف المرسل';
    }

    const hash = await sha256Hex(`${id}:${sender}:${sentIso}:${content}`);

    await onAddMessage({
      id,
      chatName: sender,
      sender,
      type: simType,
      content,
      mediaDataUrl,
      mediaFileName,
      mediaSizeBytes,
      audioDurationSec,
      sentAt: sentIso,
      deletedAt: deletedIso,
      source: 'simulation',
      isDeletedBySender: true,
      isStarred: false,
      sha256Hash: hash.slice(0, 16),
    });

    setFilter((prev) => ({ ...prev, deletionScope: 'deleted_only' }));
    setSimStatus('تم رصد الحذف وحفظ الرسالة مشفرة في الخزنة المحلية.');
    setShowSimulator(false);
  };

  const isDeletedTab = (filter.deletionScope || 'deleted_only') === 'deleted_only';

  return (
    <div className="space-y-6">
      {/* Compact quantitative overview strip */}
      <section aria-label="إحصائيات السجل" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
          <div className="text-xs text-slate-500">المحذوفة المسترجعة فعلياً</div>
          <div className="mt-1 font-mono-num text-2xl font-bold text-rose-700">{stats.deletedTotal}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
          <div className="text-xs text-slate-500">رسائل SMS المسترجعة</div>
          <div className="mt-1 font-mono-num text-2xl font-bold text-slate-900">{stats.smsCount}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
          <div className="text-xs text-slate-500">الصوتيات والصور المحذوفة</div>
          <div className="mt-1 font-mono-num text-2xl font-bold text-[#0D7A5F]">
            {stats.audioCount + stats.imageCount}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5">
          <div className="text-xs text-slate-500">في الرصد الوقائي (غير محذوفة)</div>
          <div className="mt-1 font-mono-num text-2xl font-bold text-slate-700">{stats.bufferedTotal}</div>
        </div>
      </section>

      {/* Primary Separation Toggle: Confirmed Deleted vs Buffered Non-Deleted */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-1.5 rounded-xl bg-slate-100 p-1 sm:flex-row sm:items-center" role="tablist" aria-label="نطاق العرض">
          <button
            type="button"
            role="tab"
            aria-selected={isDeletedTab}
            onClick={() => setFilter((p) => ({ ...p, deletionScope: 'deleted_only', chatName: 'all' }))}
            className={`min-h-[40px] w-full whitespace-nowrap rounded-lg px-4 py-2 text-xs font-semibold transition-colors sm:w-auto ${
              isDeletedTab
                ? 'bg-white text-rose-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            الرسائل المحذوفة فقط ({stats.deletedTotal})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!isDeletedTab}
            onClick={() => setFilter((p) => ({ ...p, deletionScope: 'buffered_only', chatName: 'all' }))}
            className={`min-h-[40px] w-full whitespace-nowrap rounded-lg px-4 py-2 text-xs font-semibold transition-colors sm:w-auto ${
              !isDeletedTab
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            سجل الرصد الوقائي غير المحذوف ({stats.bufferedTotal})
          </button>
        </div>

        <p className="px-2 text-xs text-slate-500">
          {isDeletedTab
            ? 'يعرض هذا القسم الرسائل التي تم تأكيد حذفها فقط أو استرجاعها من النسخ الاحتياطية.'
            : 'هذه رسائل مستلمة محمية احتياطياً؛ لا تُعد محذوفة إلا إذا حذفها المرسل.'}
        </p>
      </div>

      {/* Mobile Compact Chat Scroller */}
      {chatCounts.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1 lg:hidden" role="group" aria-label="تصفية المحادثات">
          <button
            type="button"
            onClick={() => setFilter((prev) => ({ ...prev, chatName: 'all' }))}
            className={`min-h-[40px] shrink-0 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors ${
              filter.chatName === 'all'
                ? 'border-[#0D7A5F] bg-[#0D7A5F] text-white'
                : 'border-slate-200 bg-white text-slate-700'
            }`}
          >
            كل المحادثات ({scopeMessages.length})
          </button>
          {chatCounts.map(([chatName, count]) => (
            <button
              key={chatName}
              type="button"
              onClick={() => setFilter((prev) => ({ ...prev, chatName }))}
              className={`min-h-[40px] shrink-0 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-medium transition-colors ${
                filter.chatName === chatName
                  ? 'border-[#0D7A5F] bg-[#0D7A5F] text-white'
                  : 'border-slate-200 bg-white text-slate-700'
              }`}
            >
              {chatName} ({count})
            </button>
          ))}
        </div>
      )}

      {/* Main 2-column workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[270px_1fr]">
        <aside className="hidden space-y-4 lg:block">
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-bold text-slate-900">المحادثات</h2>
              <span className="font-mono-num text-xs text-slate-500">{chatCounts.length}</span>
            </div>

            <div className="mt-3 space-y-1">
              <button
                type="button"
                onClick={() => setFilter((prev) => ({ ...prev, chatName: 'all' }))}
                className={`flex min-h-[42px] w-full items-center justify-between rounded-xl px-3 py-2 text-sm transition-colors ${
                  filter.chatName === 'all'
                    ? 'bg-[#0D7A5F]/10 font-semibold text-[#0D7A5F]'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>جميع المحادثات</span>
                <span className="font-mono-num text-xs">{scopeMessages.length}</span>
              </button>

              {chatCounts.map(([chatName, count]) => (
                <button
                  key={chatName}
                  type="button"
                  onClick={() => setFilter((prev) => ({ ...prev, chatName }))}
                  className={`flex min-h-[42px] w-full items-center justify-between rounded-xl px-3 py-2 text-sm transition-colors ${
                    filter.chatName === chatName
                      ? 'bg-[#0D7A5F]/10 font-semibold text-[#0D7A5F]'
                      : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="truncate">{chatName}</span>
                  <span className="font-mono-num text-xs text-slate-500">{count}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <h2 className="font-display text-sm font-bold text-slate-900">مصدر الاسترجاع</h2>
            <div className="mt-3 flex flex-col gap-1.5">
              {[
                { id: 'all', label: 'الكل', count: stats.deletedTotal },
                { id: 'pre_install', label: 'استخراج النسخ وقواعد البيانات', count: stats.preInstallCount },
                { id: 'live', label: 'الرصد الفوري والمحاكاة', count: stats.liveCount },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    setFilter((prev) => ({
                      ...prev,
                      sourceGroup: opt.id as MessageFilterOptions['sourceGroup'],
                    }))
                  }
                  className={`flex min-h-[42px] items-center justify-between rounded-xl px-3 py-2 text-xs transition-colors ${
                    filter.sourceGroup === opt.id
                      ? 'bg-slate-900 font-semibold text-white'
                      : 'bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="truncate">{opt.label}</span>
                  <span className="font-mono-num">{opt.count}</span>
                </button>
              ))}
            </div>
          </div>
        </aside>

        {/* Main Column */}
        <div className="space-y-4">
          {/* Toolbar */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div className="relative flex-1">
                <label htmlFor="search-recovered" className="sr-only">
                  البحث في الرسائل
                </label>
                <Search className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  id="search-recovered"
                  type="search"
                  value={filter.query}
                  onChange={(e) => setFilter((prev) => ({ ...prev, query: e.target.value }))}
                  placeholder="ابحث باسم المرسل أو نص الرسالة..."
                  className="min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50/70 pr-10 pl-4 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#0D7A5F] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]/15"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1" role="group" aria-label="تصفية التطبيق">
                  {(
                    [
                      { id: 'all', label: 'الكل' },
                      { id: 'whatsapp', label: 'واتساب' },
                      { id: 'sms', label: 'SMS' },
                    ] as const
                  ).map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => setFilter((prev) => ({ ...prev, channel: ch.id }))}
                      className={`min-h-[36px] whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        (filter.channel || 'all') === ch.id
                          ? 'bg-white text-[#0D7A5F] shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {ch.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1 rounded-xl bg-slate-100 p-1" role="group" aria-label="تصفية نوع الرسالة">
                  {(
                    [
                      { id: 'all', label: 'كل الأنواع' },
                      { id: 'text', label: 'نصية' },
                      { id: 'audio', label: 'صوتية' },
                      { id: 'image', label: 'صور' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setFilter((prev) => ({ ...prev, type: tab.id }))}
                      className={`min-h-[36px] whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                        filter.type === tab.id
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setShowSimulator((s) => !s)}
                  className="flex min-h-[42px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-[#0D7A5F] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#0A624C]"
                >
                  <Plus className="h-4 w-4" />
                  <span>{showSimulator ? 'إغلاق المحاكي' : 'محاكاة رسالة محذوفة'}</span>
                </button>
              </div>
            </div>

            {showSimulator && (
              <form
                onSubmit={handleSimulateCapture}
                className="mt-4 space-y-4 border-t border-slate-200 pt-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Radio className="h-4 w-4 text-[#0D7A5F]" />
                    <span>محاكاة استقبال رسالة ثم حذفها من المرسل</span>
                  </div>
                  <span className="text-xs text-slate-500">تُحفظ فوراً في قاعدة البيانات المحلية المشفرة</span>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="sim-sender" className="block text-xs font-medium text-slate-700">
                      اسم المرسل / المحادثة
                    </label>
                    <input
                      id="sim-sender"
                      type="text"
                      value={simSender}
                      onChange={(e) => setSimSender(e.target.value)}
                      className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 px-3 text-sm text-slate-900 focus:border-[#0D7A5F] focus:outline-none"
                    />
                  </div>

                  <div>
                    <span className="block text-xs font-medium text-slate-700">نوع الرسالة</span>
                    <div className="mt-1 grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'text', label: 'نصية', Icon: FileText },
                          { id: 'audio', label: 'صوتية', Icon: Mic },
                          { id: 'image', label: 'صورة', Icon: ImageIcon },
                        ] as const
                      ).map(({ id, label, Icon }) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setSimType(id)}
                          className={`flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border text-xs font-medium transition-colors ${
                            simType === id
                              ? 'border-[#0D7A5F] bg-[#0D7A5F]/10 text-[#0D7A5F]'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label htmlFor="sim-text" className="block text-xs font-medium text-slate-700">
                    {simType === 'text' ? 'نص الرسالة' : 'وصف أو تعليق مرفق (اختياري)'}
                  </label>
                  <textarea
                    id="sim-text"
                    rows={2}
                    value={simText}
                    onChange={(e) => setSimText(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-[#0D7A5F] focus:outline-none"
                  />
                </div>

                {simType === 'audio' && (
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <button
                      type="button"
                      onClick={toggleMicRecord}
                      className={`flex min-h-[42px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold text-white transition-colors ${
                        isRecording ? 'bg-rose-600 hover:bg-rose-700' : 'bg-slate-900 hover:bg-slate-800'
                      }`}
                    >
                      <Mic className="h-4 w-4" />
                      <span>{isRecording ? 'إيقاف التسجيل الصوتي' : 'تسجيل بصمة صوتية (أو توليد صوت اختباري)'}</span>
                    </button>
                    {simAudioDataUrl && (
                      <span className="text-xs font-medium text-[#0D7A5F]">
                        جاهز للاسترجاع ({simAudioDuration} ثوانٍ)
                      </span>
                    )}
                  </div>
                )}

                {simType === 'image' && (
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <label className="flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50">
                      <ImageIcon className="h-4 w-4 text-[#0D7A5F]" />
                      <span>اختيار صورة من جهازك</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleImageUpload}
                        className="sr-only"
                      />
                    </label>
                    <span className="font-mono-num text-xs text-slate-600" dir="ltr">
                      {simImageName}
                    </span>
                  </div>
                )}

                {simStatus && <p className="text-xs font-medium text-[#0D7A5F]">{simStatus}</p>}

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSimulator(false)}
                    className="min-h-[42px] rounded-xl border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    إلغاء
                  </button>
                  <button
                    type="submit"
                    className="flex min-h-[42px] items-center gap-1.5 rounded-xl bg-rose-600 px-5 py-2 text-xs font-semibold text-white hover:bg-rose-700"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>تنفيذ حذف المرسل واسترجاعها</span>
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Empty State or Message List */}
          {filteredMessages.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center">
              <p className="font-display text-base font-bold text-slate-900">
                {isDeletedTab
                  ? 'لا توجد رسائل محذوفة مرصودة في هذا القسم بعد'
                  : 'لا توجد رسائل في سجل الرصد الوقائي بعد'}
              </p>
              <p className="mx-auto mt-2 max-w-xl text-sm leading-relaxed text-slate-600">
                {isDeletedTab
                  ? 'عندما يحذف المرسل رسالة على واتساب بعد تفعيل مراقبة الإشعارات، يظهر نصها الأصلي أو ملفها الصوتي/الصوري هنا تلقائياً ومفصولاً عن الرسائل العادية. وللرسائل المحذوفة قبل التثبيت يلزم وجود نسخة msgstore.db سابقة للحذف أو بقايا وسائط في مجلدات الجهاز.'
                  : 'يحتفظ التطبيق هنا بنسخة وقائية من الإشعارات الواردة ورسائل الأرشيف العادية غير المحذوفة، ولا يصنفها كمحذوفة إلا إذا حذفها المرسل.'}
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onGoToSmsRecovery}
                  className="min-h-[44px] rounded-xl bg-[#0D7A5F] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#0A624C]"
                >
                  استعادة رسائل SMS النصية
                </button>
                <button
                  type="button"
                  onClick={onGoToTextRecovery}
                  className="min-h-[44px] rounded-xl bg-slate-900 px-5 py-2.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  فحص ملفات الواتساب والنظام
                </button>
                {isDeletedTab && stats.bufferedTotal > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilter((p) => ({ ...p, deletionScope: 'buffered_only', chatName: 'all' }))}
                    className="min-h-[44px] rounded-xl border border-[#0D7A5F] bg-[#0D7A5F]/10 px-4 py-2.5 text-xs font-semibold text-[#0D7A5F]"
                  >
                    عرض الرسائل المرصودة وقائياً ({stats.bufferedTotal})
                  </button>
                )}
                {messages.length === 0 && (
                  <button
                    type="button"
                    onClick={() => void onLoadDemoExamples()}
                    className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    تحميل أمثلة توضيحية للمعاينة
                  </button>
                )}
                {messages.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setFilter((prev) => ({
                        ...prev,
                        query: '',
                        type: 'all',
                        channel: 'all',
                        sourceGroup: 'all',
                        chatName: 'all',
                      }))
                    }
                    className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    مسح التصفية
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white" data-testid="recovered-messages-list">
              {filteredMessages.map((msg) => (
                <article key={msg.id} className="p-5 transition-colors hover:bg-slate-50/40">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h3 className="font-display text-base font-bold text-slate-900">
                          {msg.sender}
                        </h3>
                        {msg.chatName !== msg.sender && (
                          <span className="text-xs text-slate-500">في: {msg.chatName}</span>
                        )}
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                        <span
                          className={`font-semibold ${
                            msg.isDeletedBySender ? 'text-rose-700' : 'text-[#0D7A5F]'
                          }`}
                        >
                          {msg.isDeletedBySender
                            ? msg.source === 'backup_archive' && msg.content.startsWith('أثر رسالة محذوفة')
                              ? 'أثر رسالة محذوفة (من التصدير)'
                              : 'محذوفة من المرسل'
                            : msg.source === 'backup_archive'
                              ? 'رسالة أرشيفية عادية (غير محذوفة)'
                              : 'مرصودة وقائياً (غير محذوفة)'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-slate-700">
                          {(msg.channel || (msg.source === 'sms_inbox' || msg.source === 'sms_backup' ? 'sms' : 'whatsapp')) === 'sms'
                            ? 'رسالة SMS'
                            : 'واتساب'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{TYPE_LABELS[msg.type]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{SOURCE_LABELS[msg.source]}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-num">{formatDateArabic(msg.deletedAt)}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {!msg.isDeletedBySender && (
                        <button
                          type="button"
                          onClick={() => void onMarkAsDeleted(msg.id)}
                          aria-label={`نقل رسالة ${msg.sender} إلى المحذوفات`}
                          title="نقل إلى الرسائل المحذوفة"
                          className="flex min-h-[38px] items-center gap-1 rounded-xl border border-slate-200 px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-rose-50 hover:text-rose-700"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>نقل للمحذوفات</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onToggleStar(msg.id)}
                        aria-label={
                          msg.isStarred
                            ? `إزالة تمييز رسالة ${msg.sender}`
                            : `تمييز رسالة ${msg.sender} بنجمة`
                        }
                        className={`flex h-10 w-10 items-center justify-center rounded-xl transition-colors ${
                          msg.isStarred
                            ? 'text-amber-600 hover:bg-amber-50'
                            : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700'
                        }`}
                      >
                        <Star className={`h-4 w-4 ${msg.isStarred ? 'fill-amber-500' : ''}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteMessage(msg.id)}
                        aria-label={`حذف سجل رسالة ${msg.sender} من الخزنة`}
                        className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <p className="mt-3 text-[15px] leading-relaxed text-slate-800 whitespace-pre-wrap">
                    {msg.content}
                  </p>

                  {msg.type === 'audio' && (
                    <AudioNotePlayer
                      src={msg.mediaDataUrl}
                      fileName={msg.mediaFileName}
                      durationSec={msg.audioDurationSec}
                      messageId={msg.id}
                    />
                  )}

                  {msg.type === 'image' && (
                    <div className="mt-3">
                      <div className="relative max-w-md overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
                        {!brokenImages[msg.id] && msg.mediaDataUrl ? (
                          <img
                            src={msg.mediaDataUrl}
                            alt={`صورة مسترجعة من ${msg.sender}: ${msg.content}`}
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setBrokenImages((prev) => ({ ...prev, [msg.id]: true }))
                            }
                            className="max-h-72 w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-44 w-full flex-col items-center justify-center gap-2 bg-slate-100 text-slate-500">
                            <ImageIcon className="h-8 w-8 text-slate-400" />
                            <span className="text-xs font-medium">
                              {msg.mediaFileName || 'معاينة الصورة غير متوفرة'}
                            </span>
                          </div>
                        )}

                        {!brokenImages[msg.id] && msg.mediaDataUrl && (
                          <button
                            type="button"
                            onClick={() => setLightboxMsg(msg)}
                            aria-label={`عرض صورة ${msg.sender} بالحجم الكامل`}
                            className="absolute bottom-2.5 left-2.5 flex min-h-[38px] items-center gap-1.5 rounded-lg bg-slate-900/80 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-sm transition-colors hover:bg-slate-900"
                          >
                            <Maximize2 className="h-3.5 w-3.5" />
                            <span>تكبير</span>
                          </button>
                        )}
                      </div>
                      {(msg.mediaFileName || msg.mediaSizeBytes) && (
                        <div className="mt-1.5 flex items-center gap-2 text-xs text-slate-500 font-mono-num">
                          <span>{msg.mediaFileName}</span>
                          {msg.mediaSizeBytes && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{formatBytesArabic(msg.mediaSizeBytes)}</span>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-3 flex items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span className="flex items-center gap-1">
                      {msg.isDeletedBySender ? (
                        <ShieldCheck className="h-3.5 w-3.5 text-[#0D7A5F]" />
                      ) : (
                        <Eye className="h-3.5 w-3.5 text-slate-400" />
                      )}
                      <span>مشفرة AES-256-GCM</span>
                    </span>
                    <span className="font-mono-num" dir="ltr">
                      SHA-256: {msg.sha256Hash}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Image Lightbox Modal */}
      {lightboxMsg && lightboxMsg.mediaDataUrl && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`معاينة صورة ${lightboxMsg.sender}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
        >
          <div className="relative max-h-[90vh] w-full max-w-3xl overflow-hidden rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900">
                  {lightboxMsg.sender}
                </h3>
                <p className="text-xs text-slate-500">{lightboxMsg.mediaFileName}</p>
              </div>
              <button
                type="button"
                onClick={() => setLightboxMsg(null)}
                aria-label="إغلاق معاينة الصورة"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="bg-slate-950 p-2">
              <img
                src={lightboxMsg.mediaDataUrl}
                alt={lightboxMsg.content}
                referrerPolicy="no-referrer"
                className="mx-auto max-h-[75vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
