const mongoose = require('mongoose')
const { StatusCodes } = require("http-status-codes");

const User = require("../models/User")
const Overtime = require('../models/Overtime')
const NightShift = require('../models/NightShift')
const MealVoucher = require('../models/MealVoucher');
const BankCompensation = require('../models/BankCompensation')
const DebtBank = require('../models/DebtBank')
const Wage = require('../models/Wage')

const { createWageService } = require('../services/userService')
const { defineValue } = require('../domains/overtimeDomain')
const { defineNightValue } = require('../domains/nightShiftDomain')
const { calcValueLost } = require('../domains/bankDomain')
const { validateDate } = require('../utils/validators');
const { roundCurrency } = require('../utils/tools')

const { BadRequestError, NotFoundError } = require("../errors");

async function checkPassword(userId, password) {
    const userPassword = await User.findById(userId).select('password')
    const isPasswordCorrect = await userPassword.comparePassword(password)
    if (!isPasswordCorrect) throw new BadRequestError("Senha atual e senha digitada não conferem.")
}

// -------------------------------------------- atualização do perfil de um usuário ------------------------------------------
const updateProfile = async (req, res) => {
    const { body: { name, surname, email, password }, user: { userId } } = req;

    if (!password) throw new BadRequestError('Por favor, digite a senha para prosseguir com a atualização.')

    // update parcial
    const updateFields = {};
    if (name !== undefined) {
        const trimmedName = name.trim();
        if (trimmedName === "")
            throw new BadRequestError("Nome não pode ser vazio.");
        updateFields.name = trimmedName;
    }
    if (surname !== undefined) {
        const trimmedSurname = surname.trim();
        if (trimmedSurname === "")
            throw new BadRequestError("Sobrenome não pode ser vazio.");
        updateFields.surname = trimmedSurname;
    }
    if (email !== undefined) {
        const trimmedEmail = email.trim();
        if (trimmedEmail === "")
            throw new BadRequestError("E-mail não pode ser vazio.");
        updateFields.email = trimmedEmail;
    }

    if (Object.keys(updateFields).length === 0)
        throw new BadRequestError("Nenhum campo enviado para atualização");

    // checagem de senha para confirmar atualização de perfil
    await checkPassword(userId, password)

    const user = await User.findByIdAndUpdate(userId, updateFields, {
        returnDocument: "after",
        runValidators: true,
    }).select("-password");
    res.status(StatusCodes.OK).json(user);
};

// -------------------------------------------- atualização da senha de um usuário ------------------------------------------
const updatePassword = async (req, res) => {
    const { body: { currentPassword, newPassword }, user: { userId } } = req;
    if (newPassword === "") throw new BadRequestError("Digite uma senha de no mínimo 4 caracteres.")

    const userPassword = await User.findById(userId).select('password')
    const isPasswordCorrect = await userPassword.comparePassword(currentPassword)
    if (!isPasswordCorrect) throw new BadRequestError("Senha atual e senha digitada não conferem.")

    userPassword.password = newPassword; await userPassword.save()
    res.status(StatusCodes.OK).json({ msg: "Senha alterada com sucesso" });
};

// -------------------------------------------- deleta a conta de um usuário ------------------------------------------
const deleteAccount = async (req, res) => {
    const session = await mongoose.startSession()
    try {
        const result = await session.withTransaction(async () => {
            const { body: { password }, user: { userId } } = req
            const userPassword = await User.findById(userId).select('password').session(session)

            const isPasswordCorret = await userPassword.comparePassword(password)
            if (!isPasswordCorret) throw new BadRequestError("Senha inválida.")

            await Overtime.deleteMany({ createdBy: userId }, { session })
            await NightShift.deleteMany({ createdBy: userId }, { session })
            await MealVoucher.deleteMany({ createdBy: userId }, { session })
            await BankCompensation.deleteMany({ createdBy: userId }, { session })
            await Wage.deleteMany({ createdBy: userId }, { session })
            await User.findByIdAndDelete(userId, { session })
        })
        res.status(StatusCodes.OK).json({ msg: "Conta deletada com sucesso. Redirecionando para tela de login." })
    }
    finally {
        await session.endSession()
    }
};

// -------------------------------------------- pega todos os valores de salários horas de um usuário ------------------------------------------
const getAllHourlyWages = async (req, res) => {
    const userId = req.user.userId
    const wage = await Wage.find({ createdBy: userId })
    res.status(StatusCodes.OK).json(wage)
}

