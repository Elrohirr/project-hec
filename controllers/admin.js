const mongoose = require('mongoose')
const { StatusCodes } = require('http-status-codes')

const User = require('../models/User')
const Overtime = require('../models/Overtime')
const NightShift = require('../models/NightShift')
const MealVoucher = require('../models/MealVoucher')
const MealVoucherConfig = require('../models/MealVoucherConfig')
const BankCompensation = require('../models/BankCompensation')
const Wage = require('../models/Wage')

const { revalueMealVoucherService } = require('../services/mealVoucherService')
const { getLabel } = require('../domains/mealVoucherDomain')
const { validateDate } = require('../utils/validators')

const { BadRequestError, NotFoundError } = require('../errors')

// ----------------- pega todas as configuração de tickets ------------------------------------
const getAllMealVoucherConfig = async (req, res) => {
    const config = await MealVoucherConfig.find({})
    res.status(StatusCodes.OK).json(config)
}

// ----------------- cria uma nova configuração de ticket vigente ------------------------------------
const createMealVoucherConfig = async (req, res) => {
    const { body: { code, unitValue, date } } = req
    if (typeof unitValue !== 'number' || unitValue <= 0) throw new BadRequestError('Valor do ticket precisa ser um número positivo')
    const formattedDate = validateDate(date)
    const label = getLabel(code)

    const session = await mongoose.startSession()
    try {
        const result = await session.withTransaction(async () => {

            // busca os vizinhos, caso exista, fará comparações com os valores e datas vigências
            const prevConfig = await MealVoucherConfig.findOne({ code: code, effectiveFrom: { $lt: formattedDate } }).sort({ effectiveFrom: -1 }).limit(1).session(session)
            const nextConfig = await MealVoucherConfig.findOne({ code: code, effectiveFrom: { $gt: formattedDate } }).sort({ effectiveFrom: 1 }).limit(1).session(session)
            if (prevConfig && prevConfig.unitValue > unitValue) throw new BadRequestError('A nova configuração de ticket não pode ser menor que o último valor vigente pela data inserida.')
            if (nextConfig && nextConfig.unitValue < unitValue) throw new BadRequestError('A nova configuração de ticket não pode ser maior do que o próximo valor vigente pela data inserida.')

            const createFields = {
                code,
                label: label.label,
                quantity: label.quantity,
                unitValue,
                effectiveFrom: formattedDate
            }

            const [config] = await MealVoucherConfig.create([createFields], { session })

            // recalculo dos mealVouchers existentes depois da data de vigência
            const dateRange = {
                $gte: config.effectiveFrom
            }
            const configObject = {
                code,
                unitValue: config.unitValue,
                quantity: config.quantity,
                configId: config._id,
            }
            if (nextConfig) {
                dateRange.$lt = nextConfig.effectiveFrom
            }

            const revalues = await revalueMealVoucherService(dateRange, configObject, session)

            return {
                config,
                updatedMealVouchers: revalues
            }
        })
        res.status(StatusCodes.CREATED).json(result)
    } finally {
        await session.endSession()
    }
}

