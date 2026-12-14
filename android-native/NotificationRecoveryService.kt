package com.athar.whatsapprecovery

import android.app.Notification
import android.content.Intent
import android.os.FileObserver
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import org.json.JSONObject
import java.io.File

/**
 * Native Android NotificationListenerService that captures incoming WhatsApp
 * text notifications and observes WhatsApp Voice Notes & Images folders
 * before the sender taps "Delete for everyone".
 */
class NotificationRecoveryService : NotificationListenerService() {

    private var voiceObserver: FileObserver? = null
    private var imageObserver: FileObserver? = null

    override fun onListenerConnected() {
        super.onListenerConnected()
        Log.i("AtharRecovery", "WhatsApp NotificationListener connected")
        startWhatsAppMediaObservers()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName != "com.whatsapp" && sbn.packageName != "com.whatsapp.w4b") return

        val extras = sbn.notification.extras
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: return
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString() ?: return

        // Ignore summary or deletion placeholders
        if (text.contains("رسائل جديدة") || text.contains("new messages")) return
        val isDeletedNotice = text.contains("تم حذف هذه الرسالة") || text.contains("This message was deleted")

        val payload = JSONObject().apply {
            put("sender", title)
            put("content", text)
            put("timestamp", sbn.postTime)
            put("isDeletedNotice", isDeletedNotice)
            put("packageName", sbn.packageName)
        }

        // Persist locally to app private encrypted queue and notify Capacitor WebView bridge
        val broadcast = Intent("com.athar.whatsapprecovery.MESSAGE_CAPTURED").apply {
            putExtra("payload", payload.toString())
        }
        sendBroadcast(broadcast)
    }

    private fun startWhatsAppMediaObservers() {
        val basePaths = listOf(
            "/storage/emulated/0/Android/media/com.whatsapp/WhatsApp/Media",
            "/storage/emulated/0/WhatsApp/Media"
        )

        for (base in basePaths) {
            val voiceDir = File(base, "WhatsApp Voice Notes")
            if (voiceDir.exists()) {
                voiceObserver = createCacheObserver(voiceDir, "audio")
                voiceObserver?.startWatching()
            }
            val imgDir = File(base, "WhatsApp Images")
            if (imgDir.exists()) {
                imageObserver = createCacheObserver(imgDir, "image")
                imageObserver?.startWatching()
            }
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

    override fun onDestroy() {
        voiceObserver?.stopWatching()
        imageObserver?.stopWatching()
        super.onDestroy()
    }
}
