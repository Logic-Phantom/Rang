package com.logicphantom.rang

import android.app.Activity
import android.os.Bundle

/** rangwidget://open?app=배달의민족 — 랭 웹 화면의 버튼에서 온다. 화면 없이 앱만 연다 */
class OpenAppActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val name = intent?.data?.getQueryParameter("app")?.trim()?.take(30).orEmpty()
        if (name.isNotEmpty()) {
            when (val r = Apps.names(this).find(OpenRequest(name, explicit = true), Apps.installed(this))) {
                is OpenResult.Launch -> if (!Apps.launch(this, r.app)) startActivity(AskActivity.openApp(this, name))
                else -> startActivity(AskActivity.openApp(this, name))
            }
        }
        finish()
    }
}
