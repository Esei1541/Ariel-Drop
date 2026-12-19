package com.arieldrop.app.core.dialogue

import com.arieldrop.app.core.contracts.DialogueEnginePort
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.LocalDateTime
import java.util.Locale
import kotlin.random.Random

internal object DialogueCalendar {
    // 2025~2035 음력 1월 1일(한국 시간 기준)의 양력 날짜
    private val seollalDates: Map<Int, LocalDate> = listOf(
        LocalDate.of(2025, 1, 29),
        LocalDate.of(2026, 2, 17),
        LocalDate.of(2027, 2, 7),
        LocalDate.of(2028, 1, 27),
        LocalDate.of(2029, 2, 13),
        LocalDate.of(2030, 2, 3),
        LocalDate.of(2031, 1, 23),
        LocalDate.of(2032, 2, 11),
        LocalDate.of(2033, 1, 31),
        LocalDate.of(2034, 2, 19),
        LocalDate.of(2035, 2, 8),
    ).associateBy { it.year }

    // 2025~2035 음력 8월 15일(한국 시간 기준)의 양력 날짜
    private val chuseokDates: Map<Int, LocalDate> = listOf(
        LocalDate.of(2025, 10, 6),
        LocalDate.of(2026, 9, 25),
        LocalDate.of(2027, 9, 15),
        LocalDate.of(2028, 10, 3),
        LocalDate.of(2029, 9, 22),
        LocalDate.of(2030, 9, 12),
        LocalDate.of(2031, 10, 1),
        LocalDate.of(2032, 9, 19),
        LocalDate.of(2033, 9, 8),
        LocalDate.of(2034, 9, 27),
        LocalDate.of(2035, 9, 16),
    ).associateBy { it.year }

    fun timeOfDay(hour: Int): DialogueCategory = when (hour) {
        in 4..6 -> DialogueCategory.DAWN
        in 7..11 -> DialogueCategory.MORNING
        in 12..17 -> DialogueCategory.AFTERNOON
        in 18..21 -> DialogueCategory.EVENING
        else -> DialogueCategory.NIGHT
    }

    fun weekday(day: DayOfWeek): DialogueCategory = when (day) {
        DayOfWeek.MONDAY -> DialogueCategory.MONDAY
        DayOfWeek.TUESDAY -> DialogueCategory.TUESDAY
        DayOfWeek.WEDNESDAY -> DialogueCategory.WEDNESDAY
        DayOfWeek.THURSDAY -> DialogueCategory.THURSDAY
        DayOfWeek.FRIDAY -> DialogueCategory.FRIDAY
        DayOfWeek.SATURDAY, DayOfWeek.SUNDAY -> DialogueCategory.WEEKEND
    }

    fun season(month: Int): DialogueCategory = when (month) {
        in 3..5 -> DialogueCategory.SPRING
        in 6..8 -> DialogueCategory.SUMMER
        in 9..11 -> DialogueCategory.AUTUMN
        else -> DialogueCategory.WINTER
    }

    fun holidays(date: LocalDate): Set<DialogueCategory> = buildSet {
        when (date.monthValue to date.dayOfMonth) {
            1 to 1 -> add(DialogueCategory.NEWYEAR)
            2 to 14 -> add(DialogueCategory.VALENTINE)
            3 to 14 -> add(DialogueCategory.WHITEDAY)
            4 to 1 -> add(DialogueCategory.APRILFOOLS)
            10 to 31 -> add(DialogueCategory.HALLOWEEN)
            11 to 11 -> add(DialogueCategory.PEPERO)
            12 to 24, 12 to 25 -> add(DialogueCategory.CHRISTMAS)
            12 to 30, 12 to 31 -> add(DialogueCategory.YEAREND)
        }
        if (isWithinOneDay(date, seollalDates[date.year])) add(DialogueCategory.SEOLLAL)
        if (isWithinOneDay(date, chuseokDates[date.year])) add(DialogueCategory.CHUSEOK)
    }

    fun dayKey(day: DayOfWeek): String = when (day) {
        DayOfWeek.MONDAY -> "mon"
        DayOfWeek.TUESDAY -> "tue"
        DayOfWeek.WEDNESDAY -> "wed"
        DayOfWeek.THURSDAY -> "thu"
        DayOfWeek.FRIDAY -> "fri"
        DayOfWeek.SATURDAY -> "sat"
        DayOfWeek.SUNDAY -> "sun"
    }

