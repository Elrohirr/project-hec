const { dateToString } = require('../utils/date')

// retorna quantos dias tem o mês, quantidade de DSR e dias trabalhados
function dsrDays(year, month, holidayTable) {
    let daysInMonth = 0
    let dsr = 0
    let date = new Date(year, month, 1)
    while (date.getMonth() === month) {
        // checa se o dia é domingo e feriado, se apenas domingo ou se é feriado
        if (date.getDay() === 0 || Object.hasOwn(holidayTable, dateToString(date))) {
            dsr++
        }
        date.setDate(date.getDate() + 1)
        daysInMonth++

    }
    const workingDays = daysInMonth - dsr
    return { daysInMonth, dsr, workingDays }
}

module.exports = { dsrDays }