package com.athar.whatsapprecovery;

import android.app.Notification;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.FileObserver;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcelable;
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
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class NotificationRecoveryService extends NotificationListenerService {

    private static final String TAG = "AtharRecovery";
    public static final Object QUEUE_LOCK = new Object();
    private static final String QUEUE_FILE_NAME = "captured_queue.json";
    private static final String BUFFER_FILE_NAME = "recent_buffer.json";
    private static final int MAX_BUFFER_SIZE = 300;

    private final List<FileObserver> observers = new ArrayList<>();
    private final Set<String> seenFingerprints = new HashSet<>();
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        Log.i(TAG, "WhatsApp NotificationListener connected");
        startWhatsAppMediaObservers();
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName();
        if (!"com.whatsapp".equals(pkg) && !"com.whatsapp.w4b".equals(pkg)) return;

        Notification notification = sbn.getNotification();
        if (notification == null || notification.extras == null) return;

        // Ignore group summary shell notifications
        if ((notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) {
            return;
        }

        Bundle extras = notification.extras;
        String notifKey = sbn.getKey() != null ? sbn.getKey() : "";
        long postTime = sbn.getPostTime();
        String fallbackTitle = extras.getCharSequence(Notification.EXTRA_TITLE) != null
                ? extras.getCharSequence(Notification.EXTRA_TITLE).toString().trim()
                : "";

        List<CapturedEntry> entries = extractEntries(extras, fallbackTitle, postTime);
        if (entries.isEmpty()) return;

        for (CapturedEntry entry : entries) {
            if (isSummaryLine(entry.text)) continue;

            if (isDeletedMarker(entry.text)) {
                handleDeletionDetected(notifKey, entry.sender, postTime);
                scheduleRecentMediaCapture(entry.sender);
                continue;
            }

            // Deduplicate rapid repeated notification updates for identical message
            String fingerprint = entry.sender + "::" + entry.text + "::" + (entry.timeMs / 4000L);
            if (seenFingerprints.contains(fingerprint)) {
                continue;
            }
            seenFingerprints.add(fingerprint);
            if (seenFingerprints.size() > 600) {
                seenFingerprints.clear();
            }

            String msgType = classifyMessageType(entry.text);
            if ("audio".equals(msgType) || "image".equals(msgType)) {
                scheduleRecentMediaCapture(entry.sender);
            }

            String itemId = "buf-" + entry.timeMs + "-" + Math.abs(fingerprint.hashCode());
            try {
                JSONObject record = new JSONObject();
                record.put("id", itemId);
                record.put("notificationKey", notifKey);
                record.put("chatName", fallbackTitle.isEmpty() ? entry.sender : fallbackTitle);
                record.put("sender", entry.sender);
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

    private void handleDeletionDetected(String notifKey, String senderName, long deletedAtMs) {
        synchronized (QUEUE_LOCK) {
            try {
                JSONArray buffer = readJsonArray(new File(getFilesDir(), BUFFER_FILE_NAME));
                JSONObject matched = null;

                // 1. Prefer matching the latest buffered message with identical notificationKey or sender
                for (int i = buffer.length() - 1; i >= 0; i--) {
                    JSONObject candidate = buffer.optJSONObject(i);
                    if (candidate == null) continue;
                    boolean alreadyDeleted = candidate.optBoolean("isDeletedBySender", false);
                    if (alreadyDeleted) continue;

                    String cKey = candidate.optString("notificationKey", "");
                    String cSender = candidate.optString("sender", "");
                    String cChat = candidate.optString("chatName", "");

                    boolean keyMatches = !notifKey.isEmpty() && notifKey.equals(cKey);
                    boolean senderMatches = !senderName.isEmpty()
                            && (senderName.equals(cSender) || senderName.equals(cChat));

                    if (keyMatches || senderMatches) {
                        matched = candidate;
                        candidate.put("isDeletedBySender", true);
                        candidate.put("deletedAt", deletedAtMs);
                        break;
                    }
                }

                writeJsonArray(new File(getFilesDir(), BUFFER_FILE_NAME), buffer);

                if (matched != null) {
                    // Emit deletion promotion event so UI/Vault updates existing buffered record OR inserts recovered one
                    JSONObject recovered = new JSONObject(matched.toString());
                    recovered.put("isDeletedBySender", true);
                    recovered.put("deletedAt", deletedAtMs);
                    recovered.put("deletionEvent", true);
                    appendToQueue(recovered);
                } else {
                    // Fallback: emit explicit deletion event for sender in case message was buffered earlier in UI
                    JSONObject fallbackEvent = new JSONObject();
                    fallbackEvent.put("id", "del-" + deletedAtMs + "-" + Math.abs(senderName.hashCode()));
                    fallbackEvent.put("notificationKey", notifKey);
                    fallbackEvent.put("chatName", senderName);
                    fallbackEvent.put("sender", senderName);
                    fallbackEvent.put("type", "text");
                    fallbackEvent.put("content", "تم رصد حذف رسالة من المرسل قبل فتح السجل");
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

        // 1. Android 7+ MessagingStyle bundles (gives individual messages in multi-message notifications)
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
                            String s = snd != null && snd.length() > 0 ? snd.toString().trim() : fallbackTitle;
                            if (!s.isEmpty()) {
                                list.add(new CapturedEntry(s, txt.toString().trim(), t));
                            }
                        }
                    }
                }
                if (!list.isEmpty()) return list;
            }
        }

        // 2. InboxStyle text lines
        CharSequence[] textLines = extras.getCharSequenceArray(Notification.EXTRA_TEXT_LINES);
        if (textLines != null && textLines.length > 0) {
            for (CharSequence line : textLines) {
                if (line == null) continue;
                String raw = line.toString().trim();
                int colonIdx = raw.indexOf(':');
                if (colonIdx > 0 && colonIdx < 40) {
                    String s = raw.substring(0, colonIdx).trim();
                    String msg = raw.substring(colonIdx + 1).trim();
                    if (!s.isEmpty() && !msg.isEmpty()) {
                        list.add(new CapturedEntry(s, msg, postTime));
                        continue;
                    }
                }
                if (!fallbackTitle.isEmpty() && !raw.isEmpty()) {
                    list.add(new CapturedEntry(fallbackTitle, raw, postTime));
                }
            }
            if (!list.isEmpty()) return list;
        }

        // 3. Standard single message EXTRA_BIG_TEXT / EXTRA_TEXT
        CharSequence textSeq = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (textSeq == null) {
            textSeq = extras.getCharSequence(Notification.EXTRA_TEXT);
        }
        if (textSeq != null && !fallbackTitle.isEmpty()) {
            String msg = textSeq.toString().trim();
            if (!msg.isEmpty()) {
                list.add(new CapturedEntry(fallbackTitle, msg, postTime));
            }
        }

        return list;
    }

    private static boolean isSummaryLine(String text) {
        String lower = text.toLowerCase();
        return lower.contains("new messages")
                || text.contains("رسائل جديدة")
                || lower.contains("messages from")
                || lower.contains("checking for new messages");
    }

    private static boolean isDeletedMarker(String text) {
        String lower = text.toLowerCase();
        return text.contains("تم حذف هذه الرسالة")
                || text.contains("حذفت هذه الرسالة")
                || text.contains("تمت إزالة هذه الرسالة")
                || lower.contains("this message was deleted")
                || lower.contains("you deleted this message")
                || lower.contains("message was deleted");
    }

    private static String classifyMessageType(String text) {
        String lower = text.toLowerCase();
        if (lower.contains("voice message") || text.contains("رسالة صوتية") || lower.contains("audio")) {
            return "audio";
        }
        if (lower.contains("photo") || text.contains("صورة") || lower.contains("image")) {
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

    private static void writeJsonArray(File file, JSONArray array) {
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(array.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception e) {
            Log.e(TAG, "Error writing JSON file: " + file.getName(), e);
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
        stopObservers();
        executor.shutdownNow();
        super.onDestroy();
    }
}
