package com.logicphantom.rang

import java.text.Normalizer

/**
 * 소리로 이름 맞추기. 한국에서 쓰는 앱도 화면 이름은 영어·숫자인 것이 많다.
 * "크림" = KREAM, "티맵" = TMAP, "씨지브이" = CGV, "이십구씨엠" = 29CM
 *
 * 한글은 자모를 소리 글자로 풀고(크림 → kxlim), 영어는 글자 묶음마다 한국어로 읽는 여러 소리([READ])를 두어
 * 가장 싸게 이어지는 길의 값을 구한다. 0 이면 같은 소리, 한 글자쯤 다르면 1.
 */
object Sounds {
    /** 말한 이름 하나. 영어·숫자가 섞이면 읽는 법이 여러 가지다 */
    class Spoken(text: String) {
        internal val written = Written(text)
        internal val ways: List<String> = readings(text)
        val length = ways.maxOfOrNull { it.length } ?: 0
        internal val hasForeign = written.parts.any { it is Part.Letter || it is Part.Said }
    }

    /** 화면에 적힌 이름 하나 */
    class Written(text: String) {
        internal val parts = mutableListOf<Part>()

        /** 낱말이 시작하는 자리(끝 포함) */
        internal val breaks = sortedSetOf(0)
        internal val ways: List<String> by lazy { readings(text) }

        init {
            val s = fold(text)
            var i = 0
            var before = Kind.OTHER
            while (i < s.length) {
                val c = s[i]
                val kind = kindOf(c)
                if (kind != before) breaks += parts.size
                when (kind) {
                    Kind.HANGUL -> {
                        syllable(c).forEach { t ->
                            // 플릭 = pxllik: 겹친 ㄹ은 하나로
                            if (!(t == 'l' && (parts.lastOrNull() as? Part.Sound)?.c == 'l')) parts += Part.Sound(t)
                        }
                        i++
                    }
                    Kind.LATIN -> {
                        // SmartThings, ChatGPT: 대문자에서 낱말이 바뀐다
                        val next = s.getOrNull(i + 1)
                        if (c.isUpperCase() && i > 0 && (s[i - 1].isLowerCase() || (s[i - 1].isUpperCase() && next?.isLowerCase() == true))) breaks += parts.size
                        val capitals = c.isUpperCase() && next?.isLowerCase() != true
                        parts += Part.Letter(c.lowercaseChar(), capitals)
                        i++
                    }
                    Kind.DIGIT -> {
                        val n = s.substring(i).takeWhile { kindOf(it) == Kind.DIGIT }
                        parts += Part.Said(numberWays(n), 1.5)
                        i += n.length
                    }
                    Kind.OTHER -> {
                        SIGNS[c]?.let { parts += Part.Said(it, 0.0) }
                        i++
                    }
                }
                before = kind
            }
            breaks += parts.size
        }
    }

    internal sealed interface Part {
        data class Sound(val c: Char) : Part
        data class Letter(val c: Char, val capital: Boolean) : Part
        data class Said(val ways: List<String>, val skip: Double) : Part
    }

    /** [whole] 이름 전체, [start] 이름의 앞 낱말들, [part] 중간·끝 낱말들, [head] 낱말 중간까지(넷플 = NetFl…)와 맞을 때의 값 */
    data class Fit(val whole: Double, val start: Double, val part: Double, val head: Double)

    fun fit(said: Spoken, name: Written): Fit {
        var whole = Double.MAX_VALUE
        var start = Double.MAX_VALUE
        var part = Double.MAX_VALUE
        var head = Double.MAX_VALUE
        for (way in said.ways) {
            for (from in name.breaks) {
                if (from == name.parts.size) continue
                val ends = walk(name, from, way)
                if (from == 0) head = minOf(head, ends.min())
                for (to in name.breaks) {
                    if (to <= from) continue
                    val v = ends[to]
                    if (from == 0 && to == name.parts.size) whole = minOf(whole, v)
                    if (from == 0) start = minOf(start, v) else part = minOf(part, v)
                }
            }
        }
        // "coupang" 이라고 받아 적었는데 화면 이름이 "쿠팡"인 경우
        if (said.hasForeign) for (way in name.ways) whole = minOf(whole, walk(said.written, 0, way).last())
        return Fit(whole, minOf(start, whole), part, head)
    }

