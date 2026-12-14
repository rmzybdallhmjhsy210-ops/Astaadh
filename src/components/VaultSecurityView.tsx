import React, { useState } from 'react';
import {
  Download,
  KeyRound,
  Lock,
  ShieldCheck,
  Trash2,
  Upload,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';
import { EncryptedVaultBundle, RecoveredMessage, VaultSecurityMeta } from '../types/recovery';
import { formatBytesArabic } from '../utils/whatsappParser';

interface VaultSecurityViewProps {
  meta: VaultSecurityMeta;
  messages: RecoveredMessage[];
  encryptedByteSize: number;
  onSetPin: (newPin: string | null) => Promise<void>;
  onLockNow: () => void;
  onExportBundle: (passphrase: string) => Promise<EncryptedVaultBundle>;
  onImportBundle: (bundle: EncryptedVaultBundle, passphrase: string) => Promise<number>;
  onResetVault: () => Promise<void>;
}

export const VaultSecurityView: React.FC<VaultSecurityViewProps> = ({
  meta,
  messages,
  encryptedByteSize,
  onSetPin,
  onLockNow,
  onExportBundle,
  onImportBundle,
  onResetVault,
}) => {
  const [pinInput, setPinInput] = useState('');
  const [pinStatus, setPinStatus] = useState('');
  const [exportPass, setExportPass] = useState('');
  const [importPass, setImportPass] = useState('');
  const [backupStatus, setBackupStatus] = useState('');
  const [backupError, setBackupError] = useState('');
  const [confirmWipe, setConfirmWipe] = useState(false);

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = pinInput.trim();
    if (cleaned.length < 4) {
      setPinStatus('يجب أن يتكون رمز الحماية من 4 أرقام أو أحرف على الأقل.');
      return;
    }
    await onSetPin(cleaned);
    setPinInput('');
    setPinStatus('تم تفعيل رمز PIN وإعادة تشفير قاعدة البيانات المحلية بنجاح.');
  };

  const handleRemovePin = async () => {
    await onSetPin(null);
    setPinStatus('تم إلغاء قفل PIN مع إبقاء تشفير AES-256-GCM المحلي نشطاً.');
  };

  const handleExport = async (e: React.FormEvent) => {
    e.preventDefault();
    setBackupError('');
    setBackupStatus('');
    if (exportPass.trim().length < 4) {
      setBackupError('أدخل كلمة مرور لتشفير ملف النسخة الاحتياطية (4 أحرف على الأقل).');
      return;
    }

    try {
      const bundle = await onExportBundle(exportPass.trim());
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `athar-backup-${new Date().toISOString().slice(0, 10)}.atharvault`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportPass('');
      setBackupStatus(`تم تصدير ${bundle.recordCount} سجل في ملف مشفر بنجاح.`);
    } catch {
      setBackupError('تعذر تصدير النسخة الاحتياطية المشفرة.');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBackupError('');
    setBackupStatus('');

    if (!importPass.trim()) {
      setBackupError('أدخل كلمة مرور فك التشفير أولاً قبل اختيار ملف .atharvault.');
      e.target.value = '';
      return;
    }

    try {
      const raw = await file.text();
      const bundle = JSON.parse(raw) as EncryptedVaultBundle;
      const count = await onImportBundle(bundle, importPass.trim());
      setImportPass('');
      setBackupStatus(`تم فك التشفير واستيراد ${count} سجل إلى الخزنة المحلية.`);
    } catch {
      setBackupError('كلمة المرور غير صحيحة أو الملف تالف.');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-6">
      {/* Encryption Overview */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="text-xs text-slate-500">حالة قاعدة البيانات المحلية</div>
          <div className="mt-1.5 flex items-center gap-2 font-display text-lg font-bold text-[#0D7A5F]">
            <ShieldCheck className="h-5 w-5" />
            <span>IndexedDB مشفر (AES-256)</span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            لا يتم إرسال أي سجل أو صورة أو مقطع صوتي إلى خوادم خارجية.
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="text-xs text-slate-500">حجم الكتلة المشفرة المخزنة</div>
          <div className="mt-1.5 font-mono-num text-2xl font-bold text-slate-900">
            {formatBytesArabic(encryptedByteSize)}
          </div>
          <p className="mt-1 text-xs text-slate-500 font-mono-num">
            {messages.length} سجل · PBKDF2-SHA256
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="text-xs text-slate-500">حماية رمز المرور (PIN)</div>
          <div className="mt-1.5 font-display text-lg font-bold text-slate-900">
            {meta.isPinProtected ? 'مفعّلة ومقفلة برمز PIN' : 'تشفير تلقائي بالجهاز'}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {meta.isPinProtected
              ? 'يمكنك قفل الجلسة فوراً أو تحديث رمز المرور أدناه.'
              : 'أضف رمز PIN لمنع أي شخص من فتح السجل على هذا الجهاز.'}
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* PIN Configuration */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <KeyRound className="h-5 w-5 text-[#0D7A5F]" />
              <h2 className="font-display text-base font-bold text-slate-900">
                إعداد رمز قفل الخزنة (PIN)
              </h2>
            </div>
            {meta.isPinProtected && (
              <button
                type="button"
                onClick={onLockNow}
                className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>قفل الخزنة الآن</span>
              </button>
            )}
          </div>

          <form onSubmit={handleSavePin} className="mt-4 space-y-4">
            <div>
              <label htmlFor="new-vault-pin" className="block text-xs font-medium text-slate-700">
                {meta.isPinProtected ? 'رمز PIN الجديد' : 'تعيين رمز PIN (4 أرقام أو أحرف فأكثر)'}
              </label>
              <input
                id="new-vault-pin"
                type="password"
                dir="ltr"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="••••"
                className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-300 px-3.5 text-right text-sm text-slate-900 placeholder:text-right focus:border-[#0D7A5F] focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]/15"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="submit"
                className="min-h-[44px] rounded-xl bg-[#0D7A5F] px-5 py-2.5 text-xs font-semibold text-white hover:bg-[#0A624C]"
              >
                {meta.isPinProtected ? 'تحديث الرمز وإعادة التشفير' : 'تفعيل قفل PIN'}
              </button>

              {meta.isPinProtected && (
                <button
                  type="button"
                  onClick={handleRemovePin}
                  className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  إلغاء رمز PIN
                </button>
              )}
            </div>

            {pinStatus && (
              <p className="flex items-center gap-1.5 text-xs font-medium text-[#0D7A5F]">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{pinStatus}</span>
              </p>
            )}
          </form>

          {/* Wipe / Reset Vault */}
          <div className="mt-6 border-t border-slate-200 pt-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="font-display text-sm font-bold text-slate-900">إعادة ضبط الخزنة المحلية</h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  حذف السجلات الحالية واستعادة البيانات الافتراضية النظيفة.
                </p>
              </div>
              {!confirmWipe ? (
                <button
                  type="button"
                  onClick={() => setConfirmWipe(true)}
                  className="flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl border border-rose-200 px-3.5 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>إعادة ضبط</span>
                </button>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      await onResetVault();
                      setConfirmWipe(false);
                      setPinStatus('تمت إعادة ضبط قاعدة البيانات المحلية.');
                    }}
                    className="min-h-[40px] rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700"
                  >
                    تأكيد المسح
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmWipe(false)}
                    className="min-h-[40px] rounded-xl border border-slate-300 px-3 py-2 text-xs font-medium text-slate-700"
                  >
                    تراجع
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Encrypted Export / Import */}
        <section className="rounded-2xl border border-slate-200 bg-white p-6">
          <h2 className="font-display text-base font-bold text-slate-900">
            تصدير واستيراد نسخة مشفرة (.atharvault)
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-slate-600">
            انقل قاعدة بياناتك المشفرة بين المتصفح وتطبيق الأندرويد APK بأمان تام عبر ملف مشفر بكلمة مرور تختارها.
          </p>

          <form onSubmit={handleExport} className="mt-4 space-y-3 border-b border-slate-200 pb-5">
            <label htmlFor="export-vault-pass" className="block text-xs font-medium text-slate-700">
              كلمة مرور التصدير المشفر
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="export-vault-pass"
                type="password"
                value={exportPass}
                onChange={(e) => setExportPass(e.target.value)}
                placeholder="أدخل كلمة مرور للنسخة..."
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0D7A5F] focus:outline-none"
              />
              <button
                type="submit"
                className="flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                <Download className="h-4 w-4" />
                <span>تصدير ملف مشفر</span>
              </button>
            </div>
          </form>

          <div className="mt-5 space-y-3">
            <label htmlFor="import-vault-pass" className="block text-xs font-medium text-slate-700">
              استيراد ملف .atharvault محفوظ مسبقاً
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="import-vault-pass"
                type="password"
                value={importPass}
                onChange={(e) => setImportPass(e.target.value)}
                placeholder="كلمة مرور فك التشفير..."
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 px-3.5 text-sm text-slate-900 focus:border-[#0D7A5F] focus:outline-none"
              />
              <label className="flex min-h-[44px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50">
                <Upload className="h-4 w-4 text-[#0D7A5F]" />
                <span>استيراد ملف</span>
                <input
                  type="file"
                  accept=".atharvault,.json"
                  onChange={handleImportFile}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          {backupStatus && (
            <p className="mt-4 flex items-center gap-1.5 text-xs font-medium text-[#0D7A5F]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{backupStatus}</span>
            </p>
          )}
          {backupError && (
            <p role="alert" className="mt-4 flex items-center gap-1.5 text-xs font-medium text-rose-700">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{backupError}</span>
            </p>
          )}
        </section>
      </div>
    </div>
  );
};
