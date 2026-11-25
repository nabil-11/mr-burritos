import { NextRequest, NextResponse } from 'next/server'
import { Order } from '@/lib/models/Order'
import { Recette } from '@/lib/models/Recette'
import { PlanningValidation } from '@/lib/models/PlanningValidation'
import { TillMenuAudit } from '@/lib/models/TillMenuAudit'
import { failJson as fail, requireManager } from '@/lib/managerAuth'
import { addDays, dayOf, startOfDay } from '@/lib/reportTime'
import { deadlineAt, nextMondays, readDeadlineSetting } from '@/lib/planningDeadline'
import { alertDates } from '@/lib/attendance'
import { loadAlertDays } from '@/lib/attendanceData'
import { cashDifference, recetteTotals } from '@/lib/recette'
import {
  buildReport,
  computeAlerts,
  THRESHOLDS,
  type AlertMenuPrice,
  type AlertOrder,
  type AlertPlanningWeek,
  type AlertRecette,
} from '@/lib/managerAlerts'

export const dynamic = 'force-dynamic'

/**
 * GET /api/manager/alerts?since=<ISO optional> — what needs the owner's eye.
 *
 * Read-only by construction: it runs none of the lazy sweeps (those write) and
 * asks lib/recette for closed-session figures without letting it persist the
 * legacy `platformCash` backfill. The rules live in lib/managerAlerts.
 *
 * « Today » is the shop's day in Africa/Tunis. Two kinds describe a state that
 * is true now rather than an event of the day — an order still pending, an
 * order past its deadline — so those also look back 7 days.
 *
 * The planning alert (planning.not_validated) is a state too: the coming week
 * is not validated and its deadline (Configuration `planning.validationDeadline`,
 * Thursday 18:00 by default) has gone by. The route reads the marker and the
 * setting; lib/managerAlerts decides.
 *
 * The attendance alert (attendance.not_validated) is a state too: a service day
 * of D-2..D-1 has employees planned, no AttendanceDay marker, and its deadline
 * (Configuration `attendance.validationDeadline`, the next day 12:00 by default)
 * has gone by. Its text names no employee.
 *
 * Errors are `{ error, code }`: 401 unauthorized, 403 forbidden,
 * 400 bad_request, 500 server_error.
 */

const TZ = 'Africa/Tunis'
const LOOKBACK_DAYS = 7

const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?)?$/

function parseSince(raw: string | null): Date | null | 'invalid' {
  if (raw === null) return null
  if (!ISO.test(raw)) return 'invalid'
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? 'invalid' : d
}

export async function GET(req: NextRequest) {
  try {
    // Who is asking: lib/managerAuth (token, then the account re-read, role from the DB).
    const who = await requireManager(req)
    if (who instanceof Response) return who

    const since = parseSince(req.nextUrl.searchParams.get('since'))
    if (since === 'invalid') return fail(400, 'bad_request', 'Paramètre since invalide : date ISO attendue')

    const now = new Date()
    const today = dayOf(now, TZ)
    const todayStart = startOfDay(today, TZ)
    const lookbackStart = startOfDay(addDays(today, -LOOKBACK_DAYS), TZ)

    const orders = (await Order.find({
      $or: [
        { status: { $in: ['pending', 'confirmed', 'preparing'] }, createdAt: { $gte: lookbackStart } },
        { createdAt: { $gte: todayStart } },
        { updatedAt: { $gte: todayStart } },
      ],
    })
      // No `customer` here: phone, address and email never leave the database.
      .select(
        'orderNumber status source type total createdAt updatedAt confirmedAt preparationDuration cancelledAt deliveredAt autoSettled recette'
      )
      .lean()) as unknown as AlertOrder[]

    const closed = (await Recette.find({
      status: 'closed',
      $or: [{ closedAt: { $gte: todayStart } }, { 'corrections.at': { $gte: todayStart } }],
    })
      .select('number status closedAt openingFloat closingCash totals mouvements corrections')
      .lean()) as unknown as (AlertRecette & {
      openingFloat?: number
      totals?: Parameters<typeof recetteTotals>[0]['totals']
      mouvements?: Parameters<typeof recetteTotals>[0]['mouvements']
    })[]

    const recettes: AlertRecette[] = []
    for (const r of closed) {
      let difference: number | null = null
      if (typeof r.closingCash === 'number') {
        const totals = await recetteTotals(
          { _id: r._id, status: r.status, closedAt: r.closedAt as Date | null | undefined, totals: r.totals, mouvements: r.mouvements },
          { persist: false }
        )
        difference = cashDifference({ openingFloat: r.openingFloat, closingCash: r.closingCash }, totals)
      }
      recettes.push({
        _id: r._id,
        number: r.number,
        status: r.status,
        closedAt: r.closedAt,
        closingCash: r.closingCash ?? null,
        cashDifference: difference,
        corrections: r.corrections,
      })
    }

    // The coming week: validated or not, and when its deadline falls.
    const [coming] = nextMondays(today, 1)
    const [deadline, marker] = await Promise.all([
      readDeadlineSetting(),
      PlanningValidation.exists({ weekStart: coming }),
    ])
    const planning: AlertPlanningWeek = {
      monday: coming,
      validated: Boolean(marker),
      deadlineAt: deadlineAt(coming, deadline),
      deadlineWeekday: deadline.weekday,
      deadlineTime: deadline.time,
    }

    // The two service days before today: planned, not validated, deadline gone by.
    const attendance = await loadAlertDays(alertDates(today))

    // Prices changed from a caisse today (the audit rows that carry the hourly alert flag).
    const menuPrices = (await TillMenuAudit.find({ priceAlert: true, at: { $gte: todayStart } })
      .select('at itemName priceFrom priceTo deviceName claimedBy')
      .sort({ at: -1 })
      .limit(20)
      .lean()) as unknown as AlertMenuPrice[]

    const report = buildReport(computeAlerts({ orders, recettes, planning, attendance, menuPrices, now, todayStart }), { since })

    return NextResponse.json(
      {
        generatedAt: now.toISOString(),
        window: { from: todayStart.toISOString(), to: now.toISOString(), tz: TZ },
        thresholds: THRESHOLDS,
        counts: report.counts,
        truncated: report.truncated,
        alerts: report.alerts,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch {
    return fail(500, 'server_error', 'Erreur serveur')
  }
}