    /** parts[from] 부터 읽어 way 를 다 말했을 때의 값(끝나는 자리마다) */
    private fun walk(name: Written, from: Int, way: String): DoubleArray {
        val parts = name.parts
        val breaks = name.breaks
        val n = way.length
        val cost = Array(parts.size + 1) { DoubleArray(n + 1) { Double.MAX_VALUE } }
        cost[from][0] = 0.0
        fun reach(i: Int, j: Int, v: Double) {
            if (v < cost[i][j]) cost[i][j] = v
        }

        // loose: 글자 이름·숫자처럼 한글로 적어 둔 소리는 조금 달라도(시/씨) 맞는 것으로 본다. 영어 읽기([READ])는 그대로 맞아야 한다
        fun read(i: Int, j: Int, sound: String, v: Double, loose: Boolean) {
            if (j + sound.length > n) return
            var sum = v
            for (k in sound.indices) {
                val d = differ(sound[k], way[j + k])
                if (d > if (loose) 0.3 else 0.0) return
                sum += d
            }
            reach(i, j + sound.length, sum)
        }
        for (i in from..parts.size) {
            for (j in 0..n) {
                val c = cost[i][j]
                if (c > LIMIT) continue
                if (j < n) reach(i, j + 1, c + alone(way[j]))
                if (i == parts.size) continue
                when (val p = parts[i]) {
                    is Part.Sound -> {
                        reach(i + 1, j, c + alone(p.c))
                        if (j < n) reach(i + 1, j + 1, c + differ(p.c, way[j]))
                    }
                    is Part.Said -> {
                        reach(i + 1, j, c + p.skip)
                        p.ways.forEach { read(i + 1, j, it, c, loose = true) }
                    }
                    is Part.Letter -> {
                        reach(i + 1, j, c + 1)
                        if (j < n) reach(i + 1, j + 1, c + 1)
                        LETTER[p.c]?.forEach { read(i + 1, j, it, c + if (p.capital) 0.05 else 0.15, loose = true) }
                        val prev = (parts.getOrNull(i - 1) as? Part.Letter)?.c
                        if (i > from && prev == p.c && p.c !in VOWELS) reach(i + 1, j, c) // tt, ll
                        var chunk = ""
                        for (len in 1..LONGEST) {
                            val l = parts.getOrNull(i + len - 1) as? Part.Letter ?: break
                            chunk += l.c
                            val next = (parts.getOrNull(i + len) as? Part.Letter)?.c
                            READ[chunk]?.forEach { (sound, extra) ->
                                // 소리 안 나는 e 는 낱말 끝이나 자음 앞에서만, c·g 는 e·i·y 앞에서만 ㅅ·ㅈ
                                if (sound.isEmpty() && l.c in VOWELS && (next in VOWELS || i in breaks)) return@forEach
                                if ((chunk == "c" && sound in SOFT || chunk == "g" && sound == "j") && next !in "eiy") return@forEach
                                // s 는 무성음 뒤에서 ㅈ 이 되지 않는다(Etsy 는 엣지가 아니다)
                                if (chunk == "s" && sound == "j" && prev in "tkpcf") return@forEach
                                read(i + len, j, sound, c + extra, loose = false)
                            }
                        }
                    }
                }
            }
        }
        return DoubleArray(parts.size + 1) { cost[it][n] }
    }

    /** 한쪽에만 있는 소리. ㅡ 는 영어를 옮길 때 끼워 넣는 소리라 거의 없는 셈 친다 */
    private fun alone(c: Char) = when (c) {
        'x' -> 0.03
        'y', 'w', 'T' -> 0.4 // 이츠 = 잇츠
        else -> 1.0
    }

    private fun differ(a: Char, b: Char): Double {
        if (a == b) return 0.0
        for ((group, v) in ALIKE) if (a in group && b in group) return v
        return if (a in SOUND_VOWELS != b in SOUND_VOWELS) 1.8 else 1.0
    }

    // ---------------- 글자 → 소리 ----------------
    /** 한글은 한 글자로 모으고, 로마자의 점·꼬리는 뗀다(Pokémon → Pokemon) */
    private fun fold(text: String) = Normalizer.normalize(text, Normalizer.Form.NFC)
        .map { if (it in '가'..'힣') it else Normalizer.normalize(it.toString(), Normalizer.Form.NFD).first() }.joinToString("")

