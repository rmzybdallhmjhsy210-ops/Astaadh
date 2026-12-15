package com.athar.whatsapprecovery;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.database.ContentObserver;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.FileObserver;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcelable;
import android.provider.Telephony;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class NotificationRecoveryService extends NotificationListenerService {

    private static final String TAG = "AtharRecovery";
    public static final Object QUEUE_LOCK = new Object();
    public static volatile boolean isServiceRunning = false;

    private static final String QUEUE_FILE_NAME = "captured_queue.json";
    private static final String BUFFER_FILE_NAME = "recent_buffer.json";
    private static final String SMS_SNAPSHOT_FILE = "sms_snapshot.json";
    private static final String GUARD_CHANNEL_ID = "athar_guard_channel";
    private static final int GUARD_NOTIFICATION_ID = 1001;
    private static final int MAX_BUFFER_SIZE = 400;

    private final List<FileObserver> observers = new ArrayList<>();
    private final Set<String> seenFingerprints = new HashSet<>();
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ContentObserver smsObserver;

    @Override
    public void onCreate() {
        super.onCreate();
        promoteToForegroundKeepAlive();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        promoteToForegroundKeepAlive();
        return START_STICKY;
    }

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        isServiceRunning = true;
        Log.i(TAG, "Athar NotificationListener connected");
        promoteToForegroundKeepAlive();
        startWhatsAppMediaObservers();
        registerSmsWatchdog();
    }

    @Override
    public void onListenerDisconnected() {
        isServiceRunning = false;
        Log.w(TAG, "Athar NotificationListener disconnected — requesting rebind");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            try {
                requestRebind(new ComponentName(this, NotificationRecoveryService.class));
            } catch (Exception e) {
                Log.w(TAG, "requestRebind failed", e);
            }
        }
        super.onListenerDisconnected();
    }

    private void promoteToForegroundKeepAlive() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            if (nm != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel ch = new NotificationChannel(
                        GUARD_CHANNEL_ID,
                        "حماية أثر للرسائل المحذوفة",
                        NotificationManager.IMPORTANCE_LOW
                );
                ch.setDescription("يحافظ على استمرار رصد إشعارات واتساب والرسائل النصية SMS دون إيقاف من النظام.");
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }

            Intent launchIntent = new Intent(this, MainActivity.class);
            int piFlags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    ? PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
                    : PendingIntent.FLAG_UPDATE_CURRENT;
            PendingIntent pi = PendingIntent.getActivity(this, 0, launchIntent, piFlags);

            Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new Notification.Builder(this, GUARD_CHANNEL_ID)
                    : new Notification.Builder(this);

            Notification notif = builder
                    .setContentTitle("أثر نشط لحفظ الرسائل")
                    .setContentText("مراقبة إشعارات واتساب ورسائل SMS قيد التشغيل")
                    .setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setOngoing(true)
                    .setContentIntent(pi)
                    .build();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(GUARD_NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(GUARD_NOTIFICATION_ID, notif);
            }
        } catch (Exception e) {
            Log.w(TAG, "Foreground keepalive notice skipped: " + e.getMessage());
        }
    }

    private boolean isSmsPackage(String pkg) {
        if (pkg == null) return false;
        if ("com.google.android.apps.messaging".equals(pkg)
                || "com.samsung.android.messaging".equals(pkg)
                || "com.android.mms".equals(pkg)
                || "com.miui.mms".equals(pkg)
                || "com.oneplus.mms".equals(pkg)
                || "com.sonyericsson.conversations".equals(pkg)
                || "com.htc.sense.mms".equals(pkg)
                || "com.motorola.messaging".equals(pkg)) {
            return true;
        }
        try {
            String defaultSms = Telephony.Sms.getDefaultSmsPackage(this);
            return pkg.equals(defaultSms);
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName();
        boolean isWhatsApp = "com.whatsapp".equals(pkg) || "com.whatsapp.w4b".equals(pkg);
        boolean isSmsApp = isSmsPackage(pkg);
        if (!isWhatsApp && !isSmsApp) return;

        Notification notification = sbn.getNotification();
        if (notification == null || notification.extras == null) return;

        if ((notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) {
            return;
        }

        Bundle extras = notification.extras;
        String notifKey = sbn.getKey() != null ? sbn.getKey() : "";
        long postTime = sbn.getPostTime();
        String rawTitle = extras.getCharSequence(Notification.EXTRA_TITLE) != null
                ? extras.getCharSequence(Notification.EXTRA_TITLE).toString()
                : "";
        String fallbackTitle = normalizeSender(rawTitle);

        List<CapturedEntry> entries = extractEntries(extras, fallbackTitle, postTime);
        if (entries.isEmpty()) return;

        String channel = isSmsApp ? "sms" : "whatsapp";

        for (CapturedEntry entry : entries) {
            if (isSummaryLine(entry.text)) continue;

            String cleanSender = normalizeSender(entry.sender);
            if (isWhatsApp && isDeletedMarker(entry.text)) {
                handleDeletionDetected(notifKey, cleanSender, fallbackTitle, postTime);
                scheduleRecentMediaCapture(cleanSender);
                continue;
            }

            String fingerprint = channel + "::" + cleanSender + "::" + entry.text + "::" + (entry.timeMs / 4000L);
            if (seenFingerprints.contains(fingerprint)) {
                continue;
            }
            seenFingerprints.add(fingerprint);
            if (seenFingerprints.size() > 800) {
                seenFingerprints.clear();
            }

            String msgType = isSmsApp ? "text" : classifyMessageType(entry.text);
            if (isWhatsApp && ("audio".equals(msgType) || "image".equals(msgType))) {
                scheduleRecentMediaCapture(cleanSender);
            }

            String itemId = (isSmsApp ? "smsn-" : "buf-") + entry.timeMs + "-" + Math.abs(fingerprint.hashCode());
            try {
                JSONObject record = new JSONObject();
                record.put("id", itemId);
                record.put("channel", channel);
                record.put("notificationKey", notifKey);
                record.put("chatName", fallbackTitle.isEmpty() ? cleanSender : fallbackTitle);
                record.put("sender", cleanSender.isEmpty() ? (isSmsApp ? "رسالة SMS" : "جهة اتصال واتساب") : cleanSender);
                record.put("type", msgType);
                record.put("content", entry.text);
                record.put("sentAt", entry.timeMs);
                record.put("deletedAt", entry.timeMs);
                record.put("isDeletedBySender", false);
                record.put("source", "live_notification");

                saveToRecentBuffer(record);
                appendToQueue(record);
            } catch (Exception e) {
                Log.e(TAG, "Failed to buffer notification", e);
            }
        }

        sendBroadcast(new Intent("com.athar.whatsapprecovery.MESSAGE_CAPTURED"));
    }

    private void handleDeletionDetected(String notifKey, String senderName, String chatTitle, long deletedAtMs) {
        synchronized (QUEUE_LOCK) {
            try {
                JSONArray buffer = readJsonArray(new File(getFilesDir(), BUFFER_FILE_NAME));
                JSONObject matched = null;

                for (int i = buffer.length() - 1; i >= 0; i--) {
                    JSONObject candidate = buffer.optJSONObject(i);
                    if (candidate == null) continue;
                    if (candidate.optBoolean("isDeletedBySender", false)) continue;

                    String cKey = candidate.optString("notificationKey", "");
                    String cSender = normalizeSender(candidate.optString("sender", ""));
                    String cChat = normalizeSender(candidate.optString("chatName", ""));

                    boolean keyMatches = !notifKey.isEmpty() && notifKey.equals(cKey);
                    boolean senderMatches = (!senderName.isEmpty() && (senderName.equals(cSender) || senderName.equals(cChat)))
                            || (!chatTitle.isEmpty() && (chatTitle.equals(cChat) || chatTitle.equals(cSender)));

                    if (keyMatches || senderMatches) {
                        matched = candidate;
                        candidate.put("isDeletedBySender", true);
                        candidate.put("deletedAt", deletedAtMs);
                        break;
                    }
                }

                writeJsonArray(new File(getFilesDir(), BUFFER_FILE_NAME), buffer);

                if (matched != null) {
                    JSONObject recovered = new JSONObject(matched.toString());
                    recovered.put("isDeletedBySender", true);
                    recovered.put("deletedAt", deletedAtMs);
                    recovered.put("deletionEvent", true);
                    appendToQueue(recovered);
                } else {
                    String displaySender = !senderName.isEmpty() ? senderName : (!chatTitle.isEmpty() ? chatTitle : "جهة اتصال واتساب");
                    JSONObject fallbackEvent = new JSONObject();
                    fallbackEvent.put("id", "del-" + deletedAtMs + "-" + Math.abs(displaySender.hashCode()));
                    fallbackEvent.put("channel", "whatsapp");
                    fallbackEvent.put("notificationKey", notifKey);
                    fallbackEvent.put("chatName", displaySender);
                    fallbackEvent.put("sender", displaySender);
                    fallbackEvent.put("type", "text");
                    fallbackEvent.put("content", "تم رصد حذف رسالة من المرسل («تم حذف هذه الرسالة»). قد تكون الرسالة وصلت قبل تشغيل الخدمة أو داخل محادثة مفتوحة.");
                    fallbackEvent.put("sentAt", deletedAtMs);
                    fallbackEvent.put("deletedAt", deletedAtMs);
                    fallbackEvent.put("isDeletedBySender", true);
                    fallbackEvent.put("deletionEvent", true);
                    fallbackEvent.put("source", "live_notification");
                    appendToQueue(fallbackEvent);
                }
            } catch (Exception e) {
                Log.e(TAG, "Error handling deletion event", e);
            }
        }
    }

    private void registerSmsWatchdog() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    && checkSelfPermission(Manifest.permission.READ_SMS) != PackageManager.PERMISSION_GRANTED) {
                return;
            }
            if (smsObserver != null) {
                getContentResolver().unregisterContentObserver(smsObserver);
            }
            smsObserver = new ContentObserver(mainHandler) {
                @Override
                public void onChange(boolean selfChange) {
                    super.onChange(selfChange);
                    executor.execute(() -> syncSmsSnapshotAndDetectDeletions());
                }
            };
            getContentResolver().registerContentObserver(Telephony.Sms.CONTENT_URI, true, smsObserver);
            executor.execute(this::syncSmsSnapshotAndDetectDeletions);
        } catch (Exception e) {
            Log.w(TAG, "Could not register SMS observer: " + e.getMessage());
        }
    }

    private void syncSmsSnapshotAndDetectDeletions() {
        synchronized (QUEUE_LOCK) {
            try {
                File snapFile = new File(getFilesDir(), SMS_SNAPSHOT_FILE);
                JSONObject previousSnap = readJsonObject(snapFile);
                Map<String, JSONObject> currentMap = new HashMap<>();

                String[] projection = new String[]{"_id", "address", "body", "date", "type"};
                try (Cursor cursor = getContentResolver().query(
                        Telephony.Sms.CONTENT_URI, projection, null, null, "date DESC LIMIT 250")) {
                    if (cursor != null) {
                        int idCol = cursor.getColumnIndexOrThrow("_id");
                        int addrCol = cursor.getColumnIndexOrThrow("address");
                        int bodyCol = cursor.getColumnIndexOrThrow("body");
                        int dateCol = cursor.getColumnIndexOrThrow("date");
                        int typeCol = cursor.getColumnIndexOrThrow("type");

                        while (cursor.moveToNext()) {
                            String smsId = cursor.getString(idCol);
                            String addr = cursor.getString(addrCol);
                            String body = cursor.getString(bodyCol);
                            long dateMs = cursor.getLong(dateCol);
                            int type = cursor.getInt(typeCol);
                            if (smsId == null || body == null) continue;

                            JSONObject item = new JSONObject();
                            item.put("smsId", smsId);
                            item.put("address", addr != null ? addr : "SMS");
                            item.put("body", body);
                            item.put("date", dateMs);
                            item.put("smsType", type);
                            currentMap.put(smsId, item);
                        }
                    }
                }

                // Compare against previous snapshot to detect deleted SMS
                JSONArray oldKeys = previousSnap.names();
                if (oldKeys != null) {
                    long now = System.currentTimeMillis();
                    for (int i = 0; i < oldKeys.length(); i++) {
                        String oldId = oldKeys.optString(i, "");
                        if (!oldId.isEmpty() && !currentMap.containsKey(oldId)) {
                            JSONObject lost = previousSnap.optJSONObject(oldId);
                            if (lost != null) {
                                JSONObject rec = new JSONObject();
                                rec.put("id", "smsdel-" + oldId);
                                rec.put("channel", "sms");
                                rec.put("chatName", lost.optString("address", "SMS"));
                                rec.put("sender", lost.optString("address", "SMS"));
                                rec.put("phoneNumber", lost.optString("address", ""));
                                rec.put("type", "text");
                                rec.put("content", lost.optString("body", ""));
                                rec.put("sentAt", lost.optLong("date", now));
                                rec.put("deletedAt", now);
                                rec.put("isDeletedBySender", true);
                                rec.put("deletionEvent", true);
                                rec.put("source", "sms_inbox");
                                appendToQueue(rec);
                            }
                        }
                    }
                }

                JSONObject nextSnap = new JSONObject();
                for (Map.Entry<String, JSONObject> entry : currentMap.entrySet()) {
                    nextSnap.put(entry.getKey(), entry.getValue());
                }
                writeJsonObject(snapFile, nextSnap);
            } catch (Exception e) {
                Log.w(TAG, "SMS snapshot sync error: " + e.getMessage());
            }
        }
    }

    private static class CapturedEntry {
        final String sender;
        final String text;
        final long timeMs;

        CapturedEntry(String sender, String text, long timeMs) {
            this.sender = sender;
            this.text = text;
            this.timeMs = timeMs;
        }
    }

    private List<CapturedEntry> extractEntries(Bundle extras, String fallbackTitle, long postTime) {
        List<CapturedEntry> list = new ArrayList<>();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            Parcelable[] msgParcels = extras.getParcelableArray(Notification.EXTRA_MESSAGES);
            if (msgParcels != null && msgParcels.length > 0) {
                for (Parcelable p : msgParcels) {
                    if (p instanceof Bundle) {
                        Bundle b = (Bundle) p;
                        CharSequence txt = b.getCharSequence("text");
                        CharSequence snd = b.getCharSequence("sender");
                        long t = b.getLong("time", postTime);
                        if (txt != null) {
                            String s = snd != null && snd.length() > 0 ? normalizeSender(snd.toString()) : fallbackTitle;
                            list.add(new CapturedEntry(s, stripBidi(txt.toString()), t));
                        }
                    }
                }
                if (!list.isEmpty()) return list;
            }
        }

        CharSequence[] textLines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
        if (textLines != null && textLines.length > 0) {
            for (CharSequence line : textLines) {
                if (line == null) continue;
                String raw = stripBidi(line.toString());
                int colonIdx = raw.indexOf(':');
                if (colonIdx > 0 && colonIdx < 40) {
                    String s = normalizeSender(raw.substring(0, colonIdx));
                    String msg = raw.substring(colonIdx + 1).trim();
                    if (!s.isEmpty() && !msg.isEmpty()) {
                        list.add(new CapturedEntry(s, msg, postTime));
                        continue;
                    }
                }
                if (!raw.isEmpty()) {
                    list.add(new CapturedEntry(fallbackTitle, raw, postTime));
                }
            }
            if (!list.isEmpty()) return list;
        }

        CharSequence textSeq = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (textSeq == null) {
            textSeq = extras.getCharSequence(Notification.EXTRA_TEXT);
        }
        if (textSeq != null) {
            String msg = stripBidi(textSeq.toString());
            if (!msg.isEmpty()) {
                list.add(new CapturedEntry(fallbackTitle, msg, postTime));
            }
        }

        return list;
    }

    private static String stripBidi(String input) {
        if (input == null) return "";
        return input.replaceAll("[\\u200E\\u200F\\u202A-\\u202E\\u2066-\\u2069]", "").trim();
    }

    private static String normalizeSender(String input) {
        String s = stripBidi(input);
        // Strip trailing WhatsApp count badge like "أحمد (3 رسائل)" or "Ahmed (2 messages)"
        s = s.replaceAll("\\s*\\(\\d+\\s*(رسائل|رسالة|messages|new messages)\\)\\s*$", "");
        return s.trim();
    }

    private static String normalizeArabic(String input) {
        return stripBidi(input)
                .replaceAll("[\\u064B-\\u065F\\u0670]", "")
                .toLowerCase();
    }

    private static boolean isSummaryLine(String text) {
        String lower = normalizeArabic(text);
        return lower.contains("new messages")
                || lower.contains("رسائل جديدة")
                || lower.contains("messages from")
                || lower.contains("checking for new messages");
    }

    private static boolean isDeletedMarker(String text) {
        String norm = normalizeArabic(text);
        return norm.contains("تم حذف هذه الرسالة")
                || norm.contains("حذفت هذه الرسالة")
                || norm.contains("تم مسح هذه الرسالة")
                || norm.contains("تمت إزالة هذه الرسالة")
                || norm.contains("حذف المرسل هذه الرسالة")
                || norm.contains("this message was deleted")
                || norm.contains("you deleted this message")
                || norm.contains("message was deleted");
    }

    private static String classifyMessageType(String text) {
        String lower = normalizeArabic(text);
        if (lower.contains("voice message") || lower.contains("رسالة صوتية") || lower.contains("audio")) {
            return "audio";
        }
        if (lower.contains("photo") || lower.contains("صورة") || lower.contains("image")) {
            return "image";
        }
        return "text";
    }

    private void scheduleRecentMediaCapture(final String senderName) {
        mainHandler.postDelayed(() -> executor.execute(() -> captureRecentMediaFiles(senderName, 90_000L)), 900L);
    }

    private void captureRecentMediaFiles(String senderName, long maxAgeMs) {
        long cutoff = System.currentTimeMillis() - maxAgeMs;
        String[] baseDirs = new String[] {
                "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media",
                "/storage/emulated/0/WhatsApp/Media",
                "/storage/emulated/0/Android/media/com.whatsapp.w4b/WhatsApp Business/Media"
        };

        for (String base : baseDirs) {
            File voiceRoot = new File(base, "WhatsApp Voice Notes");
            if (voiceRoot.exists() && voiceRoot.isDirectory()) {
                scanAndBackupRecent(voiceRoot, "audio", senderName, cutoff, 2);
            }
            File imgRoot = new File(base, "WhatsApp Images");
            if (imgRoot.exists() && imgRoot.isDirectory()) {
                scanAndBackupRecent(imgRoot, "image", senderName, cutoff, 2);
            }
        }
    }

    private void scanAndBackupRecent(File dir, String mediaType, String senderName, long cutoff, int depth) {
        if (depth < 0 || !dir.exists() || !dir.isDirectory()) return;
        File[] children = dir.listFiles();
        if (children == null) return;

        for (File f : children) {
            if (f.isDirectory()) {
                if (!"Sent".equals(f.getName())) {
                    scanAndBackupRecent(f, mediaType, senderName, cutoff, depth - 1);
                }
            } else if (f.isFile() && f.lastModified() >= cutoff && f.length() > 0 && f.length() <= 8 * 1024 * 1024) {
                String nameLower = f.getName().toLowerCase();
                boolean valid = ("audio".equals(mediaType) && (nameLower.endsWith(".opus") || nameLower.endsWith(".ogg") || nameLower.endsWith(".m4a") || nameLower.endsWith(".mp3") || nameLower.endsWith(".aac")))
                        || ("image".equals(mediaType) && (nameLower.endsWith(".jpg") || nameLower.endsWith(".jpeg") || nameLower.endsWith(".png") || nameLower.endsWith(".webp")));
                if (valid) {
                    backupMediaFileIfNew(f, mediaType, senderName, false);
                }
            }
        }
    }

    private void backupMediaFileIfNew(File source, String mediaType, String senderName, boolean markDeleted) {
        try {
            File backupDir = new File(getFilesDir(), "recovered_media/" + mediaType);
            if (!backupDir.exists()) backupDir.mkdirs();
            File dest = new File(backupDir, source.getName());
            if (dest.exists() && dest.length() == source.length()) return;

            try (FileInputStream in = new FileInputStream(source);
                 FileOutputStream out = new FileOutputStream(dest)) {
                byte[] buf = new byte[8192];
                int len;
                while ((len = in.read(buf)) > 0) {
                    out.write(buf, 0, len);
                }
            }

            JSONObject record = new JSONObject();
            long now = System.currentTimeMillis();
            record.put("id", "media-" + now + "-" + Math.abs(source.getName().hashCode()));
            record.put("channel", "whatsapp");
            record.put("chatName", senderName != null && !senderName.isEmpty() ? senderName : "وسائط واتساب المرصودة");
            record.put("sender", senderName != null && !senderName.isEmpty() ? senderName : "وسائط واتساب");
            record.put("type", mediaType);
            record.put("content", ("audio".equals(mediaType) ? "رسالة صوتية مرصودة: " : "صورة مرصودة: ") + source.getName());
            record.put("mediaPath", dest.getAbsolutePath());
            record.put("mediaFileName", source.getName());
            record.put("mediaSizeBytes", dest.length());
            record.put("sentAt", source.lastModified());
            record.put("deletedAt", now);
            record.put("isDeletedBySender", markDeleted);
            record.put("source", "live_notification");
            saveToRecentBuffer(record);
            appendToQueue(record);
        } catch (Exception e) {
            Log.w(TAG, "Could not copy media file: " + source.getName(), e);
        }
    }

    private void startWhatsAppMediaObservers() {
        stopObservers();
        String[] baseDirs = new String[] {
                "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media",
                "/storage/emulated/0/WhatsApp/Media"
        };

        for (String base : baseDirs) {
            File imgDir = new File(base, "WhatsApp Images");
            if (imgDir.exists() && imgDir.isDirectory()) {
                attachObserver(imgDir, "image");
            }
            File voiceRoot = new File(base, "WhatsApp Voice Notes");
            if (voiceRoot.exists() && voiceRoot.isDirectory()) {
                attachObserver(voiceRoot, "audio");
                File[] subDirs = voiceRoot.listFiles(File::isDirectory);
                if (subDirs != null && subDirs.length > 0) {
                    Arrays.sort(subDirs, new Comparator<File>() {
                        @Override
                        public int compare(File a, File b) {
                            return Long.compare(b.lastModified(), a.lastModified());
                        }
                    });
                    for (int i = 0; i < Math.min(2, subDirs.length); i++) {
                        attachObserver(subDirs[i], "audio");
                    }
                }
            }
        }
    }

    private void attachObserver(final File dir, final String mediaType) {
        try {
            FileObserver observer;
            int mask = FileObserver.CREATE | FileObserver.MOVED_TO | FileObserver.CLOSE_WRITE;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                observer = new FileObserver(dir, mask) {
                    @Override
                    public void onEvent(int event, String path) {
                        if (path != null) {
                            File file = new File(dir, path);
                            if (file.isFile() && file.length() > 0) {
                                executor.execute(() -> backupMediaFileIfNew(file, mediaType, "", false));
                            }
                        }
                    }
                };
            } else {
                observer = createLegacyObserver(dir, mediaType, mask);
            }
            observer.startWatching();
            observers.add(observer);
        } catch (Exception e) {
            Log.w(TAG, "Failed to attach observer to " + dir.getAbsolutePath(), e);
        }
    }

    @SuppressWarnings("deprecation")
    private FileObserver createLegacyObserver(final File dir, final String mediaType, int mask) {
        return new FileObserver(dir.getAbsolutePath(), mask) {
            @Override
            public void onEvent(int event, String path) {
                if (path != null) {
                    File file = new File(dir, path);
                    if (file.isFile() && file.length() > 0) {
                        executor.execute(() -> backupMediaFileIfNew(file, mediaType, "", false));
                    }
                }
            }
        };
    }

    private void stopObservers() {
        for (FileObserver obs : observers) {
            try {
                obs.stopWatching();
            } catch (Exception ignored) {}
        }
        observers.clear();
    }

    private void saveToRecentBuffer(JSONObject item) {
        synchronized (QUEUE_LOCK) {
            File bufferFile = new File(getFilesDir(), BUFFER_FILE_NAME);
            JSONArray array = readJsonArray(bufferFile);
            array.put(item);
            if (array.length() > MAX_BUFFER_SIZE) {
                JSONArray trimmed = new JSONArray();
                for (int i = array.length() - MAX_BUFFER_SIZE; i < array.length(); i++) {
                    trimmed.put(array.opt(i));
                }
                array = trimmed;
            }
            writeJsonArray(bufferFile, array);
        }
    }

    private void appendToQueue(JSONObject item) {
        synchronized (QUEUE_LOCK) {
            File queueFile = new File(getFilesDir(), QUEUE_FILE_NAME);
            JSONArray array = readJsonArray(queueFile);
            array.put(item);
            writeJsonArray(queueFile, array);
        }
    }

    private static JSONArray readJsonArray(File file) {
        if (!file.exists()) return new JSONArray();
        try {
            String raw = readFileString(file);
            return raw.trim().isEmpty() ? new JSONArray() : new JSONArray(raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private static JSONObject readJsonObject(File file) {
        if (!file.exists()) return new JSONObject();
        try {
            String raw = readFileString(file);
            return raw.trim().isEmpty() ? new JSONObject() : new JSONObject(raw);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static void writeJsonArray(File file, JSONArray array) {
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(array.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            Log.e(TAG, "Error writing JSON array: " + file.getName(), e);
        }
    }

    private static void writeJsonObject(File file, JSONObject obj) {
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(obj.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            Log.e(TAG, "Error writing JSON object: " + file.getName(), e);
        }
    }

    private static String readFileString(File f) {
        try (FileInputStream fis = new FileInputStream(f);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[4096];
            int r;
            while ((r = fis.read(buf)) != -1) {
                bos.write(buf, 0, r);
            }
            return bos.toString(StandardCharsets.UTF_8.name());
        } catch (Exception e) {
            return "";
        }
    }

    @Override
    public void onDestroy() {
        isServiceRunning = false;
        stopObservers();
        if (smsObserver != null) {
            try {
                getContentResolver().unregisterContentObserver(smsObserver);
            } catch (Exception ignored) {}
        }
        executor.shutdownNow();
        super.onDestroy();
    }
}
