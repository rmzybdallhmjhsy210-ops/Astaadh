import { MessageChannel, RecoveredMessage, RecoverySource } from '../types/recovery';
import { sha256Hex } from './cryptoVault';

export interface NativeRawItem {
  id?: string;
  channel?: MessageChannel;
  notificationKey?: string;
  chatName?: string;
  sender?: string;
  phoneNumber?: string;
  type?: 'text' | 'audio' | 'image';
  content?: string;
  mediaDataUrl?: string;
  mediaFileName?: string;
  mediaSizeBytes?: number;
  sentAt?: number;
  deletedAt?: number;
  isDeletedBySender?: boolean;
  deletionEvent?: boolean;
  source?: RecoverySource;
}

export interface AndroidSystemStatus {
  notificationAccess: boolean;
  serviceConnected: boolean;
  storageAccess: boolean;
  allFilesAccess: boolean;
  smsAccess: boolean;
  batteryOptimizedIgnored: boolean;
  androidSdk: number;
  bufferedCount: number;
  hasRootAccess: boolean;
}

export interface ScannedDirectoryInfo {
  path: string;
  exists: boolean;
  fileCount: number;
}

export interface DiscoveredSystemFile {
  name: string;
  path: string;
  sizeBytes: number;
  encrypted: boolean;
  lastModified: number;
}

export interface SystemFileScanReport {
  directories: ScannedDirectoryInfo[];
  discoveredFiles: DiscoveredSystemFile[];
  items: RecoveredMessage[];
  allFilesAccess: boolean;
  rootAvailable: boolean;
}

interface WhatsAppRecoveryPluginInterface {
  getSystemStatus?: () => Promise<AndroidSystemStatus>;
  hasNotificationAccess: () => Promise<{ granted: boolean }>;
  openNotificationAccessSettings: () => Promise<void>;
  openAppDetailsSettings?: () => Promise<void>;
  requestIgnoreBatteryOptimizations?: () => Promise<void>;
  requestAllFilesAccess?: () => Promise<{ granted: boolean }>;
  hasStoragePermission: () => Promise<{ granted: boolean }>;
  requestStoragePermission: () => Promise<{ granted: boolean }>;
  requestSmsPermission?: () => Promise<{ granted: boolean }>;
  requestPostNotificationsPermission?: () => Promise<{ granted: boolean }>;
  syncCapturedMessages: () => Promise<{ items: NativeRawItem[] }>;
  scanDeviceSmsMessages?: () => Promise<{ deletedItems: NativeRawItem[]; activeItems: NativeRawItem[] }>;
  scanWhatsAppAndSystemFiles?: () => Promise<{
    directories: ScannedDirectoryInfo[];
    discoveredFiles: DiscoveredSystemFile[];
    items: NativeRawItem[];
    allFilesAccess: boolean;
    rootAvailable: boolean;
  }>;
  scanPreInstallWhatsAppMedia: () => Promise<{ items: NativeRawItem[] }>;
}

declare global {
  interface Window {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      getPlatform?: () => string;
      Plugins?: {
        WhatsAppRecovery?: WhatsAppRecoveryPluginInterface;
      };
    };
  }
}

function getPlugin(): WhatsAppRecoveryPluginInterface | null {
  if (typeof window === 'undefined') return null;
  return window.Capacitor?.Plugins?.WhatsAppRecovery ?? null;
}

export function isNativeAndroidRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.Capacitor?.isNativePlatform?.() &&
      window.Capacitor?.getPlatform?.() === 'android' &&
      getPlugin()
  );
}

export async function getAndroidSystemStatus(): Promise<AndroidSystemStatus> {
  const plugin = getPlugin();
  if (!plugin) {
    return {
      notificationAccess: false,
      serviceConnected: false,
      storageAccess: false,
      allFilesAccess: false,
      smsAccess: false,
      batteryOptimizedIgnored: false,
      androidSdk: 0,
      bufferedCount: 0,
      hasRootAccess: false,
    };
  }
  if (plugin.getSystemStatus) {
    try {
      return await plugin.getSystemStatus();
    } catch {
      // fallback below
    }
  }
  const [notif, storage] = await Promise.all([
    plugin.hasNotificationAccess().catch(() => ({ granted: false })),
    plugin.hasStoragePermission().catch(() => ({ granted: false })),
  ]);
  return {
    notificationAccess: Boolean(notif.granted),
    serviceConnected: Boolean(notif.granted),
    storageAccess: Boolean(storage.granted),
    allFilesAccess: Boolean(storage.granted),
    smsAccess: false,
    batteryOptimizedIgnored: false,
    androidSdk: 34,
    bufferedCount: 0,
    hasRootAccess: false,
  };
}

export async function getNativePermissionState(): Promise<{
  notificationAccess: boolean;
  storageAccess: boolean;
}> {
  const status = await getAndroidSystemStatus();
  return {
    notificationAccess: status.notificationAccess,
    storageAccess: status.storageAccess || status.allFilesAccess,
  };
}

export async function openAndroidNotificationSettings(): Promise<void> {
  const plugin = getPlugin();
  if (plugin) await plugin.openNotificationAccessSettings();
}

export async function openAndroidAppDetailsSettings(): Promise<void> {
  const plugin = getPlugin();
  if (plugin?.openAppDetailsSettings) await plugin.openAppDetailsSettings();
}

