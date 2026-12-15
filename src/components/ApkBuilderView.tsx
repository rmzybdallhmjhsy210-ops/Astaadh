import React, { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  GitBranch,
  Smartphone,
  Terminal,
} from 'lucide-react';
import { APK_TEMPLATE_FILES, ApkTemplateFile } from '../utils/apkTemplates';

export const ApkBuilderView: React.FC = () => {
  const [selectedId, setSelectedId] = useState<ApkTemplateFile['id']>('workflow');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activeFile = APK_TEMPLATE_FILES.find((f) => f.id === selectedId) || APK_TEMPLATE_FILES[0];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedId(activeFile.id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const handleDownloadFile = (file: ApkTemplateFile) => {
    const blob = new Blob([file.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Intro & 4-Step GitHub Actions Pipeline */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-[#0D7A5F]">
              <GitBranch className="h-4 w-4" />
              <span>جاهز للبناء السحابي التلقائي عبر GitHub Actions</span>
            </div>
            <h1 className="mt-1 font-display text-xl font-bold text-slate-900">
              تحويل التطبيق إلى ملف APK حقيقي للأندرويد عبر GitHub
            </h1>
            <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-slate-600">
              تم تضمين ملفات Capacitor وسير عمل GitHub Actions وكود خدمة رصد الإشعارات الأصلي (Java) داخل المستودع بالفعل. بمجرد رفع المشروع إلى GitHub، يقوم GitHub ببناء ملف <span className="font-mono-num font-semibold" dir="ltr">app-debug.apk</span> تلقائياً دون الحاجة لتثبيت Android Studio على جهازك.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
            <Smartphone className="h-5 w-5 text-[#0D7A5F]" />
            <div>
              <div className="text-xs font-bold text-slate-900">معرّف الحزمة</div>
              <div className="font-mono-num text-xs text-slate-600" dir="ltr">
                com.athar.whatsapprecovery
              </div>
            </div>
          </div>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              step: '01',
              title: 'رفع المشروع إلى GitHub',
              desc: 'ارفع مجلد المشروع كاملاً بما فيه مجلد .github و android-native إلى مستودع GitHub جديد.',
            },
            {
              step: '02',
              title: 'تشغيل GitHub Actions',
              desc: 'يبدأ سير العمل Build Android APK تلقائياً عند كل دفع (Push) أو يدوياً من تبويب Actions.',
            },
            {
              step: '03',
              title: 'تنزيل ملف APK الجاهز',
              desc: 'بعد ~3 دقائق، حمّل حزمة athar-whatsapp-recovery-debug-apk من قسم Artifacts وثبّتها.',
            },
            {
              step: '04',
              title: 'منع إيقاف النظام ومنح الصلاحيات',
              desc: 'فعّل «السماح بالإعدادات المقيدة» و«استثناء البطارية» و«الوصول لجميع الملفات» و«SMS» من داخل التطبيق.',
            },
          ].map((item) => (
            <div key={item.step} className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
              <div className="font-mono-num text-xs font-bold text-[#0D7A5F]">الخطوة {item.step}</div>
              <h2 className="mt-1 font-display text-sm font-bold text-slate-900">{item.title}</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">{item.desc}</p>
            </div>
          ))}
        </div>

        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-xs leading-relaxed text-amber-950">
          <span className="font-bold">تنبيه مهم لهواتف أندرويد 13 و14 و15 (إذا أوقف النظام مراقبة الإشعارات):</span>{' '}
          عند تثبيت ملف APK من خارج متجر Play، قد يظهر خيار مراقبة الإشعارات باللون الرمادي أو يوقفه النظام. لحل ذلك نهائياً: افتح <span className="font-semibold">معلومات التطبيق (App Info)</span> من الزر المخصص داخل التطبيق ← اضغط النقاط الثلاث (⋮) بالأعلى ← اختر <span className="font-semibold">السماح بالإعدادات المقيدة (Allow restricted settings)</span>، ثم فعّل استثناء البطارية الدائم ليبقى المستمع متصلاً 24 ساعة.
        </div>
      </section>

      {/* File Readiness & Code Viewer */}
      <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-slate-200 px-5 py-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="ملفات بناء APK">
            {APK_TEMPLATE_FILES.map((file) => (
              <button
                key={file.id}
                type="button"
                role="tab"
                aria-selected={selectedId === file.id}
                onClick={() => setSelectedId(file.id)}
                className={`min-h-[38px] whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                  selectedId === file.id
                    ? 'bg-[#0D7A5F] text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {file.label}
              </button>
            ))}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleCopy}
              className="flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              {copiedId === activeFile.id ? (
                <>
                  <Check className="h-3.5 w-3.5 text-[#0D7A5F]" />
                  <span>تم النسخ</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>نسخ الكود</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => handleDownloadFile(activeFile)}
              className="flex min-h-[38px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Download className="h-3.5 w-3.5" />
              <span>تحميل الملف</span>
            </button>
          </div>
        </div>

        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-5 py-2.5 text-xs text-slate-300">
          <div className="flex items-center gap-2 font-mono-num" dir="ltr">
            <Terminal className="h-3.5 w-3.5 text-emerald-400" />
            <span>{activeFile.path}</span>
          </div>
          <span className="flex items-center gap-1 text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>مضمّن في المشروع</span>
          </span>
        </div>

        <pre
          dir="ltr"
          className="max-h-[420px] overflow-auto bg-slate-950 p-5 text-left font-mono-num text-xs leading-relaxed text-slate-200"
        >
          <code>{activeFile.content}</code>
        </pre>
      </section>
    </div>
  );
};
