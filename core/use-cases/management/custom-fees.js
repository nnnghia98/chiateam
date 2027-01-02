const crypto = require('node:crypto');
const { formatMoney } = require('./money');

const TEAM_KEYS = Object.freeze({ HOME: 'teamA', AWAY: 'teamB' });

// Roster entries in display order. Unnamed entries never get a fee row.
function listRoster(state) {
  return Object.entries(TEAM_KEYS).flatMap(([team, stateKey]) =>
    (Array.isArray(state?.[stateKey]) ? state[stateKey] : [])
      .filter(entry => Array.isArray(entry) && entry.length >= 2)
      .map(([key, member]) => ({
        key: String(key),
        name: typeof member === 'string' ? member : member?.name,
        team,
      }))
      .filter(entry => typeof entry.name === 'string' && entry.name)
  );
}

function isMemberList(value) {
  return (
    Array.isArray(value) &&
    value.every(
      member =>
        member &&
        typeof member.key === 'string' &&
        typeof member.name === 'string'
    )
  );
}

function isFee(fee) {
  return (
    fee != null &&
    typeof fee === 'object' &&
    typeof fee.id === 'string' &&
    typeof fee.title === 'string' &&
    Array.isArray(fee.groups) &&
    fee.groups.length > 0 &&
    fee.groups.every(
      group =>
        group &&
        Number.isSafeInteger(group.amount) &&
        group.amount > 0 &&
        (group.members === null || isMemberList(group.members)) &&
        (group.except === undefined || isMemberList(group.except))
    )
  );
}

// A fee is part of chiatien unless an admin turned it off.
const getActiveFees = items => items.filter(fee => fee.enabled !== false);

// Returns null for unreadable data, so callers stop instead of undercharging.
function normalizeCustomFees(value) {
  if (value == null) return { draft: null, items: [] };
  if (
    typeof value !== 'object' ||
    !Array.isArray(value.items) ||
    !value.items.every(isFee)
  ) {
    return null;
  }

  return { draft: value.draft ?? null, items: value.items };
}

// A group with members === null is paid by everyone in the current teams, minus
// the people listed in except.
function resolvePayers(group, roster) {
  if (group.members === null) {
    const skipped = new Set((group.except || []).map(member => member.key));
    return roster.filter(entry => !skipped.has(entry.key));
  }
  const keys = new Set(group.members.map(member => member.key));
  return roster.filter(entry => keys.has(entry.key));
}

// Unrounded custom-fee total per player, in roster order for each team.
function calculateCustomFeeShares(items, state) {
  const roster = listRoster(state);
  const shares = new Map(roster.map(entry => [entry, 0]));

  for (const group of getActiveFees(items).flatMap(fee => fee.groups)) {
    const payers = resolvePayers(group, roster);
    if (payers.length === 0) continue;
    const share = group.split ? group.amount / payers.length : group.amount;
    for (const entry of payers) shares.set(entry, shares.get(entry) + share);
  }

  const sharesFor = team =>
    roster.filter(entry => entry.team === team).map(entry => shares.get(entry));
  return { HOME: sharesFor('HOME'), AWAY: sharesFor('AWAY') };
}

function describeGroup(group, roster) {
  const payers = resolvePayers(group, roster);
  if (!group.split && group.members?.length === 1) {
    if (payers.length === 1) {
      return `${payers[0].name}: ${formatMoney(group.amount)} VND`;
    }
    return `${group.members[0].name}: ${formatMoney(
      group.amount
    )} VND ⚠️ không còn trong team`;
  }

  const everyone = group.members === null && !group.except?.length;
  const people = everyone
    ? `tất cả ${payers.length} người`
    : `${payers.length} người: ${payers.map(entry => entry.name).join(', ')}`;
  const text = group.split
    ? `${formatMoney(group.amount)} VND chia đều (${people})`
    : `${formatMoney(group.amount)} VND/người (${people})`;

  const present = new Set(payers.map(entry => entry.key));
  const missing = (group.members || []).filter(
    member => !present.has(member.key)
  );
  if (missing.length > 0) {
    return `${text} ⚠️ không còn trong team: ${missing
      .map(member => member.name)
      .join(', ')}`;
  }
  return payers.length === 0 ? `${text} ⚠️ không còn ai trả` : text;
}

function describeFee(fee, state) {
  const roster = listRoster(state);
  return `${fee.title}: ${fee.groups
    .map(group => describeGroup(group, roster))
    .join('; ')}`;
}

// One line per fee that is turned on.
function describeCustomFees(items, state) {
  return getActiveFees(items).map(fee => describeFee(fee, state));
}

function createMemberToken(key) {
  return crypto
    .createHash('sha256')
    .update(String(key))
    .digest('hex')
    .slice(0, 10);
}

module.exports = {
  calculateCustomFeeShares,
  createMemberToken,
  describeCustomFees,
  describeFee,
  getActiveFees,
  listRoster,
  normalizeCustomFees,
};