// ----------------- atualiza a data de vigência de uma configuração de ticket ------------------------------------
const updateMealVoucherConfig = async (req, res) => {
    const { body: { effectiveFrom }, params: { id: configId } } = req
    const formattedDate = validateDate(effectiveFrom)
    if (formattedDate.getTime() > new Date().getTime()) throw new BadRequestError('Não é permitido atualizar valores para uma data futura.')

    const session = await mongoose.startSession()
    try {
        const result = await session.withTransaction(async () => {
            const config = await MealVoucherConfig.findOne({ _id: configId }).session(session)
            if (!config) throw new NotFoundError('Configuração de vale-refeição não encontrada.')
            if (formattedDate.getTime() === config.effectiveFrom.getTime()) throw new BadRequestError('Mesma data da configuração de vale-refeição, nada a alterar.')

            // resgate dos registros vizinhos e bloqueadores de limite de data
            const prevConfig = await MealVoucherConfig.findOne({ code: config.code, effectiveFrom: { $lt: config.effectiveFrom } }).sort({ effectiveFrom: -1 }).limit(1).session(session)
            const nextConfig = await MealVoucherConfig.findOne({ code: config.code, effectiveFrom: { $gt: config.effectiveFrom } }).sort({ effectiveFrom: 1 }).limit(1).session(session)
            if (prevConfig && formattedDate.getTime() <= prevConfig.effectiveFrom.getTime()) throw new BadRequestError('Nova data não pode ser antes ou igual a data vigente do salário-hora anterior.')
            if (nextConfig && formattedDate.getTime() >= nextConfig.effectiveFrom.getTime()) throw new BadRequestError('Nova data não pode ser depois ou igual a data vigente do próximo salário-hora.')

            let flowDirection = {}
            let configObject = {
                code: config.code,
                quantity: config.quantity,
            }
            if (config.effectiveFrom.getTime() < formattedDate.getTime()) {
                // ramo "para frente"
                if (
                    !prevConfig && (await MealVoucher.exists({ code: config.code, date: { $gte: config.effectiveFrom, $lt: formattedDate } }).session(session))) {
                    throw new BadRequestError('Não é possível mover a configuração para frente pois há registros de vale-refeição que ficariam sem valor.')
                }
                flowDirection.$gte = config.effectiveFrom
                flowDirection.$lt = formattedDate
                configObject.unitValue = prevConfig?.unitValue ?? null
                configObject.configId = prevConfig?._id ?? null
            } else {
                // ramo "para trás"
                flowDirection.$gte = formattedDate
                flowDirection.$lt = config.effectiveFrom
                configObject.unitValue = config.unitValue
                configObject.configId = config._id
            }

            const revalues = await revalueMealVoucherService(flowDirection, configObject, session)

            // atualiza a data da configuração do vale-refeição
            const newConfig = await MealVoucherConfig.findOneAndUpdate({ _id: config._id },
                { effectiveFrom: formattedDate }, {
                returnDocument: 'after',
                runValidators: true,
                session
            })

            return {
                newConfig,
                mealvouchersQtde: revalues
            }
        })
        res.status(StatusCodes.OK).json(result)
    } finally {
        await session.endSession()
    }
}

// ----------------- deleta uma configuração de ticket ------------------------------------
const deleteMealVoucherConfig = async (req, res) => {
    const { params: { id: configId } } = req
    const session = await mongoose.startSession()
    try {
        const result = await session.withTransaction(async () => {

            const config = await MealVoucherConfig.findOne({ _id: configId }).session(session)
            if (!config) throw new NotFoundError('Configuração de vale-refeição não encontrada.')

            // bloqueios
            const totalVouchers = await MealVoucherConfig.countDocuments({ code: config.code }).session(session)
            if (totalVouchers <= 1) throw new BadRequestError('Não é possível ficar sem configuração de vale-refeição por código.')
            if (await MealVoucher.exists({ configId: configId }).session(session)) throw new BadRequestError('Há registros de hora extra que estão utilizando este salário. Favor deletar os registros antes de apagar o valor de salário-hora.')

            // exclusão
            const deletedConfig = await MealVoucherConfig.findOneAndDelete({ _id: configId }, { session: session })
            return deletedConfig
        })
        res.status(StatusCodes.OK).json(result)
    } finally {
        await session.endSession()
    }
}

// ----------------- pega todos os usuários cadastrados ------------------------------------
const getAllUsers = async (req, res) => {
    const users = await User.find({}).select(['-wage', '-password'])
    res.status(StatusCodes.OK).json(users)
}

// ----------------- deleta usuários e seus registros do sistema -------------------------------------------
const deleteUser = async (req, res) => {
    const session = await mongoose.startSession()
    try {
        const result = await session.withTransaction(async () => {
            const { body: { password }, user: { userId }, params: { id: deleteUserId } } = req
            const userPassword = await User.findById(userId).select('password').session(session)

            const userToBeDeleted = await User.findById(deleteUserId).session(session)
            if (!userToBeDeleted) throw new NotFoundError("Usuário não encontrado")

            if (userId === deleteUserId) {
                throw new BadRequestError('Não é possivel apagar a própria conta, pare de tentar se matar :(')
            }

            const isPasswordCorret = await userPassword.comparePassword(password)
            if (!isPasswordCorret) throw new BadRequestError("Senha inválida.")

            await Overtime.deleteMany({ createdBy: deleteUserId }, { session })
            await NightShift.deleteMany({ createdBy: deleteUserId }, { session })
            await MealVoucher.deleteMany({ createdBy: deleteUserId }, { session })
            await BankCompensation.deleteMany({ createdBy: userId }, { session })
            await Wage.deleteMany({ createdBy: userId }, { session })
            await User.findByIdAndDelete(deleteUserId, { session })
        })
        res.status(StatusCodes.OK).json({ msg: "Usuário e seus registros deletados com sucesso" })
    }
    finally {
        await session.endSession()
    }
}

module.exports = {
    createMealVoucherConfig, updateMealVoucherConfig,
    getAllMealVoucherConfig, deleteMealVoucherConfig,
    getAllUsers, deleteUser
}