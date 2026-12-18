const MealVoucher = require('../models/MealVoucher')
const Overtime = require('../models/Overtime')
const NightShift = require('../models/NightShift')
const MealVoucherConfig = require('../models/MealVoucherConfig')

const { getMealVoucherConfigAt } = require('./userService')
const { calcMealVoucher } = require('../domains/mealVoucherDomain')
const { extractPayDate } = require('../utils/date')

const { NotFoundError } = require('../errors')

// ------------------------------------ Monta o objeto de ticket a partir da regra já calculada ----------------------------------------------------------
async function buildMealVoucherObject(ref, rule, session) {
    const config = await getMealVoucherConfigAt(rule.rule, ref.date, session)
    if (!config) throw new NotFoundError('Regra não encontrada')

    return {
        createdBy: ref.createdBy,
        ref_Id: ref._id,
        configId: config._id,
        source: rule.source,
        ruleCode: rule.rule,
        date: ref.date,
        payDate: extractPayDate(ref.date, true), // segundo argumento como true para cair na regra de pagamento do mês seguinte
        quantity: config.quantity,
        unitValue: config.unitValue,
        totalValue: config.unitValue * config.quantity
    }
}

// ------------------------------------ Regra de negócio: HE com adicional noturno completo sempre prevalece sobre o ticket de turno noturno ----------------------------------------------------------
// Chamada sempre que um ticket 'overtime' é criado/atualizado num dia: qualquer ticket 'nightShift' do mesmo dia deixa de fazer sentido
async function suppressConflictingNightShift(createdBy, date, session) {
    await MealVoucher.deleteOne({ createdBy, date, source: 'nightShift' }, { session })
}

// Se o ticket 'overtime' de um dia deixar de existir (excluído ou editado pra não qualificar mais),
// e não sobrar nenhum outro ticket 'overtime' nesse dia, o ticket 'nightShift' original volta a ser gerado, se ainda for elegível
async function restoreNightShiftIfEligible(createdBy, date, session) {
    if (!date) return null

    const alreadyHasNightShiftTicket = await MealVoucher.exists({ createdBy, date, source: 'nightShift' }).session(session)
    if (alreadyHasNightShiftTicket) return null // nunca chegou a ser suprimido, ou já foi restaurado

    const nightShift = await NightShift.findOne({ createdBy, date }).session(session)
    if (!nightShift) return null // não existe turno noturno original nesse dia

    const rule = calcMealVoucher(nightShift.workedMinutes, nightShift.nightHoursClock)
    if (!rule) return null // turno noturno não é mais elegível (ex: editado pra parcial nesse meio tempo)

    const mealVoucherObject = await buildMealVoucherObject(nightShift, rule, session)
    const [mealVoucher] = await MealVoucher.create([mealVoucherObject], { session })
    return mealVoucher
}

// ------------------------------------ Exceção: feriado trabalhado (escalado, não é folga) ----------------------------------------------------------
// Nesse caso o dia tem DOIS tickets: overtime_double + nightshift. A fonte da verdade é o Overtime
const isHolidayWorkShift = (overtime) => overtime.isHoliday === true && overtime.isDayOff === false

// Existe, no dia, algum ticket de overtime que suprime o noturno? (ou seja, cujo Overtime NÃO é feriado trabalhado)
async function dayHasSuppressingOvertime(createdBy, date, session) {
    const tickets = await MealVoucher.find({ createdBy, date, source: 'overtime' }, { ref_Id: 1 }).session(session).lean()
    if (!tickets.length) return false

    const overtimes = await Overtime.find(
        { _id: { $in: tickets.map(t => t.ref_Id) } },
        { isHoliday: 1, isDayOff: 1 }
    ).session(session).lean()

    return overtimes.some(o => !isHolidayWorkShift(o))
}

// ------------------------------------ Reconcilia o ticket noturno do dia com o estado atual dos overtimes ----------------------------------------------------------
// Idempotente: chamar de qualquer fluxo (criar, editar, excluir overtime) sempre deixa o dia no estado correto
async function reconcileNightShiftTicket(createdBy, date, session) {
    if (!date) return null

    if (await dayHasSuppressingOvertime(createdBy, date, session)) {
        await suppressConflictingNightShift(createdBy, date, session)
        return null
    }
    return restoreNightShiftIfEligible(createdBy, date, session)
}

