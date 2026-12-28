package com.logicphantom.rang

import android.content.Context
import android.os.Handler
import android.os.Looper
import java.io.IOException
import java.net.HttpURLConnection
import java.util.concurrent.Executors
import org.json.JSONObject

/**
 * 지금 묻고 있는 것 하나와 마지막 답. 묻는 창과 위젯이 같은 것을 본다.
 * 상태는 메인 스레드에서만 바꾼다. 통신은 [AskService] 가 살려 두는 동안 다른 스레드에서 한다.
 */
object Asker {
    private const val KEY = "last"
    private val io = Executors.newCachedThreadPool()
    private val main = Handler(Looper.getMainLooper())
    private val listeners = mutableSetOf<() -> Unit>()

    private class Job(@Volatile var connection: HttpURLConnection? = null, @Volatile var stopped: Boolean = false)

    private var job: Job? = null
    private var loaded = false
    var last: Exchange? = null
        private set

    val busy get() = job != null

    fun load(context: Context): Exchange? {
        if (!loaded) {
            loaded = true
            // 예전 버전이 남긴 답을 읽지 못하면 없는 것으로 본다
            last = Vault.get(context, KEY)?.let { runCatching { Exchange.fromJson(it) }.getOrNull() }
        }
        // 답을 기다리다 앱이 꺼졌다면 더 올 답이 없다
        if (job == null && last?.status == Status.WAITING) {
            last = last?.copy(status = Status.FAILED, text = "기다리던 연결이 끊겼어요. 늦게 온 답은 랭 알림으로 가요.")
        }
        return last
    }

    fun listen(l: () -> Unit) = listeners.add(l)
    fun unlisten(l: () -> Unit) = listeners.remove(l)

    fun ask(context: Context, question: String, voice: Boolean, onEnd: () -> Unit) {
        val app = context.applicationContext
        stop(app)
        val mine = Job()
        job = mine
        loaded = true
        set(app, Exchange(question, System.currentTimeMillis()), keep = true)
        io.execute {
            var error: IOException? = null
            try {
                Api.chat(app, question, voice, onOpen = {
                    mine.connection = it
                    if (mine.stopped) it.disconnect()
                }) { e -> main.post { if (job === mine) last?.let { set(app, it.plus(e, Api.BASE), keep = false) } } }
            } catch (e: IOException) {
                error = e
                if (e is ApiException && e.status == 401) Api.forget(app)
            }
            main.post {
                // 멈췄거나 그새 다른 것을 물었으면 화면을 건드리지 않는다
                if (job === mine) {
                    job = null
                    last?.let { set(app, it.ended(error), keep = true) }
                }
                onEnd()
            }
        }
    }

    /** 기다리기를 멈춘다. 받은 글은 남긴다 */
    fun stop(context: Context) {
        val j = job ?: return
        job = null
        j.stopped = true
        io.execute { j.connection?.disconnect() }
        last?.let {
            val text = it.text.trim().ifEmpty { if (it.asksClaude) "멈췄어요. Claude 가 답을 찾으면 랭 알림으로 가요." else "멈췄어요." }
            set(context.applicationContext, it.copy(status = Status.FAILED, text = text, doing = null), keep = true)
        }
    }

    fun markSeen(context: Context) {
        val e = last ?: return
        if (!e.seen && e.status != Status.WAITING) set(context.applicationContext, e.copy(seen = true), keep = true)
    }

    fun clear(context: Context) {
        if (job != null) stop(context)
        loaded = true
        set(context.applicationContext, null, keep = true)
    }

    fun saveMemory(context: Context, ask: MemoryAsk, replace: Boolean, onEnd: (ok: Boolean, message: String) -> Unit) {
        val app = context.applicationContext
        io.execute {
            val r = try {
                Api.post(app, "/api/memory", if (replace) JSONObject(ask.body.toString()).put("replaceId", ask.conflictId) else ask.body)
                true to "기억했어요."
            } catch (e: ApiException) {
                false to e.message.orEmpty()
            } catch (_: IOException) {
                false to "저장하지 못했어요. 인터넷을 확인해 주세요."
            }
            main.post { onEnd(r.first, r.second) }
        }
    }

    private fun set(app: Context, e: Exchange?, keep: Boolean) {
        last = e
        // 위젯과 저장은 시작·끝에만(글자마다 홈 화면을 다시 그리지 않는다)
        if (keep) {
            Vault.put(app, KEY, e?.toJson())
            RangWidget.refresh(app)
        }
        listeners.toList().forEach { it() }
    }
}
