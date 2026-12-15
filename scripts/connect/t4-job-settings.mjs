// The Settings view has no field for its own public key. The initial pairing identifies Studio
// to Portatile as its kept Computer and Portatile to Studio as its visitor. Each has its own
// loopback bridge for this run. Require both witnesses again on the Settings page about to act.
export function jobSettingsHome(view, homes) {
  if (!homes || !view || !Array.isArray(view.kept) || !Array.isArray(view.visitors)) return;
  const {a, b} = homes;
  if (!a.pin || !b.pin || a.pin === b.pin || a.bridge === b.bridge) return;
  const alone = (ids, pin) => ids.length === 1 && ids[0] === pin;
  if (view.bridge === a.bridge && alone(view.kept,b.pin) && (!view.visitors.length || alone(view.visitors,b.pin))) return a.pin;
  if (view.bridge === b.bridge && alone(view.visitors,a.pin) && (!view.kept.length || alone(view.kept,a.pin))) return b.pin;
}

export function ownedSettingsPage(page, checkHome, ownsPort) {
  const requireOwner = () => {
    if (!ownsPort()) throw new Error("La porta delle Impostazioni ha cambiato proprietario");
  };
  const checked = async (gesture) => {
    requireOwner();
    await checkHome();
    requireOwner();
    return gesture();
  };
  return {...page,
    click:(x,y) => checked(() => page.click(x,y)),
    send:(method,body) => checked(() => page.send(method,body)),
  };
}

export function jobRadioToPress(current, wanted) {
  if (current === wanted) return null;
  const auto = '[role="radio"][data-jobs-option="auto"]';
  const target = wanted ? auto : '[role="radio"][data-jobs-option="off"]';
  const group = '[data-setting="computer-jobs-from-others"]';
  return `${group}:has(${auto}[aria-checked="${current ? "true" : "false"}"]) ${target}[aria-checked="false"]:enabled`;
}

export function needsReversePair(laptop, studio, homes) {
  if (jobSettingsHome(laptop,homes) !== homes.a.pin || jobSettingsHome(studio,homes) !== homes.b.pin)
    throw new Error("I Computer dell’abbinamento inverso non corrispondono");
  const trusted = laptop.visitors.includes(homes.b.pin), kept = studio.kept.includes(homes.a.pin);
  if (trusted !== kept) throw new Error("Un lato dell’abbinamento inverso esisteva prima della scena");
  return !kept;
}
