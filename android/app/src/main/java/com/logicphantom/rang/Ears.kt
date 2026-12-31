package com.logicphantom.rang

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/**
 * 폰의 음성 인식(한 마디). 메인 스레드에서만 쓴다.
 * 폰의 인식기는 잠깐만 쉬어도 끝난다 → 덜 끝난 말("오늘 7시에")이면 들은 말을 두고 이어 듣는다(Pause.kt, D-89).
 */
class Ears(private val context: Context, private val on: Events) {
    interface Events {
        fun hearing(text: String)
        fun level(rms: Float)

        /** 가능성이 높은 순서 */
        fun heard(candidates: List<String>)
        fun failed(message: String)

        /** 아무 말도 듣지 못했다 */
        fun nothingHeard()
    }

    private var recognizer: SpeechRecognizer? = null
    val listening get() = recognizer != null

    /** 앞에서 들은, 덜 끝난 말(가능성이 높은 순서) */
    private var carry = emptyList<String>()
    private var rounds = 0

    /** 사용자가 "다 말했어요"를 눌렀다 */
    private var finishing = false
    private val clock = Handler(Looper.getMainLooper())

    fun start() {
        stop()
        open()
    }

    private fun open() {
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            on.failed(context.getString(R.string.no_recognizer))
            return
        }
        recognizer = SpeechRecognizer.createSpeechRecognizer(context).apply {
            setRecognitionListener(Listener(this))
            startListening(
                Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ko-KR")
                    .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
                    // 받아 주는 인식기라면 쉬는 시간을 더 기다린다. 무시하는 폰도 있어서 아래에서 이어 듣는다
                    .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2200L)
                    .putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 2200L),
            )
        }
    }

    /** 지금까지 들은 말로 끝낸다 */
    fun finish() {
        finishing = true
        recognizer?.stopListening()
    }

    fun stop() {
        close()
        carry = emptyList()
        rounds = 0
        finishing = false
    }

    private fun close() {
        clock.removeCallbacksAndMessages(null)
        recognizer?.destroy()
        recognizer = null
    }

    /** 덜 끝난 말이면 이어 듣는다. 한없이 기다리지 않게 세 번까지 */
    private fun more(all: List<String>): Boolean {
        if (finishing || rounds >= 3 || Pause.state(all.first()) != Pause.Said.OPEN) return false
        close()
        carry = all
        rounds++
        open()
        if (recognizer == null) return true // 인식기가 사라졌다. 이유는 open 이 알렸다
        on.hearing(all.first()) // 다시 켠 뒤에 알려야 "듣는 중" 표시가 꺼지지 않는다
        // 더 말하지 않으면 들은 데까지 보낸다
        clock.postDelayed({ deliver(carry) }, Pause.MORE_MS)
        return true
    }

    private fun deliver(all: List<String>) {
        stop()
        on.heard(all)
    }

    private inner class Listener(private val mine: SpeechRecognizer) : RecognitionListener {
        private fun texts(b: Bundle?) =
            b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty().map { it.trim() }.filter { it.isNotEmpty() }

        /** 끝난 뒤 늦게 온 소식은 버린다 */
        private fun end(then: () -> Unit) {
            if (recognizer !== mine) return
            stop()
            then()
        }

        /** 앞에서 들은 말에 이어 붙인 후보들 */
        private fun joined(b: Bundle?) = texts(b).let { now -> carry.firstOrNull()?.let { a -> now.map { Pause.join(a, it) } } ?: now }

        override fun onPartialResults(partialResults: Bundle?) {
            if (recognizer !== mine) return
            joined(partialResults).firstOrNull()?.let {
                clock.removeCallbacksAndMessages(null) // 이어 말하기 시작했다
                on.hearing(it)
            }
        }

        override fun onRmsChanged(rmsdB: Float) {
            if (recognizer === mine) on.level(rmsdB)
        }

        override fun onResults(results: Bundle?) {
            if (recognizer !== mine) return
            val all = joined(results).ifEmpty { carry }
            if (all.isEmpty()) return end(on::nothingHeard)
            // 새로 들은 것이 없으면 더 기다리지 않는다
            if (all == carry || !more(all)) deliver(all)
        }

        override fun onError(error: Int) {
            if (recognizer !== mine) return
            // 이어 듣다가 끝난 것이면 앞에서 들은 말을 버리지 않는다
            if (carry.isNotEmpty()) return deliver(carry)
            end { failed(error) }
        }

        private fun failed(error: Int) {
            if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) return on.nothingHeard()
            on.failed(
                context.getString(
                    when (error) {
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> R.string.mic_blocked
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT, SpeechRecognizer.ERROR_SERVER -> R.string.voice_offline
                        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> R.string.no_korean
                        else -> R.string.voice_failed
                    },
                ),
            )
        }

        override fun onReadyForSpeech(params: Bundle?) = Unit
        override fun onBeginningOfSpeech() {
            if (recognizer === mine) clock.removeCallbacksAndMessages(null)
        }

        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEndOfSpeech() = Unit
        override fun onEvent(eventType: Int, params: Bundle?) = Unit
    }
}
