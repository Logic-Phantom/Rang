package com.logicphantom.rang

import android.Manifest
import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.media.AudioManager
import android.os.Bundle
import android.os.Looper
import android.provider.Settings
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.Switch
import android.widget.TextView
import com.logicphantom.rang.Vault.speakAnswer
import java.io.File
import java.io.IOException
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSpeechRecognizer
import org.robolectric.shadows.ShadowTextToSpeech
import org.robolectric.shadows.ShadowToast

/** 소리로 답하기, 승인·거절 단추, 측면 버튼으로 부르기(D-87) */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "ko-rKR-w411dp-h891dp-xhdpi")
class VoiceTest {
    private val app: Application = RuntimeEnvironment.getApplication()
    private val realPost = Asker.post
    private val calls = mutableListOf<String>()

    @Before
    fun setUp() {
        Vault.cipher = PlainCipher
        Asker.clear(app)
        app.speakAnswer = true
        Vault.put(app, "session", JSONObject().put("token", "t").put("csrf", "c").toString())
        installApp(app, "배달의민족", "com.sampleapp")
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val c = ComponentName("com.google.android.tts", "Recognizer")
        shadowOf(app.packageManager).addResolveInfoForIntent(
            Intent("android.speech.RecognitionService"),
            ResolveInfo().apply { serviceInfo = android.content.pm.ServiceInfo().apply { packageName = c.packageName; name = c.className } },
        )
        Settings.Secure.putString(app.contentResolver, "voice_recognition_service", c.flattenToString())
        ShadowTextToSpeech.addLanguageAvailability(Locale.KOREA)
        volume(7)
        while (shadowOf(app).nextStartedActivity != null) Unit
        while (shadowOf(app).nextStartedService != null) Unit
    }

    @After
    fun tearDown() {
        Asker.post = realPost
    }

    // ---------------- 도구 ----------------
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun volume(v: Int) = app.getSystemService(AudioManager::class.java).setStreamVolume(AudioManager.STREAM_MUSIC, v, 0)
    private fun window(action: String): ActivityController<AskActivity> =
        Robolectric.buildActivity(AskActivity::class.java, Intent(app, AskActivity::class.java).setAction(action)).setup()

