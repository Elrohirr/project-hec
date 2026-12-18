const Overtime = require('../models/Overtime')
const NightShift = require('../models/NightShift')
const MealVocuherConfig = require('../models/MealVoucherConfig')
const BankCompensation = require('../models/BankCompensation')
const DebtBank = require('../models/DebtBank')
const Wage = require('../models/Wage')

const { defineValue } = require('../domains/overtimeDomain')
const { defineNightValue } = require('../domains/nightShiftDomain')
const { calcValueLost } = require('../domains/bankDomain')
const { validateDate } = require('../utils/validators')
const { roundCurrency } = require('../utils/tools')

const { BadRequestError, NotFoundError } = require('../errors')

// ------------------------------- procura o salário vigente da data do registro -----------------------
async function getWageAt(userId, date, session = null) {
    const wage = await Wage.findOne({
        createdBy: userId,
        effectiveFrom: { $lte: date }
    })
        .sort({ effectiveFrom: -1 })
        .session(session)

    if (!wage) throw new NotFoundError('Valor de salário-hora não encontrado para a data do registro.')
    return wage
}

// ------------------------------- procura a configuração de vale-refeição vigente da data do registro -----------------------
async function getMealVoucherConfigAt(code, date, session = null) {
    const config = await MealVocuherConfig.findOne({
        code: code,
        effectiveFrom: { $lte: date }
    })
        .sort({ effectiveFrom: -1 })
        .session(session)

    if (!config) throw new NotFoundError('Configuração de vale-refeição não encontrado para a data do registro.')
    return config
}

// ------------------------------- service para criar o objeto de salário-hora - usado em controller user.js e auth.js -----------------------
function createWageService(userId, wage, date) {
    // validações e bloqueios
    if (!date) throw new BadRequestError('Por favor, forneça a data de vigência do salário-hora.')
    if (typeof wage !== 'number' || Number.isNaN(wage) || wage <= 0 || wage >= 100) throw new BadRequestError('O valor do salário-hora precisa ser um número entre 0 e 100. Procure o campo \"Salário Hora\" no seu contracheque.')
    const formattedDate = validateDate(date)
    if (formattedDate.getTime() > new Date().getTime()) throw new BadRequestError('Não é permitido criar valores de salários-horas para datas futuras.')

    const createFields = {
        createdBy: userId,
        wage: roundCurrency(wage),
        effectiveFrom: formattedDate
    }
    return createFields
}

async function revalueRecordsService(userId, dateRange, wageObject, session) {
    // pega os registros que precisam ser recalculados
    const overtimeRegisters = await Overtime.find({ createdBy: userId, date: dateRange })
        .select(['_id', 'wageId', 'wageAtCalculation', 'distributionMinutes', 'compensatedMinutes'])
        .session(session).lean()
    const nightShiftRegisters = await NightShift.find({ createdBy: userId, date: dateRange })
        .select(['_id', 'wageId', 'wageAtCalculation', 'nightMinutesReduced', 'nightShiftValue'])
        .session(session).lean()

    // recálculo dos turnos noturnos
    for (const nightShift of nightShiftRegisters) {
        const updateFields = {
            wageId: wageObject.wageId,
            wageAtCalculation: wageObject.wage,
            nightShiftValue: defineNightValue(nightShift.nightMinutesReduced, wageObject.wage)
        }

        await NightShift.findOneAndUpdate({ createdBy: userId, _id: nightShift._id },
            updateFields, {
            returnDocument: 'after',
            runValidators: true,
            session
        })
    }

    // recálculo das horas extras
    let changedOvertimes = []
    for (const overtime of overtimeRegisters) {
        const updateFields = {
            wageId: wageObject.wageId,
            wageAtCalculation: wageObject.wage,
            values: defineValue(overtime.distributionMinutes, wageObject.wage)
        }

        const changed = await Overtime.findOneAndUpdate({ createdBy: userId, _id: overtime._id },
            updateFields, {
            returnDocument: 'after',
            runValidators: true,
            session
        })

        changedOvertimes.push({ id: changed._id, values: changed.values, distributionMinutes: changed.distributionMinutes })
    }

    // ---------- recálculo das compensações e absorções das HEs revaloradas ----------
    const changedById = new Map(changedOvertimes.map((o) => [o.id.toString(), o]))
    const changedIds = changedOvertimes.map((o) => o.id)
    let recalculatedCompensations = 0
    let recalculatedDebts = 0

    if (changedIds.length > 0) {
        // compensações ATIVAS (as canceladas já tiveram o efeito revertido) e dívidas (qualquer status) que tocam as HEs revaloradas
        const compensations = await BankCompensation.find({
            createdBy: userId,
            status: 'active',
            'entries.overtimeId': { $in: changedIds }
        }).session(session)

        const debts = await DebtBank.find({
            createdBy: userId,
            'entriesOvertime.overtimeId': { $in: changedIds }
        }).session(session)

        // soma do valueLost por HE, considerando TODAS as entries (compensações + absorções)
        const lostByOvertime = new Map()

        // revalora as entries cuja HE foi revalorada; devolve true se alguma mudou
        const revalueEntries = (entries) => {
            let touched = false
            for (const entry of entries) {
                const target = changedById.get(entry.overtimeId.toString())
                if (!target) continue // entry de HE fora da faixa: não muda e não entra na soma

                const { byTier, total } = calcValueLost(entry.minutesUsedByTier, target.values, target.distributionMinutes)
                entry.valueLostByTier = byTier
                entry.valueLost = total
                touched = true

                const key = entry.overtimeId.toString()
                lostByOvertime.set(key, (lostByOvertime.get(key) || 0) + total)
            }
            return touched
        }

        for (const compensation of compensations) {
            if (revalueEntries(compensation.entries)) {
                compensation.markModified('entries')
                await compensation.save({ session })
                recalculatedCompensations++
            }
        }

        for (const debt of debts) {
            if (revalueEntries(debt.entriesOvertime)) {
                debt.markModified('entriesOvertime')
                await debt.save({ session })
                recalculatedDebts++
            }
        }

        // compensatedValue de cada HE afetada = soma de todas as entries (idempotente, sem acúmulo de ponto flutuante)
        for (const [overtimeId, lost] of lostByOvertime) {
            await Overtime.updateOne(
                { _id: overtimeId, createdBy: userId },
                { $set: { compensatedValue: roundCurrency(lost, 2) } },
                { session }
            )
        }
    }

    return {
        overtimes: overtimeRegisters.length,
        nightShifts: nightShiftRegisters.length,
        compensations: recalculatedCompensations,
        debts: recalculatedDebts
    }
}

module.exports = { getWageAt, getMealVoucherConfigAt, createWageService, revalueRecordsService }