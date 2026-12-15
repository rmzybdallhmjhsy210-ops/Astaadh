export type MessageType = 'text' | 'audio' | 'image';

export type MessageChannel = 'whatsapp' | 'sms';

export type RecoverySource =
  | 'live_notification'
  | 'backup_archive'
  | 'media_folder_scan'
  | 'sqlite_msgstore'
  | 'sms_inbox'
  | 'sms_backup'
  | 'system_file_scan'
  | 'simulation';

export interface RecoveredMessage {
  id: string;
  channel?: MessageChannel;
  chatName: string;
  sender: string;
  phoneNumber?: string;
  type: MessageType;
  content: string;
  mediaDataUrl?: string;
  mediaFileName?: string;
  mediaSizeBytes?: number;
  audioDurationSec?: number;
  sentAt: string; // ISO timestamp
  deletedAt: string; // ISO timestamp
  source: RecoverySource;
  isDeletedBySender: boolean;
  isStarred: boolean;
  sha256Hash: string;
}

export interface VaultSecurityMeta {
  isPinProtected: boolean;
  saltBase64: string;
  pinVerifierHash: string;
  createdAt: string;
  lastBackupAt: string | null;
}

export interface EncryptedVaultBundle {
  version: number;
  app: 'athar-whatsapp-recovery';
  exportedAt: string;
  saltBase64: string;
  ivBase64: string;
  ciphertextBase64: string;
  recordCount: number;
}

export interface MessageFilterOptions {
  query: string;
  type: 'all' | MessageType;
  channel?: 'all' | MessageChannel;
  sourceGroup: 'all' | 'pre_install' | 'live';
  chatName: string;
  deletionScope?: 'deleted_only' | 'buffered_only';
}

export interface RecoveryStats {
  total: number;
  deletedTotal: number;
  bufferedTotal: number;
  textCount: number;
  smsCount: number;
  audioCount: number;
  imageCount: number;
  preInstallCount: number;
  liveCount: number;
  uniqueChats: string[];
}
