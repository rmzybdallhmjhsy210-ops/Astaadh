import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FolderArchive,
  FolderSearch,
  Mail,
  MessageSquareText,
  Shield,
  Smartphone,
} from 'lucide-react';
import { ApkBuilderView } from './components/ApkBuilderView';
import { PreInstallRecoveryView } from './components/PreInstallRecoveryView';
import { RecoveredFeedView } from './components/RecoveredFeedView';
import { SmsRecoveryView } from './components/SmsRecoveryView';
import { VaultLockScreen } from './components/VaultLockScreen';
import { VaultSecurityView } from './components/VaultSecurityView';
import {
  EncryptedVaultBundle,
  RecoveredMessage,
  VaultSecurityMeta,
} from './types/recovery';
import { getDefaultPassphrase } from './utils/cryptoVault';
import {
  buildSeedMessages,
  configureVaultPin,
  createEncryptedExportBundle,
  decryptExportBundle,
  initializeAndLoadVault,
  markVaultBackupTimestamp,
  saveMessagesToVault,
} from './utils/vaultDb';
import {
  AndroidSystemStatus,
  getAndroidSystemStatus,
  isNativeAndroidRuntime,
  openAndroidAppDetailsSettings,
  openAndroidNotificationSettings,
  requestAndroidAllFilesAccess,
  requestAndroidIgnoreBatteryOptimizations,
  requestAndroidSmsPermission,
  syncNativeCapturedMessages,
} from './utils/nativeBridge';
import { computeRecoveryStats } from './utils/whatsappParser';

