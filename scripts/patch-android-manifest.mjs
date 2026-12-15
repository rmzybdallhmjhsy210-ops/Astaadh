import fs from 'node:fs';
import path from 'node:path';

const manifestPath = path.resolve('android/app/src/main/AndroidManifest.xml');
if (!fs.existsSync(manifestPath)) {
  console.error('AndroidManifest.xml not found at:', manifestPath);
  process.exit(1);
}

let xml = fs.readFileSync(manifestPath, 'utf8');

const permissionsBlock = [
  '    <uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
  '    <uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />',
  '    <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
  '    <uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />',
  '    <uses-permission android:name="android.permission.READ_SMS" />',
  '    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
  '    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
  '    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />',
  '    <uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" />',
  '    <uses-permission android:name="android.permission.WAKE_LOCK" />',
].join('\n');

if (!xml.includes('android.permission.MANAGE_EXTERNAL_STORAGE')) {
  xml = xml.replace('<application', `${permissionsBlock}\n\n    <application`);
}

if (!xml.includes('android:requestLegacyExternalStorage')) {
  xml = xml.replace('<application', '<application android:requestLegacyExternalStorage="true"');
}

const serviceBlock = [
  '        <service',
  '            android:name="com.athar.whatsapprecovery.NotificationRecoveryService"',
  '            android:label="أثر — مستمع استرجاع رسائل الواتساب وSMS"',
  '            android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"',
  '            android:foregroundServiceType="dataSync"',
  '            android:exported="true">',
  '            <intent-filter>',
  '                <action android:name="android.service.notification.NotificationListenerService" />',
  '            </intent-filter>',
  '        </service>',
].join('\n');

if (!xml.includes('BIND_NOTIFICATION_LISTENER_SERVICE')) {
  xml = xml.replace('</application>', `${serviceBlock}\n    </application>`);
}

fs.writeFileSync(manifestPath, xml, 'utf8');
console.log('Successfully patched AndroidManifest.xml with WhatsApp, SMS, system storage, and keepalive permissions.');