export async function requestAndroidIgnoreBatteryOptimizations(): Promise<void> {
  const plugin = getPlugin();
  if (plugin?.requestIgnoreBatteryOptimizations) await plugin.requestIgnoreBatteryOptimizations();
}

export async function requestAndroidAllFilesAccess(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin?.requestAllFilesAccess) return false;
  const res = await plugin.requestAllFilesAccess();
  return Boolean(res.granted);
}

export async function requestAndroidStorageAccess(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin) return false;
  const res = await plugin.requestStoragePermission();
  return Boolean(res.granted);
}

export async function requestAndroidSmsPermission(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin?.requestSmsPermission) return false;
  const res = await plugin.requestSmsPermission();
  return Boolean(res.granted);
}

export interface NormalizedSyncBatch {
  newMessages: RecoveredMessage[];
  deletionEvents: Array<{
    id: string;
    sender: string;
    chatName: string;
    deletedAt: string;
    fallbackContent: string;
  }>;
}

async function toRecoveredMessage(raw: NativeRawItem, defaultDeletedFlag: boolean): Promise<RecoveredMessage> {
  const id = raw.id || `apk-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const channel: MessageChannel =
    raw.channel || (raw.source === 'sms_inbox' || raw.source === 'sms_backup' ? 'sms' : 'whatsapp');
  const sender = raw.sender || (channel === 'sms' ? 'رسالة SMS' : 'جهة اتصال واتساب');
  const chatName = raw.chatName || sender;
  const content = raw.content || '';
  const sentIso = raw.sentAt ? new Date(raw.sentAt).toISOString() : new Date().toISOString();
  const deletedIso = raw.deletedAt
    ? new Date(raw.deletedAt).toISOString()
    : new Date().toISOString();
  const hash = await sha256Hex(`${id}:${sender}:${sentIso}:${content}`);

  return {
    id,
    channel,
    chatName,
    sender,
    phoneNumber: raw.phoneNumber,
    type: raw.type || 'text',
    content,
    mediaDataUrl: raw.mediaDataUrl,
    mediaFileName: raw.mediaFileName,
    mediaSizeBytes: raw.mediaSizeBytes,
    audioDurationSec: raw.type === 'audio' ? 4 : undefined,
    sentAt: sentIso,
    deletedAt: deletedIso,
    source: raw.source || 'live_notification',
    isDeletedBySender: typeof raw.isDeletedBySender === 'boolean' ? raw.isDeletedBySender : defaultDeletedFlag,
    isStarred: false,
    sha256Hash: hash.slice(0, 16),
  };
}

export async function syncNativeCapturedMessages(): Promise<NormalizedSyncBatch> {
  const plugin = getPlugin();
  if (!plugin) return { newMessages: [], deletionEvents: [] };
  const res = await plugin.syncCapturedMessages();
  const items = res.items || [];

  const newMessages: RecoveredMessage[] = [];
  const deletionEvents: NormalizedSyncBatch['deletionEvents'] = [];

  for (const raw of items) {
    if (raw.deletionEvent) {
      deletionEvents.push({
        id: raw.id || '',
        sender: raw.sender || '',
        chatName: raw.chatName || raw.sender || '',
        deletedAt: raw.deletedAt ? new Date(raw.deletedAt).toISOString() : new Date().toISOString(),
        fallbackContent: raw.content || '',
      });
      newMessages.push(await toRecoveredMessage(raw, true));
    } else {
      newMessages.push(await toRecoveredMessage(raw, false));
    }
  }

  return { newMessages, deletionEvents };
}

export async function scanAndroidDeviceSms(): Promise<{
  deletedMessages: RecoveredMessage[];
  activeMessages: RecoveredMessage[];
}> {
  const plugin = getPlugin();
  if (!plugin?.scanDeviceSmsMessages) {
    return { deletedMessages: [], activeMessages: [] };
  }
  const res = await plugin.scanDeviceSmsMessages();
  const deletedMessages: RecoveredMessage[] = [];
  const activeMessages: RecoveredMessage[] = [];

  for (const raw of res.deletedItems || []) {
    deletedMessages.push(await toRecoveredMessage(raw, true));
  }
  for (const raw of res.activeItems || []) {
    activeMessages.push(await toRecoveredMessage(raw, false));
  }
  return { deletedMessages, activeMessages };
}

export async function scanAndroidWhatsAppAndSystemFiles(): Promise<SystemFileScanReport> {
  const plugin = getPlugin();
  if (!plugin?.scanWhatsAppAndSystemFiles) {
    return {
      directories: [],
      discoveredFiles: [],
      items: [],
      allFilesAccess: false,
      rootAvailable: false,
    };
  }
  const res = await plugin.scanWhatsAppAndSystemFiles();
  const items: RecoveredMessage[] = [];
  for (const raw of res.items || []) {
    items.push(await toRecoveredMessage(raw, true));
  }
  return {
    directories: res.directories || [],
    discoveredFiles: res.discoveredFiles || [],
    items,
    allFilesAccess: Boolean(res.allFilesAccess),
    rootAvailable: Boolean(res.rootAvailable),
  };
}

export async function scanAndroidPreInstallMedia(): Promise<RecoveredMessage[]> {
  const plugin = getPlugin();
  if (!plugin) return [];
  const res = await plugin.scanPreInstallWhatsAppMedia();
  const out: RecoveredMessage[] = [];
  for (const raw of res.items || []) {
    out.push(await toRecoveredMessage(raw, true));
  }
  return out;
}
