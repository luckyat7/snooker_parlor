function calcTableFee({ startedAt, endedAt, hourlyRate, minMinutes = 0 }) {
  if (!startedAt || !endedAt) return 0;
  const mins = Math.max(0, (new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 60000);
  if (mins <= 0) return 0;
  const billMins = Math.max(mins, Number(minMinutes || 0));
  return Math.round((billMins / 60) * Number(hourlyRate || 0));
}

function calcAddonsTotal(sessionItems = []) {
  return Math.round(
    sessionItems.reduce((sum, item) => sum + Number(item.unitPrice || 0) * Number(item.quantity || 0), 0)
  );
}

module.exports = { calcTableFee, calcAddonsTotal };
