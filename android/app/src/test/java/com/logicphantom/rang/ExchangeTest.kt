package com.logicphantom.rang

import java.io.IOException
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExchangeTest {
    private val base = "https://rang.example.test"

    private fun run(sse: String): Exchange {
        var e = Exchange("질문", 0)
        Api.readEvents(sse.reader().buffered()) { e = e.plus(it, base) }
        return e
    }

    @Test
    fun `서버가 보낸 조각을 이어 답을 만든다`() {
        val e = run(
            """
            data: {"type":"state","state":"working","tool":"Claude · 찾는 중"}

            data: 깨진 줄

            data: {"type":"delta","text":"첫 문장. "}

            data: {"type":"delta","text":"둘째 문장."}

            data: {"type":"sources","sources":[{"label":"기억","href":"/memory"},{"label":"출처 없음","href":null},{"label":"나쁜 것","href":"javascript:alert(1)"},{"label":"앱","href":"intent://x"}]}

            data: {"type":"done","provider":"claude"}
            """.trimIndent(),
        )
        assertEquals(Status.DONE, e.status)
        assertEquals("첫 문장. 둘째 문장.", e.text)
        assertEquals(listOf(Link("기억", "$base/memory")), e.links)
        assertNull(e.doing)
    }

    @Test
    fun `승인이 필요한 일은 랭 화면으로 보낸다`() {
        val e = run("""data: {"type":"approval","task":{"id":"t1","title":"일정 만들기","what":"내일 3시 치과"}}""")
        assertEquals("일정 만들기\n내일 3시 치과", e.approval)
        assertEquals("$base/tasks", e.links.single().url)
    }

    @Test
    fun `기억은 서버가 제안한 그대로 저장을 묻는다`() {
        val m = run("""data: {"type":"memory_confirm","kind":"fact","text":"집은 등촌역","category":"profile","expiresAt":null,"conflict":{"id":"m1","text":"집은 석촌역"}}""").memory!!
        assertEquals("m1", m.conflictId)
        assertEquals("집은 등촌역", m.body.getString("text"))
        assertEquals("user_confirmed", m.body.getString("source"))
        assertTrue(m.body.isNull("expiresAt"))
    }

    @Test
    fun `끊겨도 받은 글을 남기고 이유를 붙인다`() {
        val half = Exchange("질문", 0, text = "앞부분")
        assertEquals("앞부분\n\n랭에 연결하지 못했어요. 인터넷을 확인하고 다시 물어봐 주세요.", half.ended(IOException()).text)
        assertTrue(Exchange("질문", 0, doing = "Claude · 찾는 중").ended(IOException()).text.contains("알림"))
        assertEquals(Status.UNLINKED, half.ended(ApiException(401, "")).status)
    }

    @Test
    fun `저장했다가 다시 읽어도 같다`() {
        val e = Exchange("질문", 7, Status.DONE, "답", links = listOf(Link("가", "https://a.test/")), approval = "승인할 일", seen = true)
        assertEquals(e, Exchange.fromJson(e.toJson()))
    }

    @Test
    fun `로그인 쿠키만 꺼낸다`() {
        assertEquals("abc-_1", Api.tokenOf("rang_session=abc-_1; Max-Age=7776000; Path=/; HttpOnly; Secure; SameSite=Strict"))
        assertNull(Api.tokenOf("other=1; Path=/"))
        assertNull(Api.tokenOf("rang_session=; Max-Age=0"))
    }
}
