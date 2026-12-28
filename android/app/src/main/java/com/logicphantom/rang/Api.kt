package com.logicphantom.rang

import android.content.Context
import android.os.Build
import java.io.BufferedReader
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONException
import org.json.JSONObject

class ApiException(val status: Int, message: String) : IOException(message)

data class Session(val token: String, val csrf: String)

/** 연결 승인을 기다리는 요청. [url] 을 로그인된 랭에서 열어 승인한다 */
data class Pairing(val id: String, val secret: String, val url: String, val endsAt: Long)

/** 랭 서버와 이야기하는 유일한 곳. 웹 앱과 같은 API·같은 로그인 세션·같은 승인 규칙을 쓴다 */
object Api {
    val BASE: String = BuildConfig.BASE_URL.trimEnd('/')
    private const val COOKIE = "rang_session"
    private const val KEY = "session"

    // ---------------- 연결 ----------------
    fun session(context: Context): Session? = Vault.get(context, KEY)?.let {
        val o = JSONObject(it)
        Session(o.getString("token"), o.getString("csrf"))
    }

    private fun save(context: Context, s: Session?) =
        Vault.put(context, KEY, s?.let { JSONObject().put("token", it.token).put("csrf", it.csrf).toString() })

    fun startPairing(): Pairing {
        val d = call("POST", "/api/auth/pair/start", JSONObject().put("remember", true), null).data
        return Pairing(d.getString("id"), d.getString("pollSecret"), d.getString("url"), System.currentTimeMillis() + d.getLong("ttlSeconds") * 1000)
    }

    /** pending · approved(연결됨) · denied · expired */
    fun pollPairing(context: Context, p: Pairing): String {
        val r = call("POST", "/api/auth/pair/poll", JSONObject().put("id", p.id).put("pollSecret", p.secret), null)
        val status = r.data.getString("status")
        if (status == "approved") {
            val token = r.cookies.firstNotNullOfOrNull(::tokenOf) ?: throw IOException("로그인 정보를 받지 못했어요.")
            save(context, Session(token, r.data.getString("csrfToken")))
        }
        return status
    }

    /** 서버에서도 이 기기의 로그인을 끝낸다. 인터넷이 없어도 폰에서는 지운다 */
    fun disconnect(context: Context) {
        val s = session(context)
        save(context, null)
        if (s != null) call("POST", "/api/auth/logout", JSONObject(), s)
    }

    fun forget(context: Context) = save(context, null)

    internal fun tokenOf(setCookie: String): String? =
        setCookie.substringBefore(';').split('=', limit = 2).takeIf { it.size == 2 && it[0].trim() == COOKIE && it[1].isNotBlank() }?.get(1)?.trim()

    // ---------------- 요청 ----------------
    fun post(context: Context, path: String, body: JSONObject): JSONObject =
        call("POST", path, body, session(context) ?: throw ApiException(401, "연결이 필요해요.")).data

    /**
     * 질문하고 답 조각을 차례로 받는다. 끝까지 받으면 돌아온다.
     * [onOpen] 으로 받은 연결을 끊으면 기다리기를 멈춘다.
     */
    fun chat(context: Context, text: String, voice: Boolean, onOpen: (HttpURLConnection) -> Unit, onEvent: (JSONObject) -> Unit) {
        val s = session(context) ?: throw ApiException(401, "연결이 필요해요.")
        val c = open("POST", "/api/chat", s, "text/event-stream")
        // 답을 찾는 동안에도 서버가 몇 초마다 소식을 보낸다. 1분 넘게 조용하면 끊긴 것
        c.readTimeout = 60_000
        onOpen(c)
        try {
            c.outputStream.use { it.write(JSONObject().put("text", text).put("voice", voice).toString().toByteArray()) }
            if (c.responseCode !in 200..299) throw failure(c)
            c.inputStream.bufferedReader().use { r -> readEvents(r, onEvent) }
        } finally {
            c.disconnect()
        }
    }

    /** SSE: "data:" 줄을 모아 빈 줄마다 한 건. 깨진 것은 버린다(웹의 streamChat 과 같다) */
    internal fun readEvents(reader: BufferedReader, onEvent: (JSONObject) -> Unit) {
        val data = StringBuilder()
        fun flush() {
            if (data.isEmpty()) return
            try {
                onEvent(JSONObject(data.toString()))
            } catch (_: JSONException) {
                // 버린다
            }
            data.clear()
        }
        reader.lineSequence().forEach { line ->
            when {
                line.isEmpty() -> flush()
                line.startsWith("data:") -> {
                    if (data.isNotEmpty()) data.append('\n')
                    data.append(line.substring(5).trimStart())
                }
            }
        }
        flush()
    }

    private class Reply(val data: JSONObject, val cookies: List<String>)

    private fun call(method: String, path: String, body: JSONObject, s: Session?): Reply {
        val c = open(method, path, s, "application/json")
        try {
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            if (c.responseCode !in 200..299) throw failure(c)
            val json = JSONObject(c.inputStream.bufferedReader().use { it.readText() })
            val cookies = c.headerFields.entries.filter { it.key.equals("Set-Cookie", ignoreCase = true) }.flatMap { it.value }
            return Reply(json.optJSONObject("data") ?: JSONObject(), cookies)
        } catch (e: JSONException) {
            throw IOException("랭 서버의 답을 읽지 못했어요.", e)
        } finally {
            c.disconnect()
        }
    }

    private fun open(method: String, path: String, s: Session?, accept: String): HttpURLConnection =
        (URL(BASE + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 10_000
            readTimeout = 20_000
            instanceFollowRedirects = false // 로그인 정보를 다른 주소로 들고 가지 않는다
            useCaches = false
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("Accept", accept)
            setRequestProperty("User-Agent", "RangWidget/${BuildConfig.VERSION_NAME} (Android ${Build.VERSION.RELEASE})")
            if (s != null) {
                setRequestProperty("Cookie", "$COOKIE=${s.token}")
                setRequestProperty("X-CSRF-Token", s.csrf)
            }
        }

    private fun failure(c: HttpURLConnection): ApiException {
        val message = try {
            c.errorStream?.bufferedReader()?.use { JSONObject(it.readText()).getJSONObject("error").getString("message") }
        } catch (_: JSONException) {
            null
        }
        return ApiException(c.responseCode, message ?: "랭 서버가 답하지 못했어요(${c.responseCode}).")
    }
}
