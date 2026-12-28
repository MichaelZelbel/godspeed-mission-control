// The connections the daily connection check probes, in the order it lists them: the one list
// behind both its probes (connection-check.mjs) and the Settings text of its routine
// (notebook-routines.mjs). It imports nothing, so both can read it without an import cycle.
// Every notice the check queues for the owner starts with this; the routine runner says only notices that do (it is written into godspeed-routines.json).
export const CONNECTION_NOTICE_PREFIX='connection-notice-';
export const CONNECTION_NAMES={
 ai:{label:'your AI',stops:'your routines and your chat cannot answer'},
 telegram:{label:'Telegram',stops:'nothing from your mission control reaches you on Telegram, and your messages there get no answer'},
 github:{label:'GitHub',stops:'your notebook does not sync with your other computers'},
 mail:{label:'Gmail',stops:'your assistants cannot search your mail or save drafts'},
 // Only on a server (#238): the disk is not a connection, and since 8 December 2026 the check frees space on it
 // itself (checkDisk, core/disk-keeper.mjs). It stays here so a reminder can still wait for it (tools/due.js,
 // connection-ok): the check records it as working while it is under 80% full.
 disk:{label:'your server\'s disk',stops:'your notebook, your backups and your assistant will stop working'},
 agentmail:{label:"your mission control's own mailbox",stops:'a tracker that counts its mail cannot read it'},
 phone:{label:"the phone's health data",stops:"your briefing has no health numbers"},
};
// The check's other source (routine-check.mjs): the owner's routines, read from Hermes' jobs list with no call. Not a connection, so not in CONNECTION_NAMES.
export const ROUTINES_LABEL='your routines';
