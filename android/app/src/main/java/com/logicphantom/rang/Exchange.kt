package com.logicphantom.rang

import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

data class Link(val label: String, val url: String)

/** 저장할지 묻는 기억. 사용자가 눌러야 저장된다 */
data class MemoryAsk(val body: JSONObject, val text: String, val conflictId: String?, val conflictText: String?)

enum class Status { WAITING, DONE, FAILED, UNLINKED }

/** 질문 하나와 그 답. 서버가 보내는 조각을 [plus] 로 이어 붙인다 */
data class Exchange(
    val question: String,
    val at: Long,
    val status: Status = Status.WAITING,
    val text: String = "",
    /** 기다리는 동안 하는 일("Claude · 찾는 중") */
    val doing: String? = null,
    val links: List<Link> = emptyList(),
    /** 승인이 필요한 일. 승인은 랭 화면에서만 한다 */
    val approval: String? = null,
    val memory: MemoryAsk? = null,
    /** 묻는 창에서 본 답인가 */
    val seen: Boolean = false,
) {
    val asksClaude get() = status == Status.WAITING && doing?.startsWith("Claude") == true

    fun plus(e: JSONObject, base: String): Exchange = when (e.optString("type")) {
        "state" -> copy(doing = e.optString("tool").ifEmpty { null } ?: STATE_LABEL[e.optString("state")] ?: doing)
        "delta" -> copy(text = text + e.optString("text"))
        "sources" -> copy(links = links + linksOf(e.optJSONArray("sources"), base))
        "approval" -> {
            val task = e.optJSONObject("task")
            copy(
                approval = listOfNotNull(task?.optString("title"), task?.optString("what")).filter { it.isNotBlank() }.distinct().joinToString("\n"),
                links = links + Link("랭에서 확인하고 승인", "$base/tasks"),
            )
        }
        "handoff" -> copy(links = links + linksOf(e.optJSONArray("links"), base))
        "agent_task" -> copy(links = links + Link("진행 상황 보기", "$base/tasks"))
        "memory_confirm" -> copy(memory = memoryOf(e))
        "done" -> copy(status = Status.DONE, doing = null, links = links.distinctBy { it.url }, text = text.trim())
        else -> this
    }

    /** 연결이 끝났을 때. 오류가 나도 받은 글은 남긴다 */
    fun ended(error: IOException?): Exchange = when {
        error == null -> if (status == Status.WAITING) copy(status = Status.DONE, doing = null, text = text.trim()) else this
        error is ApiException && error.status == 401 -> copy(status = Status.UNLINKED, doing = null, text = "")
        else -> {
            val why = when {
                error is ApiException -> error.message.orEmpty()
                asksClaude -> "연결이 끊겼어요. Claude 가 답을 찾으면 랭 알림으로 가요."
                else -> "랭에 연결하지 못했어요. 인터넷을 확인하고 다시 물어봐 주세요."
            }
            copy(status = Status.FAILED, doing = null, text = listOf(text.trim(), why).filter { it.isNotEmpty() }.joinToString("\n\n"))
        }
    }

    fun toJson(): String = JSONObject()
        .put("question", question).put("at", at).put("status", status.name).put("text", text).put("seen", seen)
        .put("approval", approval ?: JSONObject.NULL)
        .put("links", JSONArray(links.map { JSONObject().put("label", it.label).put("href", it.url) }))
        .toString()

    companion object {
        private val STATE_LABEL = mapOf("thinking" to "생각 중", "searching" to "찾는 중", "working" to "작업 중", "verifying" to "확인 중")

        fun fromJson(json: String): Exchange = JSONObject(json).let { o ->
            Exchange(
                question = o.getString("question"),
                at = o.getLong("at"),
                status = Status.valueOf(o.getString("status")),
                text = o.getString("text"),
                links = linksOf(o.optJSONArray("links"), ""),
                approval = if (o.isNull("approval")) null else o.getString("approval"),
                seen = o.optBoolean("seen"),
            )
        }

        /** 웹 주소와 전화 번호만 받는다. 랭 안의 주소("/memory")는 랭 웹으로 잇는다 */
        private fun linksOf(list: JSONArray?, base: String): List<Link> = (0 until (list?.length() ?: 0)).mapNotNull { i ->
            val o = list!!.getJSONObject(i)
            if (o.isNull("href")) return@mapNotNull null
            val href = o.getString("href")
            val url = if (href.startsWith("/")) base + href else href
            if (url.startsWith("https://") || url.startsWith("tel:")) Link(o.optString("label"), url) else null
        }

        private fun memoryOf(e: JSONObject): MemoryAsk {
            val body = JSONObject().put("source", "user_confirmed")
            for (k in listOf("kind", "text", "category", "importance", "expiresAt")) if (e.has(k)) body.put(k, e.get(k))
            val conflict = e.optJSONObject("conflict")
            return MemoryAsk(body, e.optString("text"), conflict?.optString("id"), conflict?.optString("text"))
        }
    }
}
