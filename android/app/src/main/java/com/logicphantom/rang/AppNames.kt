package com.logicphantom.rang

import java.text.Normalizer
import org.json.JSONArray
import org.json.JSONObject

/**
 * 말에서 꺼낸 앱 이름. [explicit] = "앱·어플"이라고 분명히 말했나.
 * [weak] = "켜줘·틀어줘"나 "크림 어플"처럼 앱을 열라는 말이 아닐 수도 있나
 */
data class OpenRequest(val name: String, val explicit: Boolean, val weak: Boolean = false)

data class InstalledApp(val label: String, val pkg: String, val activity: String) {
    val id get() = "$pkg/$activity"
}

data class AppAlias(val names: List<String>, val packages: List<String>)

sealed interface OpenResult {
    data class Launch(val app: InstalledApp) : OpenResult

    /** 맞는 앱이 여러 개. [orAsk] 면 "랭에게 물어보기"도 함께 보인다 */
    data class Choose(val name: String, val apps: List<InstalledApp>, val orAsk: Boolean) : OpenResult

    /** 못 찾았다. [similar] 는 혹시 이것인가 싶은 앱(바로 열지 않는다) */
    data class Missing(val name: String, val similar: List<InstalledApp>, val orAsk: Boolean) : OpenResult

    /** 앱 열기가 아니다 → 랭에게 묻는다 */
    data object NotOpen : OpenResult
}

/**
 * "배민 앱 열어줘" → 설치된 앱 고르기. 폰 안에서만 판단하고 아무것도 보내지 않는다.
 * 폰에 깔린 앱이면 이름표에 없어도 화면 이름과 소리로 찾는다([Sounds]). 이름표는 소리가 전혀 다른 별명(국민은행 = KB스타뱅킹)을 맡는다.
 * 말 규칙은 shared/openApp.ts 와 같고, 두 쪽 시험이 tests/fixtures/open-app.ko.json 을 함께 쓴다.
 */
class AppNames(private val aliases: List<AppAlias>, notApps: List<String>) {
    private val notApps = notApps.map(::key).toSet()
    private val sounds = HashMap<String, Sounds.Written>()

    fun resolve(text: String, apps: List<InstalledApp>, taught: Map<String, String> = emptyMap()): OpenResult {
        val req = parse(text) ?: return OpenResult.NotOpen
        // "유니클로 들어가줘"의 "로"는 이름이다: 조사까지 붙여 본 이름이 폰에 그대로 있으면 그것을 연다
        if (!req.explicit) for (p in listOf("로", "으로")) {
            if (!NOT_KEY.replace(text, "").contains(key(req.name + p))) continue
            val whole = find(req.copy(name = req.name + p), apps, taught)
            if (whole is OpenResult.Launch) return whole
        }
        // "구글 드라이브 내꺼": 그런 이름의 앱이 없으면 "내꺼"를 떼고 찾는다(D-95)
        val bare = withoutMine(req.name)
        if (bare.isNotEmpty() && bare != req.name) {
            val whole = find(req, apps, taught)
            return if (whole is OpenResult.Launch) whole else find(req.copy(name = bare), apps, taught)
        }
        return find(req, apps, taught)
    }

    /** 음성 인식 후보 여러 개 중 앱이 바로 정해지는 것을 먼저 쓴다 */
    fun resolveAny(candidates: List<String>, apps: List<InstalledApp>, taught: Map<String, String> = emptyMap()): OpenResult {
        val all = candidates.asSequence().map { resolve(it, apps, taught) }.toList()
        return all.firstOrNull { it is OpenResult.Launch } ?: all.firstOrNull { it is OpenResult.Choose } ?: all.firstOrNull() ?: OpenResult.NotOpen
    }

