import fs from 'node:fs';
import os from 'node:os';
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

const GOOGLE_CENTRAL_MIRROR = 'https://maven-central.storage-download.googleapis.com/maven2/';
const MIRROR_LINE = `maven { url "${GOOGLE_CENTRAL_MIRROR}" }`;

function walkGradleFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '.gradle' && entry.name !== 'build') {
        walkGradleFiles(full, out);
      }
    } else if (entry.isFile() && entry.name.endsWith('.gradle')) {
      out.push(full);
    }
  }
  return out;
}

const gradleTargets = [
  ...walkGradleFiles(path.resolve('android')),
  ...walkGradleFiles(path.resolve('node_modules/@capacitor/android')),
];

let patchedGradleCount = 0;
for (const filePath of gradleTargets) {
  let content = fs.readFileSync(filePath, 'utf8');
  if (!content.includes('mavenCentral()') || content.includes(GOOGLE_CENTRAL_MIRROR)) {
    continue;
  }
  content = content.replace(
    /^([ \t]*)mavenCentral\(\)/gm,
    `$1${MIRROR_LINE}\n$1mavenCentral()`
  );
  fs.writeFileSync(filePath, content, 'utf8');
  patchedGradleCount++;
}
console.log(`Patched ${patchedGradleCount} Gradle files with Google Maven Central mirror.`);

const gradleInitDir = path.join(os.homedir(), '.gradle', 'init.d');
fs.mkdirSync(gradleInitDir, { recursive: true });
const initScript = `import org.gradle.api.artifacts.repositories.MavenArtifactRepository

def redirectCentral = { repo ->
    if (repo instanceof MavenArtifactRepository) {
        def u = repo.url?.toString() ?: ""
        if (u.contains("repo.maven.apache.org") || u.contains("repo1.maven.org")) {
            try {
                repo.setUrl("${GOOGLE_CENTRAL_MIRROR}")
            } catch (ignored) {}
        }
    }
}

gradle.beforeSettings { settings ->
    settings.pluginManagement.repositories.all { redirectCentral(it) }
    settings.dependencyResolutionManagement.repositories.all { redirectCentral(it) }
}

gradle.beforeProject { project ->
    project.buildscript.repositories.all { redirectCentral(it) }
    project.repositories.all { redirectCentral(it) }
}
`;
fs.writeFileSync(path.join(gradleInitDir, 'maven-mirrors.gradle'), initScript, 'utf8');
console.log('Configured ~/.gradle/init.d/maven-mirrors.gradle to prevent Maven Central 429 rate limits.');

const gradlePropsPath = path.resolve('android/gradle.properties');
if (fs.existsSync(gradlePropsPath)) {
  let props = fs.readFileSync(gradlePropsPath, 'utf8');
  const additions = [
    'org.gradle.workers.max=2',
    'systemProp.org.gradle.internal.http.connectionTimeout=60000',
    'systemProp.org.gradle.internal.http.socketTimeout=60000',
  ];
  for (const line of additions) {
    const key = line.split('=')[0];
    if (!props.includes(key)) {
      props += `\n${line}`;
    }
  }
  fs.writeFileSync(gradlePropsPath, `${props.trimEnd()}\n`, 'utf8');
  console.log('Updated android/gradle.properties with rate-limit-safe concurrency and HTTP timeouts.');
}


