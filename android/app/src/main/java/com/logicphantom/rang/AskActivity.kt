package com.logicphantom.rang

import android.Manifest
import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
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
import java.text.Collator
import java.util.Locale

/** 홈 화면 위에 뜨는 묻는 창. 글이나 말로 묻고, 답을 보고, 앱을 연다 */
class AskActivity : Activity(), Ears.Events {
    private lateinit var input: EditText
    private lateinit var action: ImageButton
    private lateinit var ring: View
    private lateinit var card: View
    private lateinit var question: TextView
    private lateinit var doing: View
    private lateinit var doingText: TextView
    private lateinit var answer: TextView
    private lateinit var approval: TextView
    private lateinit var buttons: LinearLayout

    private val ears by lazy { Ears(this, this) }
    private val redraw: () -> Unit = { render() }

    /** 랭의 답 대신 보일 안내(앱 고르기·듣기 실패·기억 저장 결과) */
    private var notice: Notice? = null
    private var showLast = false
    private var wantKeyboard = false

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
        approval = findViewById(R.id.approval)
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
                Asker.busy -> Asker.stop(this)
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
        val last = Asker.load(this)
        val text = intent.getStringExtra(TEXT).orEmpty()
        // 방금 나눈 말이면 이어서 물을 수 있게 앞 답을 함께 보인다(서버도 10분까지 이어진 대화로 본다)
        showLast = intent.action == SHOW || Asker.busy || (last != null && System.currentTimeMillis() - last.at < RECENT_MS)
        when (intent.action) {
            TALK -> listen()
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

    override fun heard(candidates: List<String>) {
        input.setText("")
        submit(candidates.first(), voice = true, candidates)
        render()
    }

    override fun failed(message: String) {
        input.setText("")
        show(Notice("", message))
    }

    // ---------------- 그리기 ----------------
    private fun render() {
        renderAction()
        val n = notice
        val e = Asker.last.takeIf { showLast }
        when {
            ears.listening && n == null && e?.status != Status.WAITING -> card.visibility = View.GONE
            n != null -> renderCard(n.title, null, n.text, null, n.buttons)
            e?.status == Status.UNLINKED -> unlinked(e.question).let { renderCard(it.title, null, it.text, null, it.buttons) }
            e != null -> {
                val waiting = if (e.status == Status.WAITING) e.doing ?: getString(R.string.waiting) else null
                val links = if (waiting == null) e.links.map { l -> l.label to { leave(Apps.openUrl(this, l.url)) } } else emptyList()
                renderCard(e.question, waiting, e.text, e.approval, memoryButtons(e) + links)
                if (waiting == null) Asker.markSeen(this)
            }
            else -> card.visibility = View.GONE
        }
    }

    private fun renderCard(title: String, wait: String?, text: String, approve: String?, actions: List<Pair<String, () -> Unit>>) {
        card.visibility = View.VISIBLE
        question.text = title
        question.visibility = if (title.isBlank()) View.GONE else View.VISIBLE
        doing.visibility = if (wait == null) View.GONE else View.VISIBLE
        doingText.text = wait
        if (answer.text.toString() != text) answer.text = text // 고른 글자가 풀리지 않게 바뀔 때만
        answer.visibility = if (text.isBlank()) View.GONE else View.VISIBLE
        approval.text = approve
        approval.visibility = if (approve.isNullOrBlank()) View.GONE else View.VISIBLE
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
        private const val OPEN_APP = "com.logicphantom.rang.OPEN_APP"
        private const val TEXT = "text"
        private const val RECENT_MS = 10 * 60_000L

        fun openApp(context: Context, name: String): Intent =
            Intent(context, AskActivity::class.java).setAction(OPEN_APP).putExtra(TEXT, name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

        /** mutable: 위젯 목록의 각 줄이 함께 쓰는 틀에만 */
        fun pending(context: Context, action: String, text: String? = null, mutable: Boolean = false): PendingIntent = PendingIntent.getActivity(
            context,
            if (mutable) 1 else 0,
            Intent(context, AskActivity::class.java).setAction(action).setIdentifier(text).putExtra(TEXT, text).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or if (mutable) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
