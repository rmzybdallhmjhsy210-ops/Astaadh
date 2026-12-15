export interface ApkTemplateFile {
  id: 'workflow' | 'capacitor' | 'service' | 'plugin' | 'mainactivity' | 'manifest';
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

      - name: Setup Java 17 (Required for Android Gradle)
        uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '17'

      - name: Cache Gradle packages
        uses: actions/cache@v4
        with:
          path: |
            ~/.gradle/caches
            ~/.gradle/wrapper
          key: gradle-athar-\${{ runner.os }}-cap6
          restore-keys: |
            gradle-athar-\${{ runner.os }}-

      - name: Install dependencies & build web bundle
        run: |
          npm install --legacy-peer-deps --no-audit --no-fund
          npm run build

      - name: Install Capacitor CLI & Android platform
        run: |
          npm install @capacitor/core@^6.2.0 @capacitor/cli@^6.2.0 @capacitor/android@^6.2.0 --no-save --legacy-peer-deps --no-audit --no-fund
          npx cap add android
          npx cap sync android

      - name: Inject Native Notification & Media Recovery Service
        run: |
          PKG_DIR="android/app/src/main/java/com/athar/whatsapprecovery"
          mkdir -p "$PKG_DIR"
          cp android-native/NotificationRecoveryService.java "$PKG_DIR/"
          cp android-native/WhatsAppRecoveryPlugin.java "$PKG_DIR/"
          cp android-native/MainActivity.java "$PKG_DIR/"
          node scripts/patch-android-manifest.mjs

      - name: Build Debug APK with Gradle
        run: |
          cd android
          chmod +x gradlew
          for attempt in 1 2 3; do
            echo "Gradle assembleDebug attempt $attempt/3..."
            if ./gradlew assembleDebug --no-daemon --max-workers=2; then
              exit 0
            fi
            echo "Attempt $attempt failed; waiting 20s before retry..."
            sleep 20
          done
          exit 1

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
    fileName: 'capacitor.config.json',
    path: 'capacitor.config.json',
    language: 'json',
    content: `{
  "appId": "com.athar.whatsapprecovery",
  "appName": "أثر",
  "webDir": "dist",
  "android": {
    "allowMixedContent": false,
    "captureInput": true,
    "webContentsDebuggingEnabled": false
  },
  "server": {
    "androidScheme": "https"
  }
}`,
  },
  {
    id: 'service',
    label: 'خدمة رصد الإشعارات (Java)',
    fileName: 'NotificationRecoveryService.java',
    path: 'android-native/NotificationRecoveryService.java',
    language: 'java',
    content: `// Native Android NotificationListenerService (Foreground Keep-Alive + Auto-Rebind) + SMS Watchdog + WhatsApp Media Backup
// Located in android-native/NotificationRecoveryService.java and injected automatically into APK builds.`,
  },
  {
    id: 'plugin',
    label: 'جسر Capacitor للأندرويد (Java)',
    fileName: 'WhatsAppRecoveryPlugin.java',
    path: 'android-native/WhatsAppRecoveryPlugin.java',
    language: 'java',
    content: `// Exposes getSystemStatus, openAppDetailsSettings, requestIgnoreBatteryOptimizations, requestAllFilesAccess,
// requestSmsPermission, scanDeviceSmsMessages, scanWhatsAppAndSystemFiles, and syncCapturedMessages.`,
  },
  {
    id: 'mainactivity',
    label: 'تسجيل الإضافة (MainActivity.java)',
    fileName: 'MainActivity.java',
    path: 'android-native/MainActivity.java',
    language: 'java',
    content: `package com.athar.whatsapprecovery;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(WhatsAppRecoveryPlugin.class);
        super.onCreate(savedInstanceState);
    }
}`,
  },
  {
    id: 'manifest',
    label: 'صلاحيات AndroidManifest',
    fileName: 'AndroidManifest.snippet.xml',
    path: 'android-native/AndroidManifest.snippet.xml',
    language: 'xml',
    content: `<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />
<uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />
<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
<uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />
<uses-permission android:name="android.permission.READ_SMS" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />
<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />
<uses-permission android:name="android.permission.WAKE_LOCK" />

<service
    android:name="com.athar.whatsapprecovery.NotificationRecoveryService"
    android:label="أثر — مستمع استرجاع رسائل الواتساب وSMS"
    android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"
    android:foregroundServiceType="dataSync"
    android:exported="true">
    <intent-filter>
        <action android:name="android.service.notification.NotificationListenerService" />
    </intent-filter>
</service>`,
  },
];
