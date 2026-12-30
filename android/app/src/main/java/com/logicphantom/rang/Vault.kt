package com.logicphantom.rang

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface TextCipher {
    fun seal(plain: String): String
    fun open(sealed: String): String
}

/** 폰의 보안 저장소(Keystore) 열쇠로 잠근다. 열쇠는 폰 밖으로 나가지 않는다 */
object KeystoreCipher : TextCipher {
    private const val STORE = "AndroidKeyStore"
    private const val ALIAS = "rang-widget"
    private const val MODE = "AES/GCM/NoPadding"
    private const val IV = 12

    private fun secret(): SecretKey {
        val store = KeyStore.getInstance(STORE).apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).apply { init(spec) }.generateKey()
    }

    @Synchronized
    override fun seal(plain: String): String {
        val c = Cipher.getInstance(MODE).apply { init(Cipher.ENCRYPT_MODE, secret()) }
        return Base64.encodeToString(c.iv + c.doFinal(plain.toByteArray()), Base64.NO_WRAP)
    }

    @Synchronized
    override fun open(sealed: String): String {
        val raw = Base64.decode(sealed, Base64.NO_WRAP)
        val c = Cipher.getInstance(MODE).apply { init(Cipher.DECRYPT_MODE, secret(), GCMParameterSpec(128, raw, 0, IV)) }
        return String(c.doFinal(raw, IV, raw.size - IV))
    }
}

/** 로그인 정보와 마지막 답을 앱 전용 저장소에 잠가 둔다(백업에도 넣지 않는다) */
object Vault {
    internal var cipher: TextCipher = KeystoreCipher

    private fun prefs(context: Context) = context.getSharedPreferences("rang", Context.MODE_PRIVATE)

    fun put(context: Context, key: String, value: String?) {
        prefs(context).edit().apply { if (value == null) remove(key) else putString(key, cipher.seal(value)) }.apply()
    }

    /** 열지 못하면(열쇠가 바뀜 등) 없는 것으로 본다 */
    fun get(context: Context, key: String): String? {
        val sealed = prefs(context).getString(key, null) ?: return null
        return try {
            cipher.open(sealed)
        } catch (_: GeneralSecurityException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    /** 위젯(홈 화면)에 답을 보일지. 비밀이 아니라 그대로 둔다 */
    var Context.showAnswer: Boolean
        get() = prefs(this).getBoolean("showAnswer", true)
        set(v) = prefs(this).edit().putBoolean("showAnswer", v).apply()

    /** 말로 물으면 소리로도 답할지 */
    var Context.speakAnswer: Boolean
        get() = prefs(this).getBoolean("speakAnswer", true)
        set(v) = prefs(this).edit().putBoolean("speakAnswer", v).apply()
}
