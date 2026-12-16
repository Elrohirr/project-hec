const { clearEmptyStr, getLimitLines, getItemsBetweenLimits, groupItemsByY, mapItemsToColumns } = require('../pdf/pdfUtils')
const { roundCurrency } = require('../../utils/tools')
const { BadRequestError } = require('../../errors')

// extração de dados das rúbricas do CQ
function extractPaycheckData(data) {
    const items = clearEmptyStr(data.pages[0].content)

    // ---------------- parte 1 - extração de mês referência e salário-hora referência -------------------
    // pega o mês de referência do CQ
    const dateRegex = /^\d{2}\/\d{4}$/
    const monthRef = items.find(item => dateRegex.test(item.str))
    if (!monthRef) throw new BadRequestError('Mês referência não encontrado no PDF do Contracheque.')

    // pega o salário-hora referência do CQ
    const monetaryRegex = /^(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}$/
    const parseBR = s => parseFloat(s.replace(/\./g, '').replace(',', '.'))

    const wageLabel = items.find(i => i.str === 'Salário Hora')
    if (!wageLabel) throw new BadRequestError('Salário-hora não encontrado no PDF do Contracheque.')

    const wageItem = items.find(i =>
        monetaryRegex.test(i.str.trim()) &&
        Math.abs(i.y - (wageLabel.y + 12)) < 1 &&
        i.x >= wageLabel.x - 1
    )
    if (!wageItem) throw new BadRequestError('Valor do salário-hora não encontrado no PDF do Contracheque.')
    const wageRef = parseBR(wageItem.str)

    // ---------------- parte 2 - início da extração de dados das rúbricas -------------------
    const { firstLine, lastLine } = getLimitLines(items, 'paycheck')

    const rubricRef = items.find(i =>
        i.str.length === 4 &&
        Math.abs(i.y - (firstLine.y + 17)) < 1 &&
        i.x >= firstLine.x - 1
    )
    if (!rubricRef) throw new BadRequestError('Nenhuma rúbrica valida encontrada no PDF do Contracheque.')

    const filtredNSorted = getItemsBetweenLimits(items, rubricRef, lastLine)
    const itemArray = groupItemsByY(filtredNSorted, rubricRef, lastLine)

    const map = [
        { column: 'Rúbrica', x: 18.95 },
        { column: 'Descrição', x: 59.5 },
        { column: 'Unidade', x: 272.35 },
        { column: 'Valor', x: 372.65 }
    ]

    let finalDoc = mapItemsToColumns(itemArray, map)

    // remove as rúbricas ainda não coberta pelo Hour Flow
    const rubrics = ['0141', '0336', '0338', '0339', '3049', '3120', '6014']
    finalDoc = finalDoc.filter(row =>
        rubrics.includes(row['Rúbrica'])
    )

    return { monthRef: monthRef.str, wageRef, finalDoc }
}

function convertToCorrectWage(wageRef, clauseValue) {
    const fullWage = ((wageRef * 180) + clauseValue) / 180
    return fullWage / wageRef
}

function compareHours(hours, paycheckHours) {
    // comparação das horas do contracheque e Hour Flow, com margem de erro de +-0,02
    if (hours >= (paycheckHours - 0.02) && hours <= (paycheckHours + 0.02)) {
        return { status: true }
    } else {
        return {
            status: false,
            diff: paycheckHours - hours
        }
    }
}

function compareValues(value, paycheckValue) {
    // comparação dos valores do contracheque e Hour Flow, com margem de erro de +-10
    if (value >= (paycheckValue - 10) && value <= (paycheckValue + 10)) {
        return { status: true }
    } else {
        return {
            status: false,
            diff: paycheckValue - value
        }
    }
}

// comparativo dos dados
function comparePayCheckData(paycheck, receivables) {

    const data = paycheck.finalDoc
    const wage = paycheck.wageRef
    const overtimeRubrics = ['0141', '0336', '0338', '0339']

    const parseBR = s => parseFloat(s.replace(/\./g, '').replace(',', '.'))
    const clause25 = data.find(item => item.Rúbrica === '6014')
    const factor = convertToCorrectWage(wage, parseBR(clause25.Valor))  // retorna a razão entre o salario hora do CQ e o salário hora com a clausula 25, para calcular as HEs corretamente

    // --------------------------------------------- preparação de valores ---------------------------------------------------------------------------
    const correctedReceivables = receivables.map(item => {
        if (overtimeRubrics.includes(item.rubric)) {
            return {
                ...item,
                value: roundCurrency(item.value * factor, 2)
            }
        }
        return item
    })

    const overtimeTotal = correctedReceivables
        .filter(item => overtimeRubrics.includes(item.rubric))
        .reduce((total, item) => total + item.value, 0)

    const nightShift = correctedReceivables
        .find(item => item.rubric === '3120')

    // --------------------------------------------- iteração para cada rúbrica -----------------------------------------------------------------------
    let result = []
    for (const items of correctedReceivables) {
        const paycheckItem = data.find(item => item.Rúbrica === items.rubric)
        if (!paycheckItem) continue

        const hoursNumber = parseBR(paycheckItem.Unidade)
        const valueNumber = parseBR(paycheckItem.Valor)

        let compareObj = {
            rubric: items.rubric,
            label: items.label,
            paycheckHours: hoursNumber,
            paycheckValue: valueNumber
        }

        // --------------------------------------------- verificação para as rúbricas de hora extra ---------------------------------------------
        if (overtimeRubrics.includes(items.rubric)) {
            // comparação das horas
            const hoursComparison = compareHours(items.hours, hoursNumber)
            compareObj.hours = items.hours
            compareObj.hoursStatus = hoursComparison.status
            if (!hoursComparison.status) {
                compareObj.hoursDiff = hoursComparison.diff
            }

            // comparação das valores
            const valuesComparison = compareValues(items.value, valueNumber)
            compareObj.value = roundCurrency(items.value, 2)
            compareObj.valueStatus = valuesComparison.status
            if (!valuesComparison.status) {
                compareObj.valuesDiff = roundCurrency(valuesComparison.diff, 2)
            }
            // --------------------------------------------- verificação para a rúbrica de turno noturno ---------------------------------------------
        } else if (items.rubric === '3120') {
            // comparação das horas
            const hoursComparison = compareHours(items.hours, hoursNumber)
            compareObj.hours = items.hours
            compareObj.hoursStatus = hoursComparison.status
            if (!hoursComparison.status) {
                compareObj.hoursDiff = hoursComparison.diff
            }

            // comparação das valores
            const valuesComparison = compareValues(items.value, valueNumber)
            compareObj.value = roundCurrency(items.value, 2)
            compareObj.valueStatus = valuesComparison.status
            if (!valuesComparison.status) {
                compareObj.valuesDiff = roundCurrency(valuesComparison.diff, 2)
            }
            // --------------------------------------------- verificação para a rúbrica de DSR ---------------------------------------------
        } else if (items.rubric === '3049') {
            // comparação das valores
            const correctedDSRValue = (overtimeTotal + nightShift.value) / items.workingDays * items.dsr
            const valuesComparison = compareValues(correctedDSRValue, valueNumber)
            compareObj.value = roundCurrency(correctedDSRValue, 2)
            compareObj.valueStatus = valuesComparison.status
            if (!valuesComparison.status) {
                compareObj.valuesDiff = roundCurrency(valuesComparison.diff, 2)
            }
        }

        result.push(compareObj)
    }

    return result
}

module.exports = { extractPaycheckData, comparePayCheckData }