type ActiveTab = 'feed' | 'sms' | 'preinstall' | 'vault' | 'apk';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('feed');
  const [loading, setLoading] = useState(true);
  const [isLocked, setIsLocked] = useState(false);
  const [activePassphrase, setActivePassphrase] = useState<string>(getDefaultPassphrase());
  const [messages, setMessages] = useState<RecoveredMessage[]>([]);
  const [meta, setMeta] = useState<VaultSecurityMeta | null>(null);
  const [encryptedByteSize, setEncryptedByteSize] = useState(0);
  const [iconError, setIconError] = useState(false);
  const [isApkRuntime] = useState(() => isNativeAndroidRuntime());
  const [systemStatus, setSystemStatus] = useState<AndroidSystemStatus>({
    notificationAccess: false,
    serviceConnected: false,
    storageAccess: false,
    allFilesAccess: false,
    smsAccess: false,
    batteryOptimizedIgnored: false,
    androidSdk: 0,
    bufferedCount: 0,
    hasRootAccess: false,
  });
  const [syncingNative, setSyncingNative] = useState(false);

  const loadVault = useCallback(async (pass?: string) => {
    setLoading(true);
    try {
      const res = await initializeAndLoadVault(pass);
      setMeta(res.meta);
      setEncryptedByteSize(res.encryptedByteSize);
      if (res.status === 'unlocked') {
        setMessages(res.messages);
        setIsLocked(false);
        if (pass) setActivePassphrase(pass);
        return true;
      }
      setIsLocked(true);
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'sms') setActiveTab('sms');
    if (params.get('tab') === 'preinstall' || params.get('tab') === 'files') setActiveTab('preinstall');
    if (params.get('tab') === 'vault') setActiveTab('vault');
    if (params.get('tab') === 'apk') setActiveTab('apk');
    void loadVault();
  }, [loadVault]);

  const stats = useMemo(() => computeRecoveryStats(messages), [messages]);

  const persistUpdatedMessages = useCallback(
    async (nextMessages: RecoveredMessage[]) => {
      if (!meta) return;
      setMessages(nextMessages);
      const size = await saveMessagesToVault(nextMessages, activePassphrase, meta);
      setEncryptedByteSize(size);
    },
    [meta, activePassphrase]
  );

  const handleAddMessage = async (msg: RecoveredMessage) => {
    await persistUpdatedMessages([msg, ...messages]);
  };

  const handleImportRecoveredBatch = useCallback(
    async (newBatch: RecoveredMessage[]) => {
      if (!meta || newBatch.length === 0) return;
      const existingIds = new Set(messages.map((m) => m.id));
      const unique = newBatch.filter((m) => !existingIds.has(m.id));
      if (unique.length === 0) return;
      await persistUpdatedMessages([...unique, ...messages]);
    },
    [meta, messages, persistUpdatedMessages]
  );

  const syncFromAndroidApk = useCallback(async () => {
    if (!isApkRuntime || isLocked || !meta) return;
    setSyncingNative(true);
    try {
      const status = await getAndroidSystemStatus();
      setSystemStatus(status);
      const { newMessages, deletionEvents } = await syncNativeCapturedMessages();

      if (newMessages.length === 0 && deletionEvents.length === 0) {
        return;
      }

      let next = [...messages];
      let changed = false;

      // 1. Apply incoming buffered or deleted messages
      for (const incoming of newMessages) {
        const idx = next.findIndex((m) => m.id === incoming.id);
        if (idx === -1) {
          next = [incoming, ...next];
          changed = true;
        } else if (incoming.isDeletedBySender && !next[idx].isDeletedBySender) {
          next[idx] = {
            ...next[idx],
            isDeletedBySender: true,
            deletedAt: incoming.deletedAt,
          };
          changed = true;
        }
      }

      // 2. Promote any already-synced buffered message matching deletion event
      for (const ev of deletionEvents) {
        let matchIdx = ev.id ? next.findIndex((m) => m.id === ev.id) : -1;
        if (matchIdx === -1 && (ev.sender || ev.chatName)) {
          matchIdx = next.findIndex(
            (m) =>
              !m.isDeletedBySender &&
              ((ev.sender && (m.sender === ev.sender || m.chatName === ev.sender)) ||
                (ev.chatName && (m.chatName === ev.chatName || m.sender === ev.chatName)))
          );
        }
        if (matchIdx !== -1 && !next[matchIdx].isDeletedBySender) {
          next[matchIdx] = {
            ...next[matchIdx],
            isDeletedBySender: true,
            deletedAt: ev.deletedAt,
          };
          changed = true;
        }
      }

      if (changed) {
        await persistUpdatedMessages(next);
      }
    } finally {
      setSyncingNative(false);
    }
  }, [isApkRuntime, isLocked, meta, messages, persistUpdatedMessages]);

  useEffect(() => {
    if (!isApkRuntime || isLocked || !meta) return;
    void syncFromAndroidApk();
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void syncFromAndroidApk();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [isApkRuntime, isLocked, meta, syncFromAndroidApk]);

  const handleMarkAsDeleted = async (id: string) => {
    const nowIso = new Date().toISOString();
    const updated = messages.map((m) =>
      m.id === id ? { ...m, isDeletedBySender: true, deletedAt: nowIso } : m
    );
    await persistUpdatedMessages(updated);
  };

  const handleLoadDemoExamples = async () => {
    const seed = await buildSeedMessages();
    await handleImportRecoveredBatch(seed);
  };

  const handleToggleStar = async (id: string) => {
    const updated = messages.map((m) =>
      m.id === id ? { ...m, isStarred: !m.isStarred } : m
    );
    await persistUpdatedMessages(updated);
  };

  const handleDeleteMessage = async (id: string) => {
    const updated = messages.filter((m) => m.id !== id);
    await persistUpdatedMessages(updated);
  };

  const handleSetPin = async (newPin: string | null) => {
    const res = await configureVaultPin(messages, newPin);
    setMeta(res.meta);
    setEncryptedByteSize(res.encryptedByteSize);
    setActivePassphrase(newPin ? newPin.trim() : getDefaultPassphrase());
  };

  const handleLockNow = () => {
    setMessages([]);
    setActivePassphrase(getDefaultPassphrase());
    setIsLocked(true);
  };

  const handleExportBundle = async (passphrase: string): Promise<EncryptedVaultBundle> => {
    const bundle = await createEncryptedExportBundle(messages, passphrase);
    if (meta) {
      const updatedMeta = await markVaultBackupTimestamp(meta);
      setMeta(updatedMeta);
    }
    return bundle;
  };

  const handleImportBundle = async (
    bundle: EncryptedVaultBundle,
    passphrase: string
  ): Promise<number> => {
    const imported = await decryptExportBundle(bundle, passphrase);
    const existingIds = new Set(messages.map((m) => m.id));
    const uniqueImported = imported.filter((m) => !existingIds.has(m.id));
    const merged = [...uniqueImported, ...messages];
    await persistUpdatedMessages(merged);
    return uniqueImported.length;
  };

  const handleResetVault = async () => {
    const emptyVault: RecoveredMessage[] = [];
    const res = await configureVaultPin(emptyVault, null);
    setMeta(res.meta);
    setEncryptedByteSize(res.encryptedByteSize);
    setMessages(emptyVault);
    setActivePassphrase(getDefaultPassphrase());
  };

  if (loading && !meta) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F6F8F7] px-4">
        <div className="w-full max-w-md space-y-3 rounded-2xl border border-slate-200 bg-white p-6">
          <div className="h-5 w-40 animate-pulse rounded bg-slate-200" />
          <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
          <div className="h-4 w-2/3 animate-pulse rounded bg-slate-100" />
        </div>
      </div>
    );
  }

  if (isLocked) {
    return <VaultLockScreen onUnlock={(pin) => loadVault(pin)} />;
  }

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    mobileLabel: string;
    Icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'feed', label: 'الرسائل المحذوفة', mobileLabel: 'المحذوفة', Icon: MessageSquareText },
    { id: 'sms', label: 'رسائل SMS', mobileLabel: 'SMS', Icon: Mail },
    { id: 'preinstall', label: 'ملفات الواتساب والنظام', mobileLabel: 'الملفات', Icon: FolderSearch },
    { id: 'vault', label: 'الخزنة المشفرة', mobileLabel: 'الخزنة', Icon: Shield },
    { id: 'apk', label: 'تحويل إلى APK', mobileLabel: 'APK', Icon: Smartphone },
  ];

  return (
    <div className="min-h-screen bg-[#F6F8F7] pb-20 md:pb-10">
      {/* Three-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('feed');
            }}
            className="flex shrink-0 items-center gap-2.5 whitespace-nowrap font-display text-lg font-bold tracking-tight text-slate-900"
          >
            {!iconError ? (
              <img
                src="/src/assets/images/app_vault_icon_1797256321355.jpg"
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setIconError(true)}
                className="h-7 w-7 rounded-lg border border-slate-200 object-cover"
              />
            ) : (
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#0D7A5F] text-white">
                <Shield className="h-4 w-4" />
              </span>
            )}
            <span>أثر</span>
          </a>

          {/* Zone 2: Single-line text nav links */}
          <nav aria-label="التنقل الرئيسي" className="hidden items-center gap-5 md:flex">
            {navItems.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`relative flex h-14 items-center whitespace-nowrap shrink-0 text-sm font-medium transition-colors ${
                    isActive
                      ? 'text-[#0D7A5F]'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <span>{item.label}</span>
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#0D7A5F]"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 Primary Action */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('sms')}
              className="flex min-h-[38px] items-center gap-1.5 whitespace-nowrap rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800"
            >
              <FolderArchive className="h-3.5 w-3.5" />
              <span>استعادة SMS</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main id="top" className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8">
        {isApkRuntime && (
          <section
            aria-label="حالة خدمة أندرويد ومنع إيقاف النظام"
            className="mb-6 space-y-3 rounded-2xl border border-slate-200 bg-white p-4"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <h2 className="font-display text-sm font-bold text-slate-900">
                  لوحة تحكم الأندرويد ومنع إيقاف مراقبة الإشعارات
                </h2>
                <p className="text-xs leading-relaxed text-slate-600">
                  الإشعارات: {systemStatus.notificationAccess ? 'ممنوحة' : 'غير ممنوحة'} · اتصال الخدمة:{' '}
                  <span className={systemStatus.serviceConnected ? 'font-semibold text-[#0D7A5F]' : 'font-semibold text-rose-700'}>
                    {systemStatus.serviceConnected ? 'متصلة ونشطة' : 'متوقفة من النظام'}
                  </span>{' '}
                  · البطارية: {systemStatus.batteryOptimizedIgnored ? 'مستثناة' : 'مقيدة'} · ملفات النظام:{' '}
                  {systemStatus.allFilesAccess ? 'ممنوحة' : 'محدودة'} · SMS:{' '}
                  {systemStatus.smsAccess ? 'ممنوحة' : 'غير ممنوحة'} · المرصود بالمخزن المؤقت: {systemStatus.bufferedCount}
                </p>
              </div>

              <button
                type="button"
                disabled={syncingNative}
                onClick={() => void syncFromAndroidApk()}
                className="min-h-[40px] shrink-0 rounded-xl bg-[#0D7A5F] px-4 py-2 text-xs font-semibold text-white hover:bg-[#0A624C] disabled:opacity-60"
              >
                {syncingNative ? 'جاري المزامنة...' : 'مزامنة المرصود الآن'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
              {!systemStatus.notificationAccess && (
                <button
                  type="button"
                  onClick={() => void openAndroidNotificationSettings()}
                  className="min-h-[38px] rounded-xl bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                >
                  تفعيل رصد الإشعارات
                </button>
              )}
              {!systemStatus.serviceConnected && (
                <button
                  type="button"
                  onClick={() => void openAndroidAppDetailsSettings()}
                  className="min-h-[38px] rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-100"
                >
                  السماح بالإعدادات المقيدة (معلومات التطبيق)
                </button>
              )}
              {!systemStatus.batteryOptimizedIgnored && (
                <button
                  type="button"
                  onClick={() => void requestAndroidIgnoreBatteryOptimizations()}
                  className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  منع إيقاف النظام (استثناء البطارية)
                </button>
              )}
              {!systemStatus.allFilesAccess && (
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await requestAndroidAllFilesAccess();
                    setSystemStatus((s) => ({ ...s, allFilesAccess: ok }));
                  }}
                  className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  منح صلاحية جميع ملفات الواتساب والنظام
                </button>
              )}
              {!systemStatus.smsAccess && (
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await requestAndroidSmsPermission();
                    setSystemStatus((s) => ({ ...s, smsAccess: ok }));
                  }}
                  className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  منح صلاحية رسائل SMS
                </button>
              )}
            </div>
          </section>
        )}

        {activeTab === 'feed' && (
          <RecoveredFeedView
            messages={messages}
            stats={stats}
            onAddMessage={handleAddMessage}
            onMarkAsDeleted={handleMarkAsDeleted}
            onToggleStar={handleToggleStar}
            onDeleteMessage={handleDeleteMessage}
            onLoadDemoExamples={handleLoadDemoExamples}
            onGoToTextRecovery={() => setActiveTab('preinstall')}
            onGoToSmsRecovery={() => setActiveTab('sms')}
          />
        )}

        {activeTab === 'sms' && (
          <SmsRecoveryView
            onImportRecoveredBatch={handleImportRecoveredBatch}
            onNavigateToFeed={() => setActiveTab('feed')}
          />
        )}

        {activeTab === 'preinstall' && (
          <PreInstallRecoveryView
            onImportRecoveredBatch={handleImportRecoveredBatch}
            onNavigateToFeed={() => setActiveTab('feed')}
          />
        )}

        {activeTab === 'vault' && meta && (
          <VaultSecurityView
            meta={meta}
            messages={messages}
            encryptedByteSize={encryptedByteSize}
            onSetPin={handleSetPin}
            onLockNow={handleLockNow}
            onExportBundle={handleExportBundle}
            onImportBundle={handleImportBundle}
            onResetVault={handleResetVault}
          />
        )}

        {activeTab === 'apk' && <ApkBuilderView />}
      </main>

      {/* Mobile Fixed Bottom Tab Bar (56px height, <15% viewport cap) */}
      <nav
        aria-label="التنقل السفلي"
        className="fixed bottom-0 left-0 right-0 z-40 grid h-14 grid-cols-5 border-t border-slate-200 bg-white/95 backdrop-blur-md pb-safe md:hidden"
      >
        {navItems.map(({ id, mobileLabel, Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                isActive ? 'text-[#0D7A5F]' : 'text-slate-500'
              }`}
            >
              <Icon className="h-5 w-5" />
              <span className="truncate max-w-full px-0.5">{mobileLabel}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
