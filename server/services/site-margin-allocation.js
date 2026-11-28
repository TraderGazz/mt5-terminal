import {cents} from './money.js';
// Local book policy: preserve captured aggregate broker margin, then release
// its calibrated share by original lot size. This is not a claim about a
// broker's future hedged-margin calculation, which no longer drives the site.
export function allocateCapturedMargin(saved,positions){
 if(!positions.length||positions.some(p=>p.model.raw.symbol!=='EURUSDrfd'||!Number.isFinite(p.model.raw.volume)||p.model.raw.volume<=0))throw Error('EURUSDrfd snapshot required for margin calibration');
 const total=cents(Number(saved.payload.brokerAccount.margin));
 if(total<0)throw Error('Invalid captured margin');
 const weights=positions.map(p=>BigInt(Math.round(p.model.raw.volume*1e8)));
 const sum=weights.reduce((a,b)=>a+b,0n);let assigned=0;
 return Object.fromEntries(positions.map((p,i)=>{
  const share=i===positions.length-1?total-assigned:Number(BigInt(total)*weights[i]/sum);
  assigned+=share;return [String(p.original_ticket),share/100];
 }));
}
