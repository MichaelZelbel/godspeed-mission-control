// One table of the units a health number can arrive in, and the one way to turn a number into the unit the
// notebook keeps it in. The phone's export names a unit with every metric, and a US phone sends pounds, inches
// and miles: until 28 December 2026 only kilojoules and metres were converted, so 165.3 lb was kept as
// 165.3 kg and the daily food target was nearly doubled.
//
// A number without a unit is the notebook's own unit, as before. A unit this table does not know gives null:
// the caller leaves that number out and says so, it never guesses.
const FAMILIES={
  mass:{g:1,gram:1,grams:1,mg:0.001,kg:1000,kgs:1000,kilogram:1000,kilograms:1000,lb:453.59237,lbs:453.59237,pound:453.59237,pounds:453.59237,st:6350.29318,stone:6350.29318,oz:28.349523125,ounce:28.349523125,ounces:28.349523125},
  length:{m:1,meter:1,meters:1,metre:1,metres:1,cm:0.01,centimeter:0.01,centimeters:0.01,centimetre:0.01,centimetres:0.01,mm:0.001,km:1000,kilometer:1000,kilometers:1000,kilometre:1000,kilometres:1000,in:0.0254,inch:0.0254,inches:0.0254,ft:0.3048,foot:0.3048,feet:0.3048,yd:0.9144,yard:0.9144,yards:0.9144,mi:1609.344,mile:1609.344,miles:1609.344},
  // Energy, in kilojoules. "Cal" with a capital is the food calorie, a kilocalorie; a small "cal" is a thousand times
  // less, and nobody means it for food, so it is not known here.
  energy:{kj:1,kilojoule:1,kilojoules:1,j:0.001,joule:0.001,joules:0.001,kcal:4.184,kilocalorie:4.184,kilocalories:4.184},
  time:{s:1,sec:1,secs:1,second:1,seconds:1,min:60,mins:60,minute:60,minutes:60,h:3600,hr:3600,hrs:3600,hour:3600,hours:3600}
};
const key=units=>{const text=String(units).trim().replace(/\.$/,'');return text==='Cal'?'kcal':text.toLowerCase();};
export const hasUnit=units=>units!==undefined&&units!==null&&String(units).trim()!=='';
// `value` in `units`, as a number in `target` (any unit of the table, for instance 'kg', 'cm', 'km', 'kcal', 'min').
// No unit named: the value as it is. A unit the table does not know, or one of another kind than the target
// (metres for a weight): null.
export function convertUnit(value,units,target){
  if(!hasUnit(units))return value;
  const family=Object.keys(FAMILIES).find(name=>Object.hasOwn(FAMILIES[name],key(target)));
  if(!family)return null;
  const from=Object.hasOwn(FAMILIES[family],key(units))?FAMILIES[family][key(units)]:undefined;
  if(from===undefined)return null;
  return from===FAMILIES[family][key(target)]?value:value*from/FAMILIES[family][key(target)];
}
