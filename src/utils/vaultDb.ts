import {
  EncryptedVaultBundle,
  RecoveredMessage,
  VaultSecurityMeta,
} from '../types/recovery';
import { createVoiceNoteWavDataUrl } from './audioSynth';
import {
  decryptPayload,
  encryptPayload,
  generateSaltBase64,
  getDefaultPassphrase,
  sha256Hex,
} from './cryptoVault';

const DB_NAME = 'athar_whatsapp_vault_v1';
const DB_VERSION = 1;
const STORE_RECORDS = 'encrypted_records';
const STORE_META = 'vault_meta';
const RECORDS_KEY = 'messages_blob';
const META_KEY = 'security_meta';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_RECORDS)) {
        db.createObjectStore(STORE_RECORDS);
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbGet<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function idbSet<T>(db: IDBDatabase, storeName: string, key: string, value: T): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

interface StoredEncryptedBlob {
  ivBase64: string;
  ciphertextBase64: string;
  updatedAt: string;
  byteSize: number;
}

export async function buildSeedMessages(): Promise<RecoveredMessage[]> {
  const now = Date.now();
  const min = 60_000;

  const voice1 = createVoiceNoteWavDataUrl(4, 240);
  const voice2 = createVoiceNoteWavDataUrl(3, 310);

  const rawSeed: Omit<RecoveredMessage, 'sha256Hash'>[] = [
    {
      id: 'seed-1',
      chatName: 'خالد المنصور',
      sender: 'خالد المنصور',
      type: 'text',
      content: 'أرسلت لك رقم الحساب البنكي الجديد للمورد قبل قليل، لا تعتمد الرقم القديم الذي أرسلته الأسبوع الماضي.',
      sentAt: new Date(now - 28 * min).toISOString(),
      deletedAt: new Date(now - 26 * min).toISOString(),
      source: 'live_notification',
      isDeletedBySender: true,
      isStarred: true,
    },
    {
      id: 'seed-2',
      chatName: 'خالد المنصور',
      sender: 'خالد المنصور',
      type: 'audio',
      content: 'رسالة صوتية محذوفة من المرسل (PTT-20261214-WA0014.opus)',
      mediaDataUrl: voice1,
      mediaFileName: 'PTT-20261214-WA0014.opus',
      mediaSizeBytes: 128_400,
      audioDurationSec: 4,
      sentAt: new Date(now - 21 * min).toISOString(),
      deletedAt: new Date(now - 19 * min).toISOString(),
      source: 'live_notification',
      isDeletedBySender: true,
      isStarred: false,
    },
    {
      id: 'seed-3',
      chatName: 'فريق المشتريات',
      sender: 'سارة العتيبي',
      type: 'image',
      content: 'صورة فاتورة مقهى وملخص الطلب — حُذفت بعد الإرسال',
      mediaDataUrl: '/src/assets/images/recovered_photo_invoice_1797256321729.jpg',
      mediaFileName: 'IMG-20261214-WA0009.jpg',
      mediaSizeBytes: 342_180,
      sentAt: new Date(now - 95 * min).toISOString(),
      deletedAt: new Date(now - 90 * min).toISOString(),
      source: 'media_folder_scan',
      isDeletedBySender: true,
      isStarred: true,
    },
    {
      id: 'seed-4',
      chatName: 'مشاريع العمارة',
      sender: 'فيصل الحربي',
      type: 'image',
      content: 'صورة معاينة الفناء الحجري قبل التعديل — مسترجعة من أرشيف النسخة الاحتياطية السابقة للتثبيت',
      mediaDataUrl: '/src/assets/images/recovered_photo_courtyard_1797256321804.jpg',
      mediaFileName: 'IMG-20261129-WA0041.jpg',
      mediaSizeBytes: 418_900,
      sentAt: new Date(now - 14 * 24 * 60 * min).toISOString(),
      deletedAt: new Date(now - 14 * 24 * 60 * min + 3 * min).toISOString(),
      source: 'backup_archive',
      isDeletedBySender: true,
      isStarred: false,
    },
    {
      id: 'seed-5',
      chatName: 'أبو عمر',
      sender: 'أبو عمر',
      type: 'audio',
      content: 'مقطع صوتي مسترجع من مجلد WhatsApp Voice Notes السابق للتثبيت',
      mediaDataUrl: voice2,
      mediaFileName: 'PTT-20261202-WA0003.opus',
      mediaSizeBytes: 96_320,
      audioDurationSec: 3,
      sentAt: new Date(now - 10 * 24 * 60 * min).toISOString(),
      deletedAt: new Date(now - 10 * 24 * 60 * min + 5 * min).toISOString(),
      source: 'media_folder_scan',
      isDeletedBySender: true,
      isStarred: false,
    },
    {
      id: 'seed-6',
      chatName: 'أبو عمر',
      sender: 'أبو عمر',
      type: 'text',
      content: 'الاجتماع تأجل إلى الساعة 4:30 مساءً في المكتب الرئيسي بالطابق الثالث.',
      sentAt: new Date(now - 12 * 24 * 60 * min).toISOString(),
      deletedAt: new Date(now - 12 * 24 * 60 * min + 2 * min).toISOString(),
      source: 'sqlite_msgstore',
      isDeletedBySender: true,
      isStarred: false,
    },
  ];

  const withHashes: RecoveredMessage[] = [];
  for (const item of rawSeed) {
    const hash = await sha256Hex(`${item.id}:${item.sender}:${item.sentAt}:${item.content}`);
    withHashes.push({ ...item, sha256Hash: hash.slice(0, 16) });
  }
  return withHashes;
}

export async function getVaultSecurityMeta(): Promise<VaultSecurityMeta> {
  const db = await openDatabase();
  const existing = await idbGet<VaultSecurityMeta>(db, STORE_META, META_KEY);
  if (existing) return existing;

  const saltBase64 = generateSaltBase64();
  const defaultMeta: VaultSecurityMeta = {
    isPinProtected: false,
    saltBase64,
    pinVerifierHash: '',
    createdAt: new Date().toISOString(),
    lastBackupAt: null,
  };
  await idbSet(db, STORE_META, META_KEY, defaultMeta);
  return defaultMeta;
}

export async function initializeAndLoadVault(
  passphrase?: string
): Promise<{
  status: 'unlocked' | 'locked' | 'wrong_pin';
  meta: VaultSecurityMeta;
  messages: RecoveredMessage[];
  encryptedByteSize: number;
}> {
  const db = await openDatabase();
  const meta = await getVaultSecurityMeta();
  const existingBlob = await idbGet<StoredEncryptedBlob>(db, STORE_RECORDS, RECORDS_KEY);

  if (!existingBlob) {
    const emptyInitial: RecoveredMessage[] = [];
    const activePass = getDefaultPassphrase();
    const encrypted = await encryptPayload(emptyInitial, activePass, meta.saltBase64);
    const blob: StoredEncryptedBlob = {
      ...encrypted,
      updatedAt: new Date().toISOString(),
      byteSize: encrypted.ciphertextBase64.length,
    };
    await idbSet(db, STORE_RECORDS, RECORDS_KEY, blob);
    return {
      status: 'unlocked',
      meta,
      messages: emptyInitial,
      encryptedByteSize: blob.byteSize,
    };
  }

  if (meta.isPinProtected && !passphrase) {
    return {
      status: 'locked',
      meta,
      messages: [],
      encryptedByteSize: existingBlob.byteSize,
    };
  }

  const effectivePass = meta.isPinProtected ? passphrase! : getDefaultPassphrase();
  if (meta.isPinProtected) {
    const candidateHash = await sha256Hex(`${meta.saltBase64}:${effectivePass}`);
    if (candidateHash !== meta.pinVerifierHash) {
      return {
        status: 'wrong_pin',
        meta,
        messages: [],
        encryptedByteSize: existingBlob.byteSize,
      };
    }
  }

  const decrypted = await decryptPayload<RecoveredMessage[]>(
    existingBlob.ivBase64,
    existingBlob.ciphertextBase64,
    effectivePass,
    meta.saltBase64
  );

  let migrated = false;
  const normalized = decrypted.map((msg) => {
    if (
      msg.source === 'backup_archive' &&
      msg.isDeletedBySender &&
      !msg.id.startsWith('seed-') &&
      !msg.isStarred &&
      !/أثر رسالة محذوفة|تم حذف|حُذفت|تم مسح|message was deleted|you deleted|أرشيف الوسائط|متبقٍ بالأرشيف|متبقية بالأرشيف/i.test(
        msg.content
      )
    ) {
      migrated = true;
      return { ...msg, isDeletedBySender: false };
    }
    return msg;
  });

  if (migrated) {
    await saveMessagesToVault(normalized, effectivePass, meta);
  }

  return {
    status: 'unlocked',
    meta,
    messages: normalized,
    encryptedByteSize: existingBlob.byteSize,
  };
}

export async function saveMessagesToVault(
  messages: RecoveredMessage[],
  passphrase: string,
  meta: VaultSecurityMeta
): Promise<number> {
  const db = await openDatabase();
  const effectivePass = meta.isPinProtected ? passphrase : getDefaultPassphrase();
  const encrypted = await encryptPayload(messages, effectivePass, meta.saltBase64);
  const blob: StoredEncryptedBlob = {
    ...encrypted,
    updatedAt: new Date().toISOString(),
    byteSize: encrypted.ciphertextBase64.length,
  };
  await idbSet(db, STORE_RECORDS, RECORDS_KEY, blob);
  return blob.byteSize;
}

export async function configureVaultPin(
  messages: RecoveredMessage[],
  newPin: string | null
): Promise<{ meta: VaultSecurityMeta; encryptedByteSize: number }> {
  const db = await openDatabase();
  const saltBase64 = generateSaltBase64();
  const isPinProtected = Boolean(newPin && newPin.trim().length >= 4);
  const effectivePass = isPinProtected ? newPin!.trim() : getDefaultPassphrase();
  const pinVerifierHash = isPinProtected
    ? await sha256Hex(`${saltBase64}:${effectivePass}`)
    : '';

  const updatedMeta: VaultSecurityMeta = {
    isPinProtected,
    saltBase64,
    pinVerifierHash,
    createdAt: new Date().toISOString(),
    lastBackupAt: null,
  };

  await idbSet(db, STORE_META, META_KEY, updatedMeta);
  const encryptedByteSize = await saveMessagesToVault(messages, effectivePass, updatedMeta);
  return { meta: updatedMeta, encryptedByteSize };
}

export async function markVaultBackupTimestamp(meta: VaultSecurityMeta): Promise<VaultSecurityMeta> {
  const db = await openDatabase();
  const updated: VaultSecurityMeta = {
    ...meta,
    lastBackupAt: new Date().toISOString(),
  };
  await idbSet(db, STORE_META, META_KEY, updated);
  return updated;
}

export async function createEncryptedExportBundle(
  messages: RecoveredMessage[],
  exportPassphrase: string
): Promise<EncryptedVaultBundle> {
  const saltBase64 = generateSaltBase64();
  const encrypted = await encryptPayload(messages, exportPassphrase, saltBase64);
  return {
    version: 1,
    app: 'athar-whatsapp-recovery',
    exportedAt: new Date().toISOString(),
    saltBase64,
    ivBase64: encrypted.ivBase64,
    ciphertextBase64: encrypted.ciphertextBase64,
    recordCount: messages.length,
  };
}

export async function decryptExportBundle(
  bundle: EncryptedVaultBundle,
  exportPassphrase: string
): Promise<RecoveredMessage[]> {
  if (bundle.app !== 'athar-whatsapp-recovery') {
    throw new Error('صيغة ملف النسخة المشفرة غير صالحة.');
  }
  return decryptPayload<RecoveredMessage[]>(
    bundle.ivBase64,
    bundle.ciphertextBase64,
    exportPassphrase,
    bundle.saltBase64
  );
}
