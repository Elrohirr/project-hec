const { roundCurrency } = require('../utils/tools')
const { BadRequestError } = require('../errors')

// funções de domínio exclusivo de overtime/hora extra

// ------------------------------------------- calcula a distribuição de adicionais de uma hora extra -----------------------------------------------------
function calcDistribution(minutes, isDayOff, isHoliday) {
    if (minutes <= 0 || minutes > 810) throw new BadRequestError('A quantidade de horas extras não pode ser menor ou igual a 0 ou maior que 13 horas')
    if (isDayOff || isHoliday) {
        return {
            he50minutes: 0,
            he75minutes: 0,
            he100minutes: minutes
        }
    }
    if (minutes <= 120) {
        return {
            he50minutes: minutes,
            he75minutes: 0,
            he100minutes: 0
        }
    }
    if (minutes > 120 && minutes < 480) {
        return {
            he50minutes: 120,
            he75minutes: minutes - 120,
            he100minutes: 0
        }
    }
    throw new BadRequestError("Só é possível executar mais de 5 horas extras se for feriado ou dia de folga.")
}

// --------------------------------- define os valores de hora extra conforme a distribuição de adicionais -----------------------------------------------------
function defineValue(distribution, wage) {

    const he50 = distribution.he50minutes / 60
    const he75 = distribution.he75minutes / 60
    const he100 = distribution.he100minutes / 60

    const valueHe50 = roundCurrency(he50 * 1.5 * wage, 2)
    const valueHe75 = roundCurrency(he75 * 1.75 * wage, 2)
    const valueHe100 = roundCurrency(he100 * 2 * wage, 2)
    return {
        valueHe50,
        valueHe75,
        valueHe100,
        total: valueHe50 + valueHe75 + valueHe100
    }
}

module.exports = { calcDistribution, defineValue }