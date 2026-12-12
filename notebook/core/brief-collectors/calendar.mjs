// A CALENDAR BY ITS SECRET LINK AS A SOURCE (2.0.0-beta.44, ticket 11, #1459; brief-collectors.mjs
// says what a collector is, brief-calendar.mjs how a calendar is read). Its items are the events of
// the person's today and tomorrow, one per event and day it falls on; its status counts the events
// and what the calendar reader could not read.
//
// 90 seconds: the first collection on a computer may also fetch the calendar reader (about 7 MB),
// and the calendar's own download may take 30.
export const timeoutMs=90000;
export {collectCalendar as collect} from '../brief-calendar.mjs';
