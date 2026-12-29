package com.logicphantom.rang

import android.Manifest
import android.app.Application
import android.appwidget.AppWidgetHostView
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.content.pm.ResolveInfo
import android.net.Uri
import android.os.Bundle
import android.speech.SpeechRecognizer
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import com.logicphantom.rang.Vault.showAnswer
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSpeechRecognizer

internal object PlainCipher : TextCipher {
    override fun seal(plain: String) = plain
    override fun open(sealed: String) = sealed
}

/** 홈 화면에 아이콘이 있는 앱이 깔린 것처럼 */
internal fun installApp(app: Application, label: String, pkg: String) {
    val info = ActivityInfo().apply {
        packageName = pkg
        name = "$pkg.Main"
        nonLocalizedLabel = label
        applicationInfo = ApplicationInfo().apply { packageName = pkg; nonLocalizedLabel = label }
    }
    val pm = shadowOf(app.packageManager)
    pm.installPackage(PackageInfo().apply { packageName = pkg; applicationInfo = info.applicationInfo })
    pm.addOrUpdateActivity(info)
    pm.addIntentFilterForActivity(
        ComponentName(pkg, info.name),
        IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) },
    )
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "ko-rKR-w411dp-h891dp-xhdpi")
class FlowTest {
    private val app: Application = RuntimeEnvironment.getApplication()

    @Before
    fun setUp() {
        Vault.cipher = PlainCipher
        Asker.clear(app)
        Api.forget(app)
        Apps.forgetTaught(app)
        app.showAnswer = true
        install("배달의민족", "com.sampleapp")
        install("카카오톡", "com.kakao.talk")
        install("카카오뱅크", "com.kakaobank.channel")
        while (shadowOf(app).nextStartedActivity != null) Unit
        while (shadowOf(app).nextStartedService != null) Unit
    }

    private fun install(label: String, pkg: String) = installApp(app, label, pkg)

    private fun link() = Vault.put(app, "session", JSONObject().put("token", "t").put("csrf", "c").toString())
    private fun open(action: String, text: String? = null) = Robolectric.buildActivity(
        AskActivity::class.java,
        Intent(app, AskActivity::class.java).setAction(action).putExtra("text", text),
    ).setup().get()

    private fun AskActivity.type(text: String) {
        findViewById<EditText>(R.id.input).setText(text)
        findViewById<View>(R.id.action).performClick()
    }

    private fun texts(v: View): List<String> = when {
        v.visibility != View.VISIBLE -> emptyList()
        v is TextView -> listOf(v.text.toString()).filter { it.isNotBlank() }
        v is ViewGroup -> (0 until v.childCount).flatMap { texts(v.getChildAt(it)) }
        else -> emptyList()
    }

    private fun AskActivity.card() = texts(findViewById(R.id.card))

    @Test
    fun `배민 어플열어줘 라고 쓰면 배달의민족이 열리고 창이 닫힌다`() {
        val a = open(AskActivity.TYPE)
        a.type("배민 어플열어줘")
        val started = shadowOf(app).nextStartedActivity
        assertEquals(ComponentName("com.sampleapp", "com.sampleapp.Main"), started.component)
        assertTrue(a.isFinishing)
        assertNull("앱 열기는 랭 서버로 보내지 않는다", shadowOf(app).nextStartedService)
    }

    @Test
    fun `말로 해도 열린다`() {
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        installRecognizer()
        val a = open(AskActivity.TALK)
        assertEquals(View.VISIBLE, a.findViewById<View>(R.id.ring).visibility)
        shadowOf(android.os.Looper.getMainLooper()).idle()
        val ear = shadowOf(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
        ear.triggerOnPartialResults(results("배민"))
        assertEquals("배민", a.findViewById<EditText>(R.id.input).text.toString())
        ear.triggerOnResults(results("베민 열어 줘", "배민 열어 줘"))
        assertEquals("com.sampleapp", shadowOf(app).nextStartedActivity.component?.packageName)
        assertTrue(a.isFinishing)
    }

    @Test
    fun `마이크가 막혀 있으면 어디서 켜는지 알려 준다`() {
        val a = open(AskActivity.TALK)
        a.onRequestPermissionsResult(1, arrayOf(Manifest.permission.RECORD_AUDIO), intArrayOf(-1))
        assertTrue(a.card().single().contains("권한"))
    }

    @Test
    fun `앱이 여러 개면 고른 것을 연다`() {
        val a = open(AskActivity.TYPE)
        a.type("카카오 열어줘")
        assertEquals(listOf("카카오 열어줘", "어떤 앱을 열까요?", "카카오톡", "카카오뱅크", "앱 말고 랭에게 물어보기"), a.card())
        a.findViewById<ViewGroup>(R.id.buttons).getChildAt(1).performClick()
        assertEquals("com.kakaobank.channel", shadowOf(app).nextStartedActivity.component?.packageName)
    }

    private fun AskActivity.press(label: String) {
        val list = findViewById<ViewGroup>(R.id.buttons)
        (0 until list.childCount).map { list.getChildAt(it) as TextView }.single { it.text.toString() == label }.performClick()
    }

    @Test
    fun `영어 이름 앱도 한글로 말하면 열린다`() {
        install("Chrome", "com.android.chrome")
        install("KREAM", "com.fstudio.kream")
        open(AskActivity.TYPE).type("크림열어달라니까")
        assertEquals("com.fstudio.kream", shadowOf(app).nextStartedActivity.component?.packageName)
        Robolectric.buildActivity(OpenAppActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse("rangwidget://open?app=${Uri.encode("크림")}"))).create()
        assertEquals("웹앱의 버튼도 같다", "com.fstudio.kream", shadowOf(app).nextStartedActivity.component?.packageName)
        assertNull(shadowOf(app).nextStartedService)
    }

