package com.logicphantom.rang

import java.io.File
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AppNamesTest {
    private val names = Apps.names(RuntimeEnvironment.getApplication())
    private fun app(label: String, pkg: String) = InstalledApp(label, pkg, "$pkg.Main")

    private val baemin = app("배달의민족", "com.sampleapp")
    private val connect = app("배민커넥트", "com.woowahan.connect")
    private val talk = app("카카오톡", "com.kakao.talk")
    private val bank = app("카카오뱅크", "com.kakaobank.channel")
    private val youtube = app("YouTube", "com.google.android.youtube")
    private val music = app("YouTube Music", "com.google.android.apps.youtube.music")
    private val naver = app("네이버", "com.nhn.android.search")
    private val map = app("네이버 지도", "com.nhn.android.nmap")
    private val speak = app("스픽", "com.selabs.speak")
    private val phone = listOf(baemin, connect, talk, bank, youtube, music, naver, map, speak)

    private fun opens(text: String, apps: List<InstalledApp> = phone) = names.resolve(text, apps)

    @Test
    fun `말에서 앱 이름을 꺼내는 규칙이 웹과 같다`() {
        val cases = JSONArray(File(System.getProperty("rang.fixtures"), "open-app.ko.json").readText())
        assertTrue(cases.length() > 15)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val want = if (c.isNull("name")) null else OpenRequest(c.getString("name"), c.getBoolean("explicit"), c.optBoolean("weak"))
            assertEquals(c.getString("text"), want, AppNames.parse(c.getString("text")))
        }
    }

    @Test
    fun `설치된 앱을 바로 연다`() {
        assertEquals(OpenResult.Launch(baemin), opens("배민 어플열어줘"))
        assertEquals(OpenResult.Launch(youtube), opens("유튜브 켜줘"))
        assertEquals(OpenResult.Launch(music), opens("유튜브 뮤직 켜줘"))
        assertEquals(OpenResult.Launch(naver), opens("네이버를 열어줘"))
        assertEquals(OpenResult.Launch(map), opens("네이버지도 열어줘"))
        assertEquals(OpenResult.Launch(speak), opens("스픽 열어줘")) // 이름표에 없어도 폰의 앱 이름으로
    }

    @Test
    fun `내꺼라고 해도 그 앱을 연다`() {
        val drive = app("Drive", "com.google.android.apps.docs")
        val said = listOf("구글 드라이브 내꺼 열어줘", "구글드라이브 내 거 열어봐", "Google 드라이브 내 꺼 열어 봐", "내 구글 드라이브 열어줘", "내 계정으로 구글 드라이브 열어줘", "구글 드라이버 열어줘")
        for (t in said) assertEquals(t, OpenResult.Launch(drive), opens(t, phone + drive))
        assertEquals(OpenResult.Launch(youtube), opens("유튜브 내 계정으로 열어줘"))
        // 이름에 "내꺼"가 들어간 앱이 있으면 그것이 먼저다
        val own = app("네이버 내꺼", "own")
        assertEquals(OpenResult.Launch(own), opens("네이버 내꺼 열어줘", phone + own))
    }

    @Test
    fun `이름 끝의 로는 조사로 떼지 않는다`() {
        val uniqlo = app("유니클로", "com.uniqlo.kr")
        assertEquals(OpenResult.Launch(uniqlo), opens("유니클로 들어가줘", phone + uniqlo))
        assertEquals(OpenResult.Launch(youtube), opens("유튜브로 들어가줘"))
    }

    @Test
    fun `여러 개면 고르게 한다`() {
        assertEquals(OpenResult.Choose("카카오", listOf(talk, bank), orAsk = true), opens("카카오 열어줘"))
    }

    @Test
    fun `음성 인식이 조금 틀리면 바로 열지 않고 물어본다`() {
        assertEquals(OpenResult.Missing("네이보", listOf(naver), orAsk = true), opens("네이보 열어줘"))
        // 소리가 같으면 바로 열고, 다른 인식 후보가 정확하면 그것으로 연다
        assertEquals(OpenResult.Launch(baemin), opens("베민 열어줘"))
        assertEquals(OpenResult.Launch(naver), names.resolveAny(listOf("네이보 열어줘", "네이버 열어줘"), phone))
    }

    @Test
    fun `없는 앱은 비슷한 앱을 대신 열지 않는다`() {
        assertEquals(OpenResult.Missing("배달의민족", listOf(connect), orAsk = true), opens("배민 열어줘", listOf(connect, naver)))
        assertEquals(OpenResult.Missing("듀오링고", emptyList(), orAsk = false), opens("듀오링고 앱 열어줘"))
    }

    @Test
    fun `앱이 아닌 말은 랭에게 묻는다`() {
        for (t in listOf("오늘 뭐 챙겨?", "루틴 다시 켜줘", "칩플리 다시 실행해줘", "불 켜줘", "배민에서 치킨 시켜줘")) {
            assertEquals(t, OpenResult.NotOpen, opens(t))
        }
    }

    // ---------------- 앱이 많이 깔린 폰 ----------------
    private val full = File(System.getProperty("rang.fixtures"), "phone-apps.ko.json").readText().let { org.json.JSONObject(it) }
    private val many = full.getJSONObject("say").keys().asSequence().mapIndexed { i, label -> app(label, "test.app$i") }.toList()

    @Test
    fun `이름표의 패키지를 몰라도 폰에 적힌 이름과 소리로 찾는다`() {
        val say = full.getJSONObject("say")
        val wrong = mutableListOf<String>()
        for (label in say.keys()) {
            val names = say.getJSONArray(label)
            for (i in 0 until names.length()) {
                val r = opens("${names.getString(i)} 열어줘", many)
                if ((r as? OpenResult.Launch)?.app?.label != label) wrong += "${names.getString(i)} → $label 이어야 하는데 ${show(r)}"
            }
        }
        assertEquals(wrong.joinToString("\n"), 0, wrong.size)
    }

    @Test
    fun `깔리지 않은 앱을 말하면 다른 앱을 열지 않는다`() {
        val wrong = mutableListOf<String>()
        val absent = full.getJSONArray("absent")
        for (i in 0 until absent.length()) {
            val r = opens("${absent.getString(i)} 열어줘", many)
            if (r !is OpenResult.Missing) wrong += "${absent.getString(i)} → ${show(r)}"
        }
        assertEquals(wrong.joinToString("\n"), 0, wrong.size)
    }

    @Test
    fun `크림이 없다고 크롬을 열지 않고, 알려 주면 다음부터 연다`() {
        val chrome = app("Chrome", "com.android.chrome")
        assertEquals(OpenResult.Launch(app("KREAM", "x")), opens("크림 열어줘", listOf(chrome, app("KREAM", "x"))))
        assertEquals(OpenResult.Launch(chrome), opens("크롬 열어줘", listOf(chrome, app("KREAM", "x"))))
        assertEquals("크롬을 권하지도 않는다", OpenResult.Missing("크림", emptyList(), orAsk = true), opens("크림 열어줘", listOf(chrome)))
        val odd = app("Zx-900", "odd")
        assertEquals(OpenResult.Launch(odd), names.resolve("회사앱 열어줘", listOf(chrome, odd), mapOf("회사" to odd.id)))
    }

    @Test
    fun `앱이 많아도 앱이 아닌 말은 랭에게 묻는다`() {
        val talk = full.getJSONArray("talk")
        val wrong = (0 until talk.length()).map { talk.getString(it) }.filter { opens(it, many) != OpenResult.NotOpen }
        assertEquals(wrong.joinToString("\n") { "$it → ${show(opens(it, many))}" }, 0, wrong.size)
    }

    private fun show(r: OpenResult) = when (r) {
        is OpenResult.Launch -> "연다 ${r.app.label}"
        is OpenResult.Choose -> "고르기 ${r.apps.map { it.label }}"
        is OpenResult.Missing -> "없음 ${r.similar.map { it.label }}"
        OpenResult.NotOpen -> "랭에게"
    }
}
