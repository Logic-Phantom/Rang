package com.logicphantom.rang

import android.app.Application
import android.appwidget.AppWidgetHostView
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.view.View
import android.widget.EditText
import android.widget.RemoteViews
import java.io.File
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** 눈으로 볼 그림을 build/shots 에 남긴다. 깨지지 않고 그려지는지만 본다 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = SCREEN)
class ShotsTest {
    private val app: Application = RuntimeEnvironment.getApplication()
    private val dir = File(System.getProperty("rang.shots")!!).apply { mkdirs() }
    private val answer = Exchange(
        "오늘 뭐 챙겨?", System.currentTimeMillis(), Status.DONE,
        "오늘은 최저 -3°, 최고 5°이고 비 소식은 없어요.\n오후 3시에 치과 예약이 있어요.\n넷플릭스 결제가 내일이에요.\n승인을 기다리는 작업은 없어요.",
        links = listOf(Link("아침 브리핑", "https://a.test/1"), Link("작업함", "https://a.test/2")),
    )

    @Before
    fun setUp() {
        Vault.cipher = PlainCipher
        Asker.clear(app)
    }

    @Test
    fun light() = all("light")

    @Test
    @Config(sdk = [34], qualifiers = "ko-rKR-w392dp-h780dp-night-xhdpi")
    fun dark() = all("dark")

    private fun all(name: String) {
        widgets(name)
        put(answer)
        window("$name-answer", AskActivity.SHOW)
        put(Exchange("클로드한테 석촌역 맛집 물어봐", 0, doing = "Claude · 찾는 중"))
        window("$name-waiting", AskActivity.SHOW)
        put(answer.copy(question = "내일 3시 치과 잡아줘", text = "외부에 영향을 주는 일이라 승인을 받고 진행할게요.", approvals = listOf(Approval("a", "일정 등록", "“치과” 12월 29일(화) 오후 3시~16:00", "구글 캘린더", "캘린더에서 지울 수 있음")), links = listOf(Link("작업함에서 보기", "https://a.test/tasks"))))
        window("$name-approval", AskActivity.SHOW)
        put(Asker.last!!.copy(approvals = listOf(
            Approval("a", "일정 등록", "“치과” 12월 29일(화) 오후 3시~16:00", state = Approval.State.APPROVED, note = "“치과” 일정을 12월 29일(화) 오후 3시에 등록했어요."),
            Approval("b", "일정 등록", "“헬스장” 12월 29일(화) 오후 5시~18:00", "구글 캘린더", "캘린더에서 지울 수 있음", Approval.State.SENDING),
        )))
        window("$name-approved", AskActivity.SHOW)
        put(answer.copy(text = answer.text.repeat(12)))
        window("$name-long", AskActivity.SHOW)
        put(null)
        window("$name-typing", AskActivity.TYPE) { it.findViewById<EditText>(R.id.input).setText("배민 앱 열어줘") }
        listOf("Chrome", "배달의민족", "카카오톡", "YouTube", "토스", "Instagram", "네이버", "당근", "Netflix", "무신사", "Zx-900", "가계부", "날씨", "쿠팡").forEachIndexed { i, l -> installApp(app, l, "shot.app$i") }
        fun say(a: AskActivity, text: String) {
            a.findViewById<EditText>(R.id.input).setText(text)
            a.findViewById<View>(R.id.action).performClick()
        }
        window("$name-missing", AskActivity.TYPE) { say(it, "크림 열어줘") }
        window("$name-all-apps", AskActivity.TYPE) {
            say(it, "회사 메신저 열어줘")
            it.findViewById<android.view.ViewGroup>(R.id.buttons).getChildAt(0).performClick()
        }
        save("$name-setup", Robolectric.buildActivity(SetupActivity::class.java).setup().get().window.decorView)
    }

    /** 홈 화면처럼 배경 위에 여러 크기로 */
    private fun widgets(name: String) {
        val list: List<Triple<RemoteViews, Int, Int>> = listOf(
            Triple(RangWidget.bar(app, null), 360, 72),
            Triple(RangWidget.bar(app, answer), 360, 72),
            Triple(RangWidget.bar(app, Exchange("질문", 0)), 180, 72),
            Triple(RangWidget.card(app, null), 360, 160),
            Triple(RangWidget.card(app, answer), 360, 160),
            Triple(RangWidget.card(app, Exchange("클로드한테 석촌역 맛집 물어봐", System.currentTimeMillis())), 360, 160),
            Triple(RangWidget.card(app, answer), 180, 160),
        )
        val d = app.resources.displayMetrics.density
        val px = { dp: Int -> (dp * d).toInt() }
        val bmp = Bitmap.createBitmap(px(392), px(list.sumOf { it.third + 16 } + 16), Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        c.drawPaint(Paint().apply { shader = LinearGradient(0f, 0f, bmp.width.toFloat(), bmp.height.toFloat(), Color.rgb(70, 110, 160), Color.rgb(190, 130, 110), Shader.TileMode.CLAMP) })
        c.translate(px(16).toFloat(), px(16).toFloat())
        for ((v, w, h) in list) {
            draw(v.apply(app, AppWidgetHostView(app)), px(w), px(h), c)
            c.translate(0f, px(h + 16).toFloat())
        }
        write("$name-widgets", bmp)
    }

    private fun put(e: Exchange?) = Asker::class.java.getDeclaredField("last").apply { isAccessible = true }.set(null, e).also {
        // 기다리는 중 모습을 그리려면 묻는 중이어야 한다
        val job = Class.forName("com.logicphantom.rang.Asker\$Job").declaredConstructors.first { it.parameterCount == 2 }.apply { isAccessible = true }
        Asker::class.java.getDeclaredField("job").apply { isAccessible = true }.set(null, if (e?.status == Status.WAITING) job.newInstance(null, false) else null)
    }

    private fun window(name: String, action: String, then: (AskActivity) -> Unit = {}) {
        val a = Robolectric.buildActivity(AskActivity::class.java, Intent(app, AskActivity::class.java).setAction(action)).setup().get()
        then(a)
        save(name, a.window.decorView)
        a.finish()
    }

    private fun save(name: String, v: View) {
        val m = app.resources.displayMetrics
        val bmp = Bitmap.createBitmap(m.widthPixels, m.heightPixels, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        c.drawColor(Color.rgb(90, 120, 160))
        draw(v, m.widthPixels, m.heightPixels, c)
        write(name, bmp)
    }

    private fun draw(v: View, w: Int, h: Int, c: Canvas) {
        v.measure(View.MeasureSpec.makeMeasureSpec(w, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(h, View.MeasureSpec.EXACTLY))
        v.layout(0, 0, w, h)
        v.draw(c)
    }

    private fun write(name: String, bmp: Bitmap) = File(dir, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
}

private const val SCREEN = "ko-rKR-w392dp-h780dp-xhdpi"
