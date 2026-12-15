package com.athar.whatsapprecovery;

import android.Manifest;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.provider.Telephony;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(
        name = "WhatsAppRecovery",
        permissions = {
                @Permission(
                        alias = "mediaImages",
                        strings = { Manifest.permission.READ_MEDIA_IMAGES }
                ),
                @Permission(
                        alias = "mediaAudio",
                        strings = { Manifest.permission.READ_MEDIA_AUDIO }
                ),
                @Permission(
                        alias = "legacyStorage",
                        strings = { Manifest.permission.READ_EXTERNAL_STORAGE }
                ),
                @Permission(
                        alias = "sms",
                        strings = { Manifest.permission.READ_SMS }
                ),
                @Permission(
                        alias = "postNotifications",
                        strings = { "android.permission.POST_NOTIFICATIONS" }
                )
        }
)
public class WhatsAppRecoveryPlugin extends Plugin {

    private static final String QUEUE_FILE_NAME = "captured_queue.json";
    private static final String BUFFER_FILE_NAME = "recent_buffer.json";
    private static final String SMS_SNAPSHOT_FILE = "sms_snapshot.json";

    @PluginMethod
    public void getSystemStatus(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("notificationAccess", hasNotificationListenerAccess());
        ret.put("serviceConnected", NotificationRecoveryService.isServiceRunning);
        ret.put("storageAccess", checkMediaPermissions());
        ret.put("allFilesAccess", hasAllFilesAccess());
        ret.put("smsAccess", hasSmsPermission());
        ret.put("batteryOptimizedIgnored", isIgnoringBatteryOptimizations());
        ret.put("androidSdk", Build.VERSION.SDK_INT);
        ret.put("bufferedCount", countRecentBuffer());
        ret.put("hasRootAccess", checkRootAvailable());
        call.resolve(ret);
    }

