package com.logicphantom.rang

/**
 * 말이 덜 끝났나(D-89). 잠깐 쉰 것을 끝으로 보지 않게, 들은 말의 끝을 본다.
 * 웹(src/voice/pause.ts)과 같은 규칙이고 두 쪽 시험이 tests/fixtures/pause.ko.json 을 함께 쓴다.
 */
object Pause {
    enum class Said { DONE, MAYBE, OPEN }

    /** 덜 끝난 말 뒤에 더 기다리는 시간 */
    const val MORE_MS = 3500L

    private const val HOUR = """(?:\d{1,2}|한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|열한|열두)"""
    private val DONE = Regex(
        """(?:[?？!]|줘요?|주세요|줄래요?|줄까요?|해봐요?|봐요?|추가해|등록해|취소해|삭제해|예약해|정리해|검색해|실행해|설명해|시작해|열어|켜|꺼|틀어|멈춰|그만|됐어|할래|하자|승인|거절|취소|뭐야|뭐지|뭐해|언제야|어디야|누구야|얼마야|어때요?|있어요?|없어요?|있나요?|없나요?|인가요|할까요?|될까요?|돼요?|습니까|합니다|입니다|이에요|예요|고마워요?|안녕|(?:대화|얘기|이야기)\s*끝|여기까지)[\s.!~?？]*$""",
    )
    private val OPEN = Regex(
        """(?:(?:^|\s)(?:그|저|어|음|아|이|그게|저기|그러니까|그리고|그래서|근데|그런데|또|하고|이번|다음|지난|오늘|내일|모레|글피|어제|오전|오후|새벽|아침|점심|저녁|밤|[일월화수목금토]요일|이번\s*주|다음\s*주|이번\s*달|다음\s*달)|$HOUR\s*(?:월|일|시|분)(?:\s*반)?|[가-힣\d](?:에|에서|에게|한테|까지|부터|으로|을|를|은|는|이랑|랑|하고|이고|인데|는데|은데|니까|해서|아서|어서|되어|려고|려면|으면|하면|되면|면서|거든|라고|다고)),?[\s.~]*$""",
    )
    private val ONLY_TIME = Regex("""^(?:(?:새벽|아침|오전|오후|낮|저녁|밤)\s*)?$HOUR\s*시(?:\s*(?:반|\d{1,2}\s*분))?(?:에)?[\s.~]*$""")

    fun state(text: String): Said {
        val t = text.trim()
        return when {
            DONE.containsMatchIn(t) -> Said.DONE
            OPEN.containsMatchIn(t) && !ONLY_TIME.containsMatchIn(t) -> Said.OPEN
            else -> Said.MAYBE
        }
    }

    /** 앞에 들은 말에 뒤에 들은 말을 잇는다. 인식기가 앞말을 다시 담아 보내기도 한다 */
    fun join(before: String, more: String): String {
        val a = before.trim()
        val b = more.trim()
        return if (a.isEmpty() || b.startsWith(a)) b else if (b.isEmpty()) a else "$a $b"
    }
}
