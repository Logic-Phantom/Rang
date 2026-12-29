package com.logicphantom.rang

import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import org.json.JSONException
import org.json.JSONObject

/** 설치된 앱 찾기·열기 */
object Apps {
    @Volatile
    private var names: AppNames? = null

    fun names(context: Context): AppNames = names ?: AppNames.fromJson(
        context.assets.open("appNames.json").bufferedReader().use { it.readText() },
    ).also { names = it }

    fun installed(context: Context): List<InstalledApp> {
        val pm = context.packageManager
        val launcher = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        return pm.queryIntentActivities(launcher, 0)
            .map { InstalledApp(it.loadLabel(pm).toString(), it.activityInfo.packageName, it.activityInfo.name) }
            .filter { it.pkg != context.packageName }
    }

    /** 말한 것(음성이면 후보 여러 개)에 맞는 앱 */
    fun resolve(context: Context, said: List<String>): OpenResult = names(context).resolveAny(said, installed(context), taught(context))

    fun find(context: Context, name: String): OpenResult = names(context).find(OpenRequest(name, explicit = true), installed(context), taught(context))

    // ---------------- 직접 골라 알려 준 이름 ----------------
    private const val TAUGHT = "taught"

    /** 말한 이름 → 앱. 폰 안에만 둔다 */
    fun taught(context: Context): Map<String, String> = try {
        Vault.get(context, TAUGHT)?.let { JSONObject(it) }?.let { o -> o.keys().asSequence().associateWith { o.getString(it) } }.orEmpty()
    } catch (_: JSONException) {
        emptyMap()
    }

    fun teach(context: Context, name: String, app: InstalledApp) =
        Vault.put(context, TAUGHT, JSONObject(taught(context) + (AppNames.key(name) to app.id)).toString())

    fun forgetTaught(context: Context) = Vault.put(context, TAUGHT, null)

    /** 앱을 연다. 그새 지워졌거나 막혀 있으면 false */
    fun launch(context: Context, app: InstalledApp): Boolean = start(
        context,
        Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setComponent(ComponentName(app.pkg, app.activity))
            .addFlags(Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED),
    )

    fun openStore(context: Context, name: String): Boolean =
        start(context, Intent(Intent.ACTION_VIEW, Uri.parse("market://search?q=${Uri.encode(name)}&c=apps")))

    fun openUrl(context: Context, url: String): Boolean = start(
        context,
        // 전화 링크는 번호만 채운다(걸기는 직접 누른다)
        Intent(if (url.startsWith("tel:")) Intent.ACTION_DIAL else Intent.ACTION_VIEW, Uri.parse(url)),
    )

    private fun start(context: Context, intent: Intent): Boolean = try {
        context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }
}
