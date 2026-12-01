const PDFExtractPromise = require('pdf.js-extract')

// extrai os dados brutos do pdf - usado em pdf ponto e contracheque
async function extractTableFromPdf(buffer) {
    const PDFExtract = await PDFExtractPromise
    const pdfExtract = new PDFExtract()
    const options = {}
    return new Promise((resolve, reject) => {
        pdfExtract.extractBuffer(buffer, options, (err, data) => {
            if (err) return reject(err)
            resolve(data)
        })
    })
}

module.exports = { extractTableFromPdf }