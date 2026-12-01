const express = require('express')
const router = express.Router()
const { importPointPreview, confirmPointImport, importPaycheckPreview, comparePaycheck } = require('../controllers/import')
const { upload } = require('../middleware/multerConfig')

router.post('/point', upload.single('file'), importPointPreview)
router.post('/paycheck', upload.single('file'), importPaycheckPreview)
router.post('/confirm', confirmPointImport)
router.post('/compare', comparePaycheck)

module.exports = router