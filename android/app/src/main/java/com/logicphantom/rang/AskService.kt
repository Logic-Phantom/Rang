package com.logicphantom.rang

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder

/** 묻는 창을 닫아도 답을 끝까지 받아 위젯에 보이게 한다. 답이 오면 바로 끝난다(시스템 한도 약 3분) */
class AskService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        showRunning()
        val question = intent?.getStringExtra(QUESTION)
        if (question == null) {
            stopSelf(startId)
        } else {
            Asker.ask(this, question, intent.getBooleanExtra(VOICE, false)) { stopSelf(startId) }
        }
        return START_NOT_STICKY
    }

    /** 한도가 지나면 멈추지 않으면 앱이 강제로 꺼진다 */
    override fun onTimeout(startId: Int) {
        Asker.stop(this)
        stopSelf()
    }

    private fun showRunning() {
        getSystemService(NotificationManager::class.java)
            .createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.channel_asking), NotificationManager.IMPORTANCE_LOW))
        val n = Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_mic)
            .setContentTitle(getString(R.string.asking))
            .setContentIntent(AskActivity.pending(this, AskActivity.SHOW))
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
        } else {
            startForeground(1, n)
        }
    }

    companion object {
        private const val CHANNEL = "asking"
        private const val QUESTION = "question"
        private const val VOICE = "voice"

        fun start(context: Context, question: String, voice: Boolean) {
            context.startForegroundService(
                Intent(context, AskService::class.java).putExtra(QUESTION, question).putExtra(VOICE, voice),
            )
        }
    }
}
