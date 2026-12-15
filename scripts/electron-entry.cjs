// Direct Electron check entry points must fail before creating a profile or window.
exports.requireElectronEntry = function requireElectronEntry(disabled, admitted = false) {
  if (!disabled && (admitted || globalThis[Symbol.for("cadrega.repository-check-shield")])) return;
  console.error(disabled || "This Electron entry requires an armed shield");
  process.exit(79);
};