// ------------------------------------ Service para criar ticket originado de uma hora extra ou turno noturno ----------------------------------------------------------
async function createMealVoucherService(ref, session) {
    const rule = calcMealVoucher(ref.workedMinutes, ref.nightHoursClock)
    if (!rule) return null

    // HE com adicional noturno completo sempre prevalece: se já existe ticket de overtime nesse dia, o noturno nem chega a ser criado
    if (rule.source === 'nightShift') {
        if (await dayHasSuppressingOvertime(ref.createdBy, ref.date, session)) return null
    }

    const mealVoucherObject = await buildMealVoucherObject(ref, rule, session)
    const [mealVoucher] = await MealVoucher.create([mealVoucherObject], { session })

    if (rule.source === 'overtime') {
        await reconcileNightShiftTicket(ref.createdBy, ref.date, session)
    }

    return mealVoucher
}

// ------------------------------------ Service para atualizar ticket originado de uma hora extra ou turno noturno ----------------------------------------------------------
async function updateMealVoucherService(ref, session) {
    const rule = calcMealVoucher(ref.workedMinutes, ref.nightHoursClock)
    const existing = await MealVoucher.findOne({ ref_Id: ref._id }).session(session)
    const oldDate = existing?.date
    const oldSource = existing?.source

    // caso de atualização: turno completo -> parcial: remove ticket antigo
    if (!rule) {
        if (existing) await MealVoucher.deleteOne({ _id: existing._id }, { session })
        if (oldSource === 'overtime') await reconcileNightShiftTicket(ref.createdBy, oldDate, session)
        return null
    }

    // Noturno não pode existir/permanecer se o dia de destino tem overtime que o suprime (feriado trabalhado não suprime)
    if (rule.source === 'nightShift') {
        if (await dayHasSuppressingOvertime(ref.createdBy, ref.date, session)) {
            if (existing) await MealVoucher.deleteOne({ _id: existing._id }, { session })
            return null
        }
    }

    const mealVoucherObject = await buildMealVoucherObject(ref, rule, session)

    let mealVoucher
    if (existing) {
        mealVoucher = await MealVoucher.findOneAndUpdate({ _id: existing._id }, mealVoucherObject, {
            returnDocument: 'after',
            runValidators: true,
            session
        })
    } else {
        // caso de atualização: turno parcial -> completo: cria ticket novo
        const [created] = await MealVoucher.create([mealVoucherObject], { session })
        mealVoucher = created
    }

    // Overtime criado/editado (inclusive só mudando isHoliday/isDayOff): reconcilia o noturno do dia atual
    if (rule.source === 'overtime' || oldSource === 'overtime') {
        await reconcileNightShiftTicket(ref.createdBy, ref.date, session)

        // se a data mudou, o dia antigo pode ter ficado sem overtime que suprime -> reconcilia lá também
        if (oldDate && String(oldDate) !== String(ref.date)) {
            await reconcileNightShiftTicket(ref.createdBy, oldDate, session)
        }
    }

    return mealVoucher
}

// ------------------------------------ Service para excluir ticket originado por hora extra ou turno noturno ---------------------------------------------------------------     
async function deleteMealVoucherService(ref_Id, session) {
    const mealVoucher = await MealVoucher.findOneAndDelete({ ref_Id }, { session })
    if (!mealVoucher) return null

    if (mealVoucher.source === 'overtime') {
        await reconcileNightShiftTicket(mealVoucher.createdBy, mealVoucher.date, session)
    }

    return mealVoucher
}

async function revalueMealVoucherService(dateRange, configObject, session) {
    // pega os registros que precisam ser recalculados
    const mealVoucherRegisters = await MealVoucher.find({ ruleCode: configObject.code, date: dateRange, })
        .select(['_id', 'ruleCode', 'configId', 'unitValue'])
        .session(session).lean()

    // recálculo dos tickets
    for (const mealVoucher of mealVoucherRegisters) {
        const updateFields = {
            configId: configObject.configId,
            unitValue: configObject.unitValue,
            totalValue: configObject.unitValue * configObject.quantity
        }

        await MealVoucher.findOneAndUpdate({ _id: mealVoucher._id },
            updateFields, {
            returnDocument: 'after',
            runValidators: true,
            session
        })
    }

    return mealVoucherRegisters.length
}

module.exports = {
    createMealVoucherService, updateMealVoucherService,
    deleteMealVoucherService, reconcileNightShiftTicket,
    revalueMealVoucherService
}