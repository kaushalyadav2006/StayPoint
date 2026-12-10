function isHostUser(user) {
  return user?.role === "host" || user?.role === "both";
}

function resolveActiveAccountMode(user, requestedMode) {
  if (!user) return null;
  if (!isHostUser(user)) return "guest";
  return requestedMode === "guest" ? "guest" : "host";
}

function canSwitchAccountMode(user, requestedMode) {
  return (
    isHostUser(user) &&
    (requestedMode === "host" || requestedMode === "guest")
  );
}

module.exports = {
  canSwitchAccountMode,
  isHostUser,
  resolveActiveAccountMode,
};
