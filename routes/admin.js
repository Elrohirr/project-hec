const express = require('express')
const router = express.Router()
const { createMealVoucherConfig, updateMealVoucherConfig, getAllMealVoucherConfig, deleteMealVoucherConfig, getAllUsers, deleteUser } = require('../controllers/admin')

router.route('/').get(getAllMealVoucherConfig).post(createMealVoucherConfig)
router.route('/:id').patch(updateMealVoucherConfig).delete(deleteMealVoucherConfig)
router.get('/users', getAllUsers)
router.delete('/users/:id', deleteUser)

module.exports = router