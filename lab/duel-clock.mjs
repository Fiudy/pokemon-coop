export const framePeriod=1000/60;

// Use monotonic deadlines rather than assuming 16 ms timeouts run exactly on time.
// Catch up by at most one extra emulated frame per tick; never replay a long pause.
export function createFrameClock() {
  let deadline=0;
  return {
    reset(now) {deadline=now;},
    delay(now) {return Math.max(0,deadline-now);},
    due(now) {
      if(now<deadline) return 0;
      const owed=Math.floor((now-deadline)/framePeriod)+1;
      deadline=owed>2 ? now+framePeriod : deadline+owed*framePeriod;
      return Math.min(2,owed);
    },
  };
}