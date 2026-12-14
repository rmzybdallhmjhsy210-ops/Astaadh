import React, { useState } from 'react';
import { LockKeyhole, ShieldAlert } from 'lucide-react';

interface VaultLockScreenProps {
  onUnlock: (pin: string) => Promise<boolean>;
}

export const VaultLockScreen: React.FC<VaultLockScreenProps> = ({ onUnlock }) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pin.trim()) {
      setError('أدخل رمز PIN الخاص بالخزنة أولاً.');
      return;
    }
    setSubmitting(true);
    setError('');
    const ok = await onUnlock(pin.trim());
    setSubmitting(false);
    if (!ok) {
      setError('رمز PIN غير صحيح. تعذّر فك تشفير قاعدة البيانات المحلية.');
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F6F8F7] px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#0D7A5F]/10 text-[#0D7A5F]">
          <LockKeyhole className="h-7 w-7" />
        </div>

        <h1 className="mt-5 text-center font-display text-2xl font-bold text-slate-900">
          الخزنة المحلية مقفلة
        </h1>
        <p className="mt-2 text-center text-sm leading-relaxed text-slate-600">
          جميع الرسائل النصية والصوتية والصور المسترجعة مشفرة محلياً بخوارزمية AES-256-GCM. أدخل رمز المرور لفك التشفير.
        </p>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="vault-unlock-pin" className="block text-sm font-medium text-slate-800">
              رمز فتح الخزنة (PIN)
            </label>
            <input
              id="vault-unlock-pin"
              type="password"
              inputMode="numeric"
              autoFocus
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              placeholder="••••"
              className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-center font-mono-num text-lg tracking-[0.3em] text-slate-900 focus:border-[#0D7A5F] focus:outline-none focus:ring-2 focus:ring-[#0D7A5F]/20"
            />
          </div>

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="flex min-h-[46px] w-full items-center justify-center rounded-xl bg-[#0D7A5F] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#0A624C] disabled:opacity-60"
          >
            {submitting ? 'جاري فك التشفير...' : 'فتح الخزنة'}
          </button>
        </form>
      </div>
    </div>
  );
};
