import { isNativeRom } from './native-profile.js';

const presenceWindowMs = 3500;
const direction = new Map([[1,[0,1]],[2,[0,-1]],[3,[-1,0]],[4,[1,0]]]);
const inRange = (value,min,max) => Number.isInteger(value) && value>=min && value<=max;
const validField = (field) => Boolean(field &&
  inRange(field.mapGroup,0,255) && inRange(field.mapNum,0,255) &&
  inRange(field.elevation,0,15) && inRange(field.x,-32768,32767) && inRange(field.y,-32768,32767));

function recent(last,now) {
  return Number.isSafeInteger(last) && last>=0 && last<=now && now-last<=presenceWindowMs;
}

// Server-observed presence is a gameplay constraint, not evidence that the
// user pressed A: the positions themselves originate from the client.
// Authenticated room membership and pending consent remain caller obligations.
export function canStartNativeInteraction(sender,target,now=Date.now()) {
  if (!sender || !target || sender===target ||
      (sender.id!==undefined && sender.id===target.id) ||
      typeof sender.code!=='string' || !sender.code || sender.code!==target.code ||
      !isNativeRom(sender.rom) || target.rom!==sender.rom ||
      !Number.isSafeInteger(now) || now<0 ||
      !recent(sender.last,now) || !recent(target.last,now)) return false;

  const {state:from}=sender, {state:to}=target;
  if (!validField(from) || !validField(to) || from.inBattle!==false ||
      to.inBattle!==false || to.busy!==false ||
      from.mapGroup!==to.mapGroup || from.mapNum!==to.mapNum) return false;

  // Cooperate with CoopPlayerAt: elevation zero permits either floor.
  if (from.elevation!==0 && to.elevation!==0 && from.elevation!==to.elevation) return false;
  const tile=direction.get(from.facing);
  return Boolean(tile && to.x===from.x+tile[0] && to.y===from.y+tile[1]);
}
