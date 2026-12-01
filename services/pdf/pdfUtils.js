const { BadRequestError } = require('../../errors')

// funções utilizadas na extração de dados dos PDFs de espelho do ponto e contracheque

// ---------------------------------------- remove strs vazias do PDF -------------------------------------------------
function clearEmptyStr(data) {
    for (let i = data.length - 1; i >= 0; i--) {
        if (data[i].str === ' ' || data[i].str === '') {
            data.splice(i, 1)
        }
    }
    return data
}

// ---------------------------------------- pega a primeira e última linha de dato útil do PDF, com opções de modo (ponto ou CQ) ---------------------------------
function getLimitLines(data, typeOfImport) {
    let firstLine
    let lastLine

    if (typeOfImport === 'point') {
        firstLine = data.find(item =>
            item.str.startsWith('01/') &&
            Math.abs(item.x - 15.7) <= 1
        )

        lastLine = data.find(item => item.str.includes('Totais'))

    } else if (typeOfImport === 'paycheck') {
        firstLine = data.find(item => item.str === 'Rubrica')
        lastLine = data.find(item => item.str.includes('Total Proventos'))

    } else {
        throw new BadRequestError('Tipo de importação inválido.')
    }

    if (!firstLine || !lastLine) {
        throw new BadRequestError(
            typeOfImport === 'point'
                ? 'PDF não reconhecido como espelho de ponto.'
                : 'Rúbrica não encontrado no PDF do Contracheque.'
        )
    }

    return { firstLine, lastLine }
}

// ---------------------------------------- monta o array de dado e ordena por y --------------------------------------------------
function getItemsBetweenLimits(data, firstLine, lastLine) {
    return data
        .filter(item =>
            item.y >= firstLine.y - 1 &&
            item.y < lastLine.y - 1
        )
        .sort((a, b) => a.y - b.y)
}

// ------------------ agrupamento de y's próximos em uma lista de dias e ordenação dos x's para cada item dia do array -------------------------------------
function groupItemsByY(data, firstLine, lastLine) {
    let itemArray = []
    var tempArray = []

    for (let i = 0; i <= data.length - 1; i++) {
        if (data[i].y > lastLine.y - 1) {
            tempArray.sort(({ x: a }, { x: b }) => a - b)
            itemArray.push(tempArray)
            break
        }
        if (data[i].y >= firstLine.y - 1 && data[i].y <= firstLine.y + 1) {
            tempArray.push(data[i])
        }
        else {
            tempArray.sort(({ x: a }, { x: b }) => a - b)
            itemArray.push(tempArray)
            firstLine.y = data[i].y
            tempArray = []
            tempArray.push(data[i])
        }
    }

    return itemArray
}

// ----------------------------- realiza mapeamento conforme o mapa de coluna e x passado ---------------------------------------
function mapItemsToColumns(data, map) {
    const finalDoc = []

    for (const cell of data) {
        const row = {}

        for (const item of cell) {
            let minor = Infinity
            let column

            for (const reference of map) {
                const distance = Math.abs(item.x - reference.x)

                if (distance < minor) {
                    minor = distance
                    column = reference.column
                }
            }

            row[column] = item.str
        }

        finalDoc.push(row)
    }

    return finalDoc
}
module.exports = { clearEmptyStr, getLimitLines, getItemsBetweenLimits, groupItemsByY, mapItemsToColumns }