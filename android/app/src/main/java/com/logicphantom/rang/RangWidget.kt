package com.logicphantom.rang

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import com.logicphantom.rang.Vault.showAnswer
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * 홈 화면 위젯. 안드로이드 위젯 안에는 글자를 치거나 말을 듣는 칸을 둘 수 없어,
 * 구글 검색 막대처럼 누르면 홈 화면 위에 묻는 창([AskActivity])이 뜬다. 답은 위젯에도 남는다.
 */
class RangWidget : AppWidgetProvider() {

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        manager.updateAppWidget(ids, views(context, Asker.load(context)))
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == CLEAR) Asker.clear(context)
    }

    companion object {
        private const val CLEAR = "com.logicphantom.rang.CLEAR"

        fun refresh(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, RangWidget::class.java))
            if (ids.isNotEmpty()) manager.updateAppWidget(ids, views(context, Asker.last))
        }

        /** 놓인 크기에 맞는 것을 홈 화면이 고른다: 한 줄 막대, 또는 막대 + 답 */
        internal fun views(context: Context, e: Exchange?) = RemoteViews(
            mapOf(
                SizeF(110f, 40f) to bar(context, e),
                SizeF(180f, 120f) to card(context, e),
            ),
        )

        internal fun bar(context: Context, e: Exchange?) = RemoteViews(context.packageName, R.layout.widget_bar).apply {
            fillPill(context, this, e, hasCard = false)
        }

        internal fun card(context: Context, e: Exchange?) = RemoteViews(context.packageName, R.layout.widget_card).apply {
            fillPill(context, this, e, hasCard = true)
            val shown = e != null && e.status != Status.UNLINKED
            setViewVisibility(R.id.exchange, if (shown) View.VISIBLE else View.GONE)
            setViewVisibility(R.id.empty, if (shown) View.GONE else View.VISIBLE)
            for ((id, text) in listOf(R.id.sample1 to R.string.sample_today, R.id.sample2 to R.string.sample_plan)) {
                val q = context.getString(text)
                setTextViewText(id, q)
                setOnClickPendingIntent(id, AskActivity.pending(context, AskActivity.ASK, q))
            }
            if (!shown) return@apply

            val hide = !context.showAnswer
            setTextViewText(R.id.question, if (hide) context.getString(R.string.hidden_question) else e.question)
            setTextViewText(R.id.time, timeOf(e.at))
            setOnClickPendingIntent(R.id.head, AskActivity.pending(context, AskActivity.SHOW))
            setOnClickPendingIntent(
                R.id.clear,
                PendingIntent.getBroadcast(context, 0, Intent(context, RangWidget::class.java).setAction(CLEAR), PendingIntent.FLAG_IMMUTABLE),
            )
            val lines = when {
                e.status == Status.WAITING -> listOf(context.getString(R.string.waiting))
                hide -> listOf(context.getString(R.string.hidden_answer))
                else -> answerLines(context, e)
            }
            // 긴 답은 위젯 안에서 밀어 본다. 누르면 전체 답이 묻는 창에 뜬다
            val items = RemoteViews.RemoteCollectionItems.Builder().setViewTypeCount(1).setHasStableIds(true)
            lines.forEachIndexed { i, line ->
                items.addItem(
                    i.toLong(),
                    RemoteViews(context.packageName, R.layout.widget_line).apply {
                        setTextViewText(R.id.line, line)
                        setOnClickFillInIntent(R.id.line, Intent())
                    },
                )
            }
            setRemoteAdapter(R.id.answer, items.build())
            setPendingIntentTemplate(R.id.answer, AskActivity.pending(context, AskActivity.SHOW, mutable = true))
        }

        internal fun answerLines(context: Context, e: Exchange): List<String> {
            val extra = when {
                e.approvals.any { it.open } -> context.getString(R.string.needs_approval)
                e.memory != null -> context.getString(R.string.needs_memory)
                else -> null
            }
            return (e.text.lines().map { it.trim() }.filter { it.isNotEmpty() } + listOfNotNull(extra))
                .take(MAX_LINES)
                .ifEmpty { listOf(context.getString(R.string.no_text)) }
        }

        private fun fillPill(context: Context, v: RemoteViews, e: Exchange?, hasCard: Boolean) {
            val waiting = e?.status == Status.WAITING
            val unread = e != null && !waiting && !e.seen && e.status != Status.UNLINKED
            // 답 칸이 없는 한 줄 막대에서는 막대가 소식을 알린다
            val news = !hasCard && (waiting || unread)
            v.setTextViewText(R.id.hint, context.getString(if (!news) R.string.hint else if (waiting) R.string.waiting else R.string.answer_ready))
            v.setViewVisibility(R.id.busy, if (waiting) View.VISIBLE else View.GONE)
            v.setOnClickPendingIntent(R.id.pill, AskActivity.pending(context, if (news) AskActivity.SHOW else AskActivity.TYPE))
            v.setOnClickPendingIntent(R.id.mic, AskActivity.pending(context, AskActivity.TALK))
        }

        private const val MAX_LINES = 60
        private val TIME = DateTimeFormatter.ofPattern("HH:mm")
        private val DAY = DateTimeFormatter.ofPattern("M월 d일 HH:mm", Locale.KOREAN)

        private fun timeOf(at: Long): String {
            val t = Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault())
            return t.format(if (t.toLocalDate() == LocalDate.now()) TIME else DAY)
        }
    }
}
