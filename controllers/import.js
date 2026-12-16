const { StatusCodes } = require('http-status-codes')

const { createOvertimeService } = require('../services/overtimeService')
const { createNightShiftService } = require('../services/nightShiftService')
const { confirmCompensationService, checkForDebts } = require('../services/bankService')
const { overtimeReceivableService, overtimeNetReceivableService, nightShiftReceivableService, dsrReceivableService } = require('../services/receivablesService')

const { extractTableFromPdf } = require('../services/pdf/pdfService')
const { extractPointData, getRegistersByDay } = require('../services/pdf/pointPDFService')
const { extractPaycheckData, comparePayCheckData } = require('../services/pdf/paycheckPDFService')

const { timeToMinutes, minutesToTime, timetoNumber } = require('../utils/time')
const { intDateFormatToBR } = require('../utils/date')

const { BadRequestError } = require('../errors')

// converte o crédito do ponto em minutos realmente trabalhados, considerando a dívida aberta:
// a parte do crédito que paga dívida vale 1 a 1; o que passar disso vale em dobro
function creditToWorkedMinutes(creditMinutes, debtMinutes) {
    if (creditMinutes <= debtMinutes) return { workedMinutes: creditMinutes }
    const excess = creditMinutes - debtMinutes
    if (excess % 2 !== 0) return { error: true }
    return { workedMinutes: debtMinutes + excess / 2 }
}

function buildRejection(register, error) {
    return {
        type: register.type,
        date: register.date,
        msg: error.code === 11000
            ? `${register.type} do dia ${intDateFormatToBR(register.date)} já cadastrada no sistema.`
            : error.message
    }
}

function getPaycheckScope(monthRef) {
    if (!monthRef) throw new BadRequestError('Data referência não enviado no extrato do contracheque.')
    const [month, year] = monthRef.split('/')

    if (month.length !== 2) throw new BadRequestError('Mês referência fora do formato MM/YYYY.')
    if (year.length !== 4) throw new BadRequestError('Ano referência fora do formato MM/YYYY.')

    const monthN = Number(month)
    if (monthN > 12 || monthN < 1) throw new BadRequestError('Mês fora do intervalo permitido.')
    const yearN = Number(year)

    const startDate = new Date(Date.UTC(yearN, monthN - 1, 1))
    const endDate = new Date(Date.UTC(yearN, monthN - 1, 31))

    return { $gte: startDate, $lt: endDate }
}

// --------------------------- extrai dados do pdf do ponto e monta a preview --------------------------------
const importPointPreview = async (req, res) => {
    if (!req.file?.buffer) throw new BadRequestError('Arquivo não enviado.')
    const buffer = req.file.buffer
    const data = await extractTableFromPdf(buffer)
    const pointData = extractPointData(data)
    const preview = getRegistersByDay(pointData)

    res.status(StatusCodes.OK).json({ array: preview })
}

// usa vários serviços de criação de hora extra, adicional noturno e banco de horas a partir do resultado do import do pdf do ponto --------------------------------
const confirmPointImport = async (req, res) => {
    const { body: { registers }, user: { userId } } = req
    if (!registers) throw new BadRequestError('Por favor, envie a lista de dias.')

    let created = []
    let rejected = []
    for (let i = 0; i <= registers.length - 1; i++) {
        // ------------------------------------------------ cria o registro de compensação - tem precedencia à hora extra ------------------------------------------------------
        if (registers[i].type === 'Compensação') {
            try {
                const result = await confirmCompensationService(userId, registers[i].hoursNeeded, registers[i].date)
                // confirmCompensationService devolve { bankCompensation } ou { bankCompensation, debt } quando há compensação, ou { debt }
                // quando não há HE elegível (nenhum documento de compensação criado).
                if (result && result.bankCompensation) {
                    created.push(result.bankCompensation)
                } else if (result && result.debt) {
                    created.push(result.debt)
                }
            } catch (error) {
                rejected.push(buildRejection(registers[i], error))
            }
            // --------------------- cria os registros de horas extra em dias de trabalho normal (prorrogações/antecipações) -----------------------------------------
        } else if (registers[i].type === 'Hora extra' && Object.hasOwn(registers[i], 'creditForm')) {
            try {
                const debtMinutes = await checkForDebts(userId, registers[i].date)
                const { workedMinutes, error } = creditToWorkedMinutes(timeToMinutes(registers[i].workedHours), debtMinutes)
                if (error) {
                    rejected.push({
                        type: registers[i].type,
                        date: registers[i].date,
                        msg: `Crédito do dia ${registers[i].date} inconsistente com as dívidas abertas. Verifique o ponto com o administrador.`
                    })
                } else {
                    const overtime = await createOvertimeService({
                        date: registers[i].date,
                        workedHours: minutesToTime(workedMinutes),
                        userId
                    })
                    created.push(overtime)
                }
            } catch (error) {
                rejected.push(buildRejection(registers[i], error))
            }
            // ------------------------------------ cria os registros de horas extra de feriado ou férias ------------------------------------------------------
        } else if (registers[i].type === 'Hora extra') {
            const createFields = {
                date: registers[i].date,
                workedHours: registers[i].workedHours,
                isDayOff: registers[i].isDayOff,
                isHoliday: registers[i].isHoliday,
                userId: userId
            }
            try {
                const overtime = await createOvertimeService(createFields)
                created.push(overtime)
            } catch (error) {
                rejected.push(buildRejection(registers[i], error))
            }
            // ------------------------------------------------ cria o registro do turno noturno ------------------------------------------------------
        } else if (registers[i].type === 'Turno noturno') {
            const createFields = {
                date: registers[i].date,
                nightHoursClock: registers[i].nightHours,
                userId
            }
            try {
                const nightShift = await createNightShiftService(createFields)
                created.push(nightShift)
            } catch (error) {
                rejected.push(buildRejection(registers[i], error))
            }
            // ------------------------------------------------ para types desconhecidos e que não são type === compensação -> envia ao rejected ------------------------------------------------------
        } else {
            const unknowFields = {
                type: 'Desconhecido',
                docType: registers[i].type,
                date: registers[i].date,
                msg: 'Registro desconhecido. Necessário verificação manual'
            }
            rejected.push(unknowFields)
        }
    }
    res.status(StatusCodes.OK).json({ created, rejected })
}