    /** [taught] 전에 직접 골라 알려 준 이름 → 앱([InstalledApp.id]) */
    fun find(req: OpenRequest, apps: List<InstalledApp>, taught: Map<String, String> = emptyMap()): OpenResult {
        val q = key(req.name)
        if (q.isEmpty()) return OpenResult.NotOpen
        val alias = aliases.firstOrNull { a -> a.names.any { key(it) == q } }
        val aliasKeys = alias?.names?.map(::key).orEmpty()
        val launchable = apps.distinctBy { it.pkg to it.label }

        // 1. 이름이나 별명이 그대로 맞는 앱
        launchable.filter { key(it.label) == q }.ifEmpty { launchable.filter { alias != null && (it.pkg in alias.packages || key(it.label) in aliasKeys) } }
            .let { if (it.isNotEmpty()) return pick(req, it) }
        taught[q]?.let { id -> launchable.firstOrNull { it.id == id } }?.let { return OpenResult.Launch(it) }

        // "루틴 켜줘"·"불 켜줘"는 랭에게 하는 말
        if (!req.explicit && isNotApp(req.name)) return OpenResult.NotOpen

        // 2. 소리가 같은 앱
        val said = (listOf(req.name) + alias?.names.orEmpty()).map { Sounds.Spoken(it) }.filter { it.length >= 3 }
        val mine = said.firstOrNull()
        val hits = launchable.map { Hit(it, said, q) }
        val same = hits.filter { it.same }.sortedBy { it.whole }
        if (same.isNotEmpty()) return pick(req, same.filter { it.whole - same[0].whole < CLOSE }.map { it.app })

        // 3. 이름의 일부만 말한 것("카카오", "지도")
        val front = hits.filter { it.front }
        val inside = hits.filter { it.inside }
        if (alias == null && q.length >= 2) {
            if (front.isNotEmpty()) return pick(req, front.map { it.app })
            if (inside.isNotEmpty() && !req.weak) return pick(req, inside.map { it.app })
        }

        // 4. 못 찾았다. 비슷한 앱은 바로 열지 않고 보여만 준다(크림이 없다고 크롬을 열지 않는다)
        val similar = hits.map { it.app to it.likeness(mine?.length ?: 0) }
            .filter { it.second >= SIMILAR }.sortedByDescending { it.second }.map { it.first }.distinctBy { it.pkg }.take(MAX_SIMILAR)
        val sentence = !req.explicit && (req.name.length > 15 || req.name.split(' ').size > 3)
        if (sentence || (req.weak && similar.isEmpty()) || (!req.explicit && q.length < 2)) return OpenResult.NotOpen
        return OpenResult.Missing(alias?.names?.first() ?: req.name, similar, !req.explicit)
    }

    private fun isNotApp(name: String) = key(name) in notApps || key(name.trim().substringAfterLast(' ')) in notApps

    private fun pick(req: OpenRequest, found: List<InstalledApp>): OpenResult =
        if (found.distinctBy { it.pkg }.size == 1) OpenResult.Launch(found.first())
        else OpenResult.Choose(req.name, found.sortedBy { it.label.length }.take(MAX_CHOICES), !req.explicit)

    private inner class Hit(val app: InstalledApp, said: List<Sounds.Spoken>, private val q: String) {
        var whole = Double.MAX_VALUE
        private var first = Double.MAX_VALUE
        var same = false
        var front = false
        var inside = false
        private var head = false
        private val keys: List<String>

        init {
            val names = names(app)
            keys = names.map(::key)
            for ((i, s) in said.withIndex()) for (n in names) {
                val f = Sounds.fit(s, sounds.getOrPut(n) { Sounds.Written(n) })
                val enough = maxOf(0.25 + 0.03 * s.length, 0.08 * s.length)
                if (f.whole < whole) whole = f.whole
                if (i == 0 && f.whole < first) first = f.whole
                if (f.whole <= enough) same = true
                if (i == 0 && s.length >= 4) {
                    if (f.start <= enough) front = true
                    if (f.part <= enough) inside = true
                    if (f.head <= enough) head = true
                }
            }
            if (q.length >= 2) {
                if (keys.any { it.startsWith(q) }) front = true
                if (keys.any { q in it }) inside = true
            }
        }

        /** 얼마나 비슷한가(0~1) */
        fun likeness(length: Int): Double {
            if (front || inside) return 0.9
            if (head || keys.any { it.length >= 2 && q.startsWith(it) }) return 0.85
            return if (first > length) 0.0 else 1 - first / length
        }
    }

    /** 화면 이름 + "KREAM(크림)"의 조각들 + 이름표의 별명 */
    private fun names(app: InstalledApp): List<String> {
        val pieces = app.label.split(PIECES).map { it.trim() }.filter { key(it).length >= 2 }
        return (listOf(app.label) + pieces + aliases.filter { app.pkg in it.packages }.flatMap { it.names }).distinct().filter { key(it).isNotEmpty() }
    }