    private enum class Kind { HANGUL, LATIN, DIGIT, OTHER }

    private fun kindOf(c: Char) = when {
        c in '가'..'힣' -> Kind.HANGUL
        c in 'a'..'z' || c in 'A'..'Z' -> Kind.LATIN
        c in '0'..'9' -> Kind.DIGIT
        else -> Kind.OTHER
    }

    private val ONSET = listOf("g", "G", "n", "d", "D", "l", "m", "b", "B", "s", "S", "", "j", "J", "c", "k", "t", "p", "h")
    private val NUCLEUS = listOf("a", "e", "ya", "ye", "v", "e", "yv", "ye", "o", "wa", "we", "we", "yo", "u", "wv", "we", "wi", "yu", "x", "xi", "i")
    private val CODA = listOf(
        "", "K", "K", "K", "n", "n", "n", "T", "l", "K", "m", "l", "l", "l", "P", "l", "m", "P", "P", "T", "T", "N", "T", "T", "K", "T", "P", "T",
    )

    private fun syllable(c: Char): String {
        val n = c - '가'
        return ONSET[n / 588] + NUCLEUS[n % 588 / 28] + CODA[n % 28]
    }

    private fun hangul(s: String) = s.map(::syllable).joinToString("").replace("ll", "l")

    /** 소리로 옮기는 법들(영어는 가장 흔한 읽기와 글자 이름, 숫자는 십일·일일) */
    private fun readings(text: String): List<String> {
        var out = listOf("")
        val s = fold(text)
        var i = 0
        while (i < s.length) {
            val kind = kindOf(s[i])
            val run = s.substring(i).takeWhile { kindOf(it) == kind }
            val ways = when (kind) {
                Kind.HANGUL -> listOf(hangul(run))
                Kind.DIGIT -> numberWays(run)
                Kind.LATIN -> listOfNotNull(
                    if (run.length > 1) plain(run.lowercase()) else null,
                    if (run.length <= 4) run.lowercase().map { LETTER.getValue(it).first() }.joinToString("") else null,
                )
                Kind.OTHER -> listOf(run.map { SIGNS[it]?.first().orEmpty() }.joinToString(""))
            }
            out = out.flatMap { a -> ways.map { a + it } }.take(6)
            i += run.length
        }
        return out.map { it.replace("ll", "l") }.filter { it.isNotEmpty() }.distinct()
    }

    /** 영어를 가장 흔한 소리 하나로 */
    private fun plain(word: String): String {
        val out = StringBuilder()
        var i = 0
        while (i < word.length) {
            if (i > 0 && word[i] == word[i - 1] && word[i] !in VOWELS || i == word.length - 1 && word[i] == 'e' && i > 1) {
                i++
                continue
            }
            val len = (LONGEST downTo 1).firstOrNull { i + it <= word.length && word.substring(i, i + it) in READ } ?: 1
            out.append(READ[word.substring(i, i + len)]?.first()?.first.orEmpty())
            i += len
        }
        return out.toString()
    }

