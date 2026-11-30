const { timeToMinutes } = require('../utils/time')
const { roundCurrency } = require('../utils/tools')

// funções de domínio exclusivo de nightShift/turno noturno

// ------------------------------------------- converte as horas noturnas de relógio em horas reduzidas -----------------------------------------------------
function convertToReducedNightMinutes(nightHoursClock) {
    return Math.round(timeToMinutes(nightHoursClock) * 8 / 7)
}

// ------------------------------------------- define o valor do adicional noturno -----------------------------------------------------
function defineNightValue(reducedMinutes, wage) {
    return roundCurrency((reducedMinutes / 60) * wage * 0.3828, 2)
}

module.exports = { defineNightValue, convertToReducedNightMinutes }