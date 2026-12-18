// This lab uses disposable emulator state. Never point it at campaign saves.
export function createLinkSession(engine) {
  const peers = [null, null];
  const masks = [0, 0];
  const pendingPresses = [0, 0];
  return {
    join(peer) {
      if (peers.includes(peer)) return null;
      const seat = peers.indexOf(null);
      if (seat === -1) return null;
      peers[seat] = peer;
      return seat;
    },
    leave(peer) {
      const seat = peers.indexOf(peer);
      if (seat < 0) return;
      peers[seat] = null;
      masks.fill(0);
      pendingPresses.fill(0);
    },
    input(peer, mask) {
      const seat = peers.indexOf(peer);
      if (seat < 0 || !Number.isInteger(mask) || mask < 0 || mask > 1023) return false;
      pendingPresses[seat] |= mask & ~masks[seat];
      masks[seat] = mask;
      return true;
    },
    tick(sendVideo) {
      if (peers.some(peer => peer === null)) return false;
      for (let seat = 0; seat < peers.length; seat++) {
        engine.setKeys(seat, masks[seat] | pendingPresses[seat]);
        pendingPresses[seat] = 0;
      }
      engine.advance();
      if (sendVideo) {
        for (let seat = 0; seat < peers.length; seat++) peers[seat].sendFrame(engine.video(seat));
      }
      return true;
    },
  };
}
