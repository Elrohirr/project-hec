const Wage = require('../models/Wage')

const { validateDate } = require('../utils/validators')
const { roundCurrency } = require('../utils/tools')

const { BadRequestError, NotFoundError } = require('../errors')

// ------------------------------- procura o salário vigente da data do registro -----------------------
async function getWageAt(userId, date, session = null) {
    const wage = await Wage.findOne({
        createdBy: userId,
        effectiveFrom: { $lte: date }
    })
        .sort({ effectiveFrom: -1 })
        .session(session)

    if (!wage) throw new NotFoundError('Valor de salário-hora não encontrado para a data do registro.')
    return wage
}

// ------------------------------- service para criar o objeto de salário-hora - usado em controller user.js e auth.js -----------------------
function createWageService(userId, wage, date) {
    // validações e bloqueios
    if (!date) throw new BadRequestError('Por favor, forneça a data de vigência do salário-hora.')
    if (typeof wage !== 'number' || Number.isNaN(wage) || wage <= 0 || wage >= 100) throw new BadRequestError('O valor do salário-hora precisa ser um número entre 0 e 100. Procure o campo \"Salário Hora\" no seu contracheque.')
    const formattedDate = validateDate(date)
    if (formattedDate.getTime() > new Date().getTime()) throw new BadRequestError('Não é permitido criar valores de salários-horas para datas futuras.')

    const createFields = {
        createdBy: userId,
        wage: roundCurrency(wage),
        effectiveFrom: formattedDate
    }
    return createFields
}

module.exports = { getWageAt, createWageService }