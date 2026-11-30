const { StatusCodes } = require('http-status-codes')

const {
    overtimeReceivableService, overtimeNetReceivableService,
    nightShiftReceivableService, mealVoucherReceivableService, dsrReceivableService } = require('../services/receivablesService')

// --------------------------- Determina o range de datas dos receivables -----------------------------------------------------
function getReceivableDateRange(scope, now) {
    const startDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))

    // pagamento do mês passado
    if (scope === 'previous') {
        const prevDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
        return { $gte: prevDate, $lt: startDate }
    }

    // pagamento do mês atual
    if (scope === 'current') {
        const endDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
        return { $gte: startDate, $lt: endDate }
    }

    // pagamento do mês seguinte
    if (scope === 'next') {
        const nextDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
        const endDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1))
        return { $gte: nextDate, $lt: endDate }
    }

    // tudo que ainda for receber a partir do mês atual
    return { $gte: startDate }
}

// agregações para os cards de recebíceis do dashboard
const getReceivables = async (req, res) => {
    const { user: { userId }, query: { scope } } = req
    const scoped = getReceivableDateRange(scope, new Date())

    const [overtimeReceivables, overtimeNetReceivables, nightShiftReceivables, mealVoucherReceivables, dsrReceivables] = await Promise.all([
        overtimeReceivableService(userId, scoped),
        overtimeNetReceivableService(userId, scoped),
        nightShiftReceivableService(userId, scoped),
        mealVoucherReceivableService(userId, scoped),
        dsrReceivableService(userId, scoped)
    ])

    res.status(StatusCodes.OK).json({
        overtimeReceivables,
        overtimeNetReceivables,
        nightShiftReceivables,
        mealVoucherReceivables,
        dsrReceivables
    })
}

module.exports = { getReceivables }