    companion object {
        private const val MAX_CHOICES = 6
        private const val MAX_SIMILAR = 3
        private const val SIMILAR = 0.82 // 크림과 크롬(0.8)은 권하지 않는다
        private const val CLOSE = 0.15

        private val HEAD = Regex("""^(?:랭(?:아|야)?(?=[\s,.!?~])[\s,.!?~]*)?(?:(?:지금|빨리|얼른|그럼|그냥|아니|이제|나|좀|내|나의)\s+)*(?:(?:핸드폰|휴대폰|폰)(?:에서|에\s*있는|의)?\s+)?""")
        private val TAIL = Regex("""\s*(?:(?:좀|빨리|얼른|한\s*번|바로|지금)\s*)*(열(?:어|기|자|래|려)|열(?=\s*고\s*싶)|여러(?=\s*줘)|(?<![시비])켜|켤래|(?<![시비지])키(?=\s*(?:줘|고\s*싶))|틀어|띄워|실행\s*(?:해|시켜|하자|하기)?|들어(?:가자|가|갈래)|드가|접속\s*(?:해|하자)?|오픈\s*(?:해|하자)?|가자|가(?=\s*(?:줘|주세요))|보여(?=\s*(?:줘|주세요)))\s*(?:줘(?:요|봐|봐요)?|줄래(?:요)?|주실래(?:요)?|주시겠(?:어|어요|습니까)|주세요|주라|죠|조|쥬|고\s*싶(?:어|어요|은데)|달라(?:고|구|니까|니깐|는데)?(?:요)?|봐(?:요)?|라(?:고|니까)?|요|줄\s*수\s*있(?:어|나|니|을까)(?:요)?)?(?:\s*(?:빨리|얼른|지금|당장|좀))?[\s.!~?]*$""")
        private val APP_WORD = Regex("""\s*(?:어플리케이션|애플리케이션|어플|앱|엡)(?:을|를|좀|도|으로|에)?$""")
        /** "어플 배민 열어줘"처럼 앞에 붙인 것 */
        private val APP_FIRST = Regex("""^(?:어플|앱)\s+(?!하나|아무|좀)(?=\S)""")
        /** "은행 몇 시에 열어"는 앱이 아니라 물음이다 */
        private val ASKS = Regex("""몇\s*시|언제|어디|누가|왜|어떻게""")
        private val WAY = Regex("""(?:으로|로)$""")
        /** "크림 어플" 하고 만 말 */
        private val ONLY_APP = Regex("""(?:어플리케이션|애플리케이션|어플|앱|엡)(?:\s*좀)?[\s.!~?]*$""")
        private val OBJECT = Regex("""(?<=\S{2})(?:을|를)$""")
        private val PLACE = Regex("""(?<=\S{2})(?:으로|로|에)$""")
        private val NOT_NAME = Regex("""[\n:/]""")
        private val NOT_KEY = Regex("""[^\p{L}\p{N}]""")
        private val PIECES = Regex("""[()\[\]|:/]|\s[-–—]\s""")

        fun parse(text: String): OpenRequest? {
            val t = text.trim()
            val tail = TAIL.find(t)
            val only = if (tail == null) ONLY_APP.find(t) ?: return null else null
            val verb = tail?.groupValues?.get(1).orEmpty()
            val said = (if (only != null) t.trimEnd(' ', '.', '!', '~', '?').removeSuffix("좀").trim() else t.substring(0, tail!!.range.first)).replaceFirst(HEAD, "").trim()
            val name = said.replaceFirst(APP_FIRST, "").replaceFirst(APP_WORD, "").trim()
            if (name.isEmpty() || name.length > 30 || NOT_NAME.containsMatchIn(name) || ASKS.containsMatchIn(name)) return null
            val explicit = name != said
            // "배민 앱 보여줘"·"유튜브로 가줘"만. "날씨 보여줘"·"나가줘"는 앱 열기가 아니다
            if ((verb == "보여" && !explicit) || (verb.startsWith("가") && !WAY.containsMatchIn(said))) return null
            val place = listOf("들어", "드가", "접속", "가").any { verb.startsWith(it) }
            val bare = if (explicit) name else name.replaceFirst(if (place) PLACE else OBJECT, "").trim()
            val weak = only != null || verb.startsWith("가") || verb == "보여" || (!explicit && listOf("켜", "켤", "키", "틀어").any { verb.startsWith(it) })
            return OpenRequest(bare, explicit, weak)
        }

        private val MINE_LAST = Regex("""(?<=\S{2})\s*(?:에서\s*|에\s*있는\s*)?(?:내|나의|제)\s*(?:꺼|거|것|계정)(?:으로|로|를|을)?$""")
        private val MINE_FIRST = Regex("""^(?:(?:내|나의|제)\s*)?(?:꺼|거|것|계정)(?:으로|로|에서|에|의)?\s+(?=\S)""")

        /** shared/openApp.ts 의 withoutMine 과 같다 */
        fun withoutMine(name: String): String = name.replaceFirst(MINE_LAST, "").replaceFirst(MINE_FIRST, "").trim()

        fun key(s: String): String = Normalizer.normalize(s, Normalizer.Form.NFC).lowercase().replace(NOT_KEY, "")

        fun fromJson(json: String): AppNames {
            val o = JSONObject(json)
            val list = o.getJSONArray("apps")
            return AppNames(
                (0 until list.length()).map { i -> list.getJSONObject(i).let { AppAlias(it.getJSONArray("names").strings(), it.getJSONArray("packages").strings()) } },
                o.getJSONArray("notApps").strings(),
            )
        }

        private fun JSONArray.strings() = (0 until length()).map { getString(it) }
    }
}
