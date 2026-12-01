const { timeToMinutes, minutesToTime } = require('../../utils/time')
const { extractDateFromDay } = require('../../utils/date')
const { clearEmptyStr, getLimitLines, getItemsBetweenLimits, groupItemsByY, mapItemsToColumns } = require('../pdf/pdfUtils')

// pipeline para extração de dados de forma "burra" de várias tabelas do ponto
function extractPointData(data) {

    let finalDoc = []
    const map = [
        { column: 'Data', x: 15.7 },
        { column: 'Horário', x: 78 },
        { column: 'Marcações', x: 168.8 },
        { column: 'H.Trab', x: 303 },
        { column: 'H.E.', x: 345.5 },
        { column: 'Ad.N.', x: 388 },
        { column: 'Ad.N HE.N', x: 430.6 },
        { column: 'Vl.Lanche', x: 479 },
        { column: 'Descontos', x: 521 },
        { column: 'Débito', x: 558 },
        { column: 'Crédito', x: 600.7 },
        { column: 'Justificativa', x: 630.85 },
    ]

    // iteração para cada página que contém a table com os dados
    for (let p = 0; p <= data.pages.length - 1; p += 2) {
        const items = clearEmptyStr(data.pages[p].content)
        const { firstLine, lastLine } = getLimitLines(items, 'point')
        const filtredNSorted = getItemsBetweenLimits(items, firstLine, lastLine)
        const itemArray = groupItemsByY(filtredNSorted, firstLine, lastLine)
        const monthDoc = mapItemsToColumns(itemArray, map)
        finalDoc.push(...monthDoc)
    }

    // remove dias trabalhados que não geram registros de hora extra, adicional noturno e nem banco de horas
    finalDoc = finalDoc.filter(day =>
        ['H.E.', 'Ad.N.', 'Ad.N HE.N', 'Débito', 'Crédito']
            .some(field => Object.hasOwn(day, field))
    )

    return finalDoc
}

// transforma a extração em dados válidos para os services a utilizados no /confirm do registro automático
function getRegistersByDay(data) {
    let previewArray = []
    let needsReviewArray = []
    for (const registers of data) {
        const date = extractDateFromDay(registers.Data)

        // registros em datas de feriado
        if (registers.Horário === 'Feriado' && Object.hasOwn(registers, 'H.E.')) {
            //const date = extractDateFromDay(registers.Data)
            previewArray.push({
                type: 'Hora extra',
                date,
                workedHours: registers['H.E.'],
                isHoliday: true
            })
        }

        // hora extra em dia de folga
        if (Object.hasOwn(registers, 'H.Trab') && (registers.Horário === 'FOLG' || registers.Horário === 'FOL2')) {
            previewArray.push({
                type: 'Hora extra',
                date,
                workedHours: registers['H.Trab'],
                isDayOff: true
            })

            // registros de hora extra em dias de trabalho normal (prorrogações/antecipações)
        } else if (Object.hasOwn(registers, 'Crédito')) {
            // alguns minutos podem vir como ìmpar. Nesses casos, pegar o valor de H.Trab - errado
            previewArray.push({
                type: 'Hora extra',
                date,
                workedHours: minutesToTime(timeToMinutes(registers.Crédito)), // crédito bruto do ponto; a conversão em horas trabalhadas é feita no confirm
                creditForm: true,
                isDayOff: false
            })
        }

        // registros de turno noturno, tanto em dias de escala quanto com hora extra
        if (Object.hasOwn(registers, 'Ad.N.') || Object.hasOwn(registers, 'Ad.N HE.N')) {
            previewArray.push({
                type: 'Turno noturno',
                date,
                nightHours: registers['Ad.N.'] || registers['Ad.N HE.N']
            })
        }

        // registros de débito (compensações)
        if (Object.hasOwn(registers, 'Débito')) {
            previewArray.push({
                type: 'Compensação',
                date,
                hoursNeeded: registers.Débito
            })
        }
    }
    return { previewArray, needsReviewArray }
}

module.exports = { extractPointData, getRegistersByDay }