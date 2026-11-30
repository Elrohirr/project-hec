const mongoose = require('mongoose')
const { StatusCodes } = require('http-status-codes')

const Overtime = require('../models/Overtime')
const BankCompensation = require('../models/BankCompensation')
const DebtBank = require('../models/DebtBank')

const { findEligibleOvertimes, confirmCompensationService, revertDebtEntries } = require('../services/bankService')
const { getClosedMonthCutoff } = require('../domains/bankDomain')

const { BadRequestError, NotFoundError } = require('../errors')

// --------------------------- Realiza a simulação de um banco de hroas, sem gravar no banco -----------------------------------------------------
const simulateBankCompensation = async (req, res) => {
    const { user: { userId }, body: { date } } = req
    const hoursNeeded = (req.body.hoursNeeded || '08:00').trim()
    // validações de data e formato de hora estão em findElegiblesOvertimes
    const entries = await findEligibleOvertimes(userId, hoursNeeded, date)
    res.status(StatusCodes.OK).json(entries)
}

// --------------------------- Cria um documento de banco de horas, alterando as horas extras que forem selecionadas -----------------------------------------------------
const confirmBankCompensation = async (req, res) => {
    const { user: { userId }, body: { date } } = req
    const hoursNeeded = (req.body.hoursNeeded || '08:00').trim()
    // validações de data e formato de hora estão em findElegiblesOvertimes
    const bankCompensation = await confirmCompensationService(userId, hoursNeeded, date)
    res.status(StatusCodes.CREATED).json(bankCompensation)
}

// --------------------------- GET todos os registros de banco de horas -----------------------------------------------------
const getAllBankCompensation = async (req, res) => {
    const { user: { userId } } = req
    const actualDate = getClosedMonthCutoff(Date.now())

    const bankedMinutesTotal = (await Overtime.aggregate([
        { $match: { createdBy: new mongoose.Types.ObjectId(userId), date: { $gte: actualDate } } },
        { $group: { _id: null, balance: { $sum: { $subtract: ["$bankedMinutes", "$compensatedMinutes"] } } } }
    ]))[0] || { balance: 0 }

    const totalValueCompensated = (await Overtime.aggregate([
        { $match: { createdBy: new mongoose.Types.ObjectId(userId) } },
        { $group: { _id: null, compensatedValue: { $sum: "$compensatedValue" } } }
    ]))[0] || { compensatedValue: 0 }

    const totalValueCompensatedByTier = (await Overtime.aggregate([
        { $match: { createdBy: new mongoose.Types.ObjectId(userId), compensatedValue: { $gt: 0 } } },
        {
            $group: {
                _id: null,
                he50minutes: { $sum: "$distributionMinutes.he50minutes" },
                he75minutes: { $sum: "$distributionMinutes.he75minutes" },
                he100minutes: { $sum: "$distributionMinutes.he100minutes" },
                value50: { $sum: "$values.valueHe50" },
                value75: { $sum: "$values.valueHe75" },
                value100: { $sum: "$values.valueHe100" },
                compensatedMinutesHe50: { $sum: "$compensatedMinutesByTier.he50minutes" },
                compensatedMinutesHe75: { $sum: "$compensatedMinutesByTier.he75minutes" },
                compensatedMinutesHe100: { $sum: "$compensatedMinutesByTier.he100minutes" }
            }
        },
        {
            // stage 1: calculo dos ratios
            $addFields: {
                valueByMinute50: {
                    $cond: { if: { $eq: ["$he50minutes", 0] }, then: 0, else: { $divide: ["$value50", "$he50minutes"] } }
                },
                valueByMinute75: {
                    $cond: { if: { $eq: ["$he75minutes", 0] }, then: 0, else: { $divide: ["$value75", "$he75minutes"] } }
                },
                valueByMinute100: {
                    $cond: { if: { $eq: ["$he100minutes", 0] }, then: 0, else: { $divide: ["$value100", "$he100minutes"] } }
                },
            }
        },
        {
            // stage 2: calculo de valores por tier
            $addFields: {
                valueLost50: { $multiply: ["$valueByMinute50", "$compensatedMinutesHe50"] },
                valueLost75: { $multiply: ["$valueByMinute75", "$compensatedMinutesHe75"] },
                valueLost100: { $multiply: ["$valueByMinute100", "$compensatedMinutesHe100"] }
            }
        },
        {
            // stage 3: shape final, enviado ao response
            $project: {
                _id: 0,
                valueLost50: 1,
                valueLost75: 1,
                valueLost100: 1
            }
        }
    ]))[0]

    const bankCompensation = await BankCompensation.find({ createdBy: userId }).sort('-date')
    res.status(StatusCodes.OK).json({
        bankedMinutesTotal,
        totalValueCompensatedByTier,
        totalValueCompensated,
        bankCompensation
    })
}

