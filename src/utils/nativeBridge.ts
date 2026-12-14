import { RecoveredMessage } from '../types/recovery';
import { sha256Hex } from './cryptoVault';

export interface NativeRawItem {
  id?: string;
  notificationKey?: string;
  chatName?: string;
  sender?: string;
  type?: 'text' | 'audio' | 'image';
  content?: string;
  mediaDataUrl?: string;
  mediaFileName?: string;
  mediaSizeBytes?: number;
  sentAt?: number;
  deletedAt?: number;
  isDeletedBySender?: boolean;
  deletionEvent?: boolean;
  source?: 'live_notification' | 'media_folder_scan';
}

interface WhatsAppRecoveryPluginInterface {
  hasNotificationAccess: () => Promise<{ granted: boolean }>;
  openNotificationAccessSettings: () => Promise<void>;
  hasStoragePermission: () => Promise<{ granted: boolean }>;
  requestStoragePermission: () => Promise<{ granted: boolean }>;
  syncCapturedMessages: () => Promise<{ items: NativeRawItem[] }>;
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

export async function getNativePermissionState(): Promise<{
  notificationAccess: boolean;
  storageAccess: boolean;
}> {
  const plugin = getPlugin();
  if (!plugin) return { notificationAccess: false, storageAccess: false };

  const [notif, storage] = await Promise.all([
    plugin.hasNotificationAccess().catch(() => ({ granted: false })),
    plugin.hasStoragePermission().catch(() => ({ granted: false })),
  ]);

  return {
    notificationAccess: Boolean(notif.granted),
    storageAccess: Boolean(storage.granted),
  };
}

export async function openAndroidNotificationSettings(): Promise<void> {
  const plugin = getPlugin();
  if (plugin) {
    await plugin.openNotificationAccessSettings();
  }
}

export async function requestAndroidStorageAccess(): Promise<boolean> {
  const plugin = getPlugin();
  if (!plugin) return false;
  const res = await plugin.requestStoragePermission();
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
  const sender = raw.sender || 'جهة اتصال واتساب';
  const chatName = raw.chatName || sender;
  const content = raw.content || '';
  const sentIso = raw.sentAt ? new Date(raw.sentAt).toISOString() : new Date().toISOString();
  const deletedIso = raw.deletedAt
    ? new Date(raw.deletedAt).toISOString()
    : new Date().toISOString();
  const hash = await sha256Hex(`${id}:${sender}:${sentIso}:${content}`);

  return {
    id,
    chatName,
    sender,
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
      // Also attach as recovered message in case original wasn't buffered previously
      if (raw.content && !raw.content.startsWith('تم رصد حذف رسالة')) {
        newMessages.push(await toRecoveredMessage(raw, true));
      }
    } else {
      newMessages.push(await toRecoveredMessage(raw, false));
    }
  }

  return { newMessages, deletionEvents };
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
