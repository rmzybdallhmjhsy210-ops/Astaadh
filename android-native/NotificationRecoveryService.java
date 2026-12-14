package com.athar.whatsapprecovery;

import android.app.Notification;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.FileObserver;
import android.os.Handler;
import android.os.Looper;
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

        Bundle extras = notification.extras;
        CharSequence titleSeq = extras.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence textSeq = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (textSeq == null) {
            textSeq = extras.getCharSequence(Notification.EXTRA_TEXT);
        }
        if (titleSeq == null || textSeq == null) return;

        String title = titleSeq.toString().trim();
        String text = textSeq.toString().trim();
        if (title.isEmpty() || text.isEmpty()) return;

        // Skip aggregate summary notifications like "5 new messages"
        String lower = text.toLowerCase();
        if (lower.contains("new messages") || text.contains("رسائل جديدة") || lower.contains("messages from")) {
            return;
        }

        boolean isDeletedNotice = text.contains("تم حذف هذه الرسالة")
                || text.contains("حذفت هذه الرسالة")
                || lower.contains("this message was deleted")
                || lower.contains("message was deleted");

        // Deduplicate rapid notification updates for identical message
        long postTime = sbn.getPostTime();
        String fingerprint = title + "::" + text + "::" + (postTime / 3000L);
        if (!isDeletedNotice && seenFingerprints.contains(fingerprint)) {
            return;
        }
        seenFingerprints.add(fingerprint);
        if (seenFingerprints.size() > 500) {
            seenFingerprints.clear();
        }

        if (isDeletedNotice) {
            // Schedule media snapshot in case a voice/photo was also deleted
            scheduleRecentMediaCapture(title);
            return;
        }

        String msgType = "text";
        if (lower.contains("voice message") || text.contains("رسالة صوتية") || lower.contains("audio")) {
            msgType = "audio";
            scheduleRecentMediaCapture(title);
        } else if (lower.contains("photo") || text.contains("صورة") || lower.contains("image")) {
            msgType = "image";
            scheduleRecentMediaCapture(title);
        }

        try {
            JSONObject record = new JSONObject();
            record.put("id", "live-" + postTime + "-" + Math.abs(fingerprint.hashCode()));
            record.put("chatName", title);
            record.put("sender", title);
            record.put("type", msgType);
            record.put("content", text);
            record.put("sentAt", postTime);
            record.put("deletedAt", postTime);
            record.put("source", "live_notification");
            appendToQueue(record);
        } catch (Exception e) {
            Log.e(TAG, "Failed to queue notification", e);
        }

        Intent broadcast = new Intent("com.athar.whatsapprecovery.MESSAGE_CAPTURED");
        sendBroadcast(broadcast);
    }

    private void scheduleRecentMediaCapture(final String senderName) {
        mainHandler.postDelayed(() -> executor.execute(() -> {
            captureRecentMediaFiles(senderName, 90_000L);
        }), 900L);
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
                    backupMediaFileIfNew(f, mediaType, senderName);
                }
            }
        }
    }

    private void backupMediaFileIfNew(File source, String mediaType, String senderName) {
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
            record.put("source", "live_notification");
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
                // Also attach observer to latest 2 weekly subfolders (e.g. 202650)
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
                                executor.execute(() -> backupMediaFileIfNew(file, mediaType, ""));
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
                        executor.execute(() -> backupMediaFileIfNew(file, mediaType, ""));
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

    private void appendToQueue(JSONObject item) {
        synchronized (QUEUE_LOCK) {
            try {
                File queueFile = new File(getFilesDir(), QUEUE_FILE_NAME);
                JSONArray array;
                if (queueFile.exists()) {
                    String raw = readFileString(queueFile);
                    array = raw.isEmpty() ? new JSONArray() : new JSONArray(raw);
                } else {
                    array = new JSONArray();
                }
                array.put(item);
                try (FileOutputStream fos = new FileOutputStream(queueFile)) {
                    fos.write(array.toString().getBytes(StandardCharsets.UTF_8));
                }
            } catch (Exception e) {
                Log.e(TAG, "Error appending to captured queue", e);
            }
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
