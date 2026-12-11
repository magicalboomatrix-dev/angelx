const mongoose = require('mongoose');

function toDecimal128(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof mongoose.Types.Decimal128) return value;
  return mongoose.Types.Decimal128.fromString(String(value));
}

function fromDecimal128(value) {
  if (value === null || value === undefined) return 0;
  if (value instanceof mongoose.Types.Decimal128) return parseFloat(value.toString());
  return parseFloat(value) || 0;
}

function toDecimal128String(value) {
  if (value === null || value === undefined) return '0.000000';
  const num = fromDecimal128(value);
  return num.toFixed(6);
}

function sumDecimal128(values) {
  return values.reduce((sum, v) => sum + fromDecimal128(v), 0);
}

module.exports = { toDecimal128, fromDecimal128, toDecimal128String, sumDecimal128 };