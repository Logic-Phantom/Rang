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
            val want = if (c.isNull("name")) null else OpenRequest(c.getString("name"), c.getBoolean("explicit"))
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
    fun `여러 개면 고르게 한다`() {
        assertEquals(OpenResult.Choose("카카오", listOf(talk, bank), orAsk = true), opens("카카오 열어줘"))
    }

    @Test
    fun `음성 인식이 조금 틀리면 바로 열지 않고 물어본다`() {
        val r = opens("베민 열어줘", listOf(baemin, naver)) as OpenResult.Choose
        assertEquals(listOf(baemin), r.apps)
        // 다른 인식 후보가 정확하면 그것으로 연다
        assertEquals(OpenResult.Launch(baemin), names.resolveAny(listOf("베민 열어줘", "배민 열어줘"), phone))
    }

    @Test
    fun `없는 앱은 비슷한 앱을 대신 열지 않는다`() {
        assertEquals(OpenResult.Missing("배달의민족"), opens("배민 열어줘", listOf(connect, naver)))
        assertEquals(OpenResult.Missing("듀오링고"), opens("듀오링고 앱 열어줘"))
    }

    @Test
    fun `앱이 아닌 말은 랭에게 묻는다`() {
        for (t in listOf("오늘 뭐 챙겨?", "루틴 다시 켜줘", "칩플리 다시 실행해줘", "불 켜줘", "배민에서 치킨 시켜줘")) {
            assertEquals(t, OpenResult.NotOpen, opens(t))
        }
    }
}
