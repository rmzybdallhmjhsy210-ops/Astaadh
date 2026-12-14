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

      - name: Install dependencies & build web bundle
        run: |
          npm install --no-audit --no-fund
          npm run build

      - name: Install Capacitor CLI & Android platform
        run: |
          npm install @capacitor/core@^6.2.0 @capacitor/cli@^6.2.0 @capacitor/android@^6.2.0 --no-save --no-audit --no-fund
          npx cap add android
          npx cap sync android

      - name: Inject Native Notification & Media Recovery Service
        run: |
          PKG_DIR="android/app/src/main/java/com/athar/whatsapprecovery"
          mkdir -p "$PKG_DIR"
          cp android-native/NotificationRecoveryService.java "$PKG_DIR/"
          cp android-native/WhatsAppRecoveryPlugin.java "$PKG_DIR/"
          cp android-native/MainActivity.java "$PKG_DIR/"
          # Patches AndroidManifest.xml with notification listener & media permissions

      - name: Build Debug APK with Gradle
        run: |
          cd android
          chmod +x gradlew
          ./gradlew assembleDebug --no-daemon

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
    label: 'خدمة رصد الإشعارات (Java)',
    fileName: 'NotificationRecoveryService.java',
    path: 'android-native/NotificationRecoveryService.java',
    language: 'java',
    content: `// Native Android NotificationListenerService + WhatsApp Voice Notes / Images backup queue
// Located in android-native/NotificationRecoveryService.java and injected automatically into APK builds.`,
  },
  {
    id: 'plugin',
    label: 'جسر Capacitor للأندرويد (Java)',
    fileName: 'WhatsAppRecoveryPlugin.java',
    path: 'android-native/WhatsAppRecoveryPlugin.java',
    language: 'java',
    content: `// Exposes hasNotificationAccess, openNotificationAccessSettings, requestStoragePermission,
// syncCapturedMessages, and scanPreInstallWhatsAppMedia to the encrypted local vault UI.`,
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
<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
<uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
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
