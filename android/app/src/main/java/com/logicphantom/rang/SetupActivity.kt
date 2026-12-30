package com.logicphantom.rang

import android.Manifest
import android.app.Activity
import android.app.role.RoleManager
import android.appwidget.AppWidgetManager
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.view.View
import android.view.WindowInsets
import android.widget.Button
import android.widget.Switch
import android.widget.TextView
import com.logicphantom.rang.Vault.showAnswer
import com.logicphantom.rang.Vault.speakAnswer
import java.io.IOException
import java.util.concurrent.Executors

/** 처음 한 번 하는 설정: 랭에 연결 → 마이크 허용 → 위젯 놓기 */
class SetupActivity : Activity() {
    private val io = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var message = ""
    private var micAsked = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_setup)
        findViewById<View>(R.id.root).setOnApplyWindowInsetsListener { v, insets ->
            val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            insets
        }
        findViewById<Button>(R.id.link).setOnClickListener { if (Api.session(this) == null) link() else unlink() }
        findViewById<Button>(R.id.mic).setOnClickListener { allowMic() }
        findViewById<Button>(R.id.pin).setOnClickListener { pin() }
        findViewById<Button>(R.id.call).setOnClickListener { chooseAssistant() }
        findViewById<Switch>(R.id.speakAnswer).apply {
            isChecked = speakAnswer
            setOnCheckedChangeListener { _, on -> speakAnswer = on }
        }
        findViewById<Button>(R.id.taught).setOnClickListener {
            Apps.forgetTaught(this)
            render()
        }
        findViewById<Switch>(R.id.showAnswer).apply {
            isChecked = showAnswer
            setOnCheckedChangeListener { _, on ->
                showAnswer = on
                Asker.load(this@SetupActivity)
                RangWidget.refresh(this@SetupActivity)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        render()
        poll()
    }

    override fun onPause() {
        super.onPause()
        main.removeCallbacksAndMessages(null)
    }

    // ---------------- 연결 ----------------
    /** 비밀번호를 이 앱에 넣지 않는다. 이미 로그인된 랭에서 "승인"을 누르면 연결된다 */
    private fun link() {
        message = getString(R.string.linking)
        render()
        background({ Api.startPairing() }) { p ->
            pairing = p
            message = getString(R.string.approve_in_rang)
            render()
            if (!Apps.openUrl(this, p.url)) message = getString(R.string.open_failed)
        }
    }

    private fun poll() {
        main.removeCallbacksAndMessages(null)
        val p = pairing ?: return
        // 화면이 가려진 사이에 이미 연결됐으면 다시 묻지 않는다(두 번째는 "이미 사용됨"이 온다)
        background({ if (Api.session(applicationContext) != null) "approved" else Api.pollPairing(applicationContext, p) }) { status ->
            message = when (status) {
                "pending" -> getString(R.string.approve_in_rang)
                "approved" -> getString(R.string.linked)
                "denied" -> getString(R.string.link_denied)
                else -> getString(R.string.link_expired)
            }
            if (status == "pending") main.postDelayed(::poll, 2000) else pairing = null
            render()
        }
    }

    private fun unlink() {
        Asker.clear(this)
        message = getString(R.string.unlinked)
        background({ Api.disconnect(applicationContext) }) { render() }
    }

    private fun <T> background(work: () -> T, done: (T) -> Unit) = io.execute {
        try {
            val r = work()
            main.post { if (!isDestroyed) done(r) }
        } catch (e: IOException) {
            main.post {
                if (isDestroyed) return@post
                message = if (e is ApiException) e.message.orEmpty() else getString(R.string.offline)
                if (e is ApiException) pairing = null
                render()
            }
        }
    }

    // ---------------- 마이크·위젯 ----------------
    private val micAllowed get() = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun allowMic() {
        // 두 번 거절하면 안드로이드가 더 묻지 않는다 → 앱 설정 화면으로
        if (micAsked && !shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))
        } else {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
        }
        micAsked = true
    }

    private fun pin() {
        val m = AppWidgetManager.getInstance(this)
        val asked = m.isRequestPinAppWidgetSupported && m.requestPinAppWidget(ComponentName(this, RangWidget::class.java), null, null)
        if (!asked) message = getString(R.string.pin_by_hand)
        render()
    }

    /** 비서 앱은 안드로이드가 설정 화면에서만 바꾸게 한다 */
    private fun chooseAssistant() {
        val opened = listOf(Settings.ACTION_VOICE_INPUT_SETTINGS, Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS).any {
            try {
                startActivity(Intent(it))
                true
            } catch (_: ActivityNotFoundException) {
                false
            }
        }
        message = if (opened) "" else getString(R.string.call_by_hand)
        render()
    }

    private fun render() {
        val linked = Api.session(this) != null
        findViewById<TextView>(R.id.linkState).setText(if (linked) R.string.linked else R.string.link_why)
        findViewById<Button>(R.id.link).setText(if (linked) R.string.unlink else R.string.link_now)
        findViewById<TextView>(R.id.micState).setText(if (micAllowed) R.string.mic_ok else R.string.mic_why)
        findViewById<View>(R.id.mic).visibility = if (micAllowed) View.GONE else View.VISIBLE
        val assistant = getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_ASSISTANT) == true
        findViewById<TextView>(R.id.callState).setText(if (assistant) R.string.call_ok else R.string.call_why)
        val taught = Apps.taught(this).size
        findViewById<Button>(R.id.taught).apply {
            text = getString(R.string.taught, taught)
            visibility = if (taught == 0) View.GONE else View.VISIBLE
        }
        findViewById<TextView>(R.id.message).apply {
            text = message
            visibility = if (message.isBlank()) View.GONE else View.VISIBLE
        }
    }

    companion object {
        /** 브라우저에 다녀오는 동안 화면이 다시 만들어져도 이어 간다 */
        private var pairing: Pairing? = null
    }
}
