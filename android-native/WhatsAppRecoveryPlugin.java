package com.athar.whatsapprecovery;

import android.Manifest;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.Settings;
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
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;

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
                )
        }
)
public class WhatsAppRecoveryPlugin extends Plugin {

    private static final String QUEUE_FILE_NAME = "captured_queue.json";

    @PluginMethod
    public void hasNotificationAccess(PluginCall call) {
        String flat = Settings.Secure.getString(
                getContext().getContentResolver(),
                "enabled_notification_listeners"
        );
        if (flat == null) flat = "";
        ComponentName cn = new ComponentName(getContext(), NotificationRecoveryService.class);
        boolean granted = flat.contains(cn.flattenToString()) || flat.contains(cn.getShortClassName());
        JSObject ret = new JSObject();
        ret.put("granted", granted);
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
    public void hasStoragePermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", checkMediaPermissions());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestStoragePermission(PluginCall call) {
        if (checkMediaPermissions()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestPermissionForAliases(new String[]{"mediaImages", "mediaAudio"}, call, "storagePermsCallback");
        } else {
            requestPermissionForAlias("legacyStorage", call, "storagePermsCallback");
        }
    }

    @PermissionCallback
    private void storagePermsCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", checkMediaPermissions());
        call.resolve(ret);
    }

    private boolean checkMediaPermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return getPermissionState("mediaImages") == PermissionState.GRANTED
                    || getPermissionState("mediaAudio") == PermissionState.GRANTED;
        }
        return getPermissionState("legacyStorage") == PermissionState.GRANTED;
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
                    // Clear consumed queue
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
    public void scanPreInstallWhatsAppMedia(PluginCall call) {
        if (!checkMediaPermissions()) {
            call.reject("يرجى منح صلاحية الوصول للملفات والوسائط أولاً.");
            return;
        }

        JSArray results = new JSArray();
        Set<String> seenNames = new HashSet<>();

        try {
            // 1. Query Android MediaStore for WhatsApp Audio & Voice Notes + Images
            queryMediaStore(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, "audio", results, seenNames, 25);
            queryMediaStore(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image", results, seenNames, 25);

            // 2. Fallback direct scan for WhatsApp/Media folders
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
                    obj.put("chatName", "audio".equals(mediaType) ? "مجلد الصوتيات على الهاتف" : "مجلد الصور على الهاتف");
                    obj.put("sender", "audio".equals(mediaType) ? "بصمة صوتية سابقة" : "صورة سابقة بالتخزين");
                    obj.put("type", mediaType);
                    obj.put("content", ("audio".equals(mediaType) ? "مقطع صوتي مسترجع من الهاتف (" : "صورة مسترجعة من الهاتف (") + name + ")");
                    obj.put("mediaDataUrl", dataUrl);
                    obj.put("mediaFileName", name);
                    obj.put("mediaSizeBytes", size);
                    obj.put("sentAt", dateSec * 1000L);
                    obj.put("deletedAt", System.currentTimeMillis());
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
                obj.put("chatName", "audio".equals(mediaType) ? "مجلد WhatsApp Voice Notes" : "مجلد WhatsApp Images");
                obj.put("sender", "ملف محلي مسترجع");
                obj.put("type", mediaType);
                obj.put("content", f.getName());
                obj.put("mediaDataUrl", dataUrl);
                obj.put("mediaFileName", f.getName());
                obj.put("mediaSizeBytes", f.length());
                obj.put("sentAt", f.lastModified());
                obj.put("deletedAt", System.currentTimeMillis());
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
