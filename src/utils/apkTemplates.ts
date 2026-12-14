export interface ApkTemplateFile {
  id: 'workflow' | 'capacitor' | 'service' | 'plugin' | 'manifest';
  label: string;
  fileName: string;
  path: string;
  language: string;
  content: string;
}

export const APK_TEMPLATE_FILES: ApkTemplateFile[] = [
  {
    id: 'workflow',
    label: 'سير عمل GitHub Actions',
    fileName: 'build-apk.yml',
    path: '.github/workflows/build-apk.yml',
    language: 'yaml',
    content: `name: Build Android APK (Athar Recovery)

on:
  push:
    branches: [ main, master ]
  workflow_dispatch:

jobs:
  build-apk:
    runs-on: ubuntu-latest

    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js 22
        uses: actions/setup-node@v4
        with:
          node-version: '22'
          cache: 'npm'

      - name: Setup Java 17 (Required for Android Gradle)
        uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '17'

      - name: Install dependencies & build web bundle
        run: |
          npm ci
          npm run build

      - name: Install Capacitor CLI & Android platform
        run: |
          npm install @capacitor/core @capacitor/cli @capacitor/android --no-save
          npx cap add android
          npx cap sync android

      - name: Inject Native Notification & Media Recovery Service
        run: |
          PKG_DIR="android/app/src/main/java/com/athar/whatsapprecovery"
          mkdir -p "$PKG_DIR"
          cp android-native/NotificationRecoveryService.kt "$PKG_DIR/"
          cp android-native/WhatsAppRecoveryPlugin.kt "$PKG_DIR/"

      - name: Build Debug APK with Gradle
        run: |
          cd android
          chmod +x gradlew
          ./gradlew assembleDebug

      - name: Upload APK Artifact
        uses: actions/upload-artifact@v4
        with:
          name: athar-whatsapp-recovery-debug-apk
          path: android/app/build/outputs/apk/debug/app-debug.apk
          retention-days: 30`,
  },
  {
    id: 'capacitor',
    label: 'إعداد Capacitor',
    fileName: 'capacitor.config.ts',
    path: 'capacitor.config.ts',
    language: 'typescript',
    content: `const config = {
  appId: 'com.athar.whatsapprecovery',
  appName: 'أثر — استرجاع رسائل الواتساب',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;`,
  },
  {
    id: 'service',
    label: 'خدمة رصد الإشعارات (Kotlin)',
    fileName: 'NotificationRecoveryService.kt',
    path: 'android-native/NotificationRecoveryService.kt',
    language: 'kotlin',
    content: `package com.athar.whatsapprecovery

import android.app.Notification
import android.content.Intent
import android.os.FileObserver
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject
import java.io.File

class NotificationRecoveryService : NotificationListenerService() {
    private var voiceObserver: FileObserver? = null
    private var imageObserver: FileObserver? = null

    override fun onListenerConnected() {
        super.onListenerConnected()
        startWhatsAppMediaObservers()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName != "com.whatsapp" && sbn.packageName != "com.whatsapp.w4b") return

        val extras = sbn.notification.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: return
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: return
        if (text.contains("رسائل جديدة") || text.contains("new messages")) return

        val payload = JSONObject().apply {
            put("sender", title)
            put("content", text)
            put("timestamp", sbn.postTime)
            put("packageName", sbn.packageName)
        }

        val broadcast = Intent("com.athar.whatsapprecovery.MESSAGE_CAPTURED").apply {
            putExtra("payload", payload.toString())
        }
        sendBroadcast(broadcast)
    }

    private fun startWhatsAppMediaObservers() {
        val base = "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media"
        val voiceDir = File(base, "WhatsApp Voice Notes")
        if (voiceDir.exists()) {
            voiceObserver = createCacheObserver(voiceDir, "audio").also { it.startWatching() }
        }
        val imgDir = File(base, "WhatsApp Images")
        if (imgDir.exists()) {
            imageObserver = createCacheObserver(imgDir, "image").also { it.startWatching() }
        }
    }

    private fun createCacheObserver(dir: File, mediaType: String): FileObserver {
        return object : FileObserver(dir.absolutePath, CREATE or MOVED_TO) {
            override fun onEvent(event: Int, path: String?) {
                if (path == null) return
                val source = File(dir, path)
                if (!source.isFile) return
                val backupDir = File(filesDir, "recovered_media/$mediaType").apply { mkdirs() }
                source.copyTo(File(backupDir, source.name), overwrite = true)
            }
        }
    }
}`,
  },
  {
    id: 'plugin',
    label: 'جسر Capacitor للأندرويد',
    fileName: 'WhatsAppRecoveryPlugin.kt',
    path: 'android-native/WhatsAppRecoveryPlugin.kt',
    language: 'kotlin',
    content: `package com.athar.whatsapprecovery

import android.content.ComponentName
import android.content.Intent
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "WhatsAppRecovery")
class WhatsAppRecoveryPlugin : Plugin() {
    @PluginMethod
    fun hasNotificationAccess(call: PluginCall) {
        val flat = Settings.Secure.getString(
            context.contentResolver,
            "enabled_notification_listeners"
        ) ?: ""
        val cn = ComponentName(context, NotificationRecoveryService::class.java)
        val granted = flat.contains(cn.flattenToString())
        call.resolve(JSObject().apply { put("granted", granted) })
    }

    @PluginMethod
    fun openNotificationAccessSettings(call: PluginCall) {
        val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(intent)
        call.resolve()
    }
}`,
  },
  {
    id: 'manifest',
    label: 'صلاحيات AndroidManifest',
    fileName: 'AndroidManifest.snippet.xml',
    path: 'android-native/AndroidManifest.snippet.xml',
    language: 'xml',
    content: `<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" />
<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
<uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />

<service
    android:name="com.athar.whatsapprecovery.NotificationRecoveryService"
    android:label="أثر — مستمع استرجاع رسائل الواتساب"
    android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"
    android:exported="true">
    <intent-filter>
        <action android:name="android.service.notification.NotificationListenerService" />
    </intent-filter>
</service>`,
  },
];