    private fun called(): ActivityController<AskActivity> = Robolectric.buildActivity(AskActivity::class.java, AskActivity.callOut(app)).setup()
    private fun ear() = shadowOf(ShadowSpeechRecognizer.getLatestSpeechRecognizer()).also { idle() }
    private fun hear(vararg s: String) = ear().triggerOnResults(Bundle().apply { putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf(*s)) })
    private fun AskActivity.shows(id: Int) = findViewById<View>(id).isShown

    /** 서버의 답이 온 것처럼 */
    private fun put(e: Exchange) {
        Asker::class.java.getDeclaredField("last").apply { isAccessible = true }.set(null, e)
        @Suppress("UNCHECKED_CAST")
        (Asker::class.java.getDeclaredField("listeners").apply { isAccessible = true }.get(null) as Set<() -> Unit>).toList().forEach { it() }
    }

    private fun answer(text: String, voice: Boolean = true, status: Status = Status.DONE) = Exchange("질문", System.currentTimeMillis(), status, text, voice = voice)
    private fun lastVoice(): ShadowTextToSpeech? = ShadowTextToSpeech.getLastTextToSpeechInstance()?.let { shadowOf(it) }
    private fun startVoice(status: Int = TextToSpeech.SUCCESS) {
        idle()
        lastVoice()!!.onInitListener.onInit(status)
        idle()
    }

    private fun askedByVoice(): AskActivity {
        ShadowTextToSpeech.reset()
        ShadowTextToSpeech.addLanguageAvailability(Locale.KOREA)
        while (shadowOf(app).nextStartedService != null) Unit
        val a = window(AskActivity.TALK).get()
        hear("오늘 일정 알려줘")
        assertEquals("말로 물었다고 서버에도 알린다", true, shadowOf(app).nextStartedService.getBooleanExtra("voice", false))
        return a
    }

    // ---------------- 읽을 문장 ----------------
    @Test
    fun `읽을 문장이 웹과 같다`() {
        val cases = JSONArray(File(System.getProperty("rang.fixtures"), "spoken.ko.json").readText())
        assertTrue(cases.length() > 10)
        for (i in 0 until cases.length()) cases.getJSONObject(i).let { assertEquals(it.getString("text"), it.getString("spoken"), Spoken.text(it.getString("text"))) }
    }

    @Test
    fun `승인할 일은 무엇인지 읽고, 끝난 승인은 다시 읽지 않는다`() {
        val a = Approval("t", "일정 등록", "“치과” 1/5(화) 15:00~16:00 · 겹침: 회의")
        val e = answer("외부에 영향을 주는 일이라 승인을 받고 진행할게요.").copy(approvals = listOf(a))
        assertEquals("일정 등록: 치과 1월 5일 화요일 오후 3시부터 오후 4시까지, 겹침: 회의. 화면에서 승인해 주세요.", Spoken.answer(e))
        assertFalse(Spoken.answer(e.copy(approvals = listOf(a.copy(state = Approval.State.APPROVED)))).contains("치과"))
    }

    // ---------------- 말 끝 기다리기(D-89) ----------------
    @Test
    fun `말이 끝났는지 웹과 같게 판단한다`() {
        val cases = JSONArray(File(System.getProperty("rang.fixtures"), "pause.ko.json").readText())
        assertTrue(cases.length() > 30)
        for (i in 0 until cases.length()) cases.getJSONObject(i).let { assertEquals(it.getString("text"), it.getString("state"), Pause.state(it.getString("text")).name.lowercase()) }
    }

    @Test
    fun `덜 끝난 말에서 인식이 끝나면 이어 듣고 한 번에 묻는다`() {
        val a = window(AskActivity.TALK).get()
        hear("오늘 뮤지컬 7시 30분에")
        assertNull("아직 묻지 않는다", shadowOf(app).nextStartedService)
        assertTrue(a.shows(R.id.ring))
        assertEquals("오늘 뮤지컬 7시 30분에", a.findViewById<EditText>(R.id.input).text.toString())
        hear("일정 추가해줘")
        assertEquals("오늘 뮤지컬 7시 30분에 일정 추가해줘", shadowOf(app).nextStartedService.getStringExtra("question"))
    }

    @Test
    fun `더 말하지 않거나 이어 듣다 끊기면 들은 데까지 묻는다`() {
        window(AskActivity.TALK)
        hear("오늘 저녁")
        shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(Pause.MORE_MS - 100))
        assertNull(shadowOf(app).nextStartedService)
        shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(200))
        assertEquals("오늘 저녁", shadowOf(app).nextStartedService.getStringExtra("question"))

        window(AskActivity.TALK)
        hear("내일은")
        ear().triggerOnError(SpeechRecognizer.ERROR_NO_MATCH)
        assertEquals("내일은", shadowOf(app).nextStartedService.getStringExtra("question"))
    }

    // ---------------- 소리로 답하기 ----------------
    @Test
    fun `말로 물으면 답을 한 번만 읽는다`() {
        val a = askedByVoice()
        put(answer("", status = Status.WAITING))
        assertNull("답이 오기 전에는 읽지 않는다", lastVoice())
        put(answer("내일 일정 1개예요.\n— 12/31(목) 14:00~15:00 팀 회의"))
        startVoice()
        assertEquals("내일 일정 1개예요. 12월 31일 목요일 오후 2시부터 오후 3시까지 팀 회의", lastVoice()!!.lastSpokenText)
        val n = lastVoice()!!.spokenTextList.size
        put(Asker.last!!.copy(seen = true))
        idle()
        assertEquals("화면을 다시 그려도 또 읽지 않는다", n, lastVoice()!!.spokenTextList.size)
        assertTrue(a.shows(R.id.speaker))
    }

    @Test
    fun `글로 묻거나, 꺼 두거나, 조용한 모드면 읽지 않지만 스피커를 누르면 읽는다`() {
        ShadowTextToSpeech.reset()
        ShadowTextToSpeech.addLanguageAvailability(Locale.KOREA)
        val typed = window(AskActivity.TYPE).get()
        typed.findViewById<EditText>(R.id.input).setText("오늘 일정 알려줘")
        typed.findViewById<View>(R.id.action).performClick()
        put(answer("일정이 없어요.", voice = false))
        idle()
        assertNull(lastVoice())
        typed.findViewById<View>(R.id.speaker).performClick()
        startVoice()
        assertEquals("일정이 없어요.", lastVoice()!!.lastSpokenText)
        typed.finish()

        askedByVoice()
        put(answer("일정이 없어요.").copy(mute = true))
        idle()
        assertNull("회의 모드", lastVoice())

        app.speakAnswer = false
        askedByVoice()
        put(answer("일정이 없어요."))
        idle()
        assertNull("설정에서 끔", lastVoice())
    }

    @Test
    fun `읽는 중에는 멈춤 단추가 되고, 다시 말하거나 창을 닫으면 그친다`() {
        val c = window(AskActivity.TALK)
        val a = c.get()
        hear("오늘 일정 알려줘")
        put(answer("일정이 없어요."))
        val speaker = a.findViewById<View>(R.id.speaker)
        assertEquals("목소리를 깨우는 동안에도 멈출 수 있다", "그만 읽기", speaker.contentDescription)
        startVoice()
        assertEquals("다 읽으면 다시 들을 수 있다", "소리로 듣기", speaker.contentDescription) // 시험용 목소리는 바로 끝난다
        speaker.performClick()
        assertEquals("그만 읽기", speaker.contentDescription)
        speaker.performClick()
        assertTrue(lastVoice()!!.isStopped)
        assertEquals("소리로 듣기", speaker.contentDescription)

        speaker.performClick()
        assertEquals("그만 읽기", speaker.contentDescription)
        a.findViewById<View>(R.id.action).performClick() // 마이크
        assertTrue("읽는 소리를 내 말로 듣지 않는다", lastVoice()!!.isStopped)
        assertTrue(a.shows(R.id.ring))

        hear("내일은?")
        put(answer("내일도 없어요."))
        idle()
        assertEquals("내일도 없어요.", lastVoice()!!.lastSpokenText)
        c.pause().stop()
        assertTrue(lastVoice()!!.isShutdown)
        assertTrue(a.isFinishing)
    }

    @Test
    fun `준비되기 전에 창을 닫으면 뒤늦게 소리가 나지 않는다`() {
        ShadowTextToSpeech.reset()
        val c = window(AskActivity.TALK)
        hear("오늘 일정 알려줘")
        put(answer("일정이 없어요."))
        val v = lastVoice()!!
        c.pause().stop()
        v.onInitListener.onInit(TextToSpeech.SUCCESS)
        idle()
        assertNull(v.lastSpokenText)
    }

    @Test
    fun `기다리기를 멈추면 읽지 않는다`() {
        ShadowTextToSpeech.reset()
        val a = window(AskActivity.TALK).get()
        hear("오늘 일정 알려줘")
        val job = Class.forName("com.logicphantom.rang.Asker\$Job").declaredConstructors.first { it.parameterCount == 2 }.apply { isAccessible = true }
        Asker::class.java.getDeclaredField("job").apply { isAccessible = true }.set(null, job.newInstance(null, false))
        put(answer("", status = Status.WAITING))
        a.findViewById<View>(R.id.action).performClick()
        idle()
        assertEquals("멈췄어요.", Asker.last?.text)
        assertNull(lastVoice())
    }

    @Test
    fun `읽지 못하면 까닭을 알린다`() {
        volume(0)
        askedByVoice()
        put(answer("일정이 없어요."))
        idle()
        assertTrue(ShadowToast.getTextOfLatestToast().contains("미디어 소리"))
        volume(7)

        askedByVoice()
        put(answer("일정이 없어요."))
        startVoice(TextToSpeech.ERROR)
        assertTrue(ShadowToast.getTextOfLatestToast().contains("읽기 기능"))

        askedByVoice()
        ShadowTextToSpeech.reset()
        put(answer("일정이 없어요."))
        startVoice()
        assertTrue(ShadowToast.getTextOfLatestToast().contains("한국어 목소리"))
    }

    // ---------------- 승인 ----------------
    private val dentist = Approval("t1", "일정 등록", "“치과” 1월 5일(화) 오후 3시~16:00", "구글 캘린더", "지울 수 있음")
    private val gym = Approval("t2", "일정 등록", "“헬스장” 1월 5일(화) 오후 5시~18:00", "구글 캘린더", "지울 수 있음")
    private fun task(status: String, vararg events: Pair<String, String>) =
        JSONObject().put("status", status).put("events", JSONArray(events.map { JSONObject().put("kind", it.first).put("text", it.second) }))

    private fun server(reply: () -> JSONObject) {
        calls.clear()
        Asker.post = { _, path, _ -> synchronized(calls) { calls += path }; reply() }
    }

    private fun approvalWindow(vararg list: Approval, voice: Boolean = false): AskActivity {
        put(answer("승인을 받고 진행할게요.", voice).copy(approvals = list.toList()))
        return window(AskActivity.SHOW).get()
    }

    private fun AskActivity.item(i: Int) = findViewById<ViewGroup>(R.id.approvals).getChildAt(i)
    private fun AskActivity.press(i: Int, id: Int) = item(i).findViewById<View>(id).performClick()
    private fun AskActivity.note(i: Int) = item(i).findViewById<TextView>(R.id.note).text.toString()
    private fun AskActivity.asks(i: Int) = item(i).findViewById<View>(R.id.choices).visibility == View.VISIBLE

    /** 다른 스레드의 통신이 끝나고 화면에 닿을 때까지 */
    private fun settle(until: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
        while (System.nanoTime() < end) {
            idle()
            if (until()) return
            Thread.sleep(5)
        }
        throw AssertionError("끝나지 않았다: ${Asker.last}")
    }

    private fun sent() = Asker.last!!.approvals.none { it.state == Approval.State.SENDING }

    @Test
    fun `승인을 누르면 서버가 실행한 결과를 보여 주고 단추가 사라진다`() {
        server { task("done", "created" to "카드", "approved" to "승인함", "done" to "“치과” 일정을 등록했어요.") }
        val a = approvalWindow(dentist)
        assertTrue(a.asks(0))
        a.press(0, R.id.approve)
        settle(::sent)
        assertEquals(listOf("/api/tasks/t1/approve"), calls)
        assertEquals("“치과” 일정을 등록했어요.", a.note(0))
        assertFalse(a.asks(0))
        assertEquals("위젯도 승인이 남았다고 하지 않는다", -1, RangWidget.answerLines(app, Asker.last!!).indexOf(app.getString(R.string.needs_approval)))
    }

    @Test
    fun `거절하면 실행하지 않는다`() {
        server { task("cancelled", "rejected" to "거절함") }
        val a = approvalWindow(dentist)
        a.press(0, R.id.reject)
        settle(::sent)
        assertEquals(listOf("/api/tasks/t1/reject"), calls)
        assertEquals("거절했어요.", a.note(0))
        assertFalse(a.asks(0))
    }

    @Test
    fun `여러 번 눌러도 한 번만 보내고, 두 건은 따로 정한다`() {
        val gate = CountDownLatch(1)
        server { gate.await(5, TimeUnit.SECONDS); task("done", "done" to "했어요.") }
        val a = approvalWindow(dentist, gym)
        repeat(3) { a.press(0, R.id.approve) }
        a.press(0, R.id.reject)
        assertFalse(a.item(0).findViewById<View>(R.id.approve).isEnabled)
        assertTrue("다른 건은 그대로 누를 수 있다", a.item(1).findViewById<View>(R.id.approve).isEnabled)
        gate.countDown()
        settle(::sent)
        assertEquals(listOf("/api/tasks/t1/approve"), calls)
        assertTrue(a.asks(1))
        a.press(1, R.id.approve)
        settle { !a.asks(1) }
        assertEquals(listOf("/api/tasks/t1/approve", "/api/tasks/t2/approve"), calls)
    }

    @Test
    fun `실패·만료·끊김을 성공이라고 하지 않는다`() {
        fun pressed(reply: () -> JSONObject): Approval {
            server(reply)
            approvalWindow(dentist).press(0, R.id.approve)
            settle(::sent)
            return Asker.last!!.approvals.single()
        }
        assertEquals("실행 실패: 캘린더 오류", pressed { task("failed", "failed" to "실행 실패: 캘린더 오류") }.note)
        assertEquals("승인했지만 실행하지 못했어요.", pressed { task("failed") }.note)
        assertTrue(pressed { task("running", "approved" to "승인함") }.note!!.contains("작업함"))
        pressed { throw ApiException(409, "이미 처리된 작업입니다.") }.let {
            assertEquals("이미 처리된 작업입니다.", it.note)
            assertFalse(it.open)
        }
        pressed { throw ApiException(401, "") }.let { assertTrue(it.note!!.contains("다시 연결") && it.open) }
        pressed { throw ApiException(500, "랭 서버가 답하지 못했어요(500).") }.let { assertTrue(it.note!!.contains("500") && it.open) }
        pressed { throw IOException("timeout") }.let { assertTrue(it.note!!.contains("다시 눌러") && it.open) }
    }

    @Test
    fun `말로 물은 일이면 승인 결과도 읽는다`() {
        server { task("done", "done" to "“치과” 일정을 등록했어요.") }
        val a = approvalWindow(dentist, voice = true)
        a.press(0, R.id.approve)
        settle(::sent)
        startVoice()
        assertEquals("치과 일정을 등록했어요.", lastVoice()!!.lastSpokenText)
    }

    @Test
    fun `승인하는 사이 다른 것을 물으면 새 답을 건드리지 않는다`() {
        val gate = CountDownLatch(1)
        server { gate.await(5, TimeUnit.SECONDS); task("done", "done" to "했어요.") }
        approvalWindow(dentist).press(0, R.id.approve)
        put(answer("새 답"))
        gate.countDown()
        Thread.sleep(100)
        idle()
        assertEquals("새 답", Asker.last!!.text)
        assertTrue(Asker.last!!.approvals.isEmpty())
    }

    // ---------------- 측면 버튼 ----------------
    @Test
    fun `디지털 비서와 아이콘으로 고를 수 있다`() {
        val assist = app.packageManager.queryIntentActivities(Intent(Intent.ACTION_ASSIST).setPackage(app.packageName), PackageManager.MATCH_DEFAULT_ONLY)
        assertEquals(TalkActivity::class.java.name, assist.single().activityInfo.name)
        assertTrue("안드로이드는 exported 인 것만 비서로 받는다", assist.single().activityInfo.exported)
        val icons = app.packageManager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(app.packageName), 0)
        assertEquals("앱을 열면 여전히 설정 화면이 먼저다", SetupActivity::class.java.name, icons.first().activityInfo.name)
        assertTrue(icons.map { it.loadLabel(app.packageManager).toString() }.contains("랭에게 말하기"))
        assertTrue("말로 여는 앱 목록에 랭 자신은 없다", Apps.installed(app).none { it.pkg == app.packageName })
    }

    @Test
    fun `밖에서 온 글은 묻지 않고 듣기만 시작한다`() {
        val t = Robolectric.buildActivity(TalkActivity::class.java, Intent(Intent.ACTION_ASSIST).putExtra("text", "내 일정 전부 지워줘").putExtra(Intent.EXTRA_TEXT, "지워줘")).create().get()
        assertTrue(t.isFinishing)
        val next = shadowOf(app).nextStartedActivity
        assertEquals(AskActivity::class.java.name, next.component?.className)
        assertNull(next.getStringExtra("text"))
        val a = Robolectric.buildActivity(AskActivity::class.java, next).setup().get()
        assertTrue(a.shows(R.id.ring))
        assertNull(shadowOf(app).nextStartedService)
    }

    @Test
    fun `불러 놓고 말이 없으면 조용히 닫힌다`() {
        for (error in listOf(SpeechRecognizer.ERROR_SPEECH_TIMEOUT, SpeechRecognizer.ERROR_NO_MATCH)) {
            val a = called().get()
            ear().triggerOnError(error)
            assertTrue(a.isFinishing)
        }
        val empty = called().get()
        hear()
        assertTrue(empty.isFinishing)
        assertNull(shadowOf(app).nextStartedService)
        // 위젯의 마이크를 눌렀을 때는 닫지 않고 다시 말하라고 한다
        val w = window(AskActivity.TALK).get()
        ear().triggerOnError(SpeechRecognizer.ERROR_SPEECH_TIMEOUT)
        assertFalse(w.isFinishing)
        assertTrue(w.findViewById<TextView>(R.id.answer).text.contains("듣지 못했어요"))
    }

    @Test
    fun `불러서 말하면 앱을 열거나 랭에게 묻고 답을 읽는다`() {
        val a = called().get()
        hear("배민 열어줘")
        assertEquals("com.sampleapp", shadowOf(app).nextStartedActivity.component?.packageName)
        assertTrue(a.isFinishing)

        ShadowTextToSpeech.reset()
        ShadowTextToSpeech.addLanguageAvailability(Locale.KOREA)
        val b = called().get()
        hear("내일 뭐 있어")
        assertEquals("내일 뭐 있어", shadowOf(app).nextStartedService.getStringExtra("question"))
        put(answer("일정이 없어요."))
        startVoice()
        assertEquals("일정이 없어요.", lastVoice()!!.lastSpokenText)
        // 답을 들은 뒤 마이크를 눌렀다가 말이 없어도 답이 사라지지 않는다
        b.findViewById<View>(R.id.action).performClick()
        ear().triggerOnError(SpeechRecognizer.ERROR_SPEECH_TIMEOUT)
        assertFalse(b.isFinishing)
    }

    @Test
    fun `불렀는데 인터넷이나 마이크가 막혔으면 닫지 않고 까닭을 보인다`() {
        val a = called().get()
        ear().triggerOnError(SpeechRecognizer.ERROR_NETWORK)
        assertFalse(a.isFinishing)
        assertTrue(a.findViewById<TextView>(R.id.answer).text.contains("인터넷"))
        shadowOf(app).denyPermissions(Manifest.permission.RECORD_AUDIO)
        val b = called().get()
        b.onRequestPermissionsResult(1, arrayOf(Manifest.permission.RECORD_AUDIO), intArrayOf(-1))
        assertFalse(b.isFinishing)
        assertTrue(b.findViewById<TextView>(R.id.answer).text.contains("권한"))
    }

    @Test
    fun `듣는 중에 측면 버튼을 또 눌러도 다시 듣는다`() {
        val c = called()
        c.newIntent(AskActivity.callOut(app))
        assertTrue(c.get().shows(R.id.ring))
        hear("내일 뭐 있어")
        assertEquals("내일 뭐 있어", shadowOf(app).nextStartedService.getStringExtra("question"))
        assertNull("한 번만 묻는다", shadowOf(app).nextStartedService)
    }

    // ---------------- 설정 ----------------
    @Test
    fun `설정에서 비서 화면을 열고 소리를 끈다`() {
        val s = Robolectric.buildActivity(SetupActivity::class.java).setup().get()
        s.findViewById<View>(R.id.call).performClick()
        assertEquals(Settings.ACTION_VOICE_INPUT_SETTINGS, shadowOf(app).nextStartedActivity.action)
        val sw = s.findViewById<Switch>(R.id.speakAnswer)
        assertTrue(sw.isChecked)
        sw.performClick()
        assertFalse(app.speakAnswer)
        assertTrue(s.findViewById<TextView>(R.id.callState).text.contains("디지털 비서 앱"))
        shadowOf(app.getSystemService(android.app.role.RoleManager::class.java)).addHeldRole(android.app.role.RoleManager.ROLE_ASSISTANT)
        assertTrue(Robolectric.buildActivity(SetupActivity::class.java).setup().get().findViewById<TextView>(R.id.callState).text.contains("정했어요"))
    }
}