    private val DIGITS = listOf("공", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구")
    private val ENGLISH_DIGITS = listOf("제로", "원", "투", "쓰리", "포", "파이브", "식스", "세븐", "에잇", "나인")

    private fun numberWays(n: String): List<String> {
        val each = n.map { DIGITS[it - '0'] }.joinToString("")
        val asOne = n.toIntOrNull()?.takeIf { it in 10..9999 }?.let { v ->
            listOf(1000 to "천", 100 to "백", 10 to "십", 1 to "").joinToString("") { (unit, name) ->
                val d = v / unit % 10
                if (d == 0) "" else (if (d == 1 && unit > 1) "" else DIGITS[d]) + name
            }
        }
        val english = if (n.length == 1) ENGLISH_DIGITS[n[0] - '0'] else null
        return listOfNotNull(asOne, each, english).map(::hangul)
    }

    private val SIGNS = mapOf(
        '+' to listOf(hangul("플러스")),
        '&' to listOf(hangul("앤")),
        '.' to listOf("", hangul("닷"), hangul("쩜")),
    )

    private const val LIMIT = 6.0
    private val SOFT = setOf("s", "S")
    private const val VOWELS = "aeiouy"
    private const val SOUND_VOWELS = "aeiouvxyw"

    private operator fun String.contains(c: Char?) = c != null && indexOf(c) >= 0

    /** 듣는 쪽이 자주 헷갈리는 소리. 앞의 것이 먼저다 */
    private val ALIKE = listOf(
        "gK" to 0.05, "kK" to 0.05, "tT" to 0.05, "sT" to 0.1, "dT" to 0.1, "pP" to 0.05, "bP" to 0.05, "jT" to 0.2, "cT" to 0.2,
        "gGkK" to 0.3, "dDtT" to 0.3, "bBpP" to 0.3, "sS" to 0.15, "jJc" to 0.3,
        "ov" to 0.5, "av" to 0.6, "ux" to 0.4, "ou" to 0.6, "vx" to 0.5, "ix" to 0.6, "ei" to 0.8, "nNm" to 0.5, "yw" to 0.6,
    )

    /** 글자 이름(약자를 읽는 법) */
    private val LETTER: Map<Char, List<String>> = mapOf(
        'a' to "에이", 'b' to "비", 'c' to "씨", 'd' to "디", 'e' to "이", 'f' to "에프", 'g' to "지", 'h' to "에이치", 'i' to "아이", 'j' to "제이",
        'k' to "케이", 'l' to "엘", 'm' to "엠", 'n' to "엔", 'o' to "오", 'p' to "피", 'q' to "큐", 'r' to "알", 's' to "에스", 't' to "티",
        'u' to "유", 'v' to "브이|비", 'w' to "더블유", 'x' to "엑스", 'y' to "와이", 'z' to "제트",
    ).mapValues { it.value.split('|').map(::hangul) }

    /**
     * 영어 글자 묶음을 한국어로 읽는 소리. 앞에 적은 것이 흔한 것이고, / 뒤는 드물다. - 는 소리 없음.
     * v=ㅓ x=ㅡ, 큰 글자 K·T·P·N 은 받침(ㄱ·ㅅ·ㅂ·ㅇ), G·S 는 된소리
     */
    private val READ: Map<String, List<Pair<String, Double>>> = """
        a a e ei v / o ya i
        aa a
        ai ei ai e i
        ay ei ai i
        au o a au
        aw o
        ae e i
        air ev e
        are ev al
        ar a v al o
        age iji ij eiji
        b b P
        mb m
        c k K s S / c g
        cc k Ks
        ch c ci k K s
        ck k K
        d d T / t
        dge ji Tji j
        e e i - v / x ei a
        ea i e v ie ia
        ee i
        ei ai ei i
        ey i ei
        eu yu u x
        eo io v
        ew yu u
        er v vl
        ear iv v
        f p h / b
        g g K j / ji
        ge ji j
        gh - p g
        gn n
        h h / -
        i i ai v / x e
        ie i ai
        igh ai
        ir v
        ire aiv
        io io ai aio
        j j y
        k k K / g G
        kn n
        l l
        m m
        n n N
        ng N Ng
        o o a v ou / u wv ya
        oa o
        oe o we u
        oo u o wu
        oi oi wa
        oy oi
        ou au u v o
        ow o ou au
        or o ov v ol
        ore ov
        our awv av uv ov
        one wvn on
        p p P / b
        ph p
        q k ku
        qu ku kw k
        que k K
        r l - / v
        re le li v
        s s S j / - c T
        shion svn syvn
        ssion svn syvn
        sh s si swi c
        sch s sxk
        t t T d / s c D
        tch c ci Tci Tc
        th s S d t T TS
        tion svn syvn cvn
        sion jvn svn syvn
        ture cv cyv
        tz c Tc
        ts c s Tc
        u v u yu a / x i -
        ue u yu
        ui i u wi xi
        ur v
        ure yv uv
        v b P
        w w u / o
        iew yu
        mc meK mK
        wa wa wo wv o
        wo wv u wo
        wh w h
        wr l
        x Ks gs j / s
        y i ai y / -
        z j c T / s
    """.trimIndent().lines().associate { line ->
        val w = line.split(' ')
        val rare = w.indexOf("/").let { if (it < 0) w.size else it }
        w[0] to w.withIndex().filter { it.index > 0 && it.value != "/" }.map { (i, s) ->
            (if (s == "-") "" else s) to if (i == 1) 0.0 else if (i < rare) 0.04 else 0.2
        }
    }
    private val LONGEST = READ.keys.maxOf { it.length }
}
