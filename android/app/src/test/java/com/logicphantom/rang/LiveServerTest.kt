package com.logicphantom.rang

import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * 로컬 데모 서버(npm run dev:demo)와 연결 → 승인 → 질문 → 연결 끊기. 평소에는 건너뛴다.
 * scripts/android-build.ps1 "testDebugUnitTest --tests *LiveServerTest -PrangUrl=http://127.0.0.1:8787"
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LiveServerTest {
    private val app = RuntimeEnvironment.getApplication()

    @Test
    fun `승인받아 연결하고 답을 받는다`() {
        assumeTrue(Api.BASE.startsWith("http://127.0.0.1"))
        Vault.cipher = PlainCipher

        val p = Api.startPairing()
        assertEquals("pending", Api.pollPairing(app, p))
        assertNull(Api.session(app))
        val phone = Browser().apply { login() }
        assertEquals("랭 위젯 · Android", phone.call("GET", "/api/pair/${p.id}").getString("device"))
        phone.call("POST", "/api/pair/${p.id}/approve")
        assertEquals("approved", Api.pollPairing(app, p))

        var e = Exchange("배민 앱 열어줘", 0)
        Api.chat(app, e.question, voice = false, onOpen = {}) { e = e.plus(it, Api.BASE) }
        assertEquals(Status.DONE, e.status)
        assertTrue(e.text, e.text.contains("배달의민족"))

        var brief = Exchange("오늘 뭐 챙겨?", 0)
        Api.chat(app, brief.question, voice = true, onOpen = {}) { brief = brief.plus(it, Api.BASE) }
        assertEquals(Status.DONE, brief.status)
        assertTrue(brief.text.length > 10)
        println("답: ${brief.text}")

        // 일정 추가 → 승인·거절 단추(D-87). 데모 서버의 가짜 캘린더에만 등록된다
        fun ask(q: String) = Exchange(q, 0, voice = true).let { var x = it; Api.chat(app, q, voice = true, onOpen = {}) { l -> x = x.plus(l, Api.BASE) }; x }
        fun decide(q: String, yes: Boolean): Approval {
            val x = ask(q)
            Asker::class.java.getDeclaredField("last").apply { isAccessible = true }.set(null, x)
            println("카드: ${Spoken.answer(x)}")
            var end: Approval? = null
            Asker.decide(app, x.approvals.single().id, yes) { end = it }
            val limit = System.currentTimeMillis() + 15_000
            while (end == null && System.currentTimeMillis() < limit) {
                org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
                Thread.sleep(20)
            }
            return end!!.also { println("결과: ${it.state} ${it.note}") }
        }
        val name = "위젯시험${System.currentTimeMillis() % 100000}"
        assertEquals(Approval.State.REJECTED, decide("내일 오후 8시에 ${name}거절 일정 추가해줘", false).state)
        val yes = decide("내일 오후 9시에 ${name}승인 일정 추가해줘", true)
        assertEquals(Approval.State.APPROVED, yes.state)
        assertTrue(yes.note, yes.note!!.contains(name))
        val tomorrow = ask("내일 일정 알려줘").text
        assertTrue(tomorrow, tomorrow.contains("${name}승인") && !tomorrow.contains("${name}거절"))
        try {
            Api.post(app, "/api/tasks/${yes.id}/approve", JSONObject())
            fail("한 번 승인한 일을 또 실행하면 안 된다")
        } catch (x: ApiException) {
            assertEquals(409, x.status)
        }

        val s = Api.session(app)!!
        Api.disconnect(app)
        assertNull(Api.session(app))
        Vault.put(app, "session", JSONObject().put("token", s.token).put("csrf", s.csrf).toString())
        try {
            Api.chat(app, "안녕", voice = false, onOpen = {}) {}
            fail("끊은 로그인으로 물을 수 있으면 안 된다")
        } catch (x: ApiException) {
            assertEquals(401, x.status)
        }
    }

    /** 이미 로그인된 랭 웹 역할 */
    private class Browser {
        private var cookie = ""
        private var csrf = ""

        fun login() {
            csrf = call("POST", "/api/auth/login", """{"password":"demo"}""").getString("csrfToken")
        }

        fun call(method: String, path: String, body: String = "{}"): JSONObject {
            val c = URL(Api.BASE + path).openConnection() as HttpURLConnection
            c.requestMethod = method
            c.setRequestProperty("Content-Type", "application/json")
            c.setRequestProperty("Cookie", cookie)
            c.setRequestProperty("X-CSRF-Token", csrf)
            if (method == "POST") {
                c.doOutput = true
                c.outputStream.use { it.write(body.toByteArray()) }
            }
            c.getHeaderField("Set-Cookie")?.let { cookie = it.substringBefore(';') }
            return JSONObject(c.inputStream.bufferedReader().readText()).getJSONObject("data")
        }
    }
}
