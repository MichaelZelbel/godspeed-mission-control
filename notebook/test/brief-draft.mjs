// The brief's writer answers in the JSON shape of core/brief-shape.mjs since 2.0.0-beta.44 (ticket 14,
// core/brief-writing.mjs). A test whose stand-in writer returned the brief as free text returns it through
// this: the same words as one day line that cites nothing, so the rendered brief reads as the text did.
export const asDraft=(text,more={})=>JSON.stringify({main:[],world:[],day:[{text:String(text),cites:[]}],...more});
// The text of a stand-in's answer, whichever way it came back.
export const draftText=answer=>{try{const draft=typeof answer==='string'?JSON.parse(answer):answer;return (draft?.day||[]).map(line=>line.text).join('\n');}catch{return String(answer??'');}};
