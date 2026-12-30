package com.logicphantom.rang

/**
 * 소리 내어 읽을 문장 만들기. 화면 글은 목록·괄호·출처가 많아 그대로 읽으면 듣기 어렵다.
 * 규칙은 웹의 src/voice/spoken.ts 와 같고, 두 쪽 시험이 tests/fixtures/spoken.ko.json 을 함께 쓴다.
 */
object Spoken {
    private const val MAX = 420
    private const val MORE = "나머지는 화면에 있어요."

    private const val CLOCK = """([01]?\d|2[0-3]):([0-5]\d)"""
    private const val BEFORE = "(?<![A-Za-z0-9_])"
    private const val AFTER = "(?![A-Za-z0-9_])"
    private val DATE = Regex("""(\d{1,2})/(\d{1,2})\s*\(([일월화수목금토])\)""")
    private val RANGE = Regex("""$BEFORE$CLOCK\s*[~–-]\s*$CLOCK$AFTER""")
    private val TIME = Regex("$BEFORE$CLOCK$AFTER")
    private val HOURS = Regex("""(\d시(?: \d+분)?)\s*[~–]\s*((?:오[전후] )?\d+시(?: \d+분)?)""")
    private const val MD = """(0?[1-9]|1[0-2])/(0?[1-9]|[12]\d|3[01])"""
    private val DAYS = Regex("$BEFORE$MD\\s*[~–]\\s*$MD$AFTER")
    private val UNTIL = Regex("(^|\\s)~\\s*$MD$AFTER")
    private val DAY_TIME = Regex("$BEFORE$MD$AFTER(?=\\s*오[전후] )")
    private val DAY_ZERO = Regex("""$BEFORE(0?[1-9]|1[0-2])/0([1-9])$AFTER""")
    private val MINUS = Regex("""(^|[^\d])-(\d+(?:\.\d+)?)\s*°C?""")
    private val DEGREE = Regex("""(\d)\s*°C?""")
    private val DEGREE_RANGE = Regex("""도\s*[~–]\s*(?=영하|\d)""")
    private val URL = Regex("""https?://\S+""")
    private val SOURCE = Regex("""\[\d+\]""")
    /** 그림 문자. 목소리가 이름("해", "우산")으로 읽는다 */
    private val PICTURES = Regex("""[\x{2300}-\x{23ff}\x{25a0}-\x{27bf}\x{fe0f}\x{1f000}-\x{1faff}]""")
    private val BULLET = Regex("""^\s*(?:—|-|·|\d+\.)\s*""")
    private val QUOTES = Regex("[“”\"]")
    private val DOT = Regex("""\s+·\s+""")
    private val HEADING = Regex("""^\[[^\]]+\]$""")
    private val SPACES = Regex("""\s+""")
    private val LAST_WORD = Regex("""\s\S*$""")

    private fun clock(h: String, m: String): String {
        val hour = h.toInt()
        return "${if (hour < 12) "오전" else "오후"} ${(hour % 12).let { if (it == 0) 12 else it }}시${if (m == "00") "" else " ${m.toInt()}분"}"
    }

    /** "12/28(월) 14:00~15:30" → "12월 28일 월요일 오후 2시부터 오후 3시 30분까지" */
    private fun dates(s: String) = s
        .replace(DATE) { val (m, d, w) = it.destructured; "${m}월 ${d}일 ${w}요일" }
        .replace(RANGE) { val (a, b, c, d) = it.destructured; "${clock(a, b)}부터 ${clock(c, d)}까지" }
        .replace(TIME) { val (h, m) = it.destructured; clock(h, m) }
        .replace(HOURS, "$1부터 $2까지")
        // 요일 없는 날짜. 분수("3/5단계")와 헷갈리지 않게 기간·마감이거나, 뒤에 시각이 오거나, 날이 0으로 시작할 때만
        .replace(DAYS) { val (a, b, c, d) = it.destructured; "${a.toInt()}월 ${b.toInt()}일부터 ${c.toInt()}월 ${d.toInt()}일까지" }
        .replace(UNTIL) { val (s, a, b) = it.destructured; "$s${a.toInt()}월 ${b.toInt()}일까지" }
        .replace(DAY_TIME) { val (a, b) = it.destructured; "${a.toInt()}월 ${b.toInt()}일" }
        .replace(DAY_ZERO) { val (a, b) = it.destructured; "${a.toInt()}월 ${b}일" }

    /** "-3°~4°" → "영하 3도에서 4도" */
    private fun degrees(s: String) = s
        .replace(MINUS) { "${it.groupValues[1]}영하 ${it.groupValues[2]}도" }
        .replace(DEGREE) { "${it.groupValues[1]}도" }
        .replace(DEGREE_RANGE, "도에서 ")

    /** 머리말([…])·글머리·주소·출처 번호를 걷고, 길면 앞부분만 읽고 나머지는 화면에 있다고 말한다 */
    fun text(full: String): String {
        val lines = degrees(dates(full)).split('\n')
            .map { it.replace(URL, "").replace(SOURCE, "").replace(PICTURES, "").replace(BULLET, "").replace(QUOTES, "").replace(DOT, ", ").trim() }
            .filter { it.isNotEmpty() && !HEADING.matches(it) && it != "없음" }
        var out = ""
        var used = 0
        for (l in lines) {
            val next = if (out.isEmpty()) l else "$out ${if (out.last() in ".?!요다") "" else ". "}$l"
            if (next.length > MAX && out.isNotEmpty()) break
            out = next.replace(SPACES, " ")
            used++
        }
        if (out.length > MAX) {
            val cut = out.take(MAX)
            val end = listOf(". ", "? ", "! ").maxOf { cut.lastIndexOf(it) }
            if (end > MAX / 3) return "${cut.take(end + 1)} $MORE"
            out = cut.replace(LAST_WORD, "") + "…"
        }
        return if (used < lines.size) "$out $MORE" else out
    }

    /** 답 하나를 읽을 글로. 승인할 것이 있으면 무엇을 승인하는지 읽어 준다 */
    fun answer(e: Exchange): String {
        val asks = e.approvals.filter { it.open }.map { "${it.title}: ${dates(it.what).replace(QUOTES, "").replace(DOT, ", ")}." }
        return when {
            asks.isNotEmpty() -> (asks + "화면에서 승인해 주세요.").joinToString(" ")
            e.memory != null -> "${text(e.text)} 기억할지 화면에서 정해 주세요.".trim()
            else -> text(e.text)
        }
    }
}
