const { roundCurrency } = require('./tools')

function timeToMinutes(hhmm) {
    const [hours, minutes] = hhmm.split(':')
    return Number(hours) * 60 + Number(minutes)
}

function minutesToTime(totalMinutes) {
    const hour = String(Math.floor(totalMinutes / 60)).padStart(2, "0")
    const minutes = String((totalMinutes % 60)).padStart(2, "0")
    return hour + ":" + minutes
}

function timetoNumber(hhmm) {
    const [hour, minute] = hhmm.split(':')
    return roundCurrency(Number(hour) + (Number(minute) / 60), 2)
}

module.exports = { timeToMinutes, minutesToTime, timetoNumber }