package com.arieldrop.app.core.dialogue

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.arieldrop.app.core.model.ArielExpression
import com.arieldrop.app.core.model.DialogueAction
import com.arieldrop.app.core.model.DialogueLine
import kotlinx.serialization.SerializationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.LocalDate
import java.time.LocalDateTime
import kotlin.random.Random

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class DialogueEngineTest {
    private lateinit var pool: DialoguePoolDto

    private val ordinaryNow: LocalDateTime = LocalDateTime.of(2026, 6, 17, 14, 30)

    @Before
    fun setUp() {
        pool = AssetDialogueRepository(ApplicationProvider.getApplicationContext<Application>()).load()
    }

    @Test
    fun realAssetParsesAllLines() {
        val lines = pool.allLines()
        assertEquals(1160, lines.size)
        assertTrue(lines.all { it.text.isNotBlank() })
        assertTrue(DialogueCategory.entries.all { pool.linesFor(it).isNotEmpty() })
        assertTrue(DialogueAction.entries.all { pool.actions.linesFor(it).isNotEmpty() })
    }

    @Test
    fun allSixExpressionsArePresent() {
        assertEquals(ArielExpression.entries.toSet(), pool.allLines().map { it.expr }.toSet())
        assertEquals(6, ArielExpression.entries.size)
    }

    @Test
    fun unknownTopLevelKeyIsRejected() {
        assertThrows(SerializationException::class.java) {
            AssetDialogueRepository.parse("""{"unexpected": []}""")
        }
    }

    @Test
    fun thirtySixConsecutiveTapsNeverRepeat() {
        val engine = ArielDialogueEngine(pool, Random(7))
        val texts = List(36) { engine.nextTapLine(ordinaryNow).text }
        assertEquals(36, texts.toSet().size)
    }

    @Test
    fun noLineRepeatsWithinThePrevious36Taps() {
        val engine = ArielDialogueEngine(pool, Random(42))
        val texts = List(1_000) { engine.nextTapLine(ordinaryNow).text }
        for (index in texts.indices) {
            val previous = texts.subList(maxOf(0, index - 36), index)
            assertFalse("repeated at $index: ${texts[index]}", texts[index] in previous)
        }
    }

    @Test
    fun tapLinesComeOnlyFromActiveCategories() {
        val allowed = listOf(
            DialogueCategory.IDLE,
            DialogueCategory.AFTERNOON,
            DialogueCategory.WEDNESDAY,
            DialogueCategory.SUMMER,
        ).flatMap { pool.linesFor(it) }.filter { DialogueCalendar.matches(it, ordinaryNow) }.toSet()
        val engine = ArielDialogueEngine(pool, Random(3))
        repeat(1_000) { assertTrue(engine.nextTapLine(ordinaryNow) in allowed) }
    }

    @Test
    fun timeAndDayConditionsExcludeMismatchedLines() {
        // Friday 11:00 in winter must not surface afternoon/evening/night weekday or night winter lines.
        val fridayMorning = LocalDateTime.of(2026, 12, 18, 11, 0)
        val morningEngine = ArielDialogueEngine(pool, Random(21))
        val morningTexts = List(600) { morningEngine.nextTapLine(fridayMorning).text }.toSet()
        assertFalse("금요일 오후쯤 되면 다들 표정이 조금씩 풀어지죠." in morningTexts)
        assertFalse("금요일 저녁 공기는 왠지 조금 더 가볍고 느긋해요." in morningTexts)
        assertFalse("창문에 성에가 낀 걸 보니 오늘 밤은 꽤 추운 모양이에요." in morningTexts)
        assertFalse("오후가 얼마 안 지난 것 같은데 벌써 밖이 깜깜해졌어요." in morningTexts)

        // Saturday morning must not surface Sunday lines or Saturday evening lines.
        val saturdayMorning = LocalDateTime.of(2026, 12, 19, 9, 30)
        val satEngine = ArielDialogueEngine(pool, Random(22))
        val satTexts = List(600) { satEngine.nextTapLine(saturdayMorning).text }.toSet()
        assertFalse("일요일 저녁쯤 되면 괜히 마음이 조금 복잡해지죠. 아직 월요일은 아닌데요." in satTexts)
        assertFalse("일요일 오후가 되면 벌써 내일 걱정을 시작하는 사람들이 많더라고요. 당신도 그런가요?" in satTexts)
        assertFalse("토요일 저녁은 일주일 중에서 제일 느긋한 시간 같아요." in satTexts)

        // Idle pool must not contain recent delete/upload assumptions.
        val idleTexts = pool.idle.map { it.text }.toSet()
        assertFalse("방금 지운 거, 설마 필요한 거였나요? 난 몰라요." in idleTexts)
        assertFalse("헉, 방금 지우려던 거 중요한 파일 아니었나요?" in idleTexts)
        assertFalse("방금 보낸 거, 아까 올렸던 거랑 똑같은 거 아닌가요?" in idleTexts)
    }

    @Test
    fun holidayLinesAreWeightedButRegularLinesRemainAvailable() {
        val christmasNow = LocalDateTime.of(2026, 12, 25, 14, 0)
        val holidayTexts = pool.christmas.map { it.text }.toSet()
        val idleTexts = pool.idle.map { it.text }.toSet()
        var holidayHits = 0
        var idleHits = 0
        repeat(400) { seed ->
            val text = ArielDialogueEngine(pool, Random(seed)).nextTapLine(christmasNow).text
            if (text in holidayTexts) holidayHits++
            if (text in idleTexts) idleHits++
        }
        assertTrue("holiday hits: $holidayHits", holidayHits in 140..260)
        assertTrue("idle hits: $idleHits", idleHits > 0)
    }

    @Test
    fun holidayPoolExhaustionKeepsNonRepetition() {
        val engine = ArielDialogueEngine(pool, Random(11))
        val now = LocalDateTime.of(2026, 12, 25, 9, 0)
        val texts = List(500) { engine.nextTapLine(now).text }
        for (index in texts.indices) {
            assertFalse(texts[index] in texts.subList(maxOf(0, index - 36), index))
        }
    }

    @Test
    fun timeOfDayBoundaries() {
        val expected = mapOf(
            0 to DialogueCategory.NIGHT, 3 to DialogueCategory.NIGHT,
            4 to DialogueCategory.DAWN, 6 to DialogueCategory.DAWN,
            7 to DialogueCategory.MORNING, 11 to DialogueCategory.MORNING,
            12 to DialogueCategory.AFTERNOON, 17 to DialogueCategory.AFTERNOON,
            18 to DialogueCategory.EVENING, 21 to DialogueCategory.EVENING,
            22 to DialogueCategory.NIGHT, 23 to DialogueCategory.NIGHT,
        )
        expected.forEach { (hour, category) -> assertEquals(category, DialogueCalendar.timeOfDay(hour)) }
    }

    @Test
    fun weekdayMapping() {
        val monday = LocalDate.of(2026, 6, 15)
        val expected = listOf(
            DialogueCategory.MONDAY,
            DialogueCategory.TUESDAY,
            DialogueCategory.WEDNESDAY,
            DialogueCategory.THURSDAY,
            DialogueCategory.FRIDAY,
            DialogueCategory.WEEKEND,
            DialogueCategory.WEEKEND,
        )
        expected.forEachIndexed { offset, category ->
            assertEquals(category, DialogueCalendar.weekday(monday.plusDays(offset.toLong()).dayOfWeek))
        }
    }

    @Test
    fun seasonBoundaries() {
        val expected = listOf(
            DialogueCategory.WINTER, DialogueCategory.WINTER,
            DialogueCategory.SPRING, DialogueCategory.SPRING, DialogueCategory.SPRING,
            DialogueCategory.SUMMER, DialogueCategory.SUMMER, DialogueCategory.SUMMER,
            DialogueCategory.AUTUMN, DialogueCategory.AUTUMN, DialogueCategory.AUTUMN,
            DialogueCategory.WINTER,
        )
        expected.forEachIndexed { index, category ->
            assertEquals(category, DialogueCalendar.season(index + 1))
        }
    }

    @Test
    fun solarHolidays() {
        assertHolidays(2026, 1, 1, DialogueCategory.NEWYEAR)
        assertHolidays(2026, 2, 14, DialogueCategory.VALENTINE)
        assertHolidays(2026, 3, 14, DialogueCategory.WHITEDAY)
        assertHolidays(2026, 4, 1, DialogueCategory.APRILFOOLS)
        assertHolidays(2026, 10, 31, DialogueCategory.HALLOWEEN)
        assertHolidays(2026, 11, 11, DialogueCategory.PEPERO)
        assertHolidays(2026, 12, 24, DialogueCategory.CHRISTMAS)
        assertHolidays(2026, 12, 25, DialogueCategory.CHRISTMAS)
        assertHolidays(2026, 12, 30, DialogueCategory.YEAREND)
        assertHolidays(2026, 12, 31, DialogueCategory.YEAREND)
        assertHolidays(2026, 12, 23)
        assertHolidays(2026, 12, 26)
        assertHolidays(2026, 12, 29)
        assertHolidays(2026, 1, 2)
    }

    @Test
    fun seollalCoversThreeDaysEveryYear() {
        val dates = listOf(
            "2025-01-29", "2026-02-17", "2027-02-07", "2028-01-27", "2029-02-13", "2030-02-03",
            "2031-01-23", "2032-02-11", "2033-01-31", "2034-02-19", "2035-02-08",
        ).map(LocalDate::parse)
        for (date in dates) {
            for (offset in -1L..1L) {
                assertTrue(
                    "$date $offset",
                    DialogueCategory.SEOLLAL in DialogueCalendar.holidays(date.plusDays(offset)),
                )
            }
            assertFalse(DialogueCategory.SEOLLAL in DialogueCalendar.holidays(date.minusDays(2)))
            assertFalse(DialogueCategory.SEOLLAL in DialogueCalendar.holidays(date.plusDays(2)))
        }
    }

    @Test
    fun chuseokCoversThreeDaysEveryYear() {
        val dates = listOf(
            "2025-10-06", "2026-09-25", "2027-09-15", "2028-10-03", "2029-09-22", "2030-09-12",
            "2031-10-01", "2032-09-19", "2033-09-08", "2034-09-27", "2035-09-16",
        ).map(LocalDate::parse)
        for (date in dates) {
            for (offset in -1L..1L) {
                assertTrue(
                    "$date $offset",
                    DialogueCategory.CHUSEOK in DialogueCalendar.holidays(date.plusDays(offset)),
                )
            }
            assertFalse(DialogueCategory.CHUSEOK in DialogueCalendar.holidays(date.minusDays(2)))
            assertFalse(DialogueCategory.CHUSEOK in DialogueCalendar.holidays(date.plusDays(2)))
        }
    }

    @Test
    fun overlappingLunarAndSolarHolidays() {
        assertHolidays(2029, 2, 14, DialogueCategory.VALENTINE, DialogueCategory.SEOLLAL)
    }

    @Test
    fun yearsOutsideTheTableHaveNoLunarHolidays() {
        assertHolidays(2024, 2, 10)
        assertHolidays(2036, 1, 28)
        assertHolidays(2036, 10, 4)
    }

    @Test
    fun everyActionReturnsALineFromItsOwnList() {
        assertEquals(17, DialogueAction.entries.size)
        val engine = ArielDialogueEngine(pool, Random(5))
        for (action in DialogueAction.entries) {
            assertTrue(action.name, engine.actionLine(action) in pool.actions.linesFor(action))
        }
    }

    @Test
    fun enteringDeleteModeAlwaysWarnsThatDeletionIsFinal() {
        val expected = DialogueLine(ArielExpression.DEFAULT, "비울 묶음을 골라요. 지우면 내가 다시 못 살려 내요.")
        val engine = ArielDialogueEngine(pool, Random(5))
        repeat(3) { assertEquals(expected, engine.actionLine(DialogueAction.ENTER_DELETE_MODE)) }
    }

    @Test
    fun noActionIsMappedToRevokeDeviceLines() {
        for (action in DialogueAction.entries) {
            assertFalse(action.name, pool.actions.linesFor(action) === pool.actions.revokeDevice)
            assertFalse(action.name, pool.actions.linesFor(action) == pool.actions.revokeDevice)
        }
    }

    @Test
    fun actionLinesAvoidRecentHistory() {
        val engine = ArielDialogueEngine(pool, Random(9))
        val size = pool.actions.enterUpload.distinctBy { it.text }.size
        val texts = List(size) { engine.actionLine(DialogueAction.ENTER_UPLOAD).text }
        assertEquals(size, texts.toSet().size)
    }

    @Test
    fun exhaustedCandidatesAreReusedOldestFirst() {
        val lines = listOf(
            DialogueLine(ArielExpression.DEFAULT, "첫째"),
            DialogueLine(ArielExpression.SMILE, "둘째"),
            DialogueLine(ArielExpression.SLEEPY, "셋째"),
        )
        val small = pool.copy(actions = pool.actions.copy(dlOne = lines))
        val engine = ArielDialogueEngine(small, Random(1))
        val firstCycle = List(3) { engine.actionLine(DialogueAction.DL_ONE).text }
        assertEquals(3, firstCycle.toSet().size)
        val laterCycles = List(6) { engine.actionLine(DialogueAction.DL_ONE).text }
        assertEquals(firstCycle + firstCycle, laterCycles)
    }

    @Test
    fun yandereNeverRepeatsConsecutively() {
        val engine = ArielDialogueEngine(pool, Random(17))
        var prev: ArielExpression? = null
        repeat(500) {
            val current = engine.nextTapLine(ordinaryNow)
            if (prev == ArielExpression.YANDERE) {
                assertFalse("yandere repeated consecutively", current.expr == ArielExpression.YANDERE)
            }
            prev = current.expr
        }

        val yandereHeavy = listOf(
            DialogueLine(ArielExpression.YANDERE, "첫 번째 얀데레"),
            DialogueLine(ArielExpression.YANDERE, "두 번째 얀데레"),
            DialogueLine(ArielExpression.DEFAULT, "평범한 대사"),
        )
        val smallEngine = ArielDialogueEngine(pool.copy(actions = pool.actions.copy(dlOne = yandereHeavy)), Random(2))
        var prevSmall: ArielExpression? = null
        repeat(30) {
            val picked = smallEngine.actionLine(DialogueAction.DL_ONE)
            if (prevSmall == ArielExpression.YANDERE) {
                assertEquals(ArielExpression.DEFAULT, picked.expr)
            }
            prevSmall = picked.expr
        }

        // Even when only a yandere line remains unused in the holiday pool, consecutive
        // yandere picks must defer to non-yandere regular lines.
        val holidayYanderePool = pool.copy(
            yearend = listOf(DialogueLine(ArielExpression.YANDERE, "연말 얀데레")),
            winter = listOf(DialogueLine(ArielExpression.YANDERE, "겨울 얀데레"), DialogueLine(ArielExpression.DEFAULT, "겨울 기본")),
            idle = listOf(DialogueLine(ArielExpression.DEFAULT, "평범한 대사")),
        )
        val yearEndNow = LocalDateTime.of(2026, 12, 31, 14, 0)
        val holidayEngine = ArielDialogueEngine(holidayYanderePool, Random(0))
        var prevHoliday: ArielExpression? = null
        repeat(60) {
            val picked = holidayEngine.nextTapLine(yearEndNow)
            if (prevHoliday == ArielExpression.YANDERE) {
                assertFalse("holiday yandere repeated consecutively", picked.expr == ArielExpression.YANDERE)
            }
            prevHoliday = picked.expr
        }
    }

    @Test
    fun singleLinePoolStillReturnsALine() {
        val only = listOf(DialogueLine(ArielExpression.DEFAULT, "하나"))
        val engine = ArielDialogueEngine(pool.copy(actions = pool.actions.copy(dlZip = only)), Random(1))
        repeat(5) { assertEquals("하나", engine.actionLine(DialogueAction.DL_ZIP).text) }
    }

    private fun assertHolidays(year: Int, month: Int, day: Int, vararg expected: DialogueCategory) {
        assertEquals(expected.toSet(), DialogueCalendar.holidays(LocalDate.of(year, month, day)))
    }
}
