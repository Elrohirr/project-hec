const { capitalize, roundCurrency } = require('../utils/tools')
const { BadRequestError } = require('../errors')

// funções de domínio exclusivo de overtime/hora extra

// --------------------------- retorna o dobro de minutos feito da HE para o banco em dias de não-feriado -----------------------------------------------------
function bankMinutes(workedMinutes, isHoliday) {
    if (!isHoliday) return workedMinutes * 2
    return 0
}

// --------------------------- Retorna a data de corte para fechamento do banco de horas -----------------------------------------------------
function getClosedMonthCutoff(date) {
    const now = new Date(date)
    // se hoje é agosto, cutoff = 1º de junho (maio pra trás = paid)
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1));
}

// --------------------------- Calcula o valor perdido de horas extras para banco de hora e dívidas -----------------------------------------------------
const TIERS = ['he50', 'he75', 'he100']

function calcValueLost(usedByTier, values, distributionMinutes) {
    const byTier = { he50: 0, he75: 0, he100: 0 }

    for (const tier of TIERS) {
        const minutes = usedByTier?.[tier] || 0
        const tierMinutes = distributionMinutes?.[tier + 'minutes']

        // sem minutos usados ou faixa vazia: não há o que valorar (evita divisão por zero / NaN)
        if (minutes <= 0 || !(tierMinutes > 0)) continue

        const valueByMinute = values['value' + capitalize(tier)] / tierMinutes
        byTier[tier] = roundCurrency(minutes * valueByMinute, 2)
    }

    const total = roundCurrency(byTier.he50 + byTier.he75 + byTier.he100, 2)
    return { byTier, total }
}

// --------------------------- Aloca minutos de banco nas HEs elegíveis, faixa a faixa -----------------------------------------------------
function tierLoop(minutesNeeded, eligibles) {
    // loop 1 - iteração sobre as horas extras elegíveis até bater a meta de compensação (minutesNeeded)
    let remaining = minutesNeeded
    let entries = []

    for (const overtime of eligibles) {
        let available = overtime.bankedMinutes - overtime.compensatedMinutes

        if (available <= 0) continue

        const used = Math.min(available, remaining)     // total que será usado dessa HE
        const usedWorked = used / 2                     // convertido para espaço trabalhado

        // loop 2 - distribuir usedWorked entre os tiers dessa HE
        let usedByTier = { he50: 0, he75: 0, he100: 0 }
        let remainingTier = usedWorked

        for (const tier of TIERS) {
            if (remainingTier <= 0) break

            // definindo o consumo por tier
            const availableTier = overtime.distributionMinutes[tier + 'minutes'] - overtime.compensatedMinutesByTier[tier + 'minutes']
            if (availableTier <= 0) continue

            const usedTier = Math.min(availableTier, remainingTier)
            usedByTier[tier] = usedTier

            remainingTier = remainingTier - usedTier
        }

        if (remainingTier > 0) throw new BadRequestError(`Inconsistência de dados da HE ${overtime._id}: 
        bankedMinutes não corresponde à distribuição de tiers`)

        // definindo o valor usado por tier (função isolada, reaproveitada no recálculo de vigência)
        const { byTier: valueLostByTier, total: valueLostTotal } = calcValueLost(usedByTier, overtime.values, overtime.distributionMinutes)

        entries.push({
            overtimeId: overtime._id,
            overtimeDate: overtime.date,
            bankedMinutes: overtime.bankedMinutes,
            minutesUsed: used,
            minutesUsedByTier: usedByTier,
            valueLost: valueLostTotal,
            valueLostByTier: valueLostByTier
        })
        remaining = remaining - used

        if (remaining <= 0) break
    }

    return { entries, remaining }
}

module.exports = { bankMinutes, getClosedMonthCutoff, calcValueLost, tierLoop }