const importPaycheckPreview = async (req, res) => {
    if (!req.file?.buffer) throw new BadRequestError('Arquivo não enviado.')
    const buffer = req.file.buffer
    const data = await extractTableFromPdf(buffer)
    const paycheckData = extractPaycheckData(data)
    res.status(StatusCodes.OK).json(paycheckData)
}

const comparePaycheck = async (req, res) => {
    const { body: { paycheck }, user: { userId } } = req
    if (!paycheck) throw new BadRequestError('Por favor, envie a leitura do contracheque.')

    const scope = getPaycheckScope(paycheck.monthRef)

    const [overtimeReceivables, overtimeNetReceivables, nightShiftReceivables, dsrReceivables] = await Promise.all([
        overtimeReceivableService(userId, scope),
        overtimeNetReceivableService(userId, scope),
        nightShiftReceivableService(userId, scope),
        dsrReceivableService(userId, scope)
    ])

    const receivables = [
        {
            label: "HE- 100 %", rubric: '0141',
            hours: timetoNumber(minutesToTime(overtimeReceivables.distribution.heHoliday)) || 0,
            value: overtimeReceivables.values.valueHeHoliday || 0
        },
        {
            label: "Enc. Banco Horas 50%", rubric: '0336',
            hours: timetoNumber(minutesToTime(overtimeNetReceivables.netHe50minutes)) || 0,
            value: (overtimeReceivables.values.valueHe50 - overtimeNetReceivables.valueLost50) || 0
        },
        {
            label: "Enc. Banco Horas 75%", rubric: '0338',
            hours: timetoNumber(minutesToTime(overtimeNetReceivables.netHe75minutes)) || 0,
            value: (overtimeReceivables.values.valueHe75 - overtimeNetReceivables.valueLost75) || 0
        },
        {
            label: "Enc. Banco Horas 100%", rubric: '0339',
            hours: timetoNumber(minutesToTime(overtimeNetReceivables.netHe100minutes - overtimeReceivables.distribution.heHoliday)) || 0,
            value: (overtimeReceivables.values.valueHe100 - overtimeNetReceivables.valueLost100 - overtimeReceivables.values.valueHeHoliday) || 0
        },
        {
            label: "HE-DSR sobre Adicionais", rubric: '3049',
            value: dsrReceivables.dsrValue || 0,
            daysInMonth: dsrReceivables.daysInMonth,
            dsr: dsrReceivables.dsr,
            workingDays: dsrReceivables.workingDays
        },
        {
            label: "Adic-Noturno", rubric: '3120',
            hours: timetoNumber(minutesToTime(nightShiftReceivables.nightMinutesReduced)) || 0,
            value: nightShiftReceivables.nightShiftValue || 0
        }
    ]

    const result = comparePayCheckData(paycheck, receivables)

    res.status(StatusCodes.OK).json(result)
}

module.exports = {
    importPointPreview, confirmPointImport,
    importPaycheckPreview, comparePaycheck
}