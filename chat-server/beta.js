// Staged rollout: one list of beta users, shared by every feature that is
// released to them first. Membership is `beta: true` on the account record, so it
// is stored, backed up, archived and restored with the account.
const isBeta = user => !!user && user.beta === true && !user.deletedAt;
// The gate for a new feature: `isBetaUser(state, userId)`, checked on the server.
const isBetaUser = (state, userId) => Object.values(state.users).some(user => user.userId === userId && isBeta(user));
function setBeta(user, beta) { if (beta) user.beta = true; else delete user.beta; }

module.exports = { isBeta, isBetaUser, setBeta };