    @PluginMethod
    public void hasNotificationAccess(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasNotificationListenerAccess());
        call.resolve(ret);
    }

    @PluginMethod
    public void openNotificationAccessSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void openAppDetailsSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(fallback);
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    @PluginMethod
    public void requestAllFilesAccess(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (Environment.isExternalStorageManager()) {
                JSObject ret = new JSObject();
                ret.put("granted", true);
                call.resolve(ret);
                return;
            }
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            } catch (Exception e) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            }
            JSObject ret = new JSObject();
            ret.put("granted", false);
            call.resolve(ret);
        } else {
            requestStoragePermission(call);
        }
    }

    @PluginMethod
    public void hasStoragePermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", checkMediaPermissions() || hasAllFilesAccess());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestStoragePermission(PluginCall call) {
        if (checkMediaPermissions() || hasAllFilesAccess()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestPermissionForAliases(new String[]{"mediaImages", "mediaAudio", "postNotifications"}, call, "storagePermsCallback");
        } else {
            requestPermissionForAlias("legacyStorage", call, "storagePermsCallback");
        }
    }

    @PermissionCallback
    private void storagePermsCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", checkMediaPermissions() || hasAllFilesAccess());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestSmsPermission(PluginCall call) {
        if (hasSmsPermission()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("sms", call, "smsPermsCallback");
    }

    @PermissionCallback
    private void smsPermsCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasSmsPermission());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPostNotificationsPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("postNotifications") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("postNotifications", call, "notifPermsCallback");
    }

    @PermissionCallback
    private void notifPermsCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("postNotifications") == PermissionState.GRANTED);
        call.resolve(ret);
    }

    @PluginMethod
    public void syncCapturedMessages(PluginCall call) {
        JSArray outArray = new JSArray();
        synchronized (NotificationRecoveryService.QUEUE_LOCK) {
            try {
                File queueFile = new File(getContext().getFilesDir(), QUEUE_FILE_NAME);
                if (queueFile.exists()) {
                    byte[] rawBytes = readAllBytes(new FileInputStream(queueFile));
                    String raw = new String(rawBytes, StandardCharsets.UTF_8);
                    if (!raw.trim().isEmpty()) {
                        JSONArray arr = new JSONArray(raw);
                        for (int i = 0; i < arr.length(); i++) {
                            JSONObject item = arr.getJSONObject(i);
                            JSObject jsItem = JSObject.fromJSONObject(item);
                            String mediaPath = item.optString("mediaPath", "");
                            if (!mediaPath.isEmpty()) {
                                File mediaFile = new File(mediaPath);
                                if (mediaFile.exists() && mediaFile.length() <= 6 * 1024 * 1024) {
                                    String dataUrl = fileToDataUrl(mediaFile);
                                    if (dataUrl != null) {
                                        jsItem.put("mediaDataUrl", dataUrl);
                                    }
                                }
                            }
                            outArray.put(jsItem);
                        }
                    }
                    queueFile.delete();
                }
            } catch (Exception e) {
                call.reject("Failed to sync captured messages: " + e.getMessage());
                return;
            }
        }
        JSObject ret = new JSObject();
        ret.put("items", outArray);
        call.resolve(ret);
    }

    @PluginMethod
    public void scanDeviceSmsMessages(PluginCall call) {
        if (!hasSmsPermission()) {
            call.reject("يرجى منح صلاحية قراءة الرسائل النصية (SMS) أولاً.");
            return;
        }

        JSArray recoveredDeleted = new JSArray();
        JSArray activeSms = new JSArray();

        synchronized (NotificationRecoveryService.QUEUE_LOCK) {
            try {
                File snapFile = new File(getContext().getFilesDir(), SMS_SNAPSHOT_FILE);
                JSONObject previousSnap = readJsonObject(snapFile);
                Map<String, JSONObject> currentMap = new HashMap<>();

                String[] projection = new String[]{"_id", "address", "body", "date", "type"};
                try (Cursor cursor = getContext().getContentResolver().query(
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

                            String addressLabel = (addr != null && !addr.trim().isEmpty()) ? addr.trim() : "SMS";
                            JSONObject snapItem = new JSONObject();
                            snapItem.put("smsId", smsId);
                            snapItem.put("address", addressLabel);
                            snapItem.put("body", body);
                            snapItem.put("date", dateMs);
                            snapItem.put("smsType", type);
                            currentMap.put(smsId, snapItem);

                            JSObject jsSms = new JSObject();
                            jsSms.put("id", "sms-" + smsId);
                            jsSms.put("channel", "sms");
                            jsSms.put("chatName", addressLabel);
                            jsSms.put("sender", addressLabel);
                            jsSms.put("phoneNumber", addressLabel);
                            jsSms.put("type", "text");
                            jsSms.put("content", body);
                            jsSms.put("sentAt", dateMs);
                            jsSms.put("deletedAt", dateMs);
                            jsSms.put("isDeletedBySender", false);
                            jsSms.put("source", "sms_inbox");
                            activeSms.put(jsSms);
                        }
                    }
                }

                // Detect any SMS that existed in previous snapshot and disappeared
                JSONArray prevNames = previousSnap.names();
                if (prevNames != null) {
                    long now = System.currentTimeMillis();
                    for (int i = 0; i < prevNames.length(); i++) {
                        String oldId = prevNames.optString(i, "");
                        if (!oldId.isEmpty() && !currentMap.containsKey(oldId)) {
                            JSONObject lost = previousSnap.optJSONObject(oldId);
                            if (lost != null) {
                                String addr = lost.optString("address", "SMS");
                                JSObject delObj = new JSObject();
                                delObj.put("id", "smsdel-" + oldId);
                                delObj.put("channel", "sms");
                                delObj.put("chatName", addr);
                                delObj.put("sender", addr);
                                delObj.put("phoneNumber", addr);
                                delObj.put("type", "text");
                                delObj.put("content", lost.optString("body", ""));
                                delObj.put("sentAt", lost.optLong("date", now));
                                delObj.put("deletedAt", now);
                                delObj.put("isDeletedBySender", true);
                                delObj.put("source", "sms_inbox");
                                recoveredDeleted.put(delObj);
                            }
                        }
                    }
                }

                JSONObject nextSnap = new JSONObject();
                for (Map.Entry<String, JSONObject> e : currentMap.entrySet()) {
                    nextSnap.put(e.getKey(), e.getValue());
                }
                writeJsonObject(snapFile, nextSnap);
            } catch (Exception e) {
                call.reject("تعذر قراءة رسائل SMS: " + e.getMessage());
                return;
            }
        }

        JSObject ret = new JSObject();
        ret.put("deletedItems", recoveredDeleted);
        ret.put("activeItems", activeSms);
        call.resolve(ret);
    }

    @PluginMethod
    public void scanWhatsAppAndSystemFiles(PluginCall call) {
        if (!hasAllFilesAccess() && !checkMediaPermissions()) {
            call.reject("يرجى منح صلاحية الوصول لجميع الملفات أولاً للدخول إلى مجلدات واتساب والنظام.");
            return;
        }

        JSArray directories = new JSArray();
        JSArray discoveredFiles = new JSArray();
        JSArray recoveredItems = new JSArray();
        Set<String> seenPaths = new HashSet<>();

        String[] candidateDirs = new String[] {
                "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Databases",
                "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Backups",
                "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Voice Notes",
                "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Images",
                "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Documents",
                "/storage/emulated/0/Android/media/com.whatsapp.w4b/WhatsApp Business/Databases",
                "/storage/emulated/0/WhatsApp/Databases",
                "/storage/emulated/0/WhatsApp/Backups",
                "/storage/emulated/0/WhatsApp/Media/WhatsApp Voice Notes",
                "/storage/emulated/0/WhatsApp/Media/WhatsApp Images",
                "/storage/emulated/0/Download",
                "/storage/emulated/0/Documents"
        };

        try {
            for (String dirPath : candidateDirs) {
                File dir = new File(dirPath);
                JSObject dirInfo = new JSObject();
                dirInfo.put("path", dirPath);
                dirInfo.put("exists", dir.exists() && dir.isDirectory());

                if (dir.exists() && dir.isDirectory()) {
                    List<File> collected = new ArrayList<>();
                    collectFilesRecursive(dir, collected, 2, 40);
                    dirInfo.put("fileCount", collected.size());

                    for (File f : collected) {
                        if (seenPaths.contains(f.getAbsolutePath())) continue;
                        seenPaths.add(f.getAbsolutePath());

                        String lower = f.getName().toLowerCase();
                        boolean isCrypt = lower.contains(".crypt");
                        boolean isDb = lower.endsWith(".db") || lower.endsWith(".sqlite");
                        boolean isTextExport = lower.endsWith(".txt") || lower.endsWith(".xml");
                        boolean isMedia = lower.endsWith(".opus") || lower.endsWith(".ogg") || lower.endsWith(".m4a")
                                || lower.endsWith(".mp3") || lower.endsWith(".jpg") || lower.endsWith(".jpeg")
                                || lower.endsWith(".png") || lower.endsWith(".webp");

                        if (isCrypt || isDb || isTextExport) {
                            JSObject fileEntry = new JSObject();
                            fileEntry.put("name", f.getName());
                            fileEntry.put("path", f.getAbsolutePath());
                            fileEntry.put("sizeBytes", f.length());
                            fileEntry.put("encrypted", isCrypt);
                            fileEntry.put("lastModified", f.lastModified());
                            discoveredFiles.put(fileEntry);
                        }

                        // Extract readable snippets from unencrypted SQLite .db files (msgstore.db / mmssms.db)
                        if (isDb && !isCrypt && f.length() > 0 && f.length() <= 32 * 1024 * 1024) {
                            extractUnencryptedDbSnippets(f, recoveredItems);
                        } else if (isMedia && recoveredItems.length() < 60 && f.length() > 0 && f.length() <= 4 * 1024 * 1024) {
                            String mediaType = (lower.endsWith(".opus") || lower.endsWith(".ogg") || lower.endsWith(".m4a") || lower.endsWith(".mp3"))
                                    ? "audio" : "image";
                            String dataUrl = fileToDataUrl(f);
                            if (dataUrl != null) {
                                JSObject obj = new JSObject();
                                obj.put("id", "sysm-" + f.lastModified() + "-" + Math.abs(f.getAbsolutePath().hashCode()));
                                obj.put("channel", "whatsapp");
                                obj.put("chatName", f.getParentFile() != null ? f.getParentFile().getName() : "ملفات واتساب");
                                obj.put("sender", "ملف مستخرج من الذاكرة");
                                obj.put("type", mediaType);
                                obj.put("content", f.getName());
                                obj.put("mediaDataUrl", dataUrl);
                                obj.put("mediaFileName", f.getName());
                                obj.put("mediaSizeBytes", f.length());
                                obj.put("sentAt", f.lastModified());
                                obj.put("deletedAt", System.currentTimeMillis());
                                obj.put("isDeletedBySender", true);
                                obj.put("source", "system_file_scan");
                                recoveredItems.put(obj);
                            }
                        }
                    }
                } else {
                    dirInfo.put("fileCount", 0);
                }
                directories.put(dirInfo);
            }

            // Attempt root system DB check ONLY if device has su
            boolean rootAvailable = checkRootAvailable();
            if (rootAvailable) {
                tryRootDbScan("/data/data/com.whatsapp/databases/msgstore.db", "msgstore_root.db", recoveredItems, discoveredFiles);
                tryRootDbScan("/data/data/com.android.providers.telephony/databases/mmssms.db", "mmssms_root.db", recoveredItems, discoveredFiles);
            }

            JSObject ret = new JSObject();
            ret.put("directories", directories);
            ret.put("discoveredFiles", discoveredFiles);
            ret.put("items", recoveredItems);
            ret.put("allFilesAccess", hasAllFilesAccess());
            ret.put("rootAvailable", rootAvailable);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("تعذر فحص ملفات الواتساب والنظام: " + e.getMessage());
        }
    }

    @PluginMethod
    public void scanPreInstallWhatsAppMedia(PluginCall call) {
        if (!checkMediaPermissions() && !hasAllFilesAccess()) {
            call.reject("يرجى منح صلاحية الوصول للملفات والوسائط أولاً.");
            return;
        }

        JSArray results = new JSArray();
        Set<String> seenNames = new HashSet<>();

        try {
            queryMediaStore(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, "audio", results, seenNames, 25);
            queryMediaStore(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image", results, seenNames, 25);

            String[] bases = new String[] {
                    "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media",
                    "/storage/emulated/0/WhatsApp/Media"
            };
            for (String base : bases) {
                scanDirectoryFallback(new File(base, "WhatsApp Voice Notes"), "audio", results, seenNames, 20, 2);
                scanDirectoryFallback(new File(base, "WhatsApp Images"), "image", results, seenNames, 20, 2);
            }
        } catch (Exception e) {
            call.reject("تعذر مسح وسائط الواتساب: " + e.getMessage());
            return;
        }

        JSObject ret = new JSObject();
        ret.put("items", results);
        call.resolve(ret);
    }

    private void tryRootDbScan(String systemDbPath, String tempName, JSArray recoveredItems, JSArray discoveredFiles) {
        try {
            File outCache = new File(getContext().getCacheDir(), tempName);
            Process p = Runtime.getRuntime().exec(new String[]{"su", "-c", "cp " + systemDbPath + " " + outCache.getAbsolutePath() + " && chmod 644 " + outCache.getAbsolutePath()});
            int exit = p.waitFor();
            if (exit == 0 && outCache.exists() && outCache.length() > 0) {
                JSObject fileEntry = new JSObject();
                fileEntry.put("name", tempName + " (Root)");
                fileEntry.put("path", systemDbPath);
                fileEntry.put("sizeBytes", outCache.length());
                fileEntry.put("encrypted", false);
                fileEntry.put("lastModified", outCache.lastModified());
                discoveredFiles.put(fileEntry);
                extractUnencryptedDbSnippets(outCache, recoveredItems);
                outCache.delete();
            }
        } catch (Exception ignored) {}
    }

    private void extractUnencryptedDbSnippets(File dbFile, JSArray outItems) {
        try (FileInputStream fis = new FileInputStream(dbFile)) {
            byte[] header = new byte[16];
            if (fis.read(header) < 15) return;
            String hdr = new String(header, StandardCharsets.US_ASCII);
            if (!hdr.startsWith("SQLite format 3")) return;

            byte[] buf = new byte[1024 * 1024];
            int read;
            int totalScanned = 0;
            int extractedCount = 0;
            Pattern arabicOrSentence = Pattern.compile("[\\u0600-\\u06FFa-zA-Z0-9\\s.,!?؟،:\\-_/()]{8,240}");

            while ((read = fis.read(buf)) > 0 && totalScanned < 12 * 1024 * 1024 && extractedCount < 80) {
                totalScanned += read;
                String chunk = new String(buf, 0, read, StandardCharsets.UTF_8);
                Matcher m = arabicOrSentence.matcher(chunk);
                while (m.find() && extractedCount < 80) {
                    String s = m.group().trim();
                    if (s.startsWith("CREATE ") || s.startsWith("sqlite_") || s.contains("com.whatsapp")) continue;
                    boolean hasArabic = s.matches(".*[\\u0600-\\u06FF].*");
                    if (!hasArabic && !s.contains(" ")) continue;

                    JSObject item = new JSObject();
                    item.put("id", "sysdb-" + dbFile.getName() + "-" + extractedCount + "-" + Math.abs(s.hashCode()));
                    item.put("channel", dbFile.getName().contains("sms") ? "sms" : "whatsapp");
                    item.put("chatName", dbFile.getName());
                    item.put("sender", "قاعدة بيانات النظام (" + dbFile.getName() + ")");
                    item.put("type", "text");
                    item.put("content", s);
                    item.put("sentAt", dbFile.lastModified());
                    item.put("deletedAt", System.currentTimeMillis());
                    item.put("isDeletedBySender", true);
                    item.put("source", "system_file_scan");
                    outItems.put(item);
                    extractedCount++;
                }
            }
        } catch (Exception ignored) {}
    }

    private void collectFilesRecursive(File dir, List<File> out, int depth, int maxFiles) {
        if (depth < 0 || out.size() >= maxFiles) return;
        File[] list = dir.listFiles();
        if (list == null) return;
        Arrays.sort(list, new Comparator<File>() {
            @Override
            public int compare(File a, File b) {
                return Long.compare(b.lastModified(), a.lastModified());
            }
        });
        for (File f : list) {
            if (out.size() >= maxFiles) break;
            if (f.isDirectory()) {
                collectFilesRecursive(f, out, depth - 1, maxFiles);
            } else if (f.isFile()) {
                out.add(f);
            }
        }
    }

    private boolean hasNotificationListenerAccess() {
        String flat = Settings.Secure.getString(
                getContext().getContentResolver(),
                "enabled_notification_listeners"
        );
        if (flat == null) flat = "";
        ComponentName cn = new ComponentName(getContext(), NotificationRecoveryService.class);
        return flat.contains(cn.flattenToString()) || flat.contains(cn.getShortClassName());
    }

    private boolean hasAllFilesAccess() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager();
        }
        return checkMediaPermissions();
    }

    private boolean hasSmsPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            return getContext().checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    private boolean isIgnoringBatteryOptimizations() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName());
        }
        return true;
    }

    private boolean checkRootAvailable() {
        String[] paths = {"/system/bin/su", "/system/xbin/su", "/sbin/su", "/su/bin/su"};
        for (String p : paths) {
            if (new File(p).exists()) return true;
        }
        return false;
    }

    private int countRecentBuffer() {
        synchronized (NotificationRecoveryService.QUEUE_LOCK) {
            try {
                File f = new File(getContext().getFilesDir(), BUFFER_FILE_NAME);
                if (!f.exists()) return 0;
                String raw = new String(readAllBytes(new FileInputStream(f)), StandardCharsets.UTF_8);
                return raw.trim().isEmpty() ? 0 : new JSONArray(raw).length();
            } catch (Exception e) {
                return 0;
            }
        }
    }

    private boolean checkMediaPermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return getPermissionState("mediaImages") == PermissionState.GRANTED
                    || getPermissionState("mediaAudio") == PermissionState.GRANTED;
        }
        return getPermissionState("legacyStorage") == PermissionState.GRANTED;
    }

    private void queryMediaStore(Uri uri, String mediaType, JSArray results, Set<String> seenNames, int limit) {
        ContentResolver resolver = getContext().getContentResolver();
        String[] projection = new String[] {
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_MODIFIED,
                MediaStore.MediaColumns.DATA
        };
        String sortOrder = MediaStore.MediaColumns.DATE_MODIFIED + " DESC";
        int added = 0;

        try (Cursor cursor = resolver.query(uri, projection, null, null, sortOrder)) {
            if (cursor == null) return;
            int idCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns._ID);
            int nameCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME);
            int sizeCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE);
            int dateCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_MODIFIED);
            int dataCol = cursor.getColumnIndexOrThrow(MediaStore.MediaColumns.DATA);

            while (cursor.moveToNext() && added < limit) {
                String path = cursor.getString(dataCol);
                String name = cursor.getString(nameCol);
                long size = cursor.getLong(sizeCol);
                long dateSec = cursor.getLong(dateCol);

                if (path == null || name == null) continue;
                String lowerPath = path.toLowerCase();
                if (!lowerPath.contains("whatsapp")) continue;
                if (seenNames.contains(name) || size <= 0 || size > 5 * 1024 * 1024) continue;

                Uri itemUri = ContentUris.withAppendedId(uri, cursor.getLong(idCol));
                try (InputStream is = resolver.openInputStream(itemUri)) {
                    if (is == null) continue;
                    byte[] bytes = readAllBytes(is);
                    String mime = inferMime(name, mediaType);
                    String dataUrl = "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);

                    JSObject obj = new JSObject();
                    obj.put("id", "pre-" + dateSec + "-" + Math.abs(name.hashCode()));
                    obj.put("channel", "whatsapp");
                    obj.put("chatName", "audio".equals(mediaType) ? "مجلد الصوتيات على الهاتف" : "مجلد الصور على الهاتف");
                    obj.put("sender", "audio".equals(mediaType) ? "بصمة صوتية سابقة" : "صورة سابقة بالتخزين");
                    obj.put("type", mediaType);
                    obj.put("content", ("audio".equals(mediaType) ? "مقطع صوتي مسترجع من الهاتف (" : "صورة مسترجعة من الهاتف (") + name + ")");
                    obj.put("mediaDataUrl", dataUrl);
                    obj.put("mediaFileName", name);
                    obj.put("mediaSizeBytes", size);
                    obj.put("sentAt", dateSec * 1000L);
                    obj.put("deletedAt", System.currentTimeMillis());
                    obj.put("isDeletedBySender", true);
                    obj.put("source", "media_folder_scan");
                    results.put(obj);
                    seenNames.add(name);
                    added++;
                } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
    }

    private void scanDirectoryFallback(File dir, String mediaType, JSArray results, Set<String> seenNames, int limit, int depth) {
        if (depth < 0 || !dir.exists() || !dir.isDirectory() || results.length() >= limit * 2) return;
        File[] files = dir.listFiles();
        if (files == null) return;

        for (File f : files) {
            if (f.isDirectory()) {
                scanDirectoryFallback(f, mediaType, results, seenNames, limit, depth - 1);
            } else if (f.isFile() && !seenNames.contains(f.getName()) && f.length() > 0 && f.length() <= 5 * 1024 * 1024) {
                String lower = f.getName().toLowerCase();
                boolean match = ("audio".equals(mediaType) && (lower.endsWith(".opus") || lower.endsWith(".ogg") || lower.endsWith(".m4a") || lower.endsWith(".mp3")))
                        || ("image".equals(mediaType) && (lower.endsWith(".jpg") || lower.endsWith(".jpeg") || lower.endsWith(".png") || lower.endsWith(".webp")));
                if (!match) continue;

                String dataUrl = fileToDataUrl(f);
                if (dataUrl == null) continue;
                JSObject obj = new JSObject();
                obj.put("id", "dir-" + f.lastModified() + "-" + Math.abs(f.getName().hashCode()));
                obj.put("channel", "whatsapp");
                obj.put("chatName", "audio".equals(mediaType) ? "مجلد WhatsApp Voice Notes" : "مجلد WhatsApp Images");
                obj.put("sender", "ملف محلي مسترجع");
                obj.put("type", mediaType);
                obj.put("content", f.getName());
                obj.put("mediaDataUrl", dataUrl);
                obj.put("mediaFileName", f.getName());
                obj.put("mediaSizeBytes", f.length());
                obj.put("sentAt", f.lastModified());
                obj.put("deletedAt", System.currentTimeMillis());
                obj.put("isDeletedBySender", true);
                obj.put("source", "media_folder_scan");
                results.put(obj);
                seenNames.add(f.getName());
            }
        }
    }

    private String fileToDataUrl(File file) {
        try (FileInputStream fis = new FileInputStream(file)) {
            byte[] bytes = readAllBytes(fis);
            String type = file.getName().toLowerCase().matches(".*\\.(opus|ogg|m4a|mp3|wav|aac)$") ? "audio" : "image";
            String mime = inferMime(file.getName(), type);
            return "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    private static String inferMime(String name, String fallbackType) {
        String lower = name.toLowerCase();
        if (lower.endsWith(".opus") || lower.endsWith(".ogg")) return "audio/ogg";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".m4a")) return "audio/mp4";
        if (lower.endsWith(".wav")) return "audio/wav";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        return "audio".equals(fallbackType) ? "audio/ogg" : "image/jpeg";
    }

    private static JSONObject readJsonObject(File file) {
        if (!file.exists()) return new JSONObject();
        try {
            String raw = new String(readAllBytes(new FileInputStream(file)), StandardCharsets.UTF_8);
            return raw.trim().isEmpty() ? new JSONObject() : new JSONObject(raw);
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    private static void writeJsonObject(File file, JSONObject obj) {
        try (FileOutputStream fos = new FileOutputStream(file)) {
            fos.write(obj.toString().getBytes(StandardCharsets.UTF_8));
        } catch (Exception ignored) {}
    }

    private static byte[] readAllBytes(InputStream is) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int r;
        while ((r = is.read(buf)) != -1) {
            bos.write(buf, 0, r);
        }
        return bos.toByteArray();
    }
}
