const { timeToMinutes } = require('../utils/time')
const { BadRequestError } = require('../errors')

// funções de domínio exclusivo de mealVoucher/vale-refeição

// ------------------------------------- retorna qual a categoria de ticket com base nos minutos trabalhados ---------------------------------------
function calcMealVoucher(minutes, nightHoursClock) {
    if (nightHoursClock) {
        if (timeToMinutes(nightHoursClock) === 420) return { rule: 'NIGHTSHIFT', source: 'nightShift' }
        return null
    }
    if (minutes <= 0 || minutes > 840) throw new BadRequestError('A quantidade de horas extras não pode ser menor ou igual a 0 ou maior que 14 horas')
    if (minutes >= 60 && minutes < 120) {
        return { rule: 'OVERTIME_HALF', source: 'overtime' }
    }
    if (minutes >= 120 && minutes < 300) {
        return { rule: 'OVERTIME_FULL', source: 'overtime' }
    }
    if (minutes >= 360) {
        return { rule: 'OVERTIME_DOUBLE', source: 'overtime' }
    }
    return null
}

// ----------------------------------------- retorna a label e quantidade de ticket -----------------------------------------------------
function getLabel(code) {
    if (code === 'OVERTIME_HALF') return { label: 'Meio VL Hora Extra', quantity: 0.5 }
    if (code === 'OVERTIME_FULL') return { label: 'VL Completo Hora Extra', quantity: 1 }
    if (code === 'OVERTIME_DOUBLE') return { label: '2 VL Hora Extra', quantity: 2 }
    if (code === 'NIGHTSHIFT') return { label: 'VL Turno Noturno', quantity: 1 }
    throw new BadRequestError('Código de ticket inválido')
}

module.exports = { calcMealVoucher, getLabel }