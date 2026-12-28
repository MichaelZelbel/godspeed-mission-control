// One reader for a number a person typed (#, 28 December 2026). Until then a tracker read "10,250" steps as
// 10.25, a goal reading kept only the first comma, and a health CSV dropped "8,000" without a word.
// It knows both marks: "1.234,5", "1,234.5", "82,4", "8,000 steps", "1 234,5", "1'234.5".
// One mark followed by exactly three digits ("10,250", "10.250") is the one unclear case: it is a thousands
// mark or a decimal mark. What decides it, in this order: the range the column allows, the numbers
// already kept (one reading is a thousand times the other), then the language of the notebook. If none
// of them decides, readNumber refuses and says how to write it.
const COMMA_DECIMAL=new Set(['de','es','pt','fr','it','nl','tr','id']);
const PLAIN=/^([+-]?)(\d[\d.,'\u00a0\u202f ]*?)(?:\s*[\p{L}%°][\p{L}%°/.²³ ]{0,29})?$/u;
const asked=text=>Object.assign(Error(text),{code:'NUMBER_UNCLEAR'});
const fits=(n,{min,max})=>(min===undefined||min===null||n>=min)&&(max===undefined||max===null||n<=max);
export function readNumber(value,{language,earlier=[],min,max}={}){
 if(typeof value==='number'){if(!Number.isFinite(value))throw Error('Expected a number, got "'+value+'"');return value;}
 const raw=String(value??'').trim();
 const bad=()=>Error('Expected a number, got "'+raw+'"');
 if(raw==='')throw bad();
 const m=PLAIN.exec(raw);if(!m)throw bad();
 const sign=m[1]==='-'?-1:1,body=m[2].trim();
 // spaces and apostrophes group thousands: "1 234,5", "1'234"
 const text=body.replace(/(?<=\d)[\u00a0\u202f ' ](?=\d{3}(?!\d))/g,'');
 if(!/^\d[\d.,]*$/.test(text))throw bad();
 const commas=(text.match(/,/g)||[]).length,dots=(text.match(/\./g)||[]).length;
 const groups=(s,mark)=>{const parts=s.split(mark);return parts.length>1&&parts[0].length>=1&&parts[0].length<=3&&parts.slice(1).every(p=>p.length===3);};
 const number=s=>sign*Number(s);
 if(commas&&dots){
  const last=Math.max(text.lastIndexOf(','),text.lastIndexOf('.')),decimal=text[last],thousands=decimal===','?'.':',';
  const whole=text.slice(0,last);if(!groups(whole,thousands)||!/^\d+$/.test(text.slice(last+1)))throw bad();
  return number(whole.split(thousands).join('')+'.'+text.slice(last+1));
 }
 const mark=commas?',':dots?'.':null;
 if(!mark){return number(text);}
 const count=commas||dots,parts=text.split(mark);
 if(count>1){if(!groups(text,mark))throw bad();return number(parts.join(''));}
 const [whole,fraction]=parts;
 if(!/^\d+$/.test(whole)||!/^\d+$/.test(fraction))throw bad();
 if(fraction.length!==3||whole.length>3||/^0/.test(whole))return number(whole+'.'+fraction);
 // "8,000" is eight thousand: nobody writes a decimal with three zeros
 if(fraction==='000')return number(whole+fraction);
 // exactly three digits after one mark and a short whole part: thousands or decimal
 const asThousands=number(whole+fraction),asDecimal=number(whole+'.'+fraction);
 const okThousands=fits(asThousands,{min,max}),okDecimal=fits(asDecimal,{min,max});
 if(okThousands!==okDecimal)return okThousands?asThousands:asDecimal;
 const known=earlier.filter(Number.isFinite).map(Math.abs).filter(Boolean).sort((a,b)=>a-b);
 if(known.length){
  const middle=known[Math.floor(known.length/2)],far=n=>Math.abs(Math.log10(Math.abs(n)||1)-Math.log10(middle));
  if(far(asThousands)!==far(asDecimal))return far(asThousands)<far(asDecimal)?asThousands:asDecimal;
 }
 const code=String(language||'').trim().toLowerCase().slice(0,2);
 if(code){const commaDecimal=COMMA_DECIMAL.has(code);return (mark===',')===commaDecimal?asDecimal:asThousands;}
 throw asked('Is "'+raw+'" '+fmt(asThousands)+' or '+fmt(asDecimal)+'? Write it as '+asThousands+' or as '+asDecimal+'.');
}
const fmt=n=>String(n);
// The same reader for a place that skips what it cannot read: the number, or null with the reason.
export function readNumberOrNull(value,options){try{return {value:readNumber(value,options)};}catch(e){return {value:null,reason:e.message};}}
