package com.logicphantom.rang

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

/** 폰에 들어 있는 한국어 목소리로 읽는다(무료. 글은 폰의 읽기 엔진에만 넘긴다). 메인 스레드에서만 쓴다 */
class Mouth(private val context: Context, private val on: Events) {
    interface Events {
        /** 읽기 시작했거나 끝났다 */
        fun speakingChanged()
        fun cannotSpeak(message: String)
    }

    private val main = Handler(Looper.getMainLooper())
    private val audio = context.getSystemService(AudioManager::class.java)
    private val sound = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    // 듣던 음악은 잠깐 줄인다. 전화가 오면 멈춘다
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(sound)
        .setOnAudioFocusChangeListener { if (it == AudioManager.AUDIOFOCUS_LOSS || it == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) stop() }.build()

    private var voice: TextToSpeech? = null
    private var ready = false
    private var text: String? = null
    private var turn = 0
    val speaking get() = text != null

    fun say(what: String) {
        stop()
        if (what.isBlank()) return
        if (audio.getStreamVolume(AudioManager.STREAM_MUSIC) == 0) return on.cannotSpeak(context.getString(R.string.sound_off))
        text = what
        // 목소리는 처음 읽을 때 한 번만 깨운다. 준비되기 전에 멈췄거나 다른 것을 읽게 됐으면 그때의 글을 따른다
        if (voice == null) voice = TextToSpeech(context.applicationContext) { status -> main.post { prepared(status) } }
        else if (ready) speak()
        on.speakingChanged()
    }

    private fun prepared(status: Int) {
        val v = voice ?: return
        val korean = status == TextToSpeech.SUCCESS && v.setLanguage(Locale.KOREA) >= TextToSpeech.LANG_AVAILABLE
        if (!korean) {
            v.shutdown()
            voice = null
            if (speaking) fail(if (status == TextToSpeech.SUCCESS) R.string.no_korean_voice else R.string.no_voice)
            return
        }
        v.setAudioAttributes(sound)
        v.setOnUtteranceProgressListener(Listener())
        ready = true
        if (speaking) speak()
    }

    private fun speak() {
        audio.requestAudioFocus(focus)
        if (voice?.speak(text, TextToSpeech.QUEUE_FLUSH, null, (++turn).toString()) != TextToSpeech.SUCCESS) fail(R.string.no_voice)
    }

    private fun fail(message: Int) {
        done()
        on.cannotSpeak(context.getString(message))
    }

    private fun done() {
        text = null
        audio.abandonAudioFocusRequest(focus)
        on.speakingChanged()
    }

    fun stop() {
        if (!speaking) return
        turn++
        voice?.stop()
        done()
    }

    fun close() {
        stop()
        voice?.shutdown()
        voice = null
        ready = false
    }

    private inner class Listener : UtteranceProgressListener() {
        /** 멈춘 뒤 늦게 온 소식은 버린다 */
        private fun ifMine(id: String?, then: () -> Unit) = main.post { if (speaking && id == turn.toString()) then() }

        override fun onStart(id: String?) = Unit
        override fun onDone(id: String?) { ifMine(id, ::done) }
        @Deprecated("옛 신호")
        override fun onError(id: String?) { ifMine(id) { fail(R.string.no_voice) } }
        override fun onError(id: String?, code: Int) { ifMine(id) { fail(R.string.no_voice) } }
    }
}
