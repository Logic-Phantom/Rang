package com.logicphantom.rang

import android.app.Activity
import android.os.Bundle

/**
 * 측면 버튼(디지털 비서)이나 "랭에게 말하기" 아이콘에서 온다. 바로 듣기만 시작한다.
 * 다른 앱도 부를 수 있으므로 밖에서 온 글은 보지 않는다.
 */
class TalkActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        startActivity(AskActivity.callOut(this))
        finish()
    }
}
