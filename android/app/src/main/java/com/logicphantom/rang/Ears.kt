package com.logicphantom.rang

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer

/** 폰의 음성 인식(한 마디). 메인 스레드에서만 쓴다 */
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

    fun start() {
        stop()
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
                    .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5),
            )
        }
    }

    /** 지금까지 들은 말로 끝낸다 */
    fun finish() = recognizer?.stopListening()

    fun stop() {
        recognizer?.destroy()
        recognizer = null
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

        override fun onPartialResults(partialResults: Bundle?) {
            if (recognizer === mine) texts(partialResults).firstOrNull()?.let(on::hearing)
        }

        override fun onRmsChanged(rmsdB: Float) {
            if (recognizer === mine) on.level(rmsdB)
        }

        override fun onResults(results: Bundle?) = end {
            val all = texts(results)
            if (all.isEmpty()) on.nothingHeard() else on.heard(all)
        }

        override fun onError(error: Int) = end {
            if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) return@end on.nothingHeard()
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
        override fun onBeginningOfSpeech() = Unit
        override fun onBufferReceived(buffer: ByteArray?) = Unit
        override fun onEndOfSpeech() = Unit
        override fun onEvent(eventType: Int, params: Bundle?) = Unit
    }
}
