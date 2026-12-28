package com.logicphantom.rang

import java.text.Normalizer
import org.json.JSONArray

/** 말에서 꺼낸 앱 이름. explicit = "앱·어플"이라고 분명히 말했나 */
data class OpenRequest(val name: String, val explicit: Boolean)

data class InstalledApp(val label: String, val pkg: String, val activity: String)

data class AppAlias(val names: List<String>, val packages: List<String>)

sealed interface OpenResult {
    data class Launch(val app: InstalledApp) : OpenResult

    /** 확실하지 않거나 여러 개. [orAsk] 면 "랭에게 물어보기"도 함께 보인다 */
    data class Choose(val name: String, val apps: List<InstalledApp>, val orAsk: Boolean) : OpenResult

    data class Missing(val name: String) : OpenResult

    /** 앱 열기가 아니다 → 랭에게 묻는다 */
    data object NotOpen : OpenResult
}

/**
 * "배민 앱 열어줘" → 설치된 앱 고르기. 폰 안에서만 판단하고 아무것도 보내지 않는다.
 * 말 규칙은 shared/openApp.ts 와 같고, 두 쪽 시험이 tests/fixtures/open-app.ko.json 을 함께 쓴다.
 */
class AppNames(private val aliases: List<AppAlias>) {

    fun resolve(text: String, apps: List<InstalledApp>): OpenResult {
        val req = parse(text) ?: return OpenResult.NotOpen
        return find(req, apps)
    }

    /** 음성 인식 후보 여러 개 중 앱이 바로 정해지는 것을 먼저 쓴다 */
    fun resolveAny(candidates: List<String>, apps: List<InstalledApp>): OpenResult {
        val all = candidates.map { resolve(it, apps) }
        return all.firstOrNull { it is OpenResult.Launch } ?: all.firstOrNull() ?: OpenResult.NotOpen
    }

    fun find(req: OpenRequest, apps: List<InstalledApp>): OpenResult {
        val q = key(req.name)
        if (q.isEmpty()) return OpenResult.NotOpen
        val alias = aliases.firstOrNull { a -> a.names.any { key(it) == q } }
        val aliasKeys = alias?.names?.map(::key).orEmpty()
        val launchable = apps.distinctBy { it.pkg to it.label }

        val exact = launchable.filter {
            key(it.label) == q || key(it.label) in aliasKeys || (alias != null && it.pkg in alias.packages)
        }
        if (exact.isNotEmpty()) return pick(req, exact)

        // 이름표에 있는데 설치되지 않은 앱: 비슷한 이름을 대신 열지 않는다(배달의민족 → 배민커넥트)
        if (alias != null) return OpenResult.Missing(alias.names.first())

        if (q.length >= 2) {
            val near = launchable.filter { key(it.label).startsWith(q) }
                .ifEmpty { if (req.explicit) launchable.filter { q in key(it.label) } else emptyList() }
            if (near.isNotEmpty()) return pick(req, near)

            // 음성 인식이 한 글자쯤 틀린 경우. 짐작이므로 바로 열지 않고 물어본다
            val like = launchable
                .map { app ->
                    val names = aliases.filter { app.pkg in it.packages }.flatMap { it.names } + app.label
                    app to names.maxOf { similarity(q, key(it)) }
                }
                .filter { it.second >= SIMILAR }
                .sortedByDescending { it.second }
                .map { it.first }
            if (like.isNotEmpty()) return OpenResult.Choose(req.name, like.take(MAX_CHOICES), !req.explicit)
        }
        return if (req.explicit) OpenResult.Missing(req.name) else OpenResult.NotOpen
    }

    private fun pick(req: OpenRequest, found: List<InstalledApp>): OpenResult =
        if (found.distinctBy { it.pkg }.size == 1) OpenResult.Launch(found.first())
        else OpenResult.Choose(req.name, found.sortedBy { it.label.length }.take(MAX_CHOICES), !req.explicit)

    companion object {
        private const val MAX_CHOICES = 6
        private const val SIMILAR = 0.8

        private val HEAD = Regex("""^(?:랭(?:아|야)?(?=[\s,.!?~])[\s,.!?~]*)?(?:(?:내|나의)\s+)?(?:(?:핸드폰|휴대폰|폰)(?:에서|에\s*있는|의)?\s+)?""")
        private val TAIL = Regex("""\s*(?:(?:좀|빨리|얼른|한번|바로|지금)\s*)?(?:열어|(?<![시비])켜|띄워|실행\s*(?:해|시켜)?|들어가)\s*(?:줘(?:요|봐|봐요)?|줄래(?:요)?|주세요|주라|봐(?:요)?|라|요|줄\s*수\s*있(?:어|나|니|을까)(?:요)?)?[\s.!~?]*$""")
        private val APP_WORD = Regex("""\s*(?:어플리케이션|애플리케이션|어플|앱)(?:을|를|좀|도)?$""")
        private val OBJECT = Regex("""(?<=\S{2})(?:을|를)$""")
        private val NOT_NAME = Regex("""[\n:/]""")
        private val NOT_KEY = Regex("""[^\p{L}\p{N}]""")

        fun parse(text: String): OpenRequest? {
            val t = text.trim()
            val tail = TAIL.find(t) ?: return null
            val said = t.substring(0, tail.range.first).replaceFirst(HEAD, "").trim()
            val name = said.replaceFirst(APP_WORD, "").trim()
            if (name.isEmpty() || name.length > 30 || NOT_NAME.containsMatchIn(name)) return null
            val explicit = name != said
            return OpenRequest(if (explicit) name else name.replaceFirst(OBJECT, "").trim(), explicit)
        }

        fun key(s: String): String = Normalizer.normalize(s, Normalizer.Form.NFC).lowercase().replace(NOT_KEY, "")

        /** 자모 단위로 얼마나 같은가(0~1). "베민"과 "배민"은 다섯 자모 중 하나가 다르다 */
        fun similarity(a: String, b: String): Double {
            val x = Normalizer.normalize(a, Normalizer.Form.NFD)
            val y = Normalizer.normalize(b, Normalizer.Form.NFD)
            if (x.isEmpty() || y.isEmpty()) return 0.0
            var prev = IntArray(y.length + 1) { it }
            for (i in 1..x.length) {
                val row = IntArray(y.length + 1)
                row[0] = i
                for (j in 1..y.length) {
                    row[j] = minOf(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + if (x[i - 1] == y[j - 1]) 0 else 1)
                }
                prev = row
            }
            return 1.0 - prev[y.length].toDouble() / maxOf(x.length, y.length)
        }

        fun fromJson(json: String): AppNames {
            val list = JSONArray(json)
            return AppNames(
                (0 until list.length()).map { i ->
                    val o = list.getJSONObject(i)
                    AppAlias(o.getJSONArray("names").strings(), o.getJSONArray("packages").strings())
                },
            )
        }

        private fun JSONArray.strings() = (0 until length()).map { getString(it) }
    }
}
