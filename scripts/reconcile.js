/**
 * Reconcilia os tickets de turno noturno históricos com a regra atual:
 *  - overtime em dia de FOLGA (isDayOff === true)  -> ticket noturno NÃO deve existir (overtime sobressai)
 *  - overtime em dia ESCALADO (isDayOff === false) -> ticket noturno DEVE existir (inclui feriado trabalhado)
 *
 * Uso:
 *   DRY_RUN=true  node scripts/reconcileHolidayNightShiftTickets.js   (padrão: só relata, não escreve nada)
 *   DRY_RUN=false node scripts/reconcileHolidayNightShiftTickets.js   (aplica via reconcileNightShiftTicket)
 *
 * AJUSTE os require() abaixo para os caminhos reais do seu projeto.
 * reconcileNightShiftTicket precisa estar exportada do service de MealVoucher.
 */
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const mongoose = require('mongoose')

const MealVoucher = require('../models/MealVoucher')
const Overtime = require('../models/Overtime')
const NightShift = require('../models/NightShift')
const { calcMealVoucher } = require('../domains/mealVoucherDomain')
const { reconcileNightShiftTicket } = require('../services/mealVoucherService')

const DRY_RUN = process.env.DRY_RUN !== 'false'

// Dia escalado (não é folga): o ticket noturno é devido mesmo com overtime no dia
const isScheduledShift = (o) => o.isDayOff === false
const isHolidayWorkShift = (o) => o.isHoliday === true && o.isDayOff === false

const dayKey = (createdBy, date) => `${String(createdBy)}|${new Date(date).toISOString()}`

async function analyzeDay(createdBy, date) {
    const overtimeTickets = await MealVoucher.find({ createdBy, date, source: 'overtime' }).lean()
    const overtimes = await Overtime.find(
        { _id: { $in: overtimeTickets.map((t) => t.ref_Id) } },
        { isHoliday: 1, isDayOff: 1 }
    ).lean()
    const overtimeById = new Map(overtimes.map((o) => [String(o._id), o]))

    const suppressing = overtimes.some((o) => !isScheduledShift(o))

    const nightShift = await NightShift.findOne({ createdBy, date }).lean()
    const rule = nightShift ? calcMealVoucher(nightShift.workedMinutes, nightShift.nightHoursClock) : null
    const nightTicket = await MealVoucher.findOne({ createdBy, date, source: 'nightShift' }).lean()

    const shouldExist = Boolean(nightShift && rule && !suppressing)
    const exists = Boolean(nightTicket)

    // Aviso informativo: feriado trabalhado cujo ticket de overtime não está como overtime_double
    const wrongRuleCode = overtimeTickets
        .filter((t) => {
            const o = overtimeById.get(String(t.ref_Id))
            return o && isHolidayWorkShift(o) && String(t.ruleCode).toUpperCase() !== 'OVERTIME_DOUBLE'
        })
        .map((t) => ({ ticketId: String(t._id), ruleCode: t.ruleCode }))

    let action = null
    if (shouldExist && !exists) action = 'CRIAR_NOTURNO'
    if (!shouldExist && exists) action = 'REMOVER_NOTURNO'

    return {
        createdBy: String(createdBy),
        date,
        action,
        holidayWork: overtimes.some(isHolidayWorkShift),
        suppressing,
        nightRule: rule?.rule ?? null,
        wrongRuleCode
    }
}

async function run() {
    await mongoose.connect(process.env.MONGO_URL)
    console.log(`\n=== Reconciliação de tickets noturnos | ${DRY_RUN ? 'DRY_RUN (nada será gravado)' : 'APLICANDO'} ===\n`)

    // Todo dia que possui ticket de overtime é candidato (é neles que a regra de supressão atua)
    const days = await MealVoucher.aggregate([
        { $match: { source: 'overtime' } },
        { $group: { _id: { createdBy: '$createdBy', date: '$date' } } }
    ])
    console.log(`Dias com ticket de overtime analisados: ${days.length}`)

    const seen = new Set()
    const results = []
    for (const { _id } of days) {
        const key = dayKey(_id.createdBy, _id.date)
        if (seen.has(key)) continue
        seen.add(key)
        results.push(await analyzeDay(_id.createdBy, _id.date))
    }

    const toCreate = results.filter((r) => r.action === 'CRIAR_NOTURNO')
    const toRemove = results.filter((r) => r.action === 'REMOVER_NOTURNO')
    const wrongCodes = results.filter((r) => r.wrongRuleCode.length)

    console.log(`\n-> Tickets noturnos a CRIAR (feriado trabalhado sem o 2º ticket): ${toCreate.length}`)
    toCreate.forEach((r) => console.log(`   user=${r.createdBy} data=${new Date(r.date).toISOString().slice(0, 10)} regra=${r.nightRule}`))

    console.log(`\n-> Tickets noturnos a REMOVER (existem mas o dia tem overtime que suprime): ${toRemove.length}`)
    toRemove.forEach((r) => console.log(`   user=${r.createdBy} data=${new Date(r.date).toISOString().slice(0, 10)}`))

    console.log(`\n-> Atenção: feriado trabalhado com ticket de overtime fora de 'overtime_double': ${wrongCodes.length}`)
    wrongCodes.forEach((r) =>
        console.log(`   user=${r.createdBy} data=${new Date(r.date).toISOString().slice(0, 10)} tickets=${JSON.stringify(r.wrongRuleCode)}`)
    )
    if (wrongCodes.length) console.log('   (este script NÃO altera o ruleCode do ticket de overtime; só relata)')

    const pending = [...toCreate, ...toRemove]
    if (DRY_RUN) {
        console.log(`\nDRY_RUN: ${pending.length} dia(s) seriam alterados. Nada foi gravado.`)
    } else {
        let applied = 0
        for (const r of pending) {
            const session = await mongoose.startSession()
            try {
                await session.withTransaction(async () => {
                    await reconcileNightShiftTicket(r.createdBy, r.date, session)
                })
                applied++
            } catch (err) {
                console.error(`   FALHOU user=${r.createdBy} data=${new Date(r.date).toISOString().slice(0, 10)}: ${err.message}`)
            } finally {
                await session.endSession()
            }
        }
        console.log(`\nAplicado em ${applied}/${pending.length} dia(s).`)
    }

    await mongoose.disconnect()
}

run().catch(async (err) => {
    console.error(err)
    await mongoose.disconnect()
    process.exit(1)
})