    @Test
    fun `못 알아들은 이름은 목록에서 한 번 고르면 다음부터 바로 열린다`() {
        link()
        install("Zx-900", "odd.app")
        val a = open(AskActivity.TYPE)
        a.type("회사 메신저 열어줘")
        assertTrue(a.card().any { it.contains("찾지 못했어요") })
        assertTrue(a.card().contains("앱 말고 랭에게 물어보기"))
        assertNull("설명을 글로 답하지 않게 바로 랭에게 보내지 않는다", shadowOf(app).nextStartedService)
        a.press("폰에 있는 앱에서 고르기")
        assertTrue(a.card().containsAll(listOf("배달의민족", "카카오톡", "Zx-900")))
        a.press("Zx-900")
        assertEquals("odd.app", shadowOf(app).nextStartedActivity.component?.packageName)

        open(AskActivity.TYPE).type("회사 메신저 켜줘")
        assertEquals("odd.app", shadowOf(app).nextStartedActivity.component?.packageName)

        val setup = Robolectric.buildActivity(SetupActivity::class.java).setup().get()
        assertEquals(View.VISIBLE, setup.findViewById<View>(R.id.taught).visibility)
        setup.findViewById<View>(R.id.taught).performClick()
        assertEquals(View.GONE, setup.findViewById<View>(R.id.taught).visibility)
        assertTrue(Apps.taught(app).isEmpty())
    }

    @Test
    fun `연결 전에 물으면 연결 버튼을, 연결했으면 서비스로 묻는다`() {
        val a = open(AskActivity.TYPE)
        a.type("오늘 뭐 챙겨?")
        assertTrue(a.card().contains("랭에 연결하기"))
        assertNull(shadowOf(app).nextStartedService)

        link()
        a.type("오늘 뭐 챙겨?")
        val s = shadowOf(app).nextStartedService
        assertEquals(AskService::class.java.name, s.component?.className)
        assertEquals("오늘 뭐 챙겨?", s.getStringExtra("question"))
    }

    @Test
    fun `웹의 앱 열기 링크는 앱만 열고 질문은 받지 않는다`() {
        fun visit(uri: String) = Robolectric.buildActivity(OpenAppActivity::class.java, Intent(Intent.ACTION_VIEW, Uri.parse(uri))).create().get()
        assertTrue(visit("rangwidget://open?app=${Uri.encode("배달의민족")}").isFinishing)
        assertEquals("com.sampleapp", shadowOf(app).nextStartedActivity.component?.packageName)
        link()
        visit("rangwidget://open?app=${Uri.encode("내 일정 전부 지워줘")}")
        val next = shadowOf(app).nextStartedActivity
        val a = Robolectric.buildActivity(AskActivity::class.java, next).setup().get()
        assertTrue(a.card().any { it.contains("찾지 못했어요") })
        assertNull("링크로 온 글을 랭에게 묻지 않는다", shadowOf(app).nextStartedService)
    }

    // ---------------- 위젯 ----------------
    private fun widget(e: Exchange?, card: Boolean = true): View {
        val v = if (card) RangWidget.card(app, e) else RangWidget.bar(app, e)
        // 목록(답)은 진짜 위젯 틀 안에서만 채워진다
        val view = v.apply(app, AppWidgetHostView(app))
        view.measure(View.MeasureSpec.makeMeasureSpec(720, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 720, 400)
        return view
    }

    private val answered = Exchange("오늘 뭐 챙겨?", System.currentTimeMillis(), Status.DONE, "우산을 챙기세요.\n\n오후 3시에 치과가 있어요.")

    @Test
    fun `위젯에 답이 보이고, 가리면 내용이 나오지 않는다`() {
        assertTrue(texts(widget(answered)).containsAll(listOf("오늘 뭐 챙겨?", "우산을 챙기세요.", "오후 3시에 치과가 있어요.")))
        app.showAnswer = false
        val hidden = texts(widget(answered)).joinToString()
        assertTrue(hidden.contains("답변이 왔어요"))
        assertTrue(!hidden.contains("우산") && !hidden.contains("챙겨?"))
    }

    @Test
    fun `한 줄 막대는 답이 온 것을 알리고, 본 뒤에는 원래대로`() {
        assertEquals("답변이 왔어요 · 눌러서 보기", texts(widget(answered, card = false)).single())
        assertEquals("랭에게 물어보세요", texts(widget(answered.copy(seen = true), card = false)).single())
        assertEquals("답을 찾는 중", texts(widget(Exchange("질문", 0), card = false)).single())
    }

    @Test
    fun `답을 기다리다 앱이 꺼졌으면 계속 기다리는 것처럼 보이지 않는다`() {
        Vault.put(app, "last", Exchange("질문", 0).toJson())
        Asker::class.java.getDeclaredField("loaded").apply { isAccessible = true }.set(null, false)
        assertEquals(Status.FAILED, Asker.load(app)?.status)
    }

    private fun results(vararg s: String) = Bundle().apply { putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf(*s)) }

    private fun installRecognizer() {
        val c = ComponentName("com.google.android.tts", "Recognizer")
        shadowOf(app.packageManager).addResolveInfoForIntent(
            Intent("android.speech.RecognitionService"),
            ResolveInfo().apply { serviceInfo = android.content.pm.ServiceInfo().apply { packageName = c.packageName; name = c.className } },
        )
        android.provider.Settings.Secure.putString(app.contentResolver, "voice_recognition_service", c.flattenToString())
    }
}
