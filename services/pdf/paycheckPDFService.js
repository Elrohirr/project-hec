const { clearEmptyStr, getLimitLines, getItemsBetweenLimits, groupItemsByY, mapItemsToColumns } = require('../pdf/pdfUtils')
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

    const finalDoc = mapItemsToColumns(itemArray, map)
    return { monthRef: monthRef.str, wageRef, finalDoc }
}

module.exports = { extractPaycheckData }