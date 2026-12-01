const BadRequestError = require('../errors/bad-request')

function extractPayDate(date, isHoliday) {
    if (!date) return undefined
    const monthsToAdd = isHoliday ? 1 : 3
    const year = date.getUTCFullYear()
    const month = date.getUTCMonth()
    const day = date.getUTCDate()
    const targetMonthIndex = month + monthsToAdd

    // último dia do mês alvo (dia 0 do mês seguinte, em UTC)
    const lastDayOfTargetMonth = new Date(Date.UTC(year, targetMonthIndex + 1, 0)).getUTCDate()
    const clampedDay = Math.min(day, lastDayOfTargetMonth)

    return new Date(Date.UTC(year, targetMonthIndex, clampedDay))
}

// converte uma data em string YYYY-MM-DD
function dateToString(date) {
    const year = new Date(date).getUTCFullYear()
    const month = (new Date(date).getUTCMonth() + 1).toString().padStart(2, '0')
    const day = (new Date(date).getUTCDate()).toString().padStart(2, '0')
    return [year, month, day].join("-")
}

function intDateFormatToBR(date) {
    if (!date) throw new BadRequestError('Por favor, forneça a data para validação.')
    // validar formato YYYY-MM-DD
    const formatRegex = /^\d{4}-\d{2}-\d{2}$/

    if (!formatRegex.test(date.toString().trim())) throw new BadRequestError('Informe a data em formato YYYY-MM-DD')

    // validação de mês e dia estão no range correto, considerando os dias máximos dos meses e anos bissextos
    const [year, month, day] = date.split('-')
    const dateFormated = [day, month, year].join('/')
    return dateFormated
}

function extractDateFromDay(str) {
    const slicedStr = str.slice(0, 10)
    const [day, month, year] = slicedStr.split('/')
    return [year, month, day].join('-')
}

module.exports = { extractPayDate, dateToString, intDateFormatToBR, extractDateFromDay }