package com.logicphantom.rang

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.os.Bundle
import android.text.Editable
import android.text.TextWatcher
import android.view.View
import android.view.WindowInsets
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.logicphantom.rang.Vault.speakAnswer
import java.text.Collator
import java.util.Locale

/** 홈 화면 위에 뜨는 묻는 창. 글이나 말로 묻고, 답을 보고, 앱을 연다 */
class AskActivity : Activity(), Ears.Events, Mouth.Events {
    private lateinit var input: EditText
    private lateinit var action: ImageButton
    private lateinit var ring: View
    private lateinit var card: View
    private lateinit var question: TextView
    private lateinit var doing: View
    private lateinit var doingText: TextView
    private lateinit var answer: TextView
    private lateinit var approvals: LinearLayout
    private lateinit var speaker: ImageButton
    private lateinit var buttons: LinearLayout

    private val ears by lazy { Ears(this, this) }
    private val mouth by lazy { Mouth(this, this) }
    private val redraw: () -> Unit = { render() }

    /** 랭의 답 대신 보일 안내(앱 고르기·듣기 실패·기억 저장 결과) */
    private var notice: Notice? = null
    private var showLast = false
    private var wantKeyboard = false

    /** 측면 버튼으로 불렀다. 말이 없으면 잘못 부른 것으로 보고 조용히 닫는다 */
    private var calledOut = false

    /** 이 창에서 말로 물은 때. 그 답이 오면 한 번 읽는다 */
    private var readAfter: Long? = null

    private class Notice(val title: String, val text: String, val buttons: List<Pair<String, () -> Unit>> = emptyList())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setDecorFitsSystemWindows(false)
        setContentView(R.layout.activity_ask)
        input = findViewById(R.id.input)
        action = findViewById(R.id.action)
        ring = findViewById(R.id.ring)
        card = findViewById(R.id.card)
        question = findViewById(R.id.question)
        doing = findViewById(R.id.doing)
        doingText = findViewById(R.id.doingText)
        answer = findViewById(R.id.answer)
        approvals = findViewById(R.id.approvals)
        speaker = findViewById(R.id.speaker)
        volumeControlStream = AudioManager.STREAM_MUSIC
        speaker.setOnClickListener { if (mouth.speaking) mouth.stop() else Asker.last?.let { mouth.say(Spoken.answer(it)) } }
        buttons = findViewById(R.id.buttons)

        val root = findViewById<View>(R.id.root)
        root.setOnClickListener { finish() }
        root.setOnApplyWindowInsetsListener { v, insets ->
            val i = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            insets
        }
        findViewById<View>(R.id.panel).setOnClickListener { } // 창 안쪽을 눌러 닫히지 않게
        input.setOnEditorActionListener { _, id, _ ->
            if (id == EditorInfo.IME_ACTION_SEND) submitTyped()
            true
        }
        input.addTextChangedListener(object : TextWatcher {
            override fun afterTextChanged(s: Editable?) = renderAction()
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
        })
        // 듣는 중에 입력칸을 누르면 글로 쓰려는 것
        input.setOnClickListener { if (ears.listening) stopListening() }
        input.setOnFocusChangeListener { _, focused -> if (focused && ears.listening) stopListening() }
        action.setOnClickListener {
            when {
                ears.listening -> ears.finish()
                Asker.busy -> {
                    readAfter = null
                    Asker.stop(this)
                }
                input.text.isNotBlank() -> submitTyped()
                else -> listen()
            }
        }
        if (savedInstanceState == null) handle(intent) else showLast = true
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handle(intent)
    }

    private fun handle(intent: Intent) {
        notice = null
        mouth.stop()
        calledOut = intent.action == CALL
        val last = Asker.load(this)
        val text = intent.getStringExtra(TEXT).orEmpty()
        // 방금 나눈 말이면 이어서 물을 수 있게 앞 답을 함께 보인다(서버도 10분까지 이어진 대화로 본다)
        showLast = intent.action == SHOW || Asker.busy || (last != null && System.currentTimeMillis() - last.at < RECENT_MS)
        when (intent.action) {
            TALK, CALL -> listen()
            ASK -> submit(text, voice = false)
            OPEN_APP -> openApp(Apps.find(this, text), text, voice = false)
            TYPE -> {
                wantKeyboard = true
                showKeyboard()
            }
        }
        render()
    }

    override fun onStart() {
        super.onStart()
        Asker.listen(redraw)
        render()
    }

    /** 홈으로 가거나 다른 앱이 열리면 창을 닫는다. 기다리던 답은 위젯으로 온다 */
    override fun onStop() {
        super.onStop()
        Asker.unlisten(redraw)
        ears.stop()
        mouth.close()
        if (!isChangingConfigurations) finish()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) showKeyboard()
    }

    private fun showKeyboard() {
        if (!wantKeyboard || !hasWindowFocus()) return
        wantKeyboard = false
        input.requestFocus()
        getSystemService(InputMethodManager::class.java).showSoftInput(input, 0)
    }

    private fun hideKeyboard() {
        wantKeyboard = false
        getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(input.windowToken, 0)
        input.clearFocus()
    }

    // ---------------- 묻기 ----------------
    private fun submitTyped() {
        val text = input.text.toString().trim()
        if (text.isEmpty()) return
        input.setText("")
        submit(text, voice = false)
    }

    private fun submit(text: String, voice: Boolean, candidates: List<String> = listOf(text)) {
        hideKeyboard()
        openApp(Apps.resolve(this, candidates), text, voice)
    }

    private fun openApp(r: OpenResult, said: String, voice: Boolean) {
        val askRang = getString(R.string.ask_rang) to { askRang(said, voice) }
        when (r) {
            is OpenResult.NotOpen -> askRang(said, voice)
            is OpenResult.Launch -> launch(r.app)
            is OpenResult.Choose -> show(
                Notice(said, getString(R.string.choose_app), r.apps.map { app -> app.label to { launch(app) } } + if (r.orAsk) listOf(askRang) else emptyList()),
            )
            is OpenResult.Missing -> show(
                Notice(
                    said,
                    getString(if (r.similar.isEmpty()) R.string.app_missing else R.string.app_missing_similar, r.name),
                    r.similar.map { app -> app.label to { teach(r.name, app) } } +
                        (getString(R.string.all_apps) to { chooseFromAll(r.name) }) +
                        (getString(R.string.find_in_store) to { leave(Apps.openStore(this, r.name)) }) +
                        if (r.orAsk) listOf(askRang) else emptyList(),
                ),
            )
        }
    }

    /** 이름을 끝내 못 알아들은 앱도 한 번 고르면 다음부터 말로 열린다 */
    private fun chooseFromAll(name: String) {
        val order = Collator.getInstance(Locale.KOREAN)
        val apps = Apps.installed(this).distinctBy { it.id }.sortedWith { a, b -> order.compare(a.label, b.label) }
        show(Notice(getString(R.string.all_apps), getString(R.string.teach_app, name), apps.map { app -> app.label to { teach(name, app) } }))
    }

    private fun teach(name: String, app: InstalledApp) {
        Apps.teach(this, name, app)
        launch(app)
    }

    private fun launch(app: InstalledApp) {
        if (Apps.launch(this, app)) finish() else show(Notice(app.label, getString(R.string.open_failed)))
    }

    private fun askRang(text: String, voice: Boolean) {
        notice = null
        showLast = true
        mouth.stop()
        readAfter = if (voice) System.currentTimeMillis() else null
        if (Api.session(this) == null) return show(unlinked(text))
        AskService.start(this, text.take(1000), voice)
    }

    private fun unlinked(title: String) = Notice(
        title,
        getString(R.string.need_link),
        listOf(getString(R.string.link_now) to { startActivity(Intent(this, SetupActivity::class.java)) }),
    )

    private fun leave(opened: Boolean) {
        if (opened) finish() else show(Notice("", getString(R.string.open_failed)))
    }

    private fun show(n: Notice) {
        notice = n
        render()
    }

    // ---------------- 말하기 ----------------
    private fun listen() {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
            return
        }
        hideKeyboard()
        notice = null
        mouth.stop() // 읽는 소리를 내 말로 듣지 않게
        input.setText("")
        ears.start()
        render()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) listen()
        else if (grantResults.isNotEmpty()) show(Notice("", getString(R.string.mic_blocked)))
    }

    private fun stopListening() {
        calledOut = false
        ears.stop()
        input.setText("")
        render()
    }

    override fun hearing(text: String) {
        input.setText(text)
        input.setSelection(input.text.length)
    }

    override fun level(rms: Float) {
        // 대략 -2~10dB 가 온다
        val s = 1f + (rms.coerceIn(0f, 10f) / 10f) * 0.35f
        ring.animate().scaleX(s).scaleY(s).setDuration(80).start()
    }

    override fun nothingHeard() {
        if (calledOut) finish() else failed(getString(R.string.not_heard))
    }

    override fun heard(candidates: List<String>) {
        calledOut = false
        input.setText("")
        submit(candidates.first(), voice = true, candidates)
        render()
    }

    override fun failed(message: String) {
        calledOut = false
        input.setText("")
        show(Notice("", message))
    }

    // ---------------- 소리로 답하기 ----------------
    override fun speakingChanged() = renderSpeaker()

    override fun cannotSpeak(message: String) = Toast.makeText(this, message, Toast.LENGTH_LONG).show()

    /** 말로 물은 답이 다 왔으면 한 번 읽는다. 글로 물었거나 창을 닫았으면 읽지 않는다 */
    private fun readAloud(e: Exchange) {
        val asked = readAfter ?: return
        if (e.at < asked || e.status == Status.WAITING) return
        readAfter = null
        if (speakAnswer && !e.mute && e.status != Status.UNLINKED) mouth.say(Spoken.answer(e))
    }

    private fun renderSpeaker() {
        val e = Asker.last.takeIf { showLast && notice == null }
        val readable = e != null && e.status != Status.WAITING && e.status != Status.UNLINKED && Spoken.answer(e).isNotEmpty()
        speaker.visibility = if (readable) View.VISIBLE else View.GONE
        speaker.setImageResource(if (mouth.speaking) R.drawable.ic_stop else R.drawable.ic_speaker)
        speaker.contentDescription = getString(if (mouth.speaking) R.string.stop_reading else R.string.read_aloud)
    }

    // ---------------- 승인 ----------------
    private fun decide(a: Approval, approve: Boolean) {
        val aloud = speakAnswer && Asker.last?.let { it.voice && !it.mute } == true
        mouth.stop()
        Asker.decide(this, a.id, approve) { r -> if (aloud && !isFinishing && !isDestroyed) mouth.say(Spoken.text(r.note.orEmpty())) }
    }

    private fun renderApprovals(list: List<Approval>) {
        approvals.removeAllViews()
        approvals.visibility = if (list.isEmpty()) View.GONE else View.VISIBLE
        for (a in list) {
            val v = layoutInflater.inflate(R.layout.item_approval, approvals, false)
            fun put(id: Int, text: String?) = v.findViewById<TextView>(id).run {
                this.text = text
                visibility = if (text.isNullOrBlank()) View.GONE else View.VISIBLE
            }
            put(R.id.title, a.title)
            put(R.id.what, a.what)
            put(R.id.detail, listOf(a.where, a.reversible).filter { it.isNotBlank() }.joinToString(" · ").takeIf { a.open })
            put(R.id.note, if (a.state == Approval.State.SENDING) getString(R.string.approval_sending) else a.note)
            v.findViewById<View>(R.id.choices).visibility = if (a.open) View.VISIBLE else View.GONE
            for ((id, yes) in listOf(R.id.approve to true, R.id.reject to false)) v.findViewById<View>(id).run {
                isEnabled = a.state == Approval.State.ASKED
                alpha = if (isEnabled) 1f else 0.4f
                setOnClickListener { decide(a, yes) }
            }
            approvals.addView(v)
        }
    }

    // ---------------- 그리기 ----------------
    private fun render() {
        renderAction()
        val n = notice
        val e = Asker.last.takeIf { showLast }
        when {
            ears.listening && n == null && e?.status != Status.WAITING -> card.visibility = View.GONE
            n != null -> renderCard(n.title, null, n.text, emptyList(), n.buttons)
            e?.status == Status.UNLINKED -> unlinked(e.question).let { renderCard(it.title, null, it.text, emptyList(), it.buttons) }
            e != null -> {
                val waiting = if (e.status == Status.WAITING) e.doing ?: getString(R.string.waiting) else null
                val links = if (waiting == null) e.links.map { l -> l.label to { leave(Apps.openUrl(this, l.url)) } } else emptyList()
                renderCard(e.question, waiting, e.text, e.approvals, memoryButtons(e) + links)
                if (waiting == null) Asker.markSeen(this)
            }
            else -> card.visibility = View.GONE
        }
        renderSpeaker()
        if (e != null) readAloud(e)
    }

    private fun renderCard(title: String, wait: String?, text: String, asks: List<Approval>, actions: List<Pair<String, () -> Unit>>) {
        card.visibility = View.VISIBLE
        question.text = title
        question.visibility = if (title.isBlank()) View.GONE else View.VISIBLE
        doing.visibility = if (wait == null) View.GONE else View.VISIBLE
        doingText.text = wait
        if (answer.text.toString() != text) answer.text = text // 고른 글자가 풀리지 않게 바뀔 때만
        answer.visibility = if (text.isBlank()) View.GONE else View.VISIBLE
        renderApprovals(asks)
        buttons.removeAllViews()
        for ((label, run) in actions) {
            val b = layoutInflater.inflate(R.layout.item_button, buttons, false) as TextView
            b.text = label
            b.setOnClickListener { run() }
            buttons.addView(b)
        }
    }

    private fun memoryButtons(e: Exchange): List<Pair<String, () -> Unit>> {
        val m = e.memory ?: return emptyList()
        fun save(replace: Boolean): () -> Unit = {
            Asker.saveMemory(this, m, replace) { _, message -> show(Notice(m.text, message)) }
        }
        if (m.conflictId == null) return listOf(getString(R.string.memory_save) to save(false))
        return listOf(getString(R.string.memory_replace, m.conflictText.orEmpty()) to save(true), getString(R.string.memory_both) to save(false))
    }

    private fun renderAction() {
        val listening = ears.listening
        val (icon, label) = when {
            listening -> R.drawable.ic_mic to R.string.finish_talking
            Asker.busy -> R.drawable.ic_stop to R.string.stop
            input.text.isNotBlank() -> R.drawable.ic_send to R.string.send
            else -> R.drawable.ic_mic to R.string.talk
        }
        action.setImageResource(icon)
        action.contentDescription = getString(label)
        action.isActivated = listening
        ring.visibility = if (listening) View.VISIBLE else View.INVISIBLE
        input.hint = getString(if (listening) R.string.listening else R.string.hint)
    }

    companion object {
        const val TYPE = "com.logicphantom.rang.TYPE"
        const val TALK = "com.logicphantom.rang.TALK"
        const val SHOW = "com.logicphantom.rang.SHOW"
        const val ASK = "com.logicphantom.rang.ASK"
        private const val CALL = "com.logicphantom.rang.CALL"
        private const val OPEN_APP = "com.logicphantom.rang.OPEN_APP"
        private const val TEXT = "text"
        private const val RECENT_MS = 10 * 60_000L

        fun openApp(context: Context, name: String): Intent =
            Intent(context, AskActivity::class.java).setAction(OPEN_APP).putExtra(TEXT, name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        /** 측면 버튼·아이콘에서: 바로 듣고, 말이 없으면 닫는다 */
        fun callOut(context: Context): Intent = Intent(context, AskActivity::class.java).setAction(CALL).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        /** mutable: 위젯 목록의 각 줄이 함께 쓰는 틀에만 */
        fun pending(context: Context, action: String, text: String? = null, mutable: Boolean = false): PendingIntent = PendingIntent.getActivity(
            context,
            if (mutable) 1 else 0,
            Intent(context, AskActivity::class.java).setAction(action).setIdentifier(text).putExtra(TEXT, text).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
