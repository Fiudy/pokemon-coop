// Adapter for the EmulatorJS 4.2.3 mGBA campaign. Its pause/play control the
// existing main loop; gameManager.simulateInput is the shared JS input path.
const gbaButtons = [0, 2, 3, 4, 5, 6, 7, 8, 10, 11];

export function createCampaignDuelPause({getEmulator, getCampaignRoot}) {
  let held;

  function leave() {
    if (!held) return true;
    const {emulator, manager, root, descriptor, previousInert, previousPaused, suppressInput} = held;
    held = undefined;
    let restored = true;
    if (manager.simulateInput === suppressInput) {
      try {
        if (descriptor) Object.defineProperty(manager, "simulateInput", descriptor);
        else delete manager.simulateInput;
      } catch {
        restored = false;
      }
    }
    try { root.inert = previousInert; } catch { restored = false; }

    // Never start a replacement runtime or a campaign that was already paused.
    if (getEmulator() === emulator && emulator.started === true && !previousPaused && emulator.paused) {
      try { emulator.play(); } catch { restored = false; }
      if (emulator.paused !== false) restored = false;
    }
    return restored;
  }

  function enter() {
    if (held) return true;
    const emulator = getEmulator();
    const root = getCampaignRoot();
    const manager = emulator?.gameManager;
    const document = root?.ownerDocument;
    if (!emulator || emulator.started !== true || emulator.isNetplay || typeof emulator.paused !== "boolean" ||
        typeof emulator.pause !== "function" || typeof emulator.play !== "function" ||
        typeof manager?.simulateInput !== "function" || typeof root?.inert !== "boolean" ||
        document?.fullscreenElement || document?.webkitFullscreenElement) return false;

    const original = manager.simulateInput;
    const descriptor = Object.getOwnPropertyDescriptor(manager, "simulateInput");
    // If restoration fails, the original delegate still resumes on release.
    function suppressInput(...args) {
      if (held?.suppressInput !== suppressInput) return original.apply(this, args);
    }
    held = {emulator, manager, root, descriptor, previousInert: root.inert, previousPaused: emulator.paused, suppressInput};

    try {
      manager.simulateInput = suppressInput;
      root.inert = true;
      // Physical key-up may go to the arena instead; remove latched input first.
      for (let port = 0; port < 4; port += 1) {
        for (const button of gbaButtons) original.call(manager, port, button, 0);
      }
      if (!held.previousPaused) emulator.pause();
      if (emulator.paused !== true) throw new Error("Emulator did not pause");
      return true;
    } catch {
      leave();
      return false;
    }
  }

  return {enter, leave};
}