// --------------------------- Cancela um registro de banco de horas, restaurando as horas extras relacionadas -----------------------------------------------------
const cancelBankCompensation = async (req, res) => {
    const { user: { userId }, params: { id: bankCompId } } = req
    const session = await mongoose.startSession()
    try {
        const result = await session.withTransaction(async () => {
            const bankCompensation = await BankCompensation.findOne({ createdBy: userId, _id: bankCompId }).session(session)

            // validações para se o banco de horas está valido para cancelamento
            if (!bankCompensation) throw new NotFoundError('Banco de horas não encontrado')
            if (bankCompensation.status === 'cancelled') throw new BadRequestError('Banco de hora selecionado já se encontra cancelado')
            if (await DebtBank.findOne({ originCompensation: bankCompId }).session(session)) throw new BadRequestError('Essa compensação possui uma dívida. Necesário cancelar a dívida primeiro antes de cancelar o banco.')

            // iteração sobre cada documento de overtime dentro de entries para restaurar ao valor original
            for (const overtime of bankCompensation.entries) {
                await Overtime.findByIdAndUpdate(
                    overtime.overtimeId,
                    {
                        $inc: {
                            compensatedMinutes: -overtime.minutesUsed,
                            "compensatedMinutesByTier.he50minutes": -overtime.minutesUsedByTier.he50,
                            "compensatedMinutesByTier.he75minutes": -overtime.minutesUsedByTier.he75,
                            "compensatedMinutesByTier.he100minutes": -overtime.minutesUsedByTier.he100,
                            compensatedValue: -overtime.valueLost
                        }
                    }, { runValidators: true, session }
                )
            }
            await BankCompensation.findOneAndDelete({ createdBy: userId, _id: bankCompId }).session(session)
        })
        res.status(StatusCodes.OK).json({ msg: 'Banco de horas cancelado com sucesso' })
    } finally {
        await session.endSession()
    }
}

const getAllDebtBank = async (req, res) => {
    const { user: { userId } } = req
    const debtBank = await DebtBank.find({ createdBy: userId }).sort('-date')
    res.status(StatusCodes.OK).json(debtBank)
}

// --------------------------- Cancela uma dívida, devolvendo às HE o que ela havia abatido -----------------------------------------------------
const cancelDebt = async (req, res) => {
    const { user: { userId }, params: { id: debtId } } = req
    const session = await mongoose.startSession()
    try {
        await session.withTransaction(async () => {
            const debt = await DebtBank.findOne({ _id: debtId, createdBy: userId }).session(session)
            if (!debt) throw new NotFoundError('Dívida não encontrada')

            await revertDebtEntries(debt, session)
            await DebtBank.deleteOne({ _id: debt._id }, { session })
        })
        res.status(StatusCodes.OK).json({ msg: 'Dívida cancelada com sucesso' })
    } finally {
        await session.endSession()
    }
}

module.exports = {
    simulateBankCompensation, confirmBankCompensation,
    getAllBankCompensation, cancelBankCompensation, getAllDebtBank, cancelDebt
}