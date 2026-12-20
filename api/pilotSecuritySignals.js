// Anonymous, bounded process-local signal. Never log login names, IP addresses,
// request bodies, account ids or tokens. No database write for rejected requests.
const EVENTS = new Set(['login_rejected','login_throttled']);
export function createPilotSecuritySignals({clock=Date.now,emit=e=>console.warn('KETSO_PILOT_SECURITY_SIGNAL',e)}={}) {
  const counters=new Map();
  return event=>{
    if(!EVENTS.has(event))return;
    const now=clock(), window=300000;
    let c=counters.get(event);
    if(!c||now-c.start>=window||now<c.start)c={start:now,count:0,emitted:false};
    c.count=Math.min(c.count+1,1000000);counters.set(event,c);
    const threshold=event==='login_throttled'?1:5;
    if(c.count>=threshold&&!c.emitted){
      c.emitted=true;
      try{emit({event,threshold,windowSeconds:300});}catch{/* Logging cannot change authentication outcome. */}
    }
  };
}