// -------------------------------------------- cria um valor de salário-hora de um usuário ------------------------------------------
const createHourlyWage = async (req, res) => {
    const { body: { wage, date }, user: { userId } } = req

    // busca os vizinhos, caso exista, fará comparações com os valores e datas vigências
    const prevWage = await Wage.findOne({ createdBy: userId, effectiveFrom: { $lt: date } }).sort({ effectiveFrom: -1 })
    const nextWage = await Wage.findOne({ createdBy: userId, effectiveFrom: { $gt: date } }).sort({ effectiveFrom: 1 })
    if (prevWage && prevWage.wage > wage) throw new BadRequestError('O novo salário-hora não pode ser menor que o último valor vigente pela data inserida.')
    if (nextWage && nextWage.wage < wage) throw new BadRequestError('O novo salário-hora não pode ser maior do que o próximo valor vigente pela data inserida.')

    // definição do novo salário e criação di registro
    const createFields = createWageService(userId, wage, date)
    const newWage = await Wage.create(createFields)
    res.status(StatusCodes.CREATED).json({ msg: 'Novo valor de saláio hora criado. Lembre-se que os registros de hora estra e turno noturno não são editados com essa mudança.', newWage })
}

// -------------------------------------------- atualiza um valor de salário-hora de um usuário (apenas data de vigência) ------------------------------------------
const updateHourlyWage = async (req, res) => {
    const { body: { effectiveFrom }, params: { id: wageId }, user: { userId } } = req
    const formattedDate = validateDate(effectiveFrom)
    if (formattedDate.getTime() > new Date().getTime()) throw new BadRequestError('Não é permitido atualizar valores para uma data futura.')

    const session = await mongoose.startSession()
    try {
        const result = await session.withTransaction(async () => {
            const wage = await Wage.findOne({ createdBy: userId, _id: wageId }).session(session)
            if (!wage) throw new NotFoundError('Valor de salário-hora não encontrado.')
            if (formattedDate.getTime() === wage.effectiveFrom.getTime()) throw new BadRequestError('Mesma data do salário-hora, nada a alterar.')

            // resgate dos registros vizinhos e bloqueadores de limite de data
            const prevWage = await Wage.findOne({ createdBy: userId, effectiveFrom: { $lt: wage.effectiveFrom } }).sort({ effectiveFrom: -1 }).limit(1).session(session)
            const nextWage = await Wage.findOne({ createdBy: userId, effectiveFrom: { $gt: wage.effectiveFrom } }).sort({ effectiveFrom: 1 }).limit(1).session(session)
            if (prevWage && formattedDate.getTime() <= prevWage.effectiveFrom.getTime()) throw new BadRequestError('Nova data não pode ser antes ou igual a data vigente do salário-hora anterior.')
            if (nextWage && formattedDate.getTime() >= nextWage.effectiveFrom.getTime()) throw new BadRequestError('Nova data não pode ser depois ou igual a data vigente do próximo salário-hora.')

            let flowDirection = {}
            let wageObject = {}
            if (wage.effectiveFrom.getTime() < formattedDate.getTime()) {
                // ramo "para frente"
                if (
                    !prevWage &&
                    (await Overtime.exists({ createdBy: userId, date: { $gte: wage.effectiveFrom, $lt: formattedDate } }).session(session) ||
                        await NightShift.exists({ createdBy: userId, date: { $gte: wage.effectiveFrom, $lt: formattedDate } }).session(session))) {
                    throw new BadRequestError('Não é possível mover o salário para frente pois há registros hora extra ou turno noturno que ficariam sem salário.')
                }
                flowDirection.$gte = wage.effectiveFrom
                flowDirection.$lt = formattedDate
                wageObject.wage = prevWage?.wage ?? null
                wageObject.wageId = prevWage?._id ?? null
            } else {
                // ramo "para trás"
                flowDirection.$gte = formattedDate
                flowDirection.$lt = wage.effectiveFrom
                wageObject.wage = wage.wage
                wageObject.wageId = wage._id
            }

            // pega os registros que precisam ser recalculados
            const overtimeRegisters = await Overtime.find({ createdBy: userId, date: { $gte: flowDirection.$gte, $lt: flowDirection.$lt } })
                .select(['_id', 'wageId', 'wageAtCalculation', 'distributionMinutes', 'compensatedMinutes'])
                .session(session).lean()
            const nightShiftRegisters = await NightShift.find({ createdBy: userId, date: { $gte: flowDirection.$gte, $lt: flowDirection.$lt } })
                .select(['_id', 'wageId', 'wageAtCalculation', 'nightMinutesReduced', 'nightShiftValue'])
                .session(session).lean()

            // recálculo dos turnos noturnos
            for (const nightShift of nightShiftRegisters) {
                const updateFields = {
                    wageId: wageObject.wageId,
                    wageAtCalculation: wageObject.wage,
                    nightShiftValue: defineNightValue(nightShift.nightMinutesReduced, wageObject.wage)
                }

                await NightShift.findOneAndUpdate({ createdBy: userId, _id: nightShift._id },
                    updateFields, {
                    returnDocument: 'after',
                    runValidators: true,
                    session
                })
            }

            // recálculo das horas extras
            let changedOvertimes = []
            for (const overtime of overtimeRegisters) {
                const updateFields = {
                    wageId: wageObject.wageId,
                    wageAtCalculation: wageObject.wage,
                    values: defineValue(overtime.distributionMinutes, wageObject.wage)
                }

                const changed = await Overtime.findOneAndUpdate({ createdBy: userId, _id: overtime._id },
                    updateFields, {
                    returnDocument: 'after',
                    runValidators: true,
                    session
                })

                changedOvertimes.push({ id: changed._id, values: changed.values, distributionMinutes: changed.distributionMinutes })
            }

            // ---------- recálculo das compensações e absorções das HEs revaloradas ----------
            const changedById = new Map(changedOvertimes.map((o) => [o.id.toString(), o]))
            const changedIds = changedOvertimes.map((o) => o.id)
            let recalculatedCompensations = 0
            let recalculatedDebts = 0

            if (changedIds.length > 0) {
                // compensações ATIVAS (as canceladas já tiveram o efeito revertido) e dívidas (qualquer status) que tocam as HEs revaloradas
                const compensations = await BankCompensation.find({
                    createdBy: userId,
                    status: 'active',
                    'entries.overtimeId': { $in: changedIds }
                }).session(session)

                const debts = await DebtBank.find({
                    createdBy: userId,
                    'entriesOvertime.overtimeId': { $in: changedIds }
                }).session(session)

                // soma do valueLost por HE, considerando TODAS as entries (compensações + absorções)
                const lostByOvertime = new Map()

                // revalora as entries cuja HE foi revalorada; devolve true se alguma mudou
                const revalueEntries = (entries) => {
                    let touched = false
                    for (const entry of entries) {
                        const target = changedById.get(entry.overtimeId.toString())
                        if (!target) continue // entry de HE fora da faixa: não muda e não entra na soma

                        const { byTier, total } = calcValueLost(entry.minutesUsedByTier, target.values, target.distributionMinutes)
                        entry.valueLostByTier = byTier
                        entry.valueLost = total
                        touched = true

                        const key = entry.overtimeId.toString()
                        lostByOvertime.set(key, (lostByOvertime.get(key) || 0) + total)
                    }
                    return touched
                }

                for (const compensation of compensations) {
                    if (revalueEntries(compensation.entries)) {
                        compensation.markModified('entries')
                        await compensation.save({ session })
                        recalculatedCompensations++
                    }
                }

                for (const debt of debts) {
                    if (revalueEntries(debt.entriesOvertime)) {
                        debt.markModified('entriesOvertime')
                        await debt.save({ session })
                        recalculatedDebts++
                    }
                }

                // compensatedValue de cada HE afetada = soma de todas as entries (idempotente, sem acúmulo de ponto flutuante)
                for (const [overtimeId, lost] of lostByOvertime) {
                    await Overtime.updateOne(
                        { _id: overtimeId, createdBy: userId },
                        { $set: { compensatedValue: roundCurrency(lost, 2) } },
                        { session }
                    )
                }
            }

            // atualiza a data do salário-hora
            const newWage = await Wage.findOneAndUpdate({ createdBy: userId, _id: wageId },
                { effectiveFrom: formattedDate }, {
                returnDocument: 'after',
                runValidators: true,
                session
            })

            return {
                wage: newWage,
                overtimes: overtimeRegisters.length,
                nightShifts: nightShiftRegisters.length,
                compensations: recalculatedCompensations,
                debts: recalculatedDebts

            }
        })
        res.status(StatusCodes.OK).json(result)
    } finally {
        await session.endSession()
    }
}

// -------------------------------------------- deleta um valor de salário-hora de um usuário ------------------------------------------
const deleteHourlyWage = async (req, res) => {
    const session = await mongoose.startSession()
    try {
        const result = await session.withTransaction(async () => {
            const { user: { userId }, params: { id: wageId } } = req

            const wage = await Wage.findOne({ createdBy: userId, _id: wageId }).session(session)
            if (!wage) throw new NotFoundError('Registro de salário-hora não encontrado')

            // bloqueios
            const totalWages = await Wage.countDocuments({ createdBy: userId }).session(session)
            if (totalWages <= 1) throw new BadRequestError('Não é possível ficar sem valor de salário-hora. Caso queira apagar este salário, crie um novo e apague este depois.')
            if (await Overtime.exists({ createdBy: userId, wageId: wageId }).session(session)) throw new BadRequestError('Há registros de hora extra que estão utilizando este salário. Favor deletar os registros antes de apagar o valor de salário-hora.')
            if (await NightShift.exists({ createdBy: userId, wageId: wageId }).session(session)) throw new BadRequestError('Há registros de turno noturno que estão utilizando este salário. Favor deletar os registros antes de apagar o valor de salário-hora.')

            // exclusão
            const deletedWage = await Wage.findOneAndDelete({ createdBy: userId, _id: wageId }, { session: session })
            return deletedWage
        })
        res.status(StatusCodes.OK).json({ msg: 'Salário-hora deletado com sucesso!', result })
    } finally {
        await session.endSession()
    }
}

module.exports = {
    updateProfile, updatePassword, deleteAccount,
    createHourlyWage, getAllHourlyWages, updateHourlyWage,
    deleteHourlyWage
};
