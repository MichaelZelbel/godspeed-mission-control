// The chats the person asked to forget, for the notebook's own code. The list, its reader and the merge by
// rows are tools/forgotten-chats.cjs, because the hourly harvest needs them on computers without a notebook
// too; what each function gives is written there. (2.0.14)
//   readForgotten(root)          { rows: Set, chats: Set, requests: [...], problems: [{file, why}], stamp }
//   isForgotten(row, list)       whether a saved row is on it; list is the above, or the folder
//   writeForgotten(root, {...})  one request into prompts/forgotten/<id>.json; returns it (with dry: only that)
//   withoutForgotten(text, list) the text of a file of saved rows, less the forgotten ones
//   joinForgotten([lists]), forgottenIn([texts of requests])   lists out of other places, for a merge
//   mergeRows(base, ours, theirs, list), isRowFile(path)       a file of saved rows, merged by its rows
import {createRequire} from 'node:module';
export const {readForgotten,isForgotten,writeForgotten,withoutForgotten,joinForgotten,forgottenIn,mergeRows,isRowFile}=createRequire(import.meta.url)('../../tools/forgotten-chats.cjs');