    fun matches(line: DialogueLine, now: LocalDateTime): Boolean {
        val allowedTimes = line.times
        if (!allowedTimes.isNullOrEmpty()) {
            val currentTime = timeOfDay(now.hour).name.lowercase(Locale.ROOT)
            if (currentTime !in allowedTimes) return false
        }
        val allowedDays = line.days
        if (!allowedDays.isNullOrEmpty()) {
            val currentDay = dayKey(now.dayOfWeek)
            if (currentDay !in allowedDays) return false
        }
        return true
    }

    fun regularCategories(now: LocalDateTime): List<DialogueCategory> = listOf(
        DialogueCategory.IDLE,
        timeOfDay(now.hour),
        weekday(now.dayOfWeek),
        season(now.monthValue),
    )

    private fun isWithinOneDay(date: LocalDate, center: LocalDate?): Boolean =
        center != null && date >= center.minusDays(1) && date <= center.plusDays(1)
}

class ArielDialogueEngine(
    private val pool: DialoguePoolDto,
    private val random: Random = Random.Default,
) : DialogueEnginePort {
    private val recent = ArrayDeque<String>(HISTORY_SIZE)
    private var lastExpr: ArielExpression? = null
    private var lastText: String? = null

    @Synchronized
    override fun nextTapLine(now: LocalDateTime): DialogueLine {
        val holidayLines = DialogueCalendar.holidays(now.toLocalDate())
            .flatMap { pool.linesFor(it) }
            .filter { DialogueCalendar.matches(it, now) }
            .distinctBy { it.text }
        val regularLines = DialogueCalendar.regularCategories(now)
            .flatMap { pool.linesFor(it) }
            .filter { DialogueCalendar.matches(it, now) }
            .distinctBy { it.text }
        return choose(preferred = holidayLines, regular = regularLines)
    }

    @Synchronized
    override fun actionLine(action: DialogueAction): DialogueLine =
        choose(preferred = emptyList(), regular = pool.actions.linesFor(action).distinctBy { it.text })

    private fun choose(preferred: List<DialogueLine>, regular: List<DialogueLine>): DialogueLine {
        val rawFreshPreferred = preferred.filter { it.text !in recent }
        val rawFreshRegular = regular.filter { it.text !in recent }

        val (freshPreferred, freshRegular) = if (lastExpr == ArielExpression.YANDERE) {
            val nonYanderePreferred = rawFreshPreferred.filter { it.expr != ArielExpression.YANDERE }
            val nonYandereRegular = rawFreshRegular.filter { it.expr != ArielExpression.YANDERE }
            if (
                nonYanderePreferred.isNotEmpty() ||
                nonYandereRegular.isNotEmpty() ||
                (preferred + regular).any { it.expr != ArielExpression.YANDERE }
            ) {
                nonYanderePreferred to nonYandereRegular
            } else {
                rawFreshPreferred to rawFreshRegular
            }
        } else {
            rawFreshPreferred to rawFreshRegular
        }

        val chosen = when {
            freshPreferred.isNotEmpty() && freshRegular.isNotEmpty() ->
                (if (random.nextDouble() < HOLIDAY_WEIGHT) freshPreferred else freshRegular).random(random)

            freshPreferred.isNotEmpty() -> freshPreferred.random(random)
            freshRegular.isNotEmpty() -> freshRegular.random(random)
            // 모든 후보가 최근 목록에 있으면 가장 오래전에 나온 대사부터 다시 허용한다.
            else -> {
                val all = preferred + regular
                val nonImmediate = if (all.size > 1 && lastText != null) {
                    all.filter { it.text != lastText }
                } else {
                    all
                }
                val filtered = applyExpressionFilter(nonImmediate)
                filtered.minByOrNull { recent.indexOf(it.text) }
                    ?: error("선택할 수 있는 대사가 없습니다")
            }
        }

        lastExpr = chosen.expr
        lastText = chosen.text
        recent.remove(chosen.text)
        recent.addLast(chosen.text)
        while (recent.size > HISTORY_SIZE) recent.removeFirst()
        return chosen
    }

    private fun applyExpressionFilter(lines: List<DialogueLine>): List<DialogueLine> {
        if (lastExpr == ArielExpression.YANDERE) {
            val nonYandere = lines.filter { it.expr != ArielExpression.YANDERE }
            if (nonYandere.isNotEmpty()) return nonYandere
        }
        return lines
    }

    private companion object {
        const val HISTORY_SIZE = 36
        const val HOLIDAY_WEIGHT = 0.5
    }
}
