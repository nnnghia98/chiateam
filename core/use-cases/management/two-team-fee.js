const FEE_ROUNDING_STEP = 500;

function roundUpFee(amount) {
  return Math.ceil(amount / FEE_ROUNDING_STEP) * FEE_ROUNDING_STEP;
}

function calculateTwoTeamFee({ tiensan, tiennuoc, teamThua, teamA, teamB }) {
  if (!['HOME', 'AWAY'].includes(teamThua)) {
    return null;
  }

  if (!Array.isArray(teamA) || !Array.isArray(teamB)) {
    throw new TypeError('Two-team fee calculation requires team arrays.');
  }

  const totalMembers = teamA.length + teamB.length;

  if (totalMembers === 0) {
    return null;
  }

  const loserMembers = teamThua === 'HOME' ? teamA : teamB;
  const winnerMembers = teamThua === 'HOME' ? teamB : teamA;
  const loserName = teamThua;
  const winnerName = teamThua === 'HOME' ? 'AWAY' : 'HOME';
  const loserCount = loserMembers.length;
  const venueShare = tiensan / totalMembers;
  const perMember = roundUpFee(venueShare);
  const loserTotal = roundUpFee(
    venueShare + (loserCount > 0 ? tiennuoc / loserCount : 0)
  );
  const waterPerLoser = loserTotal - perMember;

  return Object.freeze({
    totalMembers,
    loserMembers,
    winnerMembers,
    loserName,
    winnerName,
    loserCount,
    perMember,
    waterPerLoser,
    winnerTotal: perMember,
    loserTotal,
  });
}

function feeRowsFromBreakdown(breakdown, amountKey = 'amount') {
  return [
    ...breakdown.winnerMembers.map(name => ({
      name,
      team: breakdown.winnerName,
      [amountKey]: breakdown.winnerTotal,
    })),
    ...breakdown.loserMembers.map(name => ({
      name,
      team: breakdown.loserName,
      [amountKey]: breakdown.loserTotal,
    })),
  ];
}

function buildSimpleFeeRows(feeState, amount, amountKey = 'amount') {
  return [
    ...feeState.teamA.map(name => ({
      name,
      team: 'HOME',
      [amountKey]: amount,
    })),
    ...feeState.teamB.map(name => ({
      name,
      team: 'AWAY',
      [amountKey]: amount,
    })),
  ];
}

// Adds each player's custom fees to the unrounded base fee, then rounds once.
function addCustomFees(rows, feeState, amountKey) {
  const shares = feeState.customFeeShares;
  if (!shares) return rows;

  const totalMembers = feeState.teamA.length + feeState.teamB.length;
  const offsets = { HOME: 0, AWAY: 0 };

  return rows.map(row => {
    const extra = shares[row.team][offsets[row.team]++] || 0;
    if (extra === 0) return row;

    const loserCount = (row.team === 'HOME' ? feeState.teamA : feeState.teamB)
      .length;
    const water =
      row.team === feeState.teamThua ? feeState.tiennuoc / loserCount : 0;
    const total = feeState.tiensan / totalMembers + water + extra;
    // Drop floating-point noise so an exact total is not pushed up a step.
    return { ...row, [amountKey]: roundUpFee(Number(total.toFixed(6))) };
  });
}

function buildTwoTeamFeeRows(
  feeState,
  { breakdown, amountKey = 'amount' } = {}
) {
  const resolvedBreakdown =
    breakdown === undefined
      ? calculateTwoTeamFee({
          tiensan: feeState.tiensan,
          tiennuoc: feeState.tiennuoc,
          teamThua: feeState.teamThua,
          teamA: feeState.teamA,
          teamB: feeState.teamB,
        })
      : breakdown;

  if (resolvedBreakdown) {
    return addCustomFees(
      feeRowsFromBreakdown(resolvedBreakdown, amountKey),
      feeState,
      amountKey
    );
  }

  const totalMembers = feeState.teamA.length + feeState.teamB.length;
  if (totalMembers === 0) return [];

  return addCustomFees(
    buildSimpleFeeRows(
      feeState,
      roundUpFee(feeState.tiensan / totalMembers),
      amountKey
    ),
    feeState,
    amountKey
  );
}

module.exports = {
  buildSimpleFeeRows,
  buildTwoTeamFeeRows,
  calculateTwoTeamFee,
  feeRowsFromBreakdown,
  roundUpFee